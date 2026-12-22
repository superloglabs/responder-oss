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
    deleteOrganization: vi.fn(async () => undefined),
    getTenant: vi.fn(async () => ({
      ok: true as const,
      organizationId,
      role: "admin",
      user: { email: "ash@example.com", id: userId, name: "Ash" },
    })),
    getUserId: vi.fn(async () => userId),
    grantCapability: vi.fn(async () => undefined),
    hasCapability: vi.fn(async () => true),
    offersTelemetry: vi.fn(() => false),
    paygWorkspaces: vi.fn(async () => []),
    planStarted: vi.fn(async () => false),
    signalPlan: vi.fn(async () => false),
    status: vi.fn(async () => ({ active: false, cardlessEndsAt: null, required: true, trialEndsAt: null })),
    verifyQuery: vi.fn(async (query: string) => query === oauthQuery),
    withPersonLock: vi.fn(async (_userId: string, run: () => Promise<unknown>) => run()) as McpSignupRouteDependencies["withPersonLock"],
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
    expect(vi.mocked(dependencies.grantCapability).mock.calls.map(([call]) => call.capability)).toEqual([...mcpSignupCapabilities, "onboarding"]);
    expect(dependencies.grantCapability).toHaveBeenLastCalledWith({
      capability: "onboarding", enabled: false, organizationId, updatedBy: userId,
    });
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
    expect(vi.mocked(dependencies.grantCapability).mock.calls.map(([call]) => call.capability)).toEqual([...mcpSignupCapabilities, "onboarding"]);
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining("agent_signup_workspace_created"));
  });

  it("returns checkout from the web agent sign-up to its prompt", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://superlog.sh");
    const { dependencies, post } = setup();

    await post("/trial", { flow: "web" });

    expect(dependencies.createCheckout).toHaveBeenCalledWith(
      organizationId,
      `https://superlog.sh/telemetry/start?trial=started&workspace=${organizationId}`,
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
      `https://superlog.sh/telemetry/start?trial=started&workspace=${organizationId}`,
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

  it("removes the workspace when a grant fails, so a retry starts clean", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { dependencies, post } = setup({ grantCapability: vi.fn().mockRejectedValueOnce(new Error("database down")) });

    expect((await post("/workspace", { name: "Acme", oauthQuery, slug: "acme" })).status).toBe(502);
    expect(dependencies.deleteOrganization).toHaveBeenCalledWith(organizationId);
    consoleError.mockRestore();
  });

  it("accepts the longest name with the slug's unique suffix", async () => {
    const { post } = setup();
    const name = "a".repeat(100);
    const slug = `${name}-71717171-7171-4717-8717-717171717171`;

    expect((await post("/workspace", { name, oauthQuery, slug })).status).toBe(201);
  });

  it("answers 500 when creating the workspace fails without a message for the person", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = setup({ createOrganization: vi.fn().mockRejectedValue(new Error("connection reset")) });
    expect((await failing.post("/workspace", { name: "Acme", oauthQuery, slug: "acme" })).status).toBe(500);

    const refused = setup({
      createOrganization: vi.fn().mockRejectedValue({ body: { message: "Organization already exists" } }),
    });
    const response = await refused.post("/workspace", { name: "Acme", oauthQuery, slug: "acme" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Organization already exists" });
    consoleError.mockRestore();
  });

  it("refuses another per-GB workspace while one of the person's has not started its trial", async () => {
    const { dependencies, post } = setup({
      paygWorkspaces: vi.fn(async () => [{ id: "81818181-8181-4818-8818-818181818181", name: "Acme" }]),
      status: vi.fn(async () => ({ active: false, cardlessEndsAt: null, required: true, trialEndsAt: null })),
    });

    const response = await post("/workspace", { name: "Acme 2", oauthQuery, slug: "acme-2" });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "trial_not_started", workspace: { name: "Acme" } });
    expect(dependencies.createOrganization).not.toHaveBeenCalled();
  });

  it("checks and creates under one lock per person, so two sign-ups at once make one workspace", async () => {
    const created: Array<{ id: string; name: string }> = [];
    let tail = Promise.resolve();
    const { dependencies, post } = setup({
      createOrganization: vi.fn(async ({ name }: { name: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        const workspace = { id: `workspace-${created.length}`, name };
        created.push(workspace);
        return { id: workspace.id };
      }),
      paygWorkspaces: vi.fn(async () => [...created]),
      withPersonLock: vi.fn((_userId: string, run: () => Promise<unknown>) => {
        const result = tail.then(run);
        tail = result.then(() => undefined, () => undefined);
        return result;
      }) as McpSignupRouteDependencies["withPersonLock"],
    });

    const [first, second] = await Promise.all([
      post("/workspace", { name: "Acme", oauthQuery, slug: "acme" }),
      post("/workspace", { name: "Acme 2", oauthQuery, slug: "acme-2" }),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect(dependencies.createOrganization).toHaveBeenCalledTimes(1);
    expect(dependencies.withPersonLock).toHaveBeenCalledWith(userId, expect.any(Function));
  });

  it("allows another per-GB workspace once the person's others have a plan, or when billing is off", async () => {
    const other = [{ id: "81818181-8181-4818-8818-818181818181", name: "Acme" }];
    const funded = setup({
      paygWorkspaces: vi.fn(async () => other),
      status: vi.fn(async () => ({ active: true, cardlessEndsAt: null, required: true, trialEndsAt: null })),
    });
    expect((await funded.post("/workspace", { name: "Acme 2", oauthQuery, slug: "acme-2" })).status).toBe(201);

    const free = setup({ billingEnabled: vi.fn(() => false), paygWorkspaces: vi.fn(async () => other) });
    expect((await free.post("/workspace", { name: "Acme 2", oauthQuery, slug: "acme-2" })).status).toBe(201);
    expect(free.dependencies.status).not.toHaveBeenCalled();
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

  it("returns checkout to the Add telemetry page it started on, ignoring a malformed source", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://superlog.sh");
    const { dependencies, post } = setup();

    await post("/trial", { flow: "setup", source: "opentelemetry" });
    await post("/trial", { flow: "setup" });
    await post("/trial", { flow: "setup", source: "../../evil" });

    expect(vi.mocked(dependencies.createCheckout).mock.calls.map((call) => call[1])).toEqual([
      "https://superlog.sh/telemetry/setup/opentelemetry?status=started",
      "https://superlog.sh/telemetry/setup?status=started",
      "https://superlog.sh/telemetry/setup?status=started",
    ]);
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

  it("lets an owner start the trial, whatever else their role lists", async () => {
    const owner = setup({
      getTenant: vi.fn(async () => ({
        ok: true as const, organizationId, role: "member, owner", user: { email: "o@example.com", id: userId, name: "O" },
      })),
    });

    expect((await owner.post("/trial", {})).status).toBe(200);
    expect(owner.dependencies.createCheckout).toHaveBeenCalled();
  });

  it("refuses members, workspaces not billed per GB, and forged requests", async () => {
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
    const { app } = setup({ status: vi.fn(async () => ({ active: true, cardlessEndsAt: null, required: true, trialEndsAt: "2026-12-11T00:00:00.000Z" })) });

    const response = await app.request("https://superlog.test/api/mcp-signup/trial");

    expect(await response.json()).toEqual({ active: true, billingEnabled: true, canStart: true, cardlessEndsAt: null, trialEndsAt: "2026-12-11T00:00:00.000Z" });
  });

  it("says, when asked, whether a workspace without the trial pays for Signal", async () => {
    const paying = setup({ signalPlan: vi.fn(async () => true) });

    const response = await paying.app.request("https://superlog.test/api/mcp-signup/trial?signal=1");

    expect(await response.json()).toMatchObject({ active: false, signalPlan: true });
    expect(paying.dependencies.signalPlan).toHaveBeenCalledWith({ organizationId, role: "admin", userId });

    // Other pages don't ask, and don't wait for Signal.
    const plain = await (await paying.app.request("https://superlog.test/api/mcp-signup/trial")).json();
    expect(plain).not.toHaveProperty("signalPlan");
    expect(paying.dependencies.signalPlan).toHaveBeenCalledTimes(1);

    // A workspace whose trial runs needs no answer.
    const started = setup({
      signalPlan: vi.fn(async () => true),
      status: vi.fn(async () => ({ active: true, cardlessEndsAt: null, required: true, trialEndsAt: null })),
    });
    expect(await (await started.app.request("https://superlog.test/api/mcp-signup/trial?signal=1")).json())
      .not.toHaveProperty("signalPlan");
    expect(started.dependencies.signalPlan).not.toHaveBeenCalled();
  });

  it("asks for the trial when Signal can't say whether the workspace pays", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { app } = setup({ signalPlan: vi.fn().mockRejectedValue(new Error("Signal answered 500")) });

    const response = await app.request("https://superlog.test/api/mcp-signup/trial?signal=1");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ active: false, signalPlan: false });
    consoleError.mockRestore();
  });

  it("passes on when a cardless trial ends", async () => {
    const { app } = setup({ status: vi.fn(async () => ({ active: false, cardlessEndsAt: "2026-12-15T12:00:00.000Z", required: true, trialEndsAt: null })) });

    const response = await app.request("https://superlog.test/api/mcp-signup/trial");

    expect(await response.json()).toMatchObject({ active: false, cardlessEndsAt: "2026-12-15T12:00:00.000Z" });
  });

  it("says whether the viewer can start the trial", async () => {
    const member = setup({
      getTenant: vi.fn(async () => ({
        ok: true as const, organizationId, role: "member", user: { email: "m@example.com", id: userId, name: "M" },
      })),
    });

    expect(await (await member.app.request("https://superlog.test/api/mcp-signup/trial")).json()).toMatchObject({ canStart: false });
    expect(await (await setup().app.request("https://superlog.test/api/mcp-signup/trial")).json()).toMatchObject({ canStart: true });
  });

  it("reports the trial as active when billing is off", async () => {
    const { app, dependencies } = setup({ billingEnabled: vi.fn(() => false) });

    expect(await (await app.request("https://superlog.test/api/mcp-signup/trial")).json()).toEqual({
      active: true, billingEnabled: false, canStart: true, cardlessEndsAt: null, trialEndsAt: null,
    });
    expect(dependencies.status).not.toHaveBeenCalled();
  });

  it("answers 502 when billing can't be read", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { app } = setup({ status: vi.fn().mockRejectedValue(new Error("Autumn down")) });

    const response = await app.request("https://superlog.test/api/mcp-signup/trial");

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Unable to load billing" });
    consoleError.mockRestore();
  });

  it("hides the trial from workspaces that are not billed per GB", async () => {
    const { app } = setup({ hasCapability: vi.fn(async () => false) });

    expect((await app.request("https://superlog.test/api/mcp-signup/trial")).status).toBe(404);
  });

  it("lets a Signal workspace start the trial where Telemetry is offered", async () => {
    const { app, dependencies, post } = setup({
      hasCapability: vi.fn(async (_organizationId: string, capability: string) => capability === "signal"),
      offersTelemetry: vi.fn(() => true),
    });

    const before = await app.request("https://superlog.test/api/mcp-signup/trial");
    expect(await before.json()).toMatchObject({ active: false, billingEnabled: true, canStart: true });
    expect(dependencies.status).not.toHaveBeenCalled();
    // Connecting an MCP client doesn't ask it for the trial.
    expect((await app.request("https://superlog.test/api/mcp-signup/trial?signal=1")).status).toBe(404);

    const started = await post("/trial", { flow: "onboarding", source: "datadog" });
    expect(started.status).toBe(200);
    expect(dependencies.createCheckout).toHaveBeenCalledWith(
      organizationId,
      expect.stringMatching(/\/onboarding\/telemetry\/send\?status=started&from=datadog$/u),
      expect.anything(),
    );
  });

  it("refuses the trial to a workspace whose telemetry is not billed per GB", async () => {
    const { app, post } = setup({
      hasCapability: vi.fn(async (_organizationId: string, capability: string) => capability === "telemetry"),
      offersTelemetry: vi.fn(() => true),
    });

    expect((await app.request("https://superlog.test/api/mcp-signup/trial")).status).toBe(404);
    expect((await post("/trial", { flow: "onboarding" })).status).toBe(404);
  });
});
