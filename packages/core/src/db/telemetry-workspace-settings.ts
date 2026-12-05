import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import { getDatabase } from "./client.js";
import { telemetryUsage, telemetryWorkspaceSettings } from "./schema.js";
import type { TelemetryUsageSignal } from "./telemetry-usage.js";

export type TelemetryWorkspaceSettings = {
  setupDismissedAt: string | null;
  spendLimitCents: number | null;
  spendNoticeMonth: string | null;
  spendNoticeThresholds: number[];
};

const empty: TelemetryWorkspaceSettings = {
  setupDismissedAt: null,
  spendLimitCents: null,
  spendNoticeMonth: null,
  spendNoticeThresholds: [],
};

export async function getTelemetryWorkspaceSettings(organizationId: string): Promise<TelemetryWorkspaceSettings> {
  const [row] = await getDatabase()
    .select()
    .from(telemetryWorkspaceSettings)
    .where(eq(telemetryWorkspaceSettings.organizationId, organizationId))
    .limit(1);
  if (!row) return empty;
  return {
    setupDismissedAt: row.setupDismissedAt?.toISOString() ?? null,
    spendLimitCents: row.spendLimitCents,
    spendNoticeMonth: row.spendNoticeMonth,
    spendNoticeThresholds: row.spendNoticeThresholds,
  };
}

// Sets or clears the monthly limit. A changed limit starts its notices over
// for the month, so a raised limit warns again when spend reaches it; saving
// the same limit keeps them.
export async function setTelemetrySpendLimit(input: {
  organizationId: string;
  spendLimitCents: number | null;
  updatedBy: string;
}): Promise<void> {
  const table = telemetryWorkspaceSettings;
  const unchanged = sql`${table.spendLimitCents} IS NOT DISTINCT FROM ${input.spendLimitCents}::integer`;
  const updatedAt = new Date();
  await getDatabase()
    .insert(table)
    .values({ organizationId: input.organizationId, spendLimitCents: input.spendLimitCents, updatedAt, updatedBy: input.updatedBy })
    .onConflictDoUpdate({
      set: {
        spendLimitCents: input.spendLimitCents,
        spendNoticeMonth: sql`CASE WHEN ${unchanged} THEN ${table.spendNoticeMonth} ELSE NULL END`,
        spendNoticeThresholds: sql`CASE WHEN ${unchanged} THEN ${table.spendNoticeThresholds} ELSE '{}'::integer[] END`,
        updatedAt,
        updatedBy: input.updatedBy,
      },
      target: table.organizationId,
    });
}

export async function dismissTelemetrySetup(organizationId: string, updatedBy: string): Promise<void> {
  const values = { setupDismissedAt: new Date(), updatedAt: new Date(), updatedBy };
  await getDatabase()
    .insert(telemetryWorkspaceSettings)
    .values({ organizationId, ...values })
    .onConflictDoUpdate({ set: values, target: telemetryWorkspaceSettings.organizationId });
}

// Workspaces with a spend limit, for the worker's notice pass.
export async function listTelemetrySpendLimits(): Promise<Array<{ organizationId: string } & TelemetryWorkspaceSettings>> {
  const rows = await getDatabase()
    .select()
    .from(telemetryWorkspaceSettings)
    .where(isNotNull(telemetryWorkspaceSettings.spendLimitCents));
  return rows.map((row) => ({
    organizationId: row.organizationId,
    setupDismissedAt: row.setupDismissedAt?.toISOString() ?? null,
    spendLimitCents: row.spendLimitCents,
    spendNoticeMonth: row.spendNoticeMonth,
    spendNoticeThresholds: row.spendNoticeThresholds,
  }));
}

// Records that a threshold was noticed for the month. Returns false when
// another pass recorded it first, or the limit changed since it was read, so
// one notice goes out per threshold.
export async function recordTelemetrySpendNotice(input: {
  month: string;
  organizationId: string;
  spendLimitCents: number;
  threshold: number;
}): Promise<boolean> {
  const rows = await getDatabase()
    .update(telemetryWorkspaceSettings)
    .set({
      spendNoticeMonth: input.month,
      spendNoticeThresholds: sql`CASE WHEN ${telemetryWorkspaceSettings.spendNoticeMonth} = ${input.month}
        THEN array_append(${telemetryWorkspaceSettings.spendNoticeThresholds}, ${input.threshold}::integer)
        ELSE ARRAY[${input.threshold}::integer] END`,
    })
    .where(and(
      eq(telemetryWorkspaceSettings.organizationId, input.organizationId),
      eq(telemetryWorkspaceSettings.spendLimitCents, input.spendLimitCents),
      sql`NOT (${telemetryWorkspaceSettings.spendNoticeMonth} IS NOT DISTINCT FROM ${input.month}
        AND ${input.threshold}::integer = ANY(${telemetryWorkspaceSettings.spendNoticeThresholds}))`,
    ))
    .returning({ organizationId: telemetryWorkspaceSettings.organizationId });
  return rows.length > 0;
}

export type TelemetryUsageDay = { bytes: number; day: string; signal: TelemetryUsageSignal };

// Bytes a workspace sent per UTC day and signal in [from, to).
export async function telemetryUsageByDay(organizationId: string, from: Date, to: Date): Promise<TelemetryUsageDay[]> {
  const day = sql<string>`to_char(${telemetryUsage.hour} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const rows = await getDatabase()
    .select({
      bytes: sql<string>`sum(${telemetryUsage.bytes})`,
      day,
      signal: telemetryUsage.signal,
    })
    .from(telemetryUsage)
    .where(and(
      eq(telemetryUsage.organizationId, organizationId),
      gte(telemetryUsage.hour, from),
      lt(telemetryUsage.hour, to),
    ))
    .groupBy(day, telemetryUsage.signal)
    .orderBy(day);
  return rows.map((row) => ({ bytes: Number(row.bytes), day: row.day, signal: row.signal }));
}
