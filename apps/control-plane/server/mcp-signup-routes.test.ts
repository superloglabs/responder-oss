import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMcpSignupRoutes, mcpSignupCapabilities, type McpSignupRouteDependencies } from "./mcp-signup-routes.js";

vi.mock("./auth.js", () => ({ getAuth: vi.fn() }));
vi.mock("./tenant.js", () => ({ getActiveTenant: vi.fn() }));

const organizationId = "51515151-5151-4515-8515-515151515151";
const userId = "61616161-6161-4616-8616-616161616161";
const oauthQuery = "client_id=abc&exp=9999999999&ba_param=client_id&ba_param=exp&ba_param=ba_param&sig=s";

function setup(overrides: Partial<McpSignupRouteDependencies> = {}) {
  const dependencies = {
    billingEnabled: vi.fn(() => true),
    createCheckout: vi.fn(async () => "https://checkout.example/session"),
    createOrganization: vi.fn(async () => ({ id: organizationId })),
    getTenant: vi.fn(async () => ({
      ok: true as const,
      organizationId,
      role: "admin",
      user: { email: "ash@example.com", id: userId, name: "Ash" },
    })),
    getUserId: vi.fn(async () => userId),
    grantCapability: vi.fn(async () => undefined),
    hasCapability: vi.fn(async () => true),
    status: vi.fn(async () => ({ active: false, required: true, trialEndsAt: null })),
    verifyQuery: vi.fn(async (query: string) => query === oauthQuery),
    ...overrides,
  };
  const app = new Hono().route("/api/mcp-signup", createMcpSignupRoutes(dependencies));
  const post = (path: string, body: unknown) =>
    app.request(`https://superlog.test/api/mcp-signup${path}`, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  return { app, dependencies, post };
}

describe("MCP sign-up routes", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.unstubAllEnvs();
  });

  it("creates the workspace and grants telemetry billing before anything else", async () => {
    const { dependencies, post } = setup();

    const response = await post("/workspace", { name: "Acme", oauthQuery, slug: "acme" });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: organizationId, trialRequired: true });
    expect(dependencies.createOrganization).toHaveBeenCalledWith(expect.objectContaining({ name: "Acme", slug: "acme" }));
    expect(vi.mocked(dependencies.grantCapability).mock.calls.map(([call]) => call.capability)).toEqual([...mcpSignupCapabilities]);
    expect(mcpSignupCapabilities[0]).toBe("telemetry_payg");
    expect(dependencies.grantCapability).toHaveBeenCalledWith({
      capability: "telemetry", enabled: true, organizationId, updatedBy: userId,
    });
  });

  it("refuses a workspace without a valid signed authorization request", async () => {
    const { dependencies, post } = setup();

    expect((await post("/workspace", { name: "Acme", slug: "acme" })).status).toBe(400);
    expect((await post("/workspace", { name: "Acme", oauthQuery: "client_id=abc&sig=forged", slug: "acme" })).status).toBe(400);
    expect(dependencies.createOrganization).not.toHaveBeenCalled();
  });

  it("creates the same workspace for the web agent sign-up without an authorization request", async () => {
    const { dependencies, post } = setup();

    const response = await post("/workspace", { flow: "web", name: "Acme", slug: "acme" });

    expect(response.status).toBe(201);
    expect(dependencies.verifyQuery).not.toHaveBeenCalled();
    expect(vi.mocked(dependencies.grantCapability).mock.calls.map(([call]) => call.capability)).toEqual([...mcpSignupCapabilities]);
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining("agent_signup_workspace_created"));
  });

  it("returns checkout from the web agent sign-up to its prompt", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://superlog.sh");
    const { dependencies, post } = setup();

    await post("/trial", { flow: "web" });

    expect(dependencies.createCheckout).toHaveBeenCalledWith(
      organizationId,
      "https://superlog.sh/telemetry/start?trial=started",
      expect.anything(),
    );
  });

  it("returns checkout to a coding agent's setup session, ignoring a malformed one", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://superlog.sh");
    const { dependencies, post } = setup();
    const session = "71717171-7171-4717-8717-717171717171";

    await post("/trial", { flow: "web", session });
    await post("/trial", { flow: "web", session: "../../evil" });

    expect(vi.mocked(dependencies.createCheckout).mock.calls.map((call) => call[1])).toEqual([
      `https://superlog.sh/telemetry/start?session=${session}&trial=started`,
      "https://superlog.sh/telemetry/start?trial=started",
    ]);
  });

  it("refuses signed-out callers and bad names", async () => {
    const { dependencies, post } = setup({ getUserId: vi.fn(async () => null) });
    expect((await post("/workspace", { name: "Acme", oauthQuery, slug: "acme" })).status).toBe(401);

    const named = setup();
    expect((await named.post("/workspace", { name: "A", oauthQuery, slug: "a" })).status).toBe(400);
    expect((await named.post("/workspace", { name: "Acme", oauthQuery, slug: "Not A Slug" })).status).toBe(400);
    expect(dependencies.createOrganization).not.toHaveBeenCalled();
  });

  it("reports a failed grant instead of leaving the workspace half set up silently", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { post } = setup({ grantCapability: vi.fn().mockRejectedValueOnce(new Error("database down")) });

    expect((await post("/workspace", { name: "Acme", oauthQuery, slug: "acme" })).status).toBe(502);
    consoleError.mockRestore();
  });

  it("says no trial is needed when billing is off", async () => {
    const { post } = setup({ billingEnabled: vi.fn(() => false) });

    expect(await (await post("/workspace", { name: "Acme", oauthQuery, slug: "acme" })).json()).toEqual({
      id: organizationId,
      trialRequired: false,
    });
  });

  it("returns checkout to the signed authorization request", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://superlog.sh");
    const { dependencies, post } = setup();

    const response = await post("/trial", { oauthQuery });

    expect(await response.json()).toEqual({ url: "https://checkout.example/session" });
    expect(dependencies.createCheckout).toHaveBeenCalledWith(
      organizationId,
      `https://superlog.sh/oauth/authorize?${oauthQuery}&trial=started`,
      { email: "ash@example.com", name: "Ash" },
    );
  });

  it("returns checkout from the app to the trial page", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://superlog.sh");
    const { dependencies, post } = setup();

    await post("/trial", {});

    expect(dependencies.createCheckout).toHaveBeenCalledWith(
      organizationId,
      "https://superlog.sh/telemetry/trial?status=started",
      expect.anything(),
    );
  });

  it("lets only owners and admins of a per-GB workspace start the trial", async () => {
    const member = setup({
      getTenant: vi.fn(async () => ({
        ok: true as const, organizationId, role: "member", user: { email: "m@example.com", id: userId, name: "M" },
      })),
    });
    expect((await member.post("/trial", {})).status).toBe(403);

    const unbilled = setup({ hasCapability: vi.fn(async () => false) });
    expect((await unbilled.post("/trial", {})).status).toBe(404);

    const forged = setup();
    expect((await forged.post("/trial", { oauthQuery: "sig=forged" })).status).toBe(400);
    expect(forged.dependencies.createCheckout).not.toHaveBeenCalled();
  });

  it("reads whether the trial has started", async () => {
    const { app } = setup({ status: vi.fn(async () => ({ active: true, required: true, trialEndsAt: "2026-12-11T00:00:00.000Z" })) });

    const response = await app.request("https://superlog.test/api/mcp-signup/trial");

    expect(await response.json()).toEqual({ active: true, billingEnabled: true, trialEndsAt: "2026-12-11T00:00:00.000Z" });
  });

  it("hides the trial from workspaces that are not billed per GB", async () => {
    const { app } = setup({ hasCapability: vi.fn(async () => false) });

    expect((await app.request("https://superlog.test/api/mcp-signup/trial")).status).toBe(404);
  });
});
