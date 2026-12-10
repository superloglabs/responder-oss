import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managementMcpRoutes } from "./mcp.js";
import { managementApiRoutes } from "./routes.js";

const organizationId = "16161616-1616-4616-8616-161616161616";
const userId = "22222222-2222-4222-8222-222222222222";
const apiKeyId = "32323232-3232-4232-8232-323232323232";
const token = `slk_${"b".repeat(43)}`;

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  capability: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
}));

vi.mock("../../../../packages/core/src/db/api-keys.js", () => ({
  authenticateApiKey: mocks.authenticate,
  listApiKeys: vi.fn().mockResolvedValue([]),
  revokeApiKey: vi.fn(),
}));
vi.mock("../../../../packages/core/src/db/oauth-access-tokens.js", () => ({
  authenticateOAuthAccessToken: vi.fn(),
}));
vi.mock("../../../../packages/core/src/db/organization-capabilities.js", () => ({
  listEnabledOrganizationCapabilities: vi.fn().mockResolvedValue([]),
  organizationHasCapability: mocks.capability,
}));
vi.mock("../../../../packages/core/src/db/notification-emails.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getEmailNotificationSettings: mocks.get,
  saveEmailNotificationSettings: mocks.save,
}));

const app = new Hono()
  .route("/api/v1", managementApiRoutes)
  .route("/api/mcp", managementMcpRoutes);

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const response = await app.request("/api/mcp", {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/call", params: { arguments: args, name } }),
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
  const result = ((await response.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
  return { body: JSON.parse(result.content[0]!.text) as Record<string, unknown>, isError: result.isError };
}

function authenticateAs(role: string) {
  mocks.authenticate.mockResolvedValue({
    apiKeyId,
    organizationId,
    role,
    user: { email: "ash@example.com", id: userId, name: "Ash" },
  });
}

describe("email notification operations", () => {
  beforeEach(() => {
    authenticateAs("owner");
    mocks.capability.mockImplementation(async (_organization: string, capability: string) => capability === "telemetry");
    mocks.get.mockResolvedValue({ alerts: false, errorIssues: false });
    mocks.save.mockImplementation(async (_organization: string, update: object) => ({ alerts: false, errorIssues: false, ...update }));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("reads the switches over the REST API", async () => {
    const response = await app.request("/api/v1/email-notifications", { headers: { authorization: `Bearer ${token}` } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ notifications: { alerts: false, errorIssues: false } });
  });

  it("lets an owner turn one kind on and keeps the other", async () => {
    const { body } = await callTool("update_email_notifications", { alerts: true });

    expect(body).toEqual({ notifications: { alerts: true, errorIssues: false } });
    expect(mocks.save).toHaveBeenCalledWith(organizationId, { alerts: true });
  });

  it("changes the error issue switch over the REST API", async () => {
    const response = await app.request("/api/v1/email-notifications", {
      body: JSON.stringify({ errorIssues: true }),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      method: "PATCH",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ notifications: { alerts: false, errorIssues: true } });
    expect(mocks.save).toHaveBeenCalledWith(organizationId, { errorIssues: true });
  });

  it("refuses a member", async () => {
    authenticateAs("member");

    expect(await callTool("update_email_notifications", { alerts: true })).toMatchObject({
      body: { code: "admin_required" },
      isError: true,
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("is unavailable without telemetry", async () => {
    mocks.capability.mockResolvedValue(false);

    expect(await callTool("get_email_notifications")).toMatchObject({ body: { code: "telemetry_unavailable" }, isError: true });
    expect(await callTool("update_email_notifications", { errorIssues: true })).toMatchObject({
      body: { code: "telemetry_unavailable" },
      isError: true,
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
