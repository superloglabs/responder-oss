import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managementMcpRoutes } from "./mcp.js";
import { managementApiRoutes } from "./routes.js";

const organizationId = "15151515-1515-4515-8515-151515151515";
const userId = "21212121-2121-4121-8121-212121212121";
const apiKeyId = "31313131-3131-4131-8131-313131313131";
const token = `slk_${"a".repeat(43)}`;
const scopedToken = `slk_${"b".repeat(43)}`;

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  createScoped: vi.fn(),
}));

vi.mock("../../../../packages/core/src/db/api-keys.js", () => ({
  authenticateApiKey: mocks.authenticate,
  createScopedApiKey: mocks.createScoped,
  listApiKeys: vi.fn().mockResolvedValue([]),
  revokeApiKey: vi.fn(),
}));
vi.mock("../../../../packages/core/src/db/oauth-access-tokens.js", () => ({
  authenticateOAuthAccessToken: vi.fn(),
}));
vi.mock("../../../../packages/core/src/db/organization-capabilities.js", () => ({
  listEnabledOrganizationCapabilities: vi.fn().mockResolvedValue(["telemetry"]),
  organizationHasCapability: vi.fn().mockResolvedValue(true),
  organizationReceivesTelemetry: vi.fn().mockResolvedValue(true),
}));

const app = new Hono()
  .route("/api/v1", managementApiRoutes)
  .route("/api/mcp", managementMcpRoutes);

const principal = (scopes: string[] | null) => ({
  apiKeyId,
  apiKeyName: "Key",
  organizationId,
  role: "member",
  scopes,
  user: { email: "ash@example.com", id: userId, name: "Ash" },
});

function mcp(method: string, params: Record<string, unknown> | undefined, bearer = token) {
  return app.request("/api/mcp", {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, ...(params ? { params } : {}) }),
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
}

describe("API key scopes", () => {
  beforeEach(() => {
    mocks.authenticate.mockImplementation(async (value: string) =>
      value === scopedToken ? principal(["source_maps:write"]) : value === token ? principal(null) : null);
    mocks.createScoped.mockResolvedValue({
      key: {
        createdAt: new Date("2026-12-04T12:00:00.000Z"),
        createdBy: { email: "ash@example.com", id: userId, name: "Ash" },
        expiresAt: null,
        id: apiKeyId,
        lastUsedAt: null,
        name: "Source map upload",
        prefix: "slk_cccccccc",
        scopes: ["source_maps:write"],
      },
      token: `slk_${"c".repeat(43)}`,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("refuses a source map key on the management API with api_key_scope", async () => {
    const response = await app.request("/api/v1/telemetry/setup-check", {
      headers: { authorization: `Bearer ${scopedToken}` },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "api_key_scope" });
  });

  it("refuses a source map key on the MCP server", async () => {
    const response = await mcp("tools/list", undefined, scopedToken);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "api_key_scope" });
  });

  it("creates a key limited to source map uploads and returns the CI settings once", async () => {
    const response = await app.request("/api/v1/source-map-keys", {
      body: JSON.stringify({ name: "storefront CI" }),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(201);
    const body = await response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      environment: { SUPERLOG_API_KEY: `slk_${"c".repeat(43)}`, SUPERLOG_URL: "http://localhost:3000" },
      key: { scopes: ["source_maps:write"] },
      token: `slk_${"c".repeat(43)}`,
    });
    expect(body.upload).toEqual(expect.arrayContaining([expect.stringContaining("superlog-sourcemaps upload")]));
    expect(mocks.createScoped).toHaveBeenCalledWith({
      name: "storefront CI",
      organizationId,
      scopes: ["source_maps:write"],
      user: { email: "ash@example.com", id: userId, name: "Ash" },
    });
  });

  it("offers create_source_map_key as an MCP tool", async () => {
    const response = await mcp("tools/list", undefined);
    const { result } = await response.json() as { result: { tools: Array<{ name: string }> } };

    expect(result.tools.map((tool) => tool.name)).toContain("create_source_map_key");
  });
});
