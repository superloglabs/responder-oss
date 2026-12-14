import { describe, expect, it, vi } from "vitest";

vi.mock("../db/telemetry-log-masking.js", () => ({ getTelemetryLogMasking: vi.fn() }));

const { createLogMaskingLookup } = await import("./log-masking-lookup.js");

describe("createLogMaskingLookup", () => {
  it("caches rules, reloads after the TTL, and keeps the last rules when loading fails", async () => {
    let time = 0;
    const load = vi.fn().mockResolvedValue({ detectors: ["email"], rules: [] });
    const lookup = createLogMaskingLookup({ load, now: () => time, ttlMs: 1_000 });

    const first = await lookup.masker("org-1");
    expect(first?.text("a@example.com")).toBe("[EMAIL]");
    await lookup.masker("org-1");
    expect(load).toHaveBeenCalledTimes(1);

    time = 2_000;
    load.mockRejectedValueOnce(new Error("db down"));
    expect((await lookup.masker("org-1"))?.text("a@example.com")).toBe("[EMAIL]");

    load.mockResolvedValueOnce({ detectors: [], rules: [] });
    lookup.forget("org-1");
    expect(await lookup.masker("org-1")).toBeNull();
  });

  it("fails when the rules were never read", async () => {
    const lookup = createLogMaskingLookup({ load: vi.fn().mockRejectedValue(new Error("db down")) });
    await expect(lookup.masker("org-2")).rejects.toThrow("db down");
  });

  it("shares one load between concurrent requests", async () => {
    const load = vi.fn().mockResolvedValue({ detectors: [], rules: [] });
    const lookup = createLogMaskingLookup({ load });
    await Promise.all([lookup.masker("org-3"), lookup.masker("org-3")]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
