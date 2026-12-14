import { eq } from "drizzle-orm";
import { type LogMaskingConfig, logMaskingConfigSchema, emptyLogMaskingConfig } from "../telemetry/log-masking.js";
import { getDatabase } from "./client.js";
import { telemetryLogMasking } from "./schema.js";

export type TelemetryLogMaskingSettings = LogMaskingConfig & { updatedAt: string | null };

// A workspace's log masking rules. Rules saved by an older version that no
// longer validate are dropped rather than failing ingest.
export async function getTelemetryLogMasking(organizationId: string): Promise<TelemetryLogMaskingSettings> {
  const [row] = await getDatabase()
    .select()
    .from(telemetryLogMasking)
    .where(eq(telemetryLogMasking.organizationId, organizationId))
    .limit(1);
  if (!row) return { ...emptyLogMaskingConfig, updatedAt: null };
  const parsed = logMaskingConfigSchema.safeParse({ detectors: row.detectors, rules: row.rules });
  const config = parsed.success ? parsed.data : salvage(row.detectors, row.rules);
  return { ...config, updatedAt: row.updatedAt.toISOString() };
}

function salvage(detectors: unknown, rules: unknown): LogMaskingConfig {
  const keptDetectors = logMaskingConfigSchema.safeParse({ detectors, rules: [] });
  const keptRules = (Array.isArray(rules) ? rules : []).filter((rule) =>
    logMaskingConfigSchema.safeParse({ detectors: [], rules: [rule] }).success);
  return logMaskingConfigSchema.parse({
    detectors: keptDetectors.success ? keptDetectors.data.detectors : [],
    rules: keptRules,
  });
}

export async function saveTelemetryLogMasking(input: {
  config: LogMaskingConfig;
  organizationId: string;
  updatedBy: string;
}): Promise<TelemetryLogMaskingSettings> {
  const updatedAt = new Date();
  const values = { detectors: input.config.detectors, rules: input.config.rules, updatedAt, updatedBy: input.updatedBy };
  await getDatabase()
    .insert(telemetryLogMasking)
    .values({ organizationId: input.organizationId, ...values })
    .onConflictDoUpdate({ set: values, target: telemetryLogMasking.organizationId });
  return { ...input.config, updatedAt: updatedAt.toISOString() };
}
