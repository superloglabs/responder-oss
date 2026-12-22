import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationCapability } from "../../../packages/core/src/db/schema.js";
import { createProductRoutes, type ProductRouteDependencies } from "./product-routes.js";

vi.mock("./auth.js", () => ({ getAuth: vi.fn() }));
vi.mock("./tenant.js", () => ({ getActiveTenant: vi.fn() }));

const organizationId = "51515151-5151-4515-8515-515151515151";
const userId = "61616161-6161-4616-8616-616161616161";
const telemetry: OrganizationCapability[] = ["telemetry_payg", "telemetry", "dashboards", "alerts"];

function setup(starting: OrganizationCapability[], overrides: Partial<ProductRouteDependencies> = {}, role = "owner") {
  const enabled = new Set(starting);
  const changes: string[] = [];
  const dependencies: ProductRouteDependencies = {
    billingEnabled: () => true,
    capabilities: vi.fn(async () => [...enabled]),
    changeCapabilities: vi.fn<ProductRouteDependencies["changeCapabilities"]>(async (input) => {
      if (input.expected.length !== enabled.size || input.expected.some((capability) => !enabled.has(capability))) return false;
      for (const change of input.changes) {
        changes.push(`${change.enabled ? "+" : "-"}${change.capability}`);
        if (change.enabled) enabled.add(change.capability);
        else enabled.delete(change.capability);
      }
      return true;
    }),
    forgetBilling: vi.fn(),
    offered: () => ({ signal: ["signal"], telemetry }),
    setCapability: vi.fn(async (input) => {
      changes.push(`${input.enabled ? "+" : "-"}${input.capability}`);
      if (input.enabled) enabled.add(input.capability);
      else enabled.delete(input.capability);
    }),
    signalPlan: vi.fn(async () => false),
    telemetryPlan: vi.fn(async () => false),
    tenant: vi.fn(async () => ({
      ok: true as const,
      organizationId,
      role,
      user: { email: "ash@example.com", id: userId, name: "Ash" },
    })),
    ...overrides,
  };
  const app = new Hono().route("/api/workspace", createProductRoutes(dependencies));
  const post = (path: string, body: unknown = {}) =>
    app.request(`https://superlog.test/api/workspace${path}`, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  return { changes, dependencies, enabled, post };
}

describe("product routes", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });

  it("gives a new workspace only the product it chooses", async () => {
    const signal = setup(["onboarding"]);
    expect(await (await signal.post("/products", { product: "signal" })).json()).toEqual({
      capabilities: ["onboarding", "signal"], on: true,
    });

    const other = setup(["onboarding"]);
    expect((await other.post("/products", { product: "telemetry" })).status).toBe(200);
    expect(other.changes).toEqual(["+telemetry_payg", "+telemetry", "+dashboards", "+alerts"]);
    expect(other.dependencies.forgetBilling).toHaveBeenCalledWith(organizationId);
  });

  it("replaces the choice while the workspace is still being set up", async () => {
    const { changes, enabled, post } = setup(["onboarding", ...telemetry]);

    expect((await post("/products", { product: "signal" })).status).toBe(200);

    expect(changes).toEqual(["-telemetry_payg", "-telemetry", "-dashboards", "-alerts", "+signal"]);
    expect([...enabled]).toEqual(["onboarding", "signal"]);
  });

  it("keeps a product the workspace already pays for", async () => {
    const paidTelemetry = setup(["onboarding", ...telemetry], { telemetryPlan: vi.fn(async () => true) });
    await paidTelemetry.post("/products", { product: "signal" });
    expect(paidTelemetry.changes).toEqual(["+signal"]);

    const paidSignal = setup(["onboarding", "signal"], { signalPlan: vi.fn(async () => true) });
    await paidSignal.post("/products", { product: "telemetry" });
    expect(paidSignal.changes).toEqual(["+telemetry_payg", "+telemetry", "+dashboards", "+alerts"]);
  });

  it("leaves one product when two admins choose at the same moment", async () => {
    let enabled = new Set<OrganizationCapability>();
    // Both choices read the workspace before either is saved.
    let reads = 0;
    let bothRead!: () => void;
    const waiting = new Promise<void>((resolve) => { bothRead = resolve; });
    const workspace = setup(["onboarding"], { capabilities: async () => {
      const read = [...enabled];
      reads += 1;
      if (reads === 2) bothRead();
      if (reads <= 2) await waiting;
      return read;
    } });
    enabled = workspace.enabled;

    const responses = await Promise.all([
      workspace.post("/products", { product: "signal" }),
      workspace.post("/products", { product: "telemetry" }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(enabled.has("signal")).not.toBe(enabled.has("telemetry"));
  });

  it("changes nothing when it can't tell whether the other product is paid for", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { changes, post } = setup(["onboarding", "signal"], {
      signalPlan: vi.fn(async () => { throw new Error("Signal is down"); }),
    });

    expect((await post("/products", { product: "telemetry" })).status).toBe(502);
    expect(changes).toEqual([]);
  });

  it("adds Telemetry to a Signal workspace only once its trial has started", async () => {
    const waiting = setup(["signal"]);
    expect(await (await waiting.post("/products", { product: "telemetry" })).json()).toEqual({ capabilities: ["signal"], on: false });
    expect(waiting.changes).toEqual([]);

    const started = setup(["signal"], { telemetryPlan: vi.fn(async () => true) });
    expect(await (await started.post("/products", { product: "telemetry" })).json()).toEqual({
      capabilities: ["signal", ...telemetry], on: true,
    });

    const unbilled = setup(["signal"], { billingEnabled: () => false });
    expect(await (await unbilled.post("/products", { product: "telemetry" })).json()).toEqual({
      capabilities: ["signal", ...telemetry], on: true,
    });
  });

  it("adds Signal to a Telemetry workspace and keeps Telemetry", async () => {
    const { changes, post } = setup(telemetry);
    expect(await (await post("/products", { product: "signal" })).json()).toEqual({ capabilities: [...telemetry, "signal"], on: true });
    expect(changes).toEqual(["+signal"]);
  });

  it("does nothing for a product that is already on", async () => {
    // Telemetry from before billing per GB stays unbilled.
    const { changes, post } = setup(["telemetry"]);
    expect(await (await post("/products", { product: "telemetry" })).json()).toEqual({ capabilities: ["telemetry"], on: true });
    expect(changes).toEqual([]);
  });

  it("refuses members, unknown products, and deployments that offer no choice", async () => {
    expect((await setup(["onboarding"], {}, "member").post("/products", { product: "signal" })).status).toBe(403);
    expect((await setup(["onboarding"]).post("/products", { product: "automations" })).status).toBe(400);
    expect((await setup([], { offered: () => null }).post("/products", { product: "signal" })).status).toBe(404);
  });

  it("finishes onboarding once a product is chosen", async () => {
    const early = setup(["onboarding"]);
    expect((await early.post("/onboarding/finish")).status).toBe(409);

    const ready = setup(["onboarding", "signal"]);
    expect(await (await ready.post("/onboarding/finish")).json()).toEqual({ capabilities: ["signal"] });
    expect(ready.changes).toEqual(["-onboarding"]);

    const done = setup(["signal"]);
    expect((await done.post("/onboarding/finish")).status).toBe(200);
    expect(done.changes).toEqual([]);
  });
});
