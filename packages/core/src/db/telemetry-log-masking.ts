import { eq } from "drizzle-orm";
import {
  emptyLogMaskingConfig,
  type LogMaskingConfig,
  logMaskingConfigSchema,
  type LogMaskingDetectorId,
  logMaskingDetectorIds,
  maxLogMaskingRules,
} from "../telemetry/log-masking.js";
import { getDatabase } from "./client.js";
import { telemetryLogMasking } from "./schema.js";

export type TelemetryLogMaskingSettings = LogMaskingConfig & { updatedAt: string | null };

// A workspace's log masking rules. Detectors and rules saved by an older
// version that no longer validate are dropped one by one, and logged, rather
// than failing ingest; the rest still apply.
export async function getTelemetryLogMasking(organizationId: string): Promise<TelemetryLogMaskingSettings> {
  const [row] = await getDatabase()
    .select()
    .from(telemetryLogMasking)
    .where(eq(telemetryLogMasking.organizationId, organizationId))
    .limit(1);
  if (!row) return { ...emptyLogMaskingConfig, updatedAt: null };
  const parsed = logMaskingConfigSchema.safeParse({ detectors: row.detectors, rules: row.rules });
  const config = parsed.success ? parsed.data : salvage(organizationId, row.detectors, row.rules);
  return { ...config, updatedAt: row.updatedAt.toISOString() };
}

export function salvage(organizationId: string, detectors: unknown, rules: unknown): LogMaskingConfig {
  const storedDetectors = Array.isArray(detectors) ? detectors : [];
  const storedRules = Array.isArray(rules) ? rules : [];
  const keptDetectors = [...new Set(storedDetectors.filter((id): id is LogMaskingDetectorId =>
    (logMaskingDetectorIds as readonly unknown[]).includes(id)))];
  const ids = new Set<string>();
  const keptRules = storedRules
    .filter((rule) => {
      const parsed = logMaskingConfigSchema.safeParse({ detectors: [], rules: [rule] });
      if (!parsed.success || ids.has(parsed.data.rules[0]!.id)) return false;
      ids.add(parsed.data.rules[0]!.id);
      return true;
    })
    .slice(0, maxLogMaskingRules);
  console.warn(JSON.stringify({
    droppedDetectors: storedDetectors.length - keptDetectors.length,
    droppedRules: storedRules.length - keptRules.length,
    event: "telemetry_log_masking_rules_dropped",
    organizationId,
  }));
  return logMaskingConfigSchema.parse({ detectors: keptDetectors, rules: keptRules });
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
