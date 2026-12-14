import { Hono } from "hono";
import { z } from "zod";
import { organizationReceivesTelemetry } from "../../../../packages/core/src/db/organization-capabilities.js";
import { getTelemetryLogMasking, saveTelemetryLogMasking } from "../../../../packages/core/src/db/telemetry-log-masking.js";
import { telemetryCollectorUrl } from "../../../../packages/core/src/telemetry/client.js";
import {
  compileLogMasking,
  type LogMaskingConfig,
  logMaskingConfigSchema,
  logMaskingDetectorIds,
  logMaskingDetectors,
  maxLogMaskingRules,
} from "../../../../packages/core/src/telemetry/log-masking.js";
import { workspaceLogMasking } from "../../../../packages/core/src/telemetry/log-masking-lookup.js";
import { getActiveTenant } from "../tenant.js";

// A workspace's log masking rules, at /api/telemetry/log-masking. Every member
// can read them and try them on sample text; owners and admins change them,
// one change at a time, so a change does not undo another made meanwhile.
export type LogMaskingRouteDependencies = {
  collectorUrl: () => string | null;
  forget: (organizationId: string) => void;
  hasTelemetry: (organizationId: string) => Promise<boolean>;
  load: typeof getTelemetryLogMasking;
  save: typeof saveTelemetryLogMasking;
  tenant: (
    headers: Headers,
  ) => Promise<
    | { ok: true; organizationId: string; role: string; user: { id: string } }
    | { error: string; ok: false; status: 401 | 403 | 409 }
  >;
};

const defaultDependencies: LogMaskingRouteDependencies = {
  collectorUrl: telemetryCollectorUrl,
  forget: workspaceLogMasking.forget,
  hasTelemetry: organizationReceivesTelemetry,
  load: getTelemetryLogMasking,
  save: saveTelemetryLogMasking,
  tenant: getActiveTenant,
};

const detectors = logMaskingDetectorIds.map((id) => ({ id, ...logMaskingDetectors[id] }));

const changeSchema = z.discriminatedUnion("change", [
  z.object({ change: z.literal("detector"), enabled: z.boolean(), id: z.enum(logMaskingDetectorIds) }),
  z.object({ change: z.literal("add_rule"), rule: z.unknown() }),
  z.object({ change: z.literal("remove_rule"), id: z.string() }),
]);

function applyChange(config: LogMaskingConfig, change: z.infer<typeof changeSchema>): unknown {
  switch (change.change) {
    case "detector":
      return {
        ...config,
        detectors: change.enabled
          ? [...new Set([...config.detectors, change.id])]
          : config.detectors.filter((id) => id !== change.id),
      };
    case "add_rule":
      return { ...config, rules: [...config.rules, change.rule] };
    case "remove_rule":
      return { ...config, rules: config.rules.filter((rule) => rule.id !== change.id) };
  }
}

const previewSchema = z.object({
  config: z.unknown(),
  sample: z.string().max(20_000),
});

function isWorkspaceAdmin(role: string): boolean {
  return role.split(",").some((value) => ["owner", "admin"].includes(value.trim()));
}

function configProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the rules";
}

export function createLogMaskingRoutes(dependencies: LogMaskingRouteDependencies = defaultDependencies) {
  async function access(headers: Headers): Promise<
    | { ok: true; organizationId: string; role: string; userId: string }
    | { error: string; ok: false; status: 401 | 403 | 404 | 409 }
  > {
    const tenant = await dependencies.tenant(headers);
    if (tenant.ok === false) return { error: tenant.error, ok: false, status: tenant.status };
    if (!dependencies.collectorUrl() || !(await dependencies.hasTelemetry(tenant.organizationId))) {
      return { error: "Sending telemetry is not available", ok: false, status: 404 };
    }
    return { ok: true, organizationId: tenant.organizationId, role: tenant.role, userId: tenant.user.id };
  }

  return new Hono()
    .get("/", async (context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json({ error: granted.error }, granted.status);
      const settings = await dependencies.load(granted.organizationId);
      return context.json({ canEdit: isWorkspaceAdmin(granted.role), detectors, maxRules: maxLogMaskingRules, settings }, 200, { "cache-control": "no-store" });
    })
    .patch("/", async (context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json({ error: granted.error }, granted.status);
      if (!isWorkspaceAdmin(granted.role)) {
        return context.json({ error: "Only workspace owners and admins can change log masking" }, 403);
      }
      const change = changeSchema.safeParse(await context.req.json().catch(() => null));
      if (!change.success) return context.json({ error: "Send a detector, add_rule or remove_rule change" }, 400);
      const current = await dependencies.load(granted.organizationId);
      const config = logMaskingConfigSchema.safeParse(applyChange(current, change.data));
      if (!config.success) return context.json({ error: configProblem(config.error) }, 400);
      const settings = await dependencies.save({
        config: config.data,
        organizationId: granted.organizationId,
        updatedBy: granted.userId,
      });
      dependencies.forget(granted.organizationId);
      return context.json({ settings });
    })
    // Masks sample text with rules that may not be saved yet.
    .post("/preview", async (context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json({ error: granted.error }, granted.status);
      const body = previewSchema.safeParse(await context.req.json().catch(() => null));
      if (!body.success) return context.json({ error: "Send sample text of up to 20,000 characters" }, 400);
      const config = logMaskingConfigSchema.safeParse(body.data.config);
      if (!config.success) return context.json({ error: configProblem(config.error) }, 400);
      const masker = compileLogMasking(config.data);
      return context.json({ masked: masker ? masker.text(body.data.sample) : body.data.sample });
    });
}
