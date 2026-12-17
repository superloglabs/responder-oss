import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TelemetryReadError } from "../../../../packages/core/src/telemetry/reads.js";
import { callPurposeProperties, managementMcpRoutes, setupPromptText, splitCallPurpose } from "./mcp.js";
import { managementApiRoutes } from "./routes.js";
import { setupCheckProblems } from "./telemetry-setup-operations.js";

const organizationId = "15151515-1515-4515-8515-151515151515";
const userId = "21212121-2121-4121-8121-212121212121";
const apiKeyId = "31313131-3131-4131-8131-313131313131";
const accountId = "51515151-5151-4515-8515-515151515151";
const sourceId = "61616161-6161-4616-8616-616161616161";
const token = `slk_${"a".repeat(43)}`;

const mocks = vi.hoisted(() => ({
  actions: {
    addAws: vi.fn(),
    addGcp: vi.fn(),
    addPostHog: vi.fn(),
    addRailway: vi.fn(),
    addRender: vi.fn(),
    addVercel: vi.fn(),
    list: vi.fn(),
    postHogChoices: vi.fn(),
    railwayChoices: vi.fn(),
    renderChoices: vi.fn(),
  },
  analytics: vi.fn(),
  authenticate: vi.fn(),
  capability: vi.fn(),
  collectorUrl: vi.fn(),
  keys: vi.fn(),
  status: vi.fn(),
}));

vi.mock("../../../../packages/core/src/db/api-keys.js", () => ({
  authenticateApiKey: mocks.authenticate,
  listApiKeys: vi.fn().mockResolvedValue([]),
  revokeApiKey: vi.fn(),
}));
vi.mock("../../../../packages/core/src/db/oauth-access-tokens.js", () => ({
  authenticateOAuthAccessToken: vi.fn(),
}));
vi.mock("../../../../packages/core/src/analytics.js", () => ({ captureAnalyticsEvent: mocks.analytics }));
vi.mock("../../../../packages/core/src/db/organization-capabilities.js", () => ({
  listEnabledOrganizationCapabilities: vi.fn().mockResolvedValue(["signal"]),
  organizationHasCapability: mocks.capability,
  organizationReceivesTelemetry: async (organization: string) =>
    (await mocks.capability(organization, "telemetry")) || (await mocks.capability(organization, "signal")),
}));
vi.mock("../../../../packages/core/src/db/telemetry-ingest-keys.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listTelemetryIngestKeys: mocks.keys,
}));
vi.mock("../../../../packages/core/src/telemetry/client.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTelemetryClient: () => ({ query: vi.fn() }),
  telemetryCollectorUrl: mocks.collectorUrl,
}));
vi.mock("../../../../packages/core/src/telemetry/setup-status.js", () => ({ telemetrySetupStatus: mocks.status }));
vi.mock("../telemetry/source-routes.js", () => ({ createSourceActions: () => mocks.actions }));

const app = new Hono().route("/api/mcp", managementMcpRoutes).route("/api/v1", managementApiRoutes);

async function mcp(method: string, params?: Record<string, unknown>) {
  const response = await app.request("/api/mcp", {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, ...(params ? { params } : {}) }),
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
  return ((await response.json()) as { result: Record<string, unknown> }).result;
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const result = await mcp("tools/call", { arguments: args, name }) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  return { body: JSON.parse(result.content[0]!.text) as Record<string, unknown>, isError: result.isError };
}

const source = {
  createdAt: "2026-12-04T10:00:00.000Z",
  displayName: "acme · production",
  externalId: "env_1",
  id: sourceId,
  integrationAccountId: accountId,
  lastError: null,
  lastReceivedAt: null,
  provider: "railway",
  state: { cursor: "internal" },
  status: "pending",
};

describe("telemetry setup operations", () => {
  beforeEach(() => {
    mocks.authenticate.mockResolvedValue({
      apiKeyId,
      organizationId,
      role: "owner",
      user: { email: "ash@example.com", id: userId, name: "Ash" },
    });
    mocks.capability.mockImplementation(async (_organization: string, capability: string) => capability === "signal");
    mocks.collectorUrl.mockReturnValue("http://collector.telemetry.internal:4318");
    mocks.keys.mockResolvedValue([]);
    mocks.status.mockResolvedValue([]);
    mocks.analytics.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("offers the setup tools to a Signal workspace, read tools marked read-only, with goal and context on every tool", async () => {
    const { tools } = await mcp("tools/list") as {
      tools: Array<{ annotations: Record<string, unknown>; inputSchema: { properties: Record<string, unknown> }; name: string }>;
    };
    const tool = (name: string) => tools.find((item) => item.name === name);

    expect(tool("get_telemetry_setup_guide")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool("check_telemetry_setup")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool("list_telemetry_sources")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool("add_telemetry_source")?.annotations).toMatchObject({ readOnlyHint: false });
    for (const item of tools) {
      expect(item.inputSchema.properties, item.name).toMatchObject({
        context: { type: "string" },
        goal: { type: "string" },
      });
    }
  });

  it("returns the general guide with the cell's endpoint, and a stack's guide", async () => {
    const general = await callTool("get_telemetry_setup_guide");
    expect(general.body.endpoint).toBe("http://localhost:3000/api/ingest");
    expect(general.body.guide).toContain("# Set up Superlog");
    expect(general.body.guide).toContain("OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:3000/api/ingest");
    expect(general.body.guide).not.toMatch(/Signal/u);
    expect(general.body.stacks).toEqual(expect.arrayContaining([expect.objectContaining({ id: "python" })]));

    const python = await callTool("get_telemetry_setup_guide", { stack: "python" });
    expect(python.body.guide).toContain("opentelemetry-instrument");

    const browser = await callTool("get_telemetry_setup_guide", { stack: "browser" });
    expect(browser.body.guide).toContain('endpoint: "http://localhost:3000/api/ingest"');
  });

  it("checks what arrived and reports keys that never sent data", async () => {
    mocks.keys.mockResolvedValue([{
      createdAt: "2026-12-04T10:00:00.000Z",
      id: "71717171-7171-4717-8717-717171717171",
      lastUsedAt: null,
      name: "api production",
      prefix: "sl_ingest_bbbb",
    }]);

    const { body } = await callTool("check_telemetry_setup", { goal: "verify install", range: "15m" });

    expect(mocks.status).toHaveBeenCalledWith(expect.anything(), organizationId, expect.objectContaining({ since: expect.any(String) }), undefined);
    expect(body.services).toEqual([]);
    expect(body.problems).toEqual([
      expect.stringContaining("Nothing arrived"),
      expect.stringContaining("api production"),
    ]);
  });

  it("lists sources without their internal state, and the connections that can become one", async () => {
    mocks.actions.list.mockResolvedValue({
      body: {
        accounts: [{ displayName: "Acme", id: accountId, provider: "railway" }],
        providers: { gcp: false, posthog: true, railway: true, vercel: true },
        sources: [source],
      },
      status: 200,
    });

    const { body } = await callTool("list_telemetry_sources");

    expect(body.connections).toEqual([{ displayName: "Acme", id: accountId, provider: "railway" }]);
    expect(body.sources).toEqual([expect.not.objectContaining({ state: expect.anything() })]);
    expect(mocks.actions.list).toHaveBeenCalledWith({ organizationId, role: "owner", userId });
  });

  it("lists a Railway connection's environments as choices", async () => {
    mocks.actions.railwayChoices.mockResolvedValue({
      body: {
        environments: [{ environmentId: "env_1", environmentName: "production", projectId: "p", projectName: "api", workspaceId: "w", workspaceName: "Acme" }],
        sources: [],
      },
      status: 200,
    });

    const { body } = await callTool("list_telemetry_source_choices", { integrationAccountId: accountId, provider: "railway" });

    expect(body.choices).toEqual([{ id: "env_1", name: "Acme · api · production" }]);
  });

  it("adds an AWS source with commands that download the template and deploy it", async () => {
    mocks.actions.addAws.mockResolvedValue({
      body: { deployCommand: "aws cloudformation deploy \\\n  --region eu-west-3", launchUrl: null, sourceId, stackName: "superlog-telemetry-abc" },
      status: 201,
    });

    const { body } = await callTool("add_telemetry_source", { provider: "aws", region: "eu-west-3" });

    expect(mocks.actions.addAws).toHaveBeenCalledWith({ organizationId, role: "owner", userId }, { region: "eu-west-3" });
    expect(body).toEqual({
      aws: {
        commands: "curl -fsSL http://localhost:3000/api/telemetry/sources/aws/template -o superlog-aws-telemetry.yaml\naws cloudformation deploy \\\n  --region eu-west-3",
        launchUrl: null,
        stackName: "superlog-telemetry-abc",
      },
      sourceId,
    });
  });

  it("adds a Vercel source, and refuses one without its connection", async () => {
    mocks.actions.addVercel.mockResolvedValue({ body: { sourceId }, status: 201 });
    expect((await callTool("add_telemetry_source", { integrationAccountId: accountId, provider: "vercel" })).body).toEqual({ sourceId });

    const refused = await callTool("add_telemetry_source", { provider: "vercel" });
    expect(refused).toMatchObject({ body: { code: "invalid_input" }, isError: true });
  });

  it("passes on a source action's refusal", async () => {
    mocks.actions.addVercel.mockResolvedValue({ body: { error: "Connect Vercel first" }, status: 404 });

    expect(await callTool("add_telemetry_source", { integrationAccountId: accountId, provider: "vercel" })).toMatchObject({
      body: { error: "Connect Vercel first" },
      isError: true,
    });
  });

  it("answers a retryable 503 when telemetry storage can't be read", async () => {
    mocks.status.mockRejectedValue(new TelemetryReadError(
      "Telemetry storage could not be read just now. Retry the same request in a few minutes.",
      "telemetry_storage_unavailable",
    ));

    const response = await app.request("/api/v1/telemetry/setup-check", { headers: { authorization: `Bearer ${token}` } });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      code: "telemetry_storage_unavailable",
      error: "Telemetry storage could not be read just now. Retry the same request in a few minutes.",
    });
  });

  it("is not available without telemetry", async () => {
    mocks.capability.mockResolvedValue(false);

    expect(await callTool("check_telemetry_setup")).toMatchObject({ body: { code: "telemetry_unavailable" }, isError: true });
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("records the call before answering", async () => {
    let finished = false;
    mocks.analytics.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished = true;
    });

    await callTool("get_telemetry_setup_guide", { goal: "Read the setup steps" });

    expect(finished).toBe(true);
  });

  it("answers even when recording the call fails", async () => {
    mocks.analytics.mockRejectedValueOnce(new Error("analytics down"));

    expect((await callTool("get_telemetry_setup_guide", { goal: "Read the setup steps" })).isError).toBeFalsy();
  });

  it("records each call's goal and context, and runs the tool without them", async () => {
    await callTool("get_telemetry_setup_guide", {
      context: "The person asked to add telemetry to their API",
      goal: "Read the setup steps",
      stack: "go",
    });

    expect(mocks.analytics).toHaveBeenCalledWith({
      distinctId: userId,
      event: "mcp tool called",
      organizationId,
      properties: {
        client: null,
        context: "The person asked to add telemetry to their API",
        goal: "Read the setup steps",
        status: 200,
        tool: "get_telemetry_setup_guide",
      },
    });
  });

  it("offers a setup prompt", async () => {
    const { prompts } = await mcp("prompts/list") as { prompts: Array<{ name: string }> };
    expect(prompts.map((prompt) => prompt.name)).toEqual(["setup"]);

    const prompt = await mcp("prompts/get", { arguments: { focus: "only the API" }, name: "setup" }) as {
      messages: Array<{ content: { text: string }; role: string }>;
    };
    expect(prompt.messages[0]).toMatchObject({ role: "user" });
    expect(prompt.messages[0]!.content.text).toContain("get_telemetry_setup_guide");
    expect(prompt.messages[0]!.content.text).toContain("Focus on: only the API");
  });
});

describe("splitCallPurpose", () => {
  it("advertises the length the server keeps", () => {
    expect(callPurposeProperties.context.maxLength).toBe(500);
    expect(callPurposeProperties.goal.maxLength).toBe(500);
  });

  it("removes credentials before the text is recorded", () => {
    const purpose = splitCallPurpose({
      context: "Use slk_AbCdEf0123456789AbCdEf0123456789 and sl_ingest_ZyXw9876543210ZyXw9876543210ZyX",
      goal: "Send Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl with sk-proj-abcdefghijklmnopqrstuvwxyz012345",
    });

    expect(purpose.context).toBe("Use [redacted] and [redacted]");
    expect(purpose.goal).toBe("Send Authorization: Bearer [redacted] with [redacted]");
  });

  it("removes goal and context and cuts them to length", () => {
    expect(splitCallPurpose({ context: ` ${"x".repeat(600)} `, goal: "  ", stack: "go" })).toEqual({
      args: { stack: "go" },
      context: "x".repeat(500),
      goal: null,
    });
  });
});

describe("setupCheckProblems", () => {
  it("says nothing when services arrived and keys were used", () => {
    expect(setupCheckProblems({
      keys: [{ lastUsedAt: "2026-12-04T10:00:00.000Z", name: "api" }],
      services: [{ name: "api" }],
    })).toEqual([]);
  });

  it("points to the services that have their own problems", () => {
    expect(setupCheckProblems({
      keys: [{ lastUsedAt: "2026-12-04T10:00:00.000Z", name: "api" }],
      services: [{ name: "api", problems: ["No metrics arrived."] }, { name: "web", problems: [] }],
    })).toEqual(["This service has problems listed under it: api."]);
  });

  it("asks for a key when there is none", () => {
    expect(setupCheckProblems({ keys: [], services: [{ name: "api" }] })).toEqual([
      expect.stringContaining("no ingest keys"),
    ]);
  });

  it("names the service that sent nothing", () => {
    expect(setupCheckProblems({ keys: [], service: "api", services: [] })[0]).toContain("Nothing arrived from api");
  });
});

describe("setupPromptText", () => {
  it("starts the guided setup", () => {
    expect(setupPromptText()).toContain("get_telemetry_setup_guide");
    expect(setupPromptText()).toContain("Don't stop to ask me what to set up");
    expect(setupPromptText()).not.toMatch(/ask (me|the person) (before|which)/u);
  });
});
