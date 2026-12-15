import { describe, expect, it, vi } from "vitest";
import { createLogMaskingRoutes, type LogMaskingRouteDependencies } from "./log-masking-routes.js";

const organizationId = "b925b1df-5b78-43c8-a816-6f00afb174af";
const ruleId = "7d0c3c43-8c39-4d8a-9a4c-0d6d1f0b8e11";

function routes(role = "owner", overrides: Partial<LogMaskingRouteDependencies> = {}) {
  const dependencies: LogMaskingRouteDependencies = {
    collectorUrl: () => "http://collector:4318",
    forget: vi.fn(),
    hasTelemetry: vi.fn(async () => true),
    load: vi.fn(async () => ({ detectors: [], rules: [], updatedAt: null })),
    save: vi.fn(async (input) => ({ ...input.config, updatedAt: "2026-12-14T00:00:00.000Z" })),
    tenant: vi.fn(async () => ({ ok: true as const, organizationId, role, user: { id: "user-1" } })),
    ...overrides,
  };
  return { app: createLogMaskingRoutes(dependencies), dependencies };
}

function patch(app: ReturnType<typeof routes>["app"], body: unknown) {
  return app.request("/", { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "PATCH" });
}

const savedRule = { id: ruleId, kind: "pattern" as const, name: "Customers", pattern: "cus_[a-z0-9]+", replacement: "[CUSTOMER]" };
const stored = { detectors: ["ip_address" as const], rules: [savedRule], updatedAt: "2026-12-13T00:00:00.000Z" };

describe("log masking settings", () => {
  it("lists the detectors and the workspace's rules, uncached", async () => {
    const response = await routes("member", { load: vi.fn(async () => stored) }).app.request("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json() as { canEdit: boolean; detectors: Array<{ id: string }>; maxRules: number; settings: unknown };
    expect(body.canEdit).toBe(false);
    expect(body.detectors.map((detector) => detector.id)).toContain("email");
    expect(body.settings).toEqual(stored);
    expect(body.maxRules).toBe(50);
  });

  it("applies one change to the stored rules for admins and drops this process's cached rules", async () => {
    const { app, dependencies } = routes("member,admin", { load: vi.fn(async () => stored) });

    const response = await patch(app, { change: "detector", enabled: true, id: "email" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      settings: { detectors: ["ip_address", "email"], rules: [savedRule], updatedAt: "2026-12-14T00:00:00.000Z" },
    });
    expect(dependencies.save).toHaveBeenLastCalledWith({
      config: { detectors: ["ip_address", "email"], rules: [savedRule] },
      organizationId,
      updatedBy: "user-1",
    });
    expect(dependencies.forget).toHaveBeenCalledWith(organizationId);

    // Turning on a detector that is already on changes nothing.
    vi.mocked(dependencies.load).mockResolvedValueOnce({ ...stored, detectors: ["ip_address", "email"] });
    await patch(app, { change: "detector", enabled: true, id: "ip_address" });
    expect(vi.mocked(dependencies.save).mock.lastCall![0].config).toEqual({ detectors: ["ip_address", "email"], rules: [savedRule] });

    await patch(app, { change: "detector", enabled: false, id: "ip_address" });
    expect(vi.mocked(dependencies.save).mock.lastCall![0].config).toEqual({ detectors: [], rules: [savedRule] });

    const added = { id: "0f5d7c51-9a43-4a8e-b0a3-6f2a1c9d8e70", key: "user.ssn", kind: "attribute", name: "SSN", replacement: "[SSN]" };
    await patch(app, { change: "add_rule", rule: added });
    expect(vi.mocked(dependencies.save).mock.lastCall![0].config.rules).toEqual([savedRule, added]);

    await patch(app, { change: "remove_rule", id: ruleId });
    expect(vi.mocked(dependencies.save).mock.lastCall![0].config.rules).toEqual([]);
  });

  it("refuses members, bad patterns, unknown detectors, and unknown changes", async () => {
    expect((await patch(routes("member").app, { change: "detector", enabled: true, id: "email" })).status).toBe(403);
    const { app, dependencies } = routes();
    const bad = await patch(app, { change: "add_rule", rule: { id: ruleId, kind: "pattern", name: "Bad", pattern: "(?<=x)y" } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/^Bad: Invalid pattern/u);
    expect((await patch(app, { change: "detector", enabled: true, id: "phone" })).status).toBe(400);
    expect((await patch(app, { detectors: [], rules: [] })).status).toBe(400);
    const existing = routes("owner", { load: vi.fn(async () => stored) });
    const duplicate = await patch(existing.app, { change: "add_rule", rule: { ...savedRule, name: "Again" } });
    expect(duplicate.status).toBe(400);
    expect(dependencies.save).not.toHaveBeenCalled();
    expect(existing.dependencies.save).not.toHaveBeenCalled();
  });

  it("masks sample text with unsaved rules", async () => {
    const response = await routes("member").app.request("/preview", {
      body: JSON.stringify({ config: { detectors: ["email"], rules: [] }, sample: "to a@example.com" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(await response.json()).toEqual({ masked: "to [EMAIL]" });
  });

  it("is not there without telemetry", async () => {
    const { app } = routes("owner", { hasTelemetry: vi.fn(async () => false) });
    expect((await app.request("/")).status).toBe(404);
  });
});
