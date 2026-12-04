import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../billing/telemetry-billing.js", () => ({
  telemetryIsMetered: vi.fn(async (organizationId: string) => organizationId === "metered"),
}));
vi.mock("../db/telemetry-usage.js", () => ({ addTelemetryUsage: vi.fn() }));

const { TelemetryUsageMeter, recordTelemetryUsage } = await import("./usage-meter.js");

describe("telemetry usage meter", () => {
  let now = new Date("2026-12-04T09:15:00.000Z");
  const meters: InstanceType<typeof TelemetryUsageMeter>[] = [];

  function meter(write = vi.fn<(increments: unknown[]) => Promise<void>>(async () => undefined)) {
    const created = new TelemetryUsageMeter({ now: () => now, write }, 60_000);
    meters.push(created);
    return { meter: created, write };
  }

  afterEach(() => {
    for (const created of meters.splice(0)) created.stop();
    now = new Date("2026-12-04T09:15:00.000Z");
  });

  it("adds bytes up by workspace, signal, and hour", async () => {
    const { meter: usage, write } = meter();
    usage.add("org-1", "logs", 100);
    usage.add("org-1", "logs", 50);
    usage.add("org-1", "traces", 10);
    now = new Date("2026-12-04T10:01:00.000Z");
    usage.add("org-1", "logs", 7);
    usage.add("org-1", "logs", 0);

    await usage.flush();

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toEqual([
      { bytes: 150, hour: new Date("2026-12-04T09:00:00.000Z"), organizationId: "org-1", signal: "logs" },
      { bytes: 10, hour: new Date("2026-12-04T09:00:00.000Z"), organizationId: "org-1", signal: "traces" },
      { bytes: 7, hour: new Date("2026-12-04T10:00:00.000Z"), organizationId: "org-1", signal: "logs" },
    ]);
    expect(usage.pending()).toEqual([]);
    await usage.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("keeps the counts of a failed write for the next flush", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const write = vi.fn().mockRejectedValueOnce(new Error("database down")).mockResolvedValue(undefined);
    const { meter: usage } = meter(write);
    usage.add("org-1", "metrics", 40);

    await usage.flush();
    usage.add("org-1", "metrics", 2);
    expect(usage.pending()).toEqual([
      { bytes: 42, hour: new Date("2026-12-04T09:00:00.000Z"), organizationId: "org-1", signal: "metrics" },
    ]);
    await usage.flush();

    expect(write).toHaveBeenLastCalledWith([
      { bytes: 42, hour: new Date("2026-12-04T09:00:00.000Z"), organizationId: "org-1", signal: "metrics" },
    ]);
  });

  it("records only workspaces billed per GB", async () => {
    const { meter: usage } = meter();

    await recordTelemetryUsage("metered", "logs", 10, usage);
    await recordTelemetryUsage("signal-only", "logs", 10, usage);

    expect(usage.pending().map((count) => count.organizationId)).toEqual(["metered"]);
  });
});
