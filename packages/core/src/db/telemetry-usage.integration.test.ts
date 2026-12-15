import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDatabase, getDatabase } from "./client.js";
import { organization } from "./auth-schema.js";
import { telemetryUsage } from "./schema.js";
import {
  addTelemetryUsage,
  claimUnreportedTelemetryUsage,
  completeTelemetryUsageReport,
  releaseTelemetryUsageReport,
} from "./telemetry-usage.js";

// Run against a disposable, migrated PostgreSQL database only.
const testUrl = process.env.TEST_TELEMETRY_USAGE_DATABASE_URL;
describe.skipIf(!testUrl)("telemetry usage (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const hour = new Date("2026-12-04T09:00:00.000Z");
  const settledBefore = new Date("2026-12-04T11:00:00.000Z");
  const notBefore = new Date("2026-12-03T12:00:00.000Z");

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "4");
    await getDatabase().insert(organization).values({ createdAt: new Date(), id: organizationId, name: "Usage test", slug: organizationId });
  });
  afterAll(async () => {
    await getDatabase().delete(organization).where(eq(organization.id, organizationId));
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  it("adds bytes to one row per workspace, signal, and hour", async () => {
    await addTelemetryUsage([{ bytes: 100, hour, organizationId, signal: "logs" }]);
    await addTelemetryUsage([
      { bytes: 50, hour, organizationId, signal: "logs" },
      { bytes: 9, hour, organizationId, signal: "traces" },
    ]);

    const rows = await getDatabase().select().from(telemetryUsage).where(eq(telemetryUsage.organizationId, organizationId));
    expect(rows.map((row) => [row.signal, row.bytes]).sort()).toEqual([["logs", 150], ["traces", 9]]);
  });

  it("claims a settled row once, reports its total, and picks up bytes that arrive later", async () => {
    const first = await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 600_000 });
    const logs = first.find((row) => row.organizationId === organizationId && row.signal === "logs")!;
    expect(logs).toMatchObject({ reportedBytes: 0, reportingBytes: 150 });

    // Claimed rows are not claimed again while their report runs.
    expect((await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 600_000 }))
      .filter((row) => row.organizationId === organizationId)).toEqual([]);

    await addTelemetryUsage([{ bytes: 25, hour, organizationId, signal: "logs" }]);
    await completeTelemetryUsageReport(logs.id, 150);
    const traces = first.find((row) => row.organizationId === organizationId && row.signal === "traces")!;
    await completeTelemetryUsageReport(traces.id, traces.reportingBytes);

    const next = (await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 600_000 }))
      .filter((row) => row.organizationId === organizationId);
    expect(next).toEqual([expect.objectContaining({ id: logs.id, reportedBytes: 150, reportingBytes: 175 })]);
  });

  it("keeps a failed report's total, so the retry reports the same amount", async () => {
    const [claimed] = (await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 0 }))
      .filter((row) => row.organizationId === organizationId);
    expect(claimed).toMatchObject({ reportingBytes: 175 });

    await addTelemetryUsage([{ bytes: 5, hour, organizationId, signal: "logs" }]);
    await releaseTelemetryUsageReport(claimed!.id, claimed!.claimedAt);
    const [retry] = (await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 600_000 }))
      .filter((row) => row.organizationId === organizationId);
    expect(retry).toMatchObject({ id: claimed!.id, reportedBytes: 150, reportingBytes: 175 });
  });

  it("doesn't let a stale claim release the claim that replaced it", async () => {
    const [stale] = (await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 0 }))
      .filter((row) => row.organizationId === organizationId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [current] = (await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 0 }))
      .filter((row) => row.organizationId === organizationId);
    expect(current!.claimedAt.getTime()).toBeGreaterThan(stale!.claimedAt.getTime());

    await releaseTelemetryUsageReport(stale!.id, stale!.claimedAt);
    expect((await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 600_000 }))
      .filter((row) => row.organizationId === organizationId)).toEqual([]);

    await releaseTelemetryUsageReport(current!.id, current!.claimedAt);
    expect((await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 600_000 }))
      .filter((row) => row.organizationId === organizationId)).toHaveLength(1);
  });

  it("stops claiming rows past the retry window", async () => {
    const old = new Date("2026-12-02T09:00:00.000Z");
    await addTelemetryUsage([{ bytes: 3, hour: old, organizationId, signal: "metrics" }]);

    const claimed = await claimUnreportedTelemetryUsage({ limit: 10, notBefore, settledBefore, staleMs: 600_000 });
    expect(claimed.filter((row) => row.organizationId === organizationId && row.hour.getTime() === old.getTime())).toEqual([]);
  });

  it("leaves the current hour for later", async () => {
    const current = new Date("2026-12-04T10:00:00.000Z");
    await addTelemetryUsage([{ bytes: 1, hour: current, organizationId, signal: "metrics" }]);

    const claimed = await claimUnreportedTelemetryUsage({
      limit: 10,
      notBefore,
      settledBefore: new Date("2026-12-04T10:00:00.000Z"),
      staleMs: 600_000,
    });
    expect(claimed.filter((row) => row.organizationId === organizationId && row.signal === "metrics")).toEqual([]);
  });
});
