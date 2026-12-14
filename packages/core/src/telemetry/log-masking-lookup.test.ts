import { describe, expect, it, vi } from "vitest";

vi.mock("../db/telemetry-log-masking.js", () => ({ getTelemetryLogMasking: vi.fn() }));

const { createLogMaskingLookup } = await import("./log-masking-lookup.js");

describe("createLogMaskingLookup", () => {
  it("caches rules, reloads after the TTL, and keeps the last rules when loading fails", async () => {
    let time = 0;
    const load = vi.fn().mockResolvedValue({ detectors: ["email"], rules: [] });
    const lookup = createLogMaskingLookup({ load, maxStaleMs: 10_000, now: () => time, ttlMs: 1_000 });

    const first = await lookup.masker("org-1");
    expect(first?.text("a@example.com")).toBe("[EMAIL]");
    await lookup.masker("org-1");
    expect(load).toHaveBeenCalledTimes(1);

    time = 2_000;
    load.mockResolvedValueOnce({ detectors: ["ip_address"], rules: [] });
    expect((await lookup.masker("org-1"))?.text("a@example.com 10.0.0.1")).toBe("a@example.com [IP]");
    expect(load).toHaveBeenCalledTimes(2);

    time = 4_000;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    load.mockRejectedValueOnce(new Error("db down"));
    expect((await lookup.masker("org-1"))?.text("10.0.0.1")).toBe("[IP]");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("telemetry_log_masking_rules_unreadable"));
    // The failed read is not retried on every request.
    await lookup.masker("org-1");
    expect(load).toHaveBeenCalledTimes(3);

    // Rules read too long ago are not trusted while the database is failing.
    time = 2_000 + 10_000;
    load.mockRejectedValueOnce(new Error("db down"));
    await expect(lookup.masker("org-1")).rejects.toThrow("db down");
    warn.mockRestore();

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

  it("does not cache rules read before a save", async () => {
    let finish: (config: { detectors: string[]; rules: never[] }) => void = () => undefined;
    const load = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue({ detectors: ["email"], rules: [] });
    const lookup = createLogMaskingLookup({ load });

    const stale = lookup.masker("org-4");
    lookup.forget("org-4");
    const fresh = lookup.masker("org-4");
    finish({ detectors: [], rules: [] });

    expect(await stale).toBeNull();
    expect((await fresh)?.text("a@example.com")).toBe("[EMAIL]");
    expect((await lookup.masker("org-4"))?.text("a@example.com")).toBe("[EMAIL]");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
