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

function put(app: ReturnType<typeof routes>["app"], body: unknown) {
  return app.request("/", { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "PUT" });
}

describe("log masking settings", () => {
  it("lists the detectors and the workspace's rules", async () => {
    const response = await routes("member").app.request("/");
    expect(response.status).toBe(200);
    const body = await response.json() as { canEdit: boolean; detectors: Array<{ id: string }> };
    expect(body.canEdit).toBe(false);
    expect(body.detectors.map((detector) => detector.id)).toContain("email");
  });

  it("saves valid rules for admins and drops this process's cached rules", async () => {
    const { app, dependencies } = routes("member,admin");
    const config = {
      detectors: ["email"],
      rules: [{ id: ruleId, kind: "pattern", name: "Customers", pattern: "cus_[a-z0-9]+", replacement: "[CUSTOMER]" }],
    };
    expect((await put(app, config)).status).toBe(200);
    expect(dependencies.save).toHaveBeenCalledWith({ config, organizationId, updatedBy: "user-1" });
    expect(dependencies.forget).toHaveBeenCalledWith(organizationId);
  });

  it("refuses members, bad patterns, and unknown detectors", async () => {
    expect((await put(routes("member").app, { detectors: [], rules: [] })).status).toBe(403);
    const { app, dependencies } = routes();
    const bad = await put(app, { detectors: [], rules: [{ id: ruleId, kind: "pattern", name: "Bad", pattern: "(?<=x)y" }] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/^Bad: Invalid pattern/u);
    expect((await put(app, { detectors: ["phone"], rules: [] })).status).toBe(400);
    expect(dependencies.save).not.toHaveBeenCalled();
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
