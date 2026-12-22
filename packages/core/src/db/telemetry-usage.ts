import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDatabase } from "./client.js";
import { telemetryUsage } from "./schema.js";

export type TelemetryUsageSignal = "logs" | "metrics" | "traces";

export type TelemetryUsageIncrement = {
  bytes: number;
  hour: Date;
  organizationId: string;
  signal: TelemetryUsageSignal;
};

export type TelemetryUsageReport = {
  // When this claim started; a release only clears its own claim.
  claimedAt: Date;
  hour: Date;
  id: string;
  organizationId: string;
  reportedBytes: number;
  reportingBytes: number;
  signal: TelemetryUsageSignal;
};

// Adds bytes to each workspace's hourly row, creating the row when it is the
// hour's first.
export async function addTelemetryUsage(increments: TelemetryUsageIncrement[]): Promise<void> {
  const rows = increments.filter((increment) => increment.bytes > 0);
  if (rows.length === 0) return;
  await getDatabase()
    .insert(telemetryUsage)
    .values(rows.map((row) => ({
      bytes: Math.round(row.bytes),
      hour: row.hour,
      organizationId: row.organizationId,
      signal: row.signal,
    })))
    .onConflictDoUpdate({
      set: {
        bytes: sql`${telemetryUsage.bytes} + excluded.bytes`,
        updatedAt: sql`now()`,
      },
      target: [telemetryUsage.organizationId, telemetryUsage.signal, telemetryUsage.hour],
    });
}

// Claims rows with bytes not yet reported, once their hour has ended and the
// meters have had time to write it, and while the hour is not older than
// `notBefore`. A claim fixes the total being reported in `reporting_bytes`; a
// claim older than `staleMs` was cut off and is claimed again with the same
// total, so its report keeps its idempotency key.
export async function claimUnreportedTelemetryUsage(input: {
  limit: number;
  notBefore: Date;
  settledBefore: Date;
  staleMs: number;
}): Promise<TelemetryUsageReport[]> {
  const db = getDatabase();
  return db.transaction(async (tx) => {
    const due = tx
      .select({ id: telemetryUsage.id })
      .from(telemetryUsage)
      .where(and(
        sql`${telemetryUsage.bytes} > ${telemetryUsage.reportedBytes}`,
        lt(telemetryUsage.hour, input.settledBefore),
        gte(telemetryUsage.hour, input.notBefore),
        or(
          isNull(telemetryUsage.reportingBytes),
          isNull(telemetryUsage.reportingStartedAt),
          lt(telemetryUsage.reportingStartedAt, sql`now() - make_interval(secs => ${input.staleMs / 1000})`),
        ),
      ))
      .orderBy(asc(telemetryUsage.updatedAt))
      .limit(input.limit)
      .for("update", { skipLocked: true });
    const rows = await tx
      .update(telemetryUsage)
      .set({
        reportingBytes: sql`coalesce(${telemetryUsage.reportingBytes}, ${telemetryUsage.bytes})`,
        // Milliseconds, so the claim time round-trips through a JavaScript Date
        // and a release can match it exactly.
        reportingStartedAt: sql`date_trunc('milliseconds', now())`,
      })
      .where(inArray(telemetryUsage.id, due))
      .returning({
        claimedAt: telemetryUsage.reportingStartedAt,
        hour: telemetryUsage.hour,
        id: telemetryUsage.id,
        organizationId: telemetryUsage.organizationId,
        reportedBytes: telemetryUsage.reportedBytes,
        reportingBytes: telemetryUsage.reportingBytes,
        signal: telemetryUsage.signal,
      });
    return rows.map((row) => ({
      ...row,
      claimedAt: row.claimedAt ?? new Date(),
      reportingBytes: row.reportingBytes ?? row.reportedBytes,
    }));
  });
}

// Records a finished report: the claimed total is now reported.
export async function completeTelemetryUsageReport(id: string, reportingBytes: number): Promise<void> {
  await getDatabase()
    .update(telemetryUsage)
    .set({ reportedBytes: reportingBytes, reportingBytes: null, reportingStartedAt: null })
    .where(and(eq(telemetryUsage.id, id), eq(telemetryUsage.reportingBytes, reportingBytes)));
}

// Releases a failed report for the next pass. The claimed total stays, so the
// retry reports the same amount with the same idempotency key. Scoped to the
// claim's start, so a pass whose claim went stale can't release the claim
// another pass took over.
export async function releaseTelemetryUsageReport(id: string, claimedAt: Date): Promise<void> {
  await getDatabase()
    .update(telemetryUsage)
    .set({ reportingStartedAt: null })
    .where(and(eq(telemetryUsage.id, id), eq(telemetryUsage.reportingStartedAt, claimedAt)));
}
