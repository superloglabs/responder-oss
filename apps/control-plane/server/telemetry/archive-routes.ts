import { Hono } from "hono";
import { z } from "zod";
import { isOfferedAwsRegion } from "../../../../packages/core/src/integrations/aws-regions.js";
import { organizationReceivesTelemetry } from "../../../../packages/core/src/db/organization-capabilities.js";
import {
  deleteTelemetryArchive,
  getTelemetryArchive,
  requestTelemetryArchiveCheck,
  saveTelemetryArchiveDestination,
  TelemetryArchiveDestinationTakenError,
  type TelemetryArchive,
} from "../../../../packages/core/src/db/telemetry-archives.js";
import {
  createTelemetryArchiveTemplateUrl,
  telemetryArchiveBucketSchema,
  telemetryArchiveCloudFormationTemplate,
  type TelemetryArchiveConfig,
  telemetryArchiveConfig,
  telemetryArchiveDeployCommand,
  telemetryArchivePrefixSchema,
  telemetryArchiveQuickCreateUrl,
  telemetryArchiveStackName,
  telemetryArchiveStackParameters,
} from "../../../../packages/core/src/telemetry/archive/archive.js";
import { getTelemetryClient } from "../../../../packages/core/src/telemetry/client.js";
import { getActiveTenant } from "../tenant.js";

// The workspace's S3 telemetry archive. Offered in a cell with a telemetry
// store and an archive broker, to workspaces that store telemetry. Members
// see it; owners and admins change it.
export type ArchiveRouteDependencies = {
  check: typeof requestTelemetryArchiveCheck;
  config: () => TelemetryArchiveConfig | null;
  delete: typeof deleteTelemetryArchive;
  get: typeof getTelemetryArchive;
  hasStore: () => boolean;
  receivesTelemetry: (organizationId: string) => Promise<boolean>;
  save: typeof saveTelemetryArchiveDestination;
  templateUrl: () => Promise<string | null>;
  tenant: (
    headers: Headers,
  ) => Promise<
    | { ok: true; organizationId: string; role: string; user: { id: string } }
    | { error: string; ok: false; status: 401 | 403 | 409 }
  >;
};

const defaultDependencies: ArchiveRouteDependencies = {
  check: requestTelemetryArchiveCheck,
  config: () => telemetryArchiveConfig(),
  delete: deleteTelemetryArchive,
  get: getTelemetryArchive,
  hasStore: () => getTelemetryClient() !== null,
  receivesTelemetry: organizationReceivesTelemetry,
  save: saveTelemetryArchiveDestination,
  templateUrl: () => createTelemetryArchiveTemplateUrl(),
  tenant: getActiveTenant,
};

const destinationSchema = z.object({
  bucket: telemetryArchiveBucketSchema,
  createBucket: z.boolean().default(false),
  prefix: telemetryArchivePrefixSchema.default(""),
  region: z.string().trim().refine(isOfferedAwsRegion, "Choose an AWS region"),
});

const connectSchema = z.object({
  accountId: z.string().trim().regex(/^\d{12}$/u, "Enter the 12-digit AWS account ID"),
});

export type TelemetryArchiveView = Omit<TelemetryArchive, "externalId" | "organizationId"> & {
  deployCommand: string;
  launchUrl: string | null;
  stackName: string;
  templatePath: string;
};

function canManage(role: string): boolean {
  return role.split(",").some((value) => ["owner", "admin"].includes(value.trim()));
}

export function createArchiveRoutes(dependencies: ArchiveRouteDependencies = defaultDependencies) {
  async function access(headers: Headers): Promise<
    | { config: TelemetryArchiveConfig; ok: true; organizationId: string; role: string; userId: string }
    | { error: string; ok: false; status: 401 | 403 | 404 | 409 }
  > {
    const tenant = await dependencies.tenant(headers);
    if (tenant.ok === false) return { error: tenant.error, ok: false, status: tenant.status };
    const config = dependencies.config();
    if (!config || !dependencies.hasStore() || !(await dependencies.receivesTelemetry(tenant.organizationId))) {
      return { error: "Telemetry archives are not available", ok: false, status: 404 };
    }
    return { config, ok: true, organizationId: tenant.organizationId, role: tenant.role, userId: tenant.user.id };
  }

  async function view(archive: TelemetryArchive, config: TelemetryArchiveConfig): Promise<TelemetryArchiveView> {
    const parameters = telemetryArchiveStackParameters({
      bucket: archive.bucket,
      createBucket: archive.createBucket,
      externalId: archive.externalId,
      prefix: archive.prefix,
      principalArn: config.principalArn,
      roleName: archive.roleName,
    });
    const stackName = telemetryArchiveStackName(archive.roleName);
    const templateUrl = await dependencies.templateUrl().catch(() => null);
    return {
      accountId: archive.accountId,
      bucket: archive.bucket,
      createBucket: archive.createBucket,
      createdAt: archive.createdAt,
      exportedThrough: archive.exportedThrough,
      lastError: archive.lastError,
      lastErrorAt: archive.lastErrorAt,
      lastExportedAt: archive.lastExportedAt,
      lastGap: archive.lastGap,
      lastGapAt: archive.lastGapAt,
      prefix: archive.prefix,
      region: archive.region,
      roleName: archive.roleName,
      status: archive.status,
      updatedAt: archive.updatedAt,
      deployCommand: telemetryArchiveDeployCommand({ parameters, region: archive.region, stackName }),
      launchUrl: templateUrl
        ? telemetryArchiveQuickCreateUrl({ parameters, region: archive.region, stackName, templateUrl })
        : null,
      stackName,
      templatePath: "/api/telemetry/archive/template",
    };
  }

  return new Hono()
    .get("/template", (context) =>
      context.body(telemetryArchiveCloudFormationTemplate(), 200, {
        "content-disposition": 'attachment; filename="superlog-telemetry-archive.yaml"',
        "content-type": "application/yaml; charset=utf-8",
      }),
    )
    .get("/", async (context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json({ error: granted.error }, granted.status);
      const archive = await dependencies.get(granted.organizationId);
      return context.json({
        archive: archive ? await view(archive, granted.config) : null,
        canManage: canManage(granted.role),
      });
    })
    .put("/", async (context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json({ error: granted.error }, granted.status);
      if (!canManage(granted.role)) return context.json({ error: "Only workspace owners and admins can change the archive" }, 403);
      const body = destinationSchema.safeParse(await context.req.json().catch(() => null));
      if (!body.success) {
        return context.json({ error: body.error.issues[0]?.message ?? "Check the bucket, prefix, and region" }, 400);
      }
      try {
        const archive = await dependencies.save({ ...body.data, organizationId: granted.organizationId, userId: granted.userId });
        return context.json({ archive: await view(archive, granted.config) });
      } catch (error) {
        if (error instanceof TelemetryArchiveDestinationTakenError) return context.json({ error: error.message }, 409);
        throw error;
      }
    })
    .post("/check", async (context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json({ error: granted.error }, granted.status);
      if (!canManage(granted.role)) return context.json({ error: "Only workspace owners and admins can change the archive" }, 403);
      const raw = (await context.req.json().catch(() => ({}))) as { accountId?: unknown } | null;
      let accountId: string | undefined;
      if (raw && raw.accountId !== undefined) {
        const body = connectSchema.safeParse(raw);
        if (!body.success) return context.json({ error: body.error.issues[0]?.message ?? "Enter the AWS account ID" }, 400);
        accountId = body.data.accountId;
      }
      const archive = await dependencies.check({ accountId, organizationId: granted.organizationId, userId: granted.userId });
      if (!archive) {
        return context.json({ error: accountId ? "Set up the archive first" : "Enter the AWS account that deployed the stack" }, 404);
      }
      return context.json({ archive: await view(archive, granted.config) });
    })
    .delete("/", async (context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json({ error: granted.error }, granted.status);
      if (!canManage(granted.role)) return context.json({ error: "Only workspace owners and admins can change the archive" }, 403);
      return (await dependencies.delete(granted.organizationId))
        ? context.body(null, 204)
        : context.json({ error: "No archive is set up" }, 404);
    });
}
