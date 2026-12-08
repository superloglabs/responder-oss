import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "./rate-limit.js";
import {
  agentClientName,
  createAgentSetupRoutes,
  maximumPendingAgentSetupSessions,
  type AgentSetupRouteDependencies,
} from "./agent-setup-routes.js";

vi.mock("./auth.js", () => ({ getAuth: vi.fn() }));
vi.mock("./tenant.js", () => ({ getActiveTenantSession: vi.fn() }));

const sessionId = "81818181-8181-4818-8818-818181818181";
const organizationId = "51515151-5151-4515-8515-515151515151";
const userId = "61616161-6161-4616-8616-616161616161";
const pollToken = `sl_setup_${"a".repeat(43)}`;
const ingestKey = `sl_ingest_${"b".repeat(43)}`;
const apiKey = `slk_${"c".repeat(43)}`;
const authSessionId = "71717171-7171-4717-8717-717171717171";

function setup(overrides: Partial<AgentSetupRouteDependencies> = {}) {
  const dependencies: AgentSetupRouteDependencies = {
    approve: vi.fn(async () => "approved" as const),
    billingStatus: vi.fn(async () => ({ active: true, cardlessEndsAt: null, required: true, trialEndsAt: null })),
    create: vi.fn(async () => ({
      code: "ABCD2346",
      expiresAt: new Date("2026-12-04T13:30:00.000Z"),
      id: sessionId,
      pollToken,
    })),
    deny: vi.fn(async () => true),
    get: vi.fn(async () => ({
      approvedBy: null,
      clientName: "Claude Code",
      code: "ABCD2346",
      expiresAt: new Date("2026-12-04T13:30:00.000Z"),
      id: sessionId,
      organizationId: null,
      status: "pending" as const,
    })),
    getTenant: vi.fn(async () => ({
      ok: true as const,
      organizationId,
      role: "member",
      sessionId: authSessionId,
      user: { email: "ash@example.com", id: userId, name: "Ash" },
    })),
    getUserId: vi.fn(async () => userId),
    origin: () => "https://superlog.sh",
    poll: vi.fn(async () => ({ status: "pending" as const })),
    rateLimiter: createRateLimiter({ limit: 10, windowMs: 600_000 }),
    receivesTelemetry: vi.fn(async () => true),
    workspaceName: vi.fn(async () => "Acme"),
    ...overrides,
  };
  const app = new Hono().route("/api/agent-setup", createAgentSetupRoutes(dependencies));
  const request = (path: string, init: RequestInit = {}) =>
    app.request(`https://superlog.sh/api/agent-setup${path}`, init);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    request(path, { body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers }, method: "POST" });
  const poll = (token = pollToken) => request(`/sessions/${sessionId}`, { headers: { authorization: `Bearer ${token}` } });
  return { dependencies, poll, post, request };
}

describe("agent setup routes", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });

  it("creates a session with its link, code, and poll token", async () => {
    const { dependencies, post } = setup();

    const response = await post("/sessions", { client: "Claude Code\n" });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      code: "ABCD-2346",
      expiresAt: "2026-12-04T13:30:00.000Z",
      id: sessionId,
      interval: 5,
      pollToken,
      pollUrl: `https://superlog.sh/api/agent-setup/sessions/${sessionId}`,
      url: `https://superlog.sh/telemetry/start?session=${sessionId}`,
    });
    expect(dependencies.create).toHaveBeenCalledWith({ clientName: "Claude Code", maximumPending: maximumPendingAgentSetupSessions });
  });

  it("caps sessions per client address and in total", async () => {
    const { post } = setup({ rateLimiter: createRateLimiter({ limit: 2, windowMs: 600_000 }) });
    const from = (address: string) => post("/sessions", {}, { "x-responder-client-ip": address });

    expect((await from("203.0.113.1")).status).toBe(201);
    expect((await from("203.0.113.1")).status).toBe(201);
    expect((await from("203.0.113.1")).status).toBe(429);
    expect((await from("203.0.113.2")).status).toBe(201);

    // The cap is checked and the session inserted under one lock.
    const busy = setup({ create: vi.fn(async () => null) });
    expect((await busy.post("/sessions", {})).status).toBe(503);
    expect(busy.dependencies.create).toHaveBeenCalledWith({
      clientName: null,
      maximumPending: maximumPendingAgentSetupSessions,
    });
  });

  it("still returns the keys when the workspace name can't be read", async () => {
    const { poll } = setup({
      poll: vi.fn(async () => ({ apiKeyExpiresAt: null, apiToken: apiKey, organizationId, status: "delivered" as const, token: ingestKey })),
      workspaceName: vi.fn(async () => { throw new Error("database unavailable"); }),
    });

    const delivered = await poll();
    expect(delivered.status).toBe(200);
    expect(await delivered.json()).toMatchObject({ apiKey, ingestKey, workspace: { name: null } });
  });

  it("answers 202 while pending and 404 without the right token", async () => {
    const { dependencies, poll, request } = setup({
      poll: vi.fn(async ({ pollToken: token }: { pollToken: string }) =>
        token === pollToken ? { status: "pending" as const } : { status: "not_found" as const }),
    });

    const pending = await poll();
    expect(pending.status).toBe(202);
    expect(await pending.json()).toEqual({ status: "pending" });
    expect((await poll(`sl_setup_${"z".repeat(43)}`)).status).toBe(404);
    expect((await request(`/sessions/${sessionId}`)).status).toBe(404);
    expect((await request("/sessions/not-a-uuid", { headers: { authorization: `Bearer ${pollToken}` } })).status).toBe(404);
    expect(dependencies.poll).toHaveBeenCalledTimes(2);
  });

  it("delivers both keys with their settings once, then answers 410", async () => {
    const outcomes = [
      { apiKeyExpiresAt: new Date("2026-12-05T12:00:00.000Z"), apiToken: apiKey, organizationId, status: "delivered" as const, token: ingestKey },
      { status: "gone" as const },
    ];
    const { poll } = setup({ poll: vi.fn(async () => outcomes.shift()!) });

    const delivered = await poll();
    expect(delivered.status).toBe(200);
    expect(await delivered.json()).toEqual({
      apiBase: "https://superlog.sh/api/v1",
      apiKey,
      apiKeyExpiresAt: "2026-12-05T12:00:00.000Z",
      endpoint: "https://superlog.sh/api/ingest",
      environment: {
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://superlog.sh/api/ingest",
        OTEL_EXPORTER_OTLP_HEADERS: `x-api-key=${ingestKey}`,
        OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
      },
      ingestKey,
      mcp: { url: "https://superlog.sh/api/mcp" },
      status: "delivered",
      workspace: { name: "Acme" },
    });
    expect((await poll()).status).toBe(410);
  });

  it("waits for the trial before delivering", async () => {
    const billingStatus = vi.fn(async () => ({ active: false, cardlessEndsAt: null, required: true, trialEndsAt: null }));
    const { poll } = setup({
      billingStatus,
      poll: vi.fn(async ({ deliver }: { deliver: (id: string) => Promise<boolean> }) =>
        (await deliver(organizationId))
          ? { apiKeyExpiresAt: new Date("2026-12-05T12:00:00.000Z"), apiToken: apiKey, organizationId, status: "delivered" as const, token: ingestKey }
          : { organizationId, status: "approved" as const }),
    });

    const waiting = await poll();
    expect(waiting.status).toBe(202);
    expect(await waiting.json()).toEqual({ status: "waiting_for_trial" });

    billingStatus.mockResolvedValue({ active: true, cardlessEndsAt: null, required: true, trialEndsAt: null });
    expect((await poll()).status).toBe(200);
  });

  it("explains a missing API key when the approver signed out", async () => {
    const { poll } = setup({
      poll: vi.fn(async () => ({ apiKeyExpiresAt: null, apiToken: null, organizationId, status: "delivered" as const, token: ingestKey })),
    });

    const delivered = await poll();
    expect(delivered.status).toBe(200);
    expect(await delivered.json()).toMatchObject({
      apiKey: null,
      apiKeyError: expect.stringContaining("approve it again"),
      ingestKey,
    });
  });

  it("answers 410 for expired and cancelled sessions", async () => {
    for (const status of ["expired", "denied"] as const) {
      const { poll } = setup({ poll: vi.fn(async () => ({ status })) });
      const response = await poll();
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({ status });
    }
  });

  it("approves for the active workspace when the code matches", async () => {
    const { dependencies, post } = setup();

    const response = await post(`/sessions/${sessionId}/approve`, { code: "abcd-2346" });

    expect(response.status).toBe(200);
    expect(dependencies.approve).toHaveBeenCalledWith({
      code: "abcd-2346", id: sessionId, organizationId, sessionId: authSessionId, userId,
    });
  });

  it("refuses a wrong code, a used session, and a workspace that can't take the key yet", async () => {
    expect((await setup({ approve: vi.fn(async () => "code_mismatch" as const) })
      .post(`/sessions/${sessionId}/approve`, { code: "WXYZ-2346" })).status).toBe(400);
    expect((await setup({ approve: vi.fn(async () => "not_pending" as const) })
      .post(`/sessions/${sessionId}/approve`, { code: "ABCD-2346" })).status).toBe(410);

    const noTelemetry = setup({ receivesTelemetry: vi.fn(async () => false) });
    expect((await noTelemetry.post(`/sessions/${sessionId}/approve`, { code: "ABCD-2346" })).status).toBe(409);
    expect(noTelemetry.dependencies.approve).not.toHaveBeenCalled();

    const noTrial = setup({ billingStatus: vi.fn(async () => ({ active: false, cardlessEndsAt: null, required: true, trialEndsAt: null })) });
    const refused = await noTrial.post(`/sessions/${sessionId}/approve`, { code: "ABCD-2346" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "telemetry_trial_required" });
    expect(noTrial.dependencies.approve).not.toHaveBeenCalled();
  });

  it("shows the session to a signed-in person and lets them cancel it", async () => {
    const { dependencies, post, request } = setup();

    const summary = await request(`/sessions/${sessionId}/summary`);
    expect(await summary.json()).toEqual({
      client: "Claude Code",
      code: "ABCD-2346",
      expiresAt: "2026-12-04T13:30:00.000Z",
      status: "pending",
    });
    expect((await post(`/sessions/${sessionId}/deny`, {})).status).toBe(200);
    expect(dependencies.deny).toHaveBeenCalledWith({ id: sessionId });

    const signedOut = setup({ getUserId: vi.fn(async () => null) });
    expect((await signedOut.request(`/sessions/${sessionId}/summary`)).status).toBe(401);
    expect((await signedOut.post(`/sessions/${sessionId}/deny`, {})).status).toBe(401);
  });
});

describe("agentClientName", () => {
  it("keeps a short single-line name", () => {
    expect(agentClientName("  Claude\tCode \u0007")).toBe("Claude Code");
    expect(agentClientName("x".repeat(150))).toHaveLength(100);
    expect(agentClientName("")).toBeNull();
    expect(agentClientName(42)).toBeNull();
  });
});
