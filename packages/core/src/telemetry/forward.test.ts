import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ allowed: vi.fn(), record: vi.fn() }));
vi.mock("../billing/telemetry-billing.js", () => ({ telemetryIngestAllowed: mocks.allowed }));
vi.mock("./usage-meter.js", () => ({ recordTelemetryUsage: mocks.record }));

const { forwardToCollector } = await import("./forward.js");

const input = {
  // Multi-byte characters, so a character count would not match the bytes.
  body: JSON.stringify({ resourceLogs: [], note: "héllo wörld ✓" }),
  collectorUrl: "http://collector.telemetry.internal:4318",
  contentType: "application/json" as const,
  organizationId: "org-1",
  signal: "logs" as const,
};

describe("forwardToCollector", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("counts the bytes the collector accepts", async () => {
    mocks.allowed.mockResolvedValue(true);
    mocks.record.mockResolvedValue(undefined);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    expect((await forwardToCollector(input, fetchImpl)).status).toBe(200);
    expect(Buffer.byteLength(input.body)).not.toBe(input.body.length);
    expect(mocks.record).toHaveBeenCalledWith("org-1", "logs", Buffer.byteLength(input.body));

    fetchImpl.mockResolvedValueOnce(new Response("no", { status: 400 }));
    mocks.record.mockClear();
    await forwardToCollector(input, fetchImpl);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("doesn't count a compressed body, whose size isn't the uncompressed size billed", async () => {
    mocks.allowed.mockResolvedValue(true);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    expect((await forwardToCollector({ ...input, contentEncoding: "gzip" }, fetchImpl)).status).toBe(200);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("forwards when the billing check fails", async () => {
    mocks.allowed.mockRejectedValue(new Error("database down"));
    mocks.record.mockResolvedValue(undefined);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    expect((await forwardToCollector(input, fetchImpl)).status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("logs a failure to count the bytes", async () => {
    mocks.allowed.mockResolvedValue(true);
    mocks.record.mockRejectedValue(new Error("meter down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    expect((await forwardToCollector(input, fetchImpl)).status).toBe(200);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("telemetry_usage_record_failed"));
  });

  it("answers 402 without forwarding before the workspace's trial starts", async () => {
    mocks.allowed.mockResolvedValue(false);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    expect((await forwardToCollector(input, fetchImpl)).status).toBe(402);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
