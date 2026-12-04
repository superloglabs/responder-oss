import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ allowed: vi.fn(), record: vi.fn() }));
vi.mock("../billing/telemetry-billing.js", () => ({ telemetryIngestAllowed: mocks.allowed }));
vi.mock("./usage-meter.js", () => ({ recordTelemetryUsage: mocks.record }));

const { forwardToCollector } = await import("./forward.js");

const input = {
  body: JSON.stringify({ resourceLogs: [] }),
  collectorUrl: "http://collector.telemetry.internal:4318",
  contentType: "application/json" as const,
  organizationId: "org-1",
  signal: "logs" as const,
};

describe("forwardToCollector", () => {
  afterEach(() => vi.clearAllMocks());

  it("counts the bytes the collector accepts", async () => {
    mocks.allowed.mockResolvedValue(true);
    mocks.record.mockResolvedValue(undefined);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    expect((await forwardToCollector(input, fetchImpl)).status).toBe(200);
    expect(mocks.record).toHaveBeenCalledWith("org-1", "logs", input.body.length);

    fetchImpl.mockResolvedValueOnce(new Response("no", { status: 400 }));
    mocks.record.mockClear();
    await forwardToCollector(input, fetchImpl);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("answers 402 without forwarding before the workspace's trial starts", async () => {
    mocks.allowed.mockResolvedValue(false);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    expect((await forwardToCollector(input, fetchImpl)).status).toBe(402);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
