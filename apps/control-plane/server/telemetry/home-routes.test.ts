import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHomeRoutes, isDeployedEnvironment, telemetryArrivalsFrom, telemetryStatusFrom, type HomeRouteDependencies } from "./home-routes.js";

const organizationId = "15151515-1515-4515-8515-151515151515";
const GB = 1_000_000_000;

function setup(overrides: Partial<HomeRouteDependencies> & { role?: string; capabilities?: string[] } = {}) {
  const capabilities = overrides.capabilities ?? ["telemetry", "telemetry_payg"];
  const dependencies: Partial<HomeRouteDependencies> = {
    account: vi.fn(async () => ({
      card: { brand: "visa", last4: "4242" },
      invoices: [],
      plan: { currentPeriodEnd: null, startedAt: Date.parse("2026-12-03T00:00:00Z"), status: "trialing" as const, trialEndsAt: Date.parse("2026-12-10T00:00:00Z") },
    })),
    arrivals: vi.fn(async () => [{ lastSeenAt: "2026-12-05T11:59:00Z", logs: 12, metrics: 0, name: "api", traces: 3 }]),
    billingEnabled: () => true,
    cardlessEnd: vi.fn(async () => null),
    cancelPlan: vi.fn(async () => true),
    dismissSetup: vi.fn(async () => undefined),
    hasCapability: vi.fn(async (_organizationId: string, capability: string) => capabilities.includes(capability)),
    now: () => new Date("2026-12-05T12:00:00Z"),
    portal: vi.fn(async () => "https://billing.example.com/portal"),
    resumePlan: vi.fn(async () => true),
    settings: vi.fn(async () => ({ setupDismissedAt: null, spendLimitCents: 5_000, spendNoticeMonth: null, spendNoticeThresholds: [] })),
    setSpendLimit: vi.fn(async () => undefined),
    setupFacts: vi.fn(async () => ({ alert: true, dashboard: true, production: false, send: true, slack: true })),
    status: vi.fn(async () => ({ lastSeenAt: "2026-12-05T11:59:00Z", services: 3 })),
    tenant: vi.fn(async () => ({ ok: true as const, organizationId, role: overrides.role ?? "owner", user: { email: "ash@example.com", id: "user-1", name: "Ash" } })),
    usage: vi.fn(async () => [
      { bytes: 10 * GB, day: "2026-12-01", signal: "logs" as const },
      { bytes: 2 * GB, day: "2026-12-02", signal: "traces" as const },
    ]),
    ...overrides,
  };
  const app = new Hono().route("/api/telemetry", createHomeRoutes(dependencies));
  const request = (method: string, path: string, body?: unknown) =>
    app.request(`/api/telemetry${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
  return { dependencies, request };
}

describe("home routes", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns setup facts and status", async () => {
    const { request } = setup();
    const response = await request("GET", "/home");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      setup: { dismissed: false, facts: { alert: true, dashboard: true, production: false, send: true, slack: true } },
      status: { lastSeenAt: "2026-12-05T11:59:00Z", services: 3 },
    });
  });

  it("lists the services that have arrived", async () => {
    const { request } = setup();
    expect(await (await request("GET", "/arrivals")).json()).toEqual({
      services: [{ lastSeenAt: "2026-12-05T11:59:00Z", logs: 12, metrics: 0, name: "api", traces: 3 }],
    });
    expect((await setup({ capabilities: ["signal"] }).request("GET", "/arrivals")).status).toBe(404);

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await setup({ arrivals: vi.fn(async () => { throw new Error("down"); }) }).request("GET", "/arrivals")).status).toBe(502);
  });

  it("still answers when the setup facts or status can't be read", async () => {
    const { request } = setup({
      setupFacts: vi.fn(async () => { throw new Error("down"); }),
      status: vi.fn(async () => { throw new Error("down"); }),
    });
    expect(await (await request("GET", "/home")).json()).toEqual({ setup: { dismissed: false, facts: null }, status: null });
  });

  it("is only for workspaces with telemetry", async () => {
    const { request } = setup({ capabilities: ["signal"] });
    expect((await request("GET", "/home")).status).toBe(404);
    expect((await request("GET", "/usage")).status).toBe(404);
  });

  it("dismisses the setup card for the workspace", async () => {
    const { dependencies, request } = setup({ role: "member" });
    expect((await request("POST", "/home/setup/dismiss")).status).toBe(200);
    expect(dependencies.dismissSetup).toHaveBeenCalledWith(organizationId, "user-1");
  });

  it("summarizes the month's usage with the plan and limit", async () => {
    const { request } = setup();
    const body = await (await request("GET", "/usage")).json() as Record<string, unknown> & { summary: { telemetryCost: number; month: string } };
    expect(body).toMatchObject({ billingEnabled: true, canManage: true, metered: true, pricePerGb: 0.04, spendLimitCents: 5_000, trialDays: 7 });
    expect(body.summary.month).toBe("2026-12");
    expect(body.summary.telemetryCost).toBeCloseTo(0.48, 6);
    expect(body.account).toMatchObject({ card: { brand: "visa", last4: "4242" }, plan: { status: "trialing" } });
  });

  it("reads a chosen month and refuses a bad one", async () => {
    const { dependencies, request } = setup();
    await request("GET", "/usage?month=2026-11");
    expect(dependencies.usage).toHaveBeenCalledWith(organizationId, new Date("2026-11-01T00:00:00Z"), new Date("2026-12-01T00:00:00Z"));
    expect((await request("GET", "/usage?month=nope")).status).toBe(400);
  });

  it("creates the billing customer with the member's email and name", async () => {
    const { dependencies, request } = setup();
    await request("GET", "/usage");
    expect(dependencies.account).toHaveBeenCalledWith(organizationId, { email: "ash@example.com", name: "Ash" });
  });

  it("says the account is unavailable when Autumn fails, and leaves it out without per-GB billing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = setup({ account: vi.fn(async () => { throw new Error("autumn down"); }) });
    expect(await (await failing.request("GET", "/usage")).json()).toMatchObject({ account: null, accountUnavailable: true });
    const unmetered = setup({ capabilities: ["telemetry"] });
    const body = await (await unmetered.request("GET", "/usage")).json() as { account: unknown; metered: boolean };
    expect(body).toMatchObject({ account: null, accountUnavailable: false, metered: false });
    expect(unmetered.dependencies.account).not.toHaveBeenCalled();
  });

  it("reports the free week's end for a workspace without a plan", async () => {
    const noPlan = setup({
      account: vi.fn(async () => ({
        card: null,
        invoices: [],
        plan: { currentPeriodEnd: null, startedAt: null, status: "none" as const, trialEndsAt: null },
      })),
      cardlessEnd: vi.fn(async () => new Date("2026-12-09T00:00:00Z")),
    });
    expect(await (await noPlan.request("GET", "/usage")).json()).toMatchObject({ cardlessEndsAt: "2026-12-09T00:00:00.000Z" });
    // Once a card starts the plan, the free week is no longer shown.
    const withPlan = setup({ cardlessEnd: vi.fn(async () => new Date("2026-12-09T00:00:00Z")) });
    expect(await (await withPlan.request("GET", "/usage")).json()).toMatchObject({ cardlessEndsAt: null });
  });

  it("lets owners and admins set and clear the spend limit", async () => {
    const { dependencies, request } = setup({ role: "admin" });
    expect(await (await request("PUT", "/usage/spend-limit", { monthlyDollars: 25.5 })).json()).toEqual({ spendLimitCents: 2_550 });
    expect(dependencies.setSpendLimit).toHaveBeenCalledWith({ organizationId, spendLimitCents: 2_550, updatedBy: "user-1" });
    expect(await (await request("PUT", "/usage/spend-limit", { monthlyDollars: null })).json()).toEqual({ spendLimitCents: null });
    expect((await request("PUT", "/usage/spend-limit", { monthlyDollars: -1 })).status).toBe(400);
  });

  it("keeps billing changes to owners and admins", async () => {
    const { dependencies, request } = setup({ role: "member" });
    expect((await request("PUT", "/usage/spend-limit", { monthlyDollars: 10 })).status).toBe(403);
    expect((await request("POST", "/usage/cancel")).status).toBe(403);
    expect((await request("POST", "/usage/portal")).status).toBe(403);
    expect(dependencies.cancelPlan).not.toHaveBeenCalled();
  });

  it("cancels, resumes, and opens the portal", async () => {
    const { dependencies, request } = setup();
    expect(await (await request("POST", "/usage/cancel")).json()).toEqual({ canceled: true });
    expect(await (await request("POST", "/usage/resume")).json()).toEqual({ resumed: true });
    expect(await (await request("POST", "/usage/portal")).json()).toEqual({ url: "https://billing.example.com/portal" });
    expect(dependencies.portal).toHaveBeenCalledWith(organizationId, expect.stringMatching(/\/settings\/billing$/u));
  });

  it("refuses plan changes when billing is off", async () => {
    const { request } = setup({ billingEnabled: () => false });
    expect((await request("POST", "/usage/cancel")).status).toBe(409);
  });
});

describe("telemetryArrivalsFrom", () => {
  it("adds up each service's logs, traces, and metrics", async () => {
    const query = vi.fn(async ({ query: sql }: { query: string }) => {
      if (sql.startsWith("EXISTS TABLE")) return { json: async () => [{ result: 1 }] };
      if (sql.includes("events_per_minute")) {
        return { json: async () => [
          { c: "40", last_seen: "2026-12-05 11:58:00", service: "web", signal: "logs" },
          { c: "12", last_seen: "2026-12-05 11:50:00", service: "api", signal: "logs" },
          { c: "7", last_seen: "2026-12-05 11:59:00", service: "api", signal: "traces" },
        ] };
      }
      if (sql.includes("otel_metrics_summary")) throw new Error("table is missing");
      return { json: async () => sql.includes("otel_metrics_sum\n") || sql.includes("otel_metrics_gauge")
        ? [{ c: 5, last_seen: "2026-12-05 11:55:00", service: "api", signal: "metrics" }]
        : [] };
    });

    expect(await telemetryArrivalsFrom({ query } as never, organizationId)).toEqual([
      { lastSeenAt: "2026-12-05T11:59:00Z", logs: 12, metrics: 10, name: "api", traces: 7 },
      { lastSeenAt: "2026-12-05T11:58:00Z", logs: 40, metrics: 0, name: "web", traces: 0 },
    ]);
  });
});

describe("telemetryStatusFrom", () => {
  type Rows = Array<{ last_seen: string; rows: number; services: string[] }>;
  function client(input: { events?: Rows; metrics?: Record<string, Rows | Error> }) {
    const queries: string[] = [];
    const query = vi.fn(async ({ query: sql }: { query: string }) => {
      queries.push(sql);
      let rows: unknown;
      if (sql.startsWith("EXISTS TABLE")) rows = [{ result: input.events ? 1 : 0 }];
      else if (sql.includes("events_per_minute")) rows = input.events ?? [];
      else {
        // The collector's metric tables have no SuperlogProjectId column;
        // ClickHouse rejects a query that names it.
        if (sql.includes("SuperlogProjectId")) throw new Error("Unknown identifier SuperlogProjectId");
        const table = /FROM (otel_metrics_\w+)/u.exec(sql)?.[1] ?? "";
        const value = input.metrics?.[table] ?? [{ last_seen: "1970-01-01 00:00:00", rows: 0, services: [] }];
        if (value instanceof Error) throw value;
        rows = value;
      }
      return { json: async () => rows };
    });
    return { client: { query } as never, queries };
  }

  it("counts logs and traces only from the rollup", async () => {
    const { client: ch, queries } = client({ events: [{ last_seen: "2026-12-05 11:58:00", rows: 4, services: ["api", "web"] }] });
    expect(await telemetryStatusFrom(ch, organizationId)).toEqual({ lastSeenAt: "2026-12-05T11:58:00Z", services: 2 });
    expect(queries.find((sql) => sql.includes("FROM events_per_minute"))).toContain("signal IN ('logs', 'traces')");
  });

  it("sees a workspace that sends only metrics", async () => {
    const { client: ch, queries } = client({
      metrics: {
        otel_metrics_gauge: [{ last_seen: "2026-12-05 11:59:00", rows: 10, services: ["api"] }],
        otel_metrics_histogram: new Error("table is missing"),
        otel_metrics_sum: [{ last_seen: "2026-12-05 11:30:00", rows: 3, services: ["api", "worker"] }],
      },
    });
    expect(await telemetryStatusFrom(ch, organizationId)).toEqual({ lastSeenAt: "2026-12-05T11:59:00Z", services: 2 });
    const metricQueries = queries.filter((sql) => sql.includes("FROM otel_metrics_"));
    expect(metricQueries).toHaveLength(5);
    expect(metricQueries.every((sql) => sql.includes("ResourceAttributes['superlog.project_id'] = {organizationId:String}"))).toBe(true);
  });

  it("counts every service, with no cap on the names read", async () => {
    const services = Array.from({ length: 1_500 }, (_, index) => `service-${index}`);
    const { client: ch, queries } = client({ events: [{ last_seen: "2026-12-05 11:58:00", rows: 1_500, services }] });
    expect((await telemetryStatusFrom(ch, organizationId)).services).toBe(1_500);
    expect(queries.some((sql) => /groupUniqArray\(\d+\)/u.test(sql))).toBe(false);
  });

  it("combines services across logs, traces, and metrics", async () => {
    const { client: ch } = client({
      events: [{ last_seen: "2026-12-05 12:00:00", rows: 4, services: ["api"] }],
      metrics: { otel_metrics_sum: [{ last_seen: "2026-12-05 11:00:00", rows: 3, services: ["api", "db"] }] },
    });
    expect(await telemetryStatusFrom(ch, organizationId)).toEqual({ lastSeenAt: "2026-12-05T12:00:00Z", services: 2 });
  });

  it("waits for data when nothing arrived", async () => {
    const { client: ch } = client({ events: [{ last_seen: "1970-01-01 00:00:00", rows: 0, services: [] }] });
    expect(await telemetryStatusFrom(ch, organizationId)).toEqual({ lastSeenAt: null, services: 0 });
  });
});

describe("isDeployedEnvironment", () => {
  it("doesn't count local environments", () => {
    expect(isDeployedEnvironment("production")).toBe(true);
    expect(isDeployedEnvironment("staging")).toBe(true);
    expect(isDeployedEnvironment("Development")).toBe(false);
    expect(isDeployedEnvironment("local")).toBe(false);
    expect(isDeployedEnvironment("")).toBe(false);
  });
});
