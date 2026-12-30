import { Hono } from "hono";
import { releaseExtensionFirewall } from "../extensions.js";
import { removeVercelSourcesBeforeDisconnect } from "../telemetry/vercel-sources.js";
import { removeAwsLogSubscriptionsBeforeDisconnect, restoreAwsLogSubscriptions } from "./aws-log-subscriptions.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decryptCredentials,
  encryptCredentials,
} from "../../../../packages/core/src/credentials/encryption.js";
import {
  connectSlackTeamAccount,
  consumeIntegrationConnectionState,
  createIntegrationConnectionState,
  deleteIntegrationAccount,
  getIntegrationConnectionState,
  getOrganizationIntegrationAccount,
  getOrganizationIntegrationAccountByExternalId,
  getPendingIntegrationConnectionState,
  getPendingIntegrationRegistration,
  getRecoverableSentryIntegrationAccount,
  listConnectedSentryIntegrationAccounts,
  listOrganizationIntegrationAccounts,
  replaceIntegrationResources,
  replaceIntegrationResourcesIfCredentialsMatch,
  setCustomMcpAllowedTools,
  setIntegrationAccountStatus,
  setIntegrationAccountStatusIfCredentialsMatch,
  updateIntegrationAccountCredentials,
  updateIntegrationAccountSetup,
  updateIntegrationConnectionStateMetadata,
  upsertIntegrationAccount,
  withIntegrationAccountCredentialLease,
} from "../../../../packages/core/src/db/integrations.js";
import {
  createAwsCloudFormationTemplateUrl,
  createAwsExternalId,
  verifyAwsInvestigationRole,
} from "../../../../packages/core/src/integrations/aws.js";
import { createGcpSessionName } from "../../../../packages/core/src/integrations/gcp.js";
import {
  createGcpPkce,
  exchangeGcpOAuthCode,
  gcpAuthorizeUrl,
  listGcpProjects,
} from "../../../../packages/core/src/integrations/gcp-setup.js";
import {
  queueGcpProjectSetup,
  queueSlackConnect,
} from "../investigations/queue.js";
import {
  beginCustomMcpOAuth,
  callCustomMcpTool,
  finishCustomMcpOAuth,
  listCustomMcpToolSummaries,
  listCustomMcpTools,
  parseCustomMcpCredentials,
  validateCustomMcpUrl,
  verifyCustomMcpConnection,
} from "../../../../packages/core/src/integrations/custom-mcp.js";
import { normalizeDash0McpUrl } from "../../../../packages/core/src/integrations/dash0.js";
import {
  POSTHOG_MCP_URL,
  POSTHOG_READ_WRITE_MCP_URL,
  postHogOAuthScope,
} from "../../../../packages/core/src/integrations/posthog.js";
import { CLOUDFLARE_MCP_URL } from "../../../../packages/core/src/integrations/cloudflare.js";
import {
  createDevRevTicketWebhook,
  deleteDevRevWebhook,
  DevRevApiError,
  getDevRevOrganization,
} from "../../../../packages/core/src/integrations/devrev.js";
import {
  exchangeJiraOAuthCode,
  getJiraAccount,
  JiraApiError,
  listJiraAccessibleSites,
} from "../../../../packages/core/src/integrations/jira.js";
import {
  createLinearPkce,
  exchangeLinearOAuthCode,
  getLinearWorkspace,
  linearAuthorizeUrl,
} from "../../../../packages/core/src/integrations/linear.js";
import { BraintrustOrganizationError } from "@responder/core/integrations/braintrust";
import { braintrustAccount } from "./braintrust.js";
import { langfuseProject } from "./langfuse.js";
import { railwayConnectionProfile } from "./railway.js";
import { exchangeSlackCode, listSlackChannels } from "./slack.js";
import { startDefaultSlackThreadMode } from "../../../../packages/core/src/db/agents.js";
import { getActiveTenant } from "../tenant.js";
import { organizationHasCapability } from "../../../../packages/core/src/db/organization-capabilities.js";
import {
  customMcpConnectionMetricEvent,
  integrationRoutes,
} from "./routes.js";

vi.mock("../../../../packages/core/src/db/agents.js", () => ({
  disableAgentsWithUnavailableRepositories: vi.fn(),
  startDefaultSlackThreadMode: vi.fn(),
}));

vi.mock("../../../../packages/core/src/credentials/encryption.js", () => ({
  decryptCredentials: vi.fn(),
  encryptCredentials: vi.fn(),
}));

vi.mock("../../../../packages/core/src/db/integrations.js", () => ({
  connectSlackTeamAccount: vi.fn(),
  claimIntegrationRegistration: vi.fn(),
  consumeIntegrationConnectionState: vi.fn(),
  createIntegrationConnectionState: vi.fn(),
  deleteIntegrationAccount: vi.fn(),
  getIntegrationAccountByRegistration: vi.fn(),
  getIntegrationAccountMergedFromRegistration: vi.fn(),
  getIntegrationConnectionState: vi.fn(),
  getOrganizationIntegrationAccount: vi.fn(),
  getOrganizationIntegrationAccountByExternalId: vi.fn(),
  getPendingIntegrationConnectionState: vi.fn(),
  getPendingIntegrationRegistration: vi.fn(),
  markIntegrationAccountConnected: vi.fn(),
  getRecoverableSentryIntegrationAccount: vi.fn(),
  listConnectedSentryIntegrationAccounts: vi.fn(),
  listOrganizationIntegrationAccounts: vi.fn(),
  replaceIntegrationResources: vi.fn(),
  replaceIntegrationResourcesIfCredentialsMatch: vi.fn(),
  replaceRepositories: vi.fn(),
  setCustomMcpAllowedTools: vi.fn(),
  setIntegrationAccountStatus: vi.fn(),
  setIntegrationAccountStatusIfCredentialsMatch: vi.fn(),
  updateIntegrationAccountCredentials: vi.fn(),
  updateIntegrationAccountSetup: vi.fn(),
  updateIntegrationConnectionStateMetadata: vi.fn(),
  upsertIntegrationAccount: vi.fn(),
  withIntegrationAccountCredentialLease: vi.fn(),
}));

vi.mock("../../../../packages/core/src/integrations/aws.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../../packages/core/src/integrations/aws.js")
  >();
  return {
    ...actual,
    createAwsCloudFormationTemplateUrl: vi.fn(),
    createAwsExternalId: vi.fn(),
    verifyAwsInvestigationRole: vi.fn(),
  };
});

vi.mock("../../../../packages/core/src/integrations/gcp.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../../packages/core/src/integrations/gcp.js")
  >();
  return {
    ...actual,
    createGcpSessionName: vi.fn(),
    verifyGcpProject: vi.fn(),
  };
});

vi.mock("../../../../packages/core/src/integrations/gcp-setup.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../../packages/core/src/integrations/gcp-setup.js")
  >();
  return {
    ...actual,
    createGcpPkce: vi.fn(),
    exchangeGcpOAuthCode: vi.fn(),
    gcpAuthorizeUrl: vi.fn(),
    listGcpProjects: vi.fn(),
    revokeGcpOAuthToken: vi.fn(),
  };
});

vi.mock("../../../../packages/core/src/integrations/custom-mcp.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../../packages/core/src/integrations/custom-mcp.js")
  >();
  return {
    CustomMcpOAuthProvider: actual.CustomMcpOAuthProvider,
    McpOAuthRefreshError: actual.McpOAuthRefreshError,
    beginCustomMcpOAuth: vi.fn(),
    callCustomMcpTool: vi.fn(),
    customMcpAllowedTools: actual.customMcpAllowedTools,
    customMcpAllowedToolsSchema: actual.customMcpAllowedToolsSchema,
    finishCustomMcpOAuth: vi.fn(),
    listCustomMcpToolSummaries: vi.fn(),
    listCustomMcpTools: vi.fn(),
    parseCustomMcpCredentials: vi.fn(),
    refreshCustomMcpOAuth: vi.fn(),
    safeCustomMcpFetch: vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, init)
    ),
    validateCustomMcpUrl: vi.fn(),
    verifyCustomMcpConnection: vi.fn(),
  };
});

vi.mock("../../../../packages/core/src/integrations/dash0.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../../packages/core/src/integrations/dash0.js")
  >();
  return {
    ...actual,
    normalizeDash0McpUrl: vi.fn(),
  };
});

vi.mock("../../../../packages/core/src/integrations/jira.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../packages/core/src/integrations/jira.js")>(),
  getJiraAccount: vi.fn(),
  exchangeJiraOAuthCode: vi.fn(),
  listJiraAccessibleSites: vi.fn(),
}));
vi.mock("../../../../packages/core/src/integrations/devrev.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../packages/core/src/integrations/devrev.js")>(),
  createDevRevTicketWebhook: vi.fn(),
  deleteDevRevWebhook: vi.fn(),
  getDevRevOrganization: vi.fn(),
}));

vi.mock("../../../../packages/core/src/integrations/linear.js", () => ({
  createLinearPkce: vi.fn(),
  exchangeLinearOAuthCode: vi.fn(),
  getLinearWorkspace: vi.fn(),
  LINEAR_APP_ACTOR: "app",
  LINEAR_AUTH_VERSION: "linear_oauth_v1",
  LINEAR_MCP_URL: "https://mcp.linear.app/mcp",
  LINEAR_READONLY_MCP_URL: "https://mcp.linear.app/mcp/readonly",
  linearAuthorizeUrl: vi.fn(),
  linearDefaultClientId: () => "linear-client",
}));

vi.mock("./braintrust.js", () => ({ braintrustAccount: vi.fn() }));

vi.mock("./langfuse.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./langfuse.js")>();
  return {
    ...actual,
    langfuseProject: vi.fn(),
  };
});

vi.mock("./railway.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./railway.js")>()),
  railwayConnectionProfile: vi.fn(),
}));

vi.mock("./aws-log-subscriptions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./aws-log-subscriptions.js")>()),
  removeAwsLogSubscriptionsBeforeDisconnect: vi.fn(async () => ({ left: [], ok: true, removed: [] as string[] })),
  restoreAwsLogSubscriptions: vi.fn(async () => undefined),
}));
vi.mock("../telemetry/vercel-sources.js", () => ({
  createVercelSourceAfterConnect: vi.fn(async () => "created"),
  removeVercelSourcesBeforeDisconnect: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../extensions.js", () => ({ releaseExtensionFirewall: vi.fn(async () => ({ ok: true })) }));
vi.mock("../investigations/queue.js", () => ({
  queueGcpProjectSetup: vi.fn(),
  queueSlackConnect: vi.fn(),
}));

vi.mock("../tenant.js", () => ({
  getActiveTenant: vi.fn(),
}));

vi.mock("../../../../packages/core/src/db/organizations.js", () => ({
  getOrganizationName: vi.fn(async () => "Acme <Ops>"),
}));

vi.mock("./slack.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./slack.js")>()),
  exchangeSlackCode: vi.fn(),
  listSlackChannels: vi.fn(),
}));

vi.mock("../../../../packages/core/src/db/organization-capabilities.js", () => ({
  organizationHasCapability: vi.fn(),
}));

const app = new Hono().route("/api/integrations", integrationRoutes);
// Responder's own pages open connection links from the same origin.
const sameOrigin = { headers: { "sec-fetch-site": "same-origin" } };

const tenant = {
  ok: true as const,
  organizationId: "10000000-0000-4000-8000-000000000000",
  role: "member",
  user: {
    id: "20000000-0000-4000-8000-000000000000",
    name: "Test User",
    email: "test@example.com",
  },
};

function configureGitHub() {
  vi.stubEnv("GITHUB_APP_ID", "123");
  vi.stubEnv("GITHUB_APP_SLUG", "responder-test");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "private-key");
  vi.stubEnv("GITHUB_CLIENT_ID", "github-client");
  vi.stubEnv("GITHUB_CLIENT_SECRET", "github-secret");
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", "webhook-secret");
}

describe("integration callback routing", () => {
  beforeEach(() => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(organizationHasCapability).mockResolvedValue(true);
    vi.mocked(replaceIntegrationResourcesIfCredentialsMatch).mockResolvedValue(
      true,
    );
    vi.mocked(withIntegrationAccountCredentialLease).mockImplementation(
      async (input) => {
        const result = await input.operation("encrypted-credentials", {});
        return result.value;
      },
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("embeds the Responder callback route in Sentry connection state", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("SENTRY_APP_SLUG", "responder-test");
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client");
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(getRecoverableSentryIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: null,
      externalAccountId: "40000000-0000-4000-8000-000000000000",
      metadata: {},
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("routed-state");

    const response = await app.request("/api/integrations/sentry/start", sameOrigin);

    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("state"))
      .toBe("routed-state");
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      organizationId: "10000000-0000-4000-8000-000000000000",
      userId: "20000000-0000-4000-8000-000000000000",
      provider: "sentry",
      returnTo: undefined,
      routingUrl: "https://responder.example/api/integrations/sentry/callback",
    });
  });

  it("tries automatic Sentry recovery before fresh authorization", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("SENTRY_APP_SLUG", "responder-test");
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client");
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("fresh-state");

    const response = await app.request(
      "/api/integrations/sentry/start?mode=reconnect",
      sameOrigin,
    );

    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("state"))
      .toBe("fresh-state");
    expect(getRecoverableSentryIntegrationAccount).toHaveBeenCalledWith(
      tenant.organizationId,
    );
  });

  it("refreshes an existing connected Sentry installation before fresh authorization", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("SENTRY_APP_SLUG", "responder-test");
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client");
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    vi.mocked(getRecoverableSentryIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "encrypted-credentials",
      externalAccountId: "40000000-0000-4000-8000-000000000000",
      metadata: { organizationSlug: "example" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "old-token",
      expiresAt: "2099-01-01T00:00:00.000Z",
      installationId: "40000000-0000-4000-8000-000000000000",
      refreshToken: "old-refresh-token",
    });
    vi.mocked(encryptCredentials).mockReturnValue("refreshed-credentials");
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(
          Response.json({
            id: "1",
            token: "new-token",
            refreshToken: "new-refresh-token",
            expiresAt: "2099-01-01T01:00:00.000Z",
          }),
        )
        .mockResolvedValueOnce(
          Response.json([
            { id: "1", name: "Backend", platform: "node", slug: "backend" },
          ]),
        )
        .mockResolvedValueOnce(new Response(null, { status: 200 })),
    );

    const response = await app.request("/api/integrations/sentry/start", sameOrigin);

    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("status"))
      .toBe("connected");
    expect(createIntegrationConnectionState).not.toHaveBeenCalled();
    expect(replaceIntegrationResourcesIfCredentialsMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "refreshed-credentials",
        integrationAccountId: "30000000-0000-4000-8000-000000000000",
      }),
    );
  });

  it("falls back to fresh Sentry authorization when an old retry fails", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("SENTRY_APP_SLUG", "responder-test");
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client");
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    vi.mocked(getRecoverableSentryIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "broken-credentials",
      externalAccountId: "40000000-0000-4000-8000-000000000000",
      metadata: { organizationSlug: "example" },
    });
    vi.mocked(decryptCredentials).mockImplementation(() => {
      throw new Error("cannot decrypt");
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("fresh-state");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/sentry/start", sameOrigin);

    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("state"))
      .toBe("fresh-state");
    expect(setIntegrationAccountStatusIfCredentialsMatch).toHaveBeenCalledWith({
      encryptedCredentials: "broken-credentials",
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "sentry",
      status: "error",
    });
  });

  it("checks a connected Sentry account against the live projects API", async () => {
    vi.mocked(listConnectedSentryIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        encryptedCredentials: "encrypted-credentials",
        metadata: { organizationSlug: "example" },
      },
    ]);
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "sentry-token",
      expiresAt: "2099-01-01T00:00:00.000Z",
      installationId: "40000000-0000-4000-8000-000000000000",
      refreshToken: "sentry-refresh-token",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json([
          { id: "1", name: "Backend", platform: "node", slug: "backend" },
        ]),
      ),
    );

    const response = await app.request("/api/integrations/sentry/check", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      accounts: [
        {
          id: "30000000-0000-4000-8000-000000000000",
          resourceCount: 1,
          status: "working",
        },
      ],
    });
    expect(replaceIntegrationResourcesIfCredentialsMatch).toHaveBeenCalledWith({
      encryptedCredentials: "encrypted-credentials",
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      kind: "sentry_project",
      organizationId: tenant.organizationId,
      provider: "sentry",
      resources: [
        {
          displayName: "Backend",
          externalId: "1",
          metadata: {
            organizationSlug: "example",
            platform: "node",
            slug: "backend",
          },
        },
      ],
    });
  });

  it("recovers a revoked Sentry token during a connection check", async () => {
    vi.stubEnv("SENTRY_APP_SLUG", "responder-test");
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client");
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    vi.mocked(listConnectedSentryIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        encryptedCredentials: "encrypted-credentials",
        metadata: { organizationSlug: "example" },
      },
    ]);
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "revoked-token",
      expiresAt: "2099-01-01T00:00:00.000Z",
      installationId: "40000000-0000-4000-8000-000000000000",
      refreshToken: "revoked-refresh-token",
    });
    vi.mocked(encryptCredentials).mockReturnValue("recovered-credentials");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({
          id: "1",
          token: "recovered-token",
          refreshToken: "recovered-refresh-token",
          expiresAt: "2099-01-01T01:00:00.000Z",
        }),
      )
      .mockResolvedValueOnce(
        Response.json([
          { id: "1", name: "Backend", platform: "node", slug: "backend" },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/integrations/sentry/check", {
      method: "POST",
    });

    expect(await response.json()).toEqual({
      accounts: [
        {
          id: "30000000-0000-4000-8000-000000000000",
          resourceCount: 1,
          status: "working",
        },
      ],
    });
    expect(fetchMock.mock.calls[2]?.[1]?.headers.authorization).toMatch(
      /^Bearer /,
    );
    expect(replaceIntegrationResourcesIfCredentialsMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "recovered-credentials",
        integrationAccountId: "30000000-0000-4000-8000-000000000000",
      }),
    );
    expect(setIntegrationAccountStatusIfCredentialsMatch).not.toHaveBeenCalled();
  });

  it("discards a Sentry check superseded by reconnect", async () => {
    vi.mocked(listConnectedSentryIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        encryptedCredentials: "encrypted-credentials",
        metadata: { organizationSlug: "example" },
      },
    ]);
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "sentry-token",
      expiresAt: "2099-01-01T00:00:00.000Z",
      installationId: "40000000-0000-4000-8000-000000000000",
      refreshToken: "sentry-refresh-token",
    });
    vi.mocked(replaceIntegrationResourcesIfCredentialsMatch).mockResolvedValue(
      false,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json([
          { id: "1", name: "Backend", platform: "node", slug: "backend" },
        ]),
      ),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/sentry/check", {
      method: "POST",
    });

    expect(await response.json()).toEqual({
      accounts: [
        {
          id: "30000000-0000-4000-8000-000000000000",
          status: "unavailable",
        },
      ],
    });
  });

  it("marks a Sentry account for reconnect after a live authorization failure", async () => {
    vi.stubEnv("SENTRY_APP_SLUG", "responder-test");
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client");
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    vi.mocked(listConnectedSentryIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        encryptedCredentials: "encrypted-credentials",
        metadata: { organizationSlug: "example" },
      },
    ]);
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "expired-token",
      expiresAt: "2099-01-01T00:00:00.000Z",
      installationId: "40000000-0000-4000-8000-000000000000",
      refreshToken: "expired-refresh-token",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/sentry/check", {
      method: "POST",
    });

    expect(await response.json()).toEqual({
      accounts: [
        {
          id: "30000000-0000-4000-8000-000000000000",
          status: "needs_reconnect",
        },
      ],
    });
    expect(setIntegrationAccountStatusIfCredentialsMatch).toHaveBeenCalledWith({
      encryptedCredentials: "encrypted-credentials",
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "sentry",
      status: "error",
    });
  });

  it("does not mark a Sentry account broken during a temporary API failure", async () => {
    vi.mocked(listConnectedSentryIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        encryptedCredentials: "encrypted-credentials",
        metadata: { organizationSlug: "example" },
      },
    ]);
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "sentry-token",
      expiresAt: "2099-01-01T00:00:00.000Z",
      installationId: "40000000-0000-4000-8000-000000000000",
      refreshToken: "sentry-refresh-token",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/sentry/check", {
      method: "POST",
    });

    expect(await response.json()).toEqual({
      accounts: [
        {
          id: "30000000-0000-4000-8000-000000000000",
          status: "unavailable",
        },
      ],
    });
    expect(setIntegrationAccountStatusIfCredentialsMatch).not.toHaveBeenCalled();
  });

  it("starts Vercel's external installation flow with tenant state", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("VERCEL_INTEGRATION_SLUG", "responder");
    vi.stubEnv("VERCEL_CLIENT_ID", "vercel-client");
    vi.stubEnv("VERCEL_CLIENT_SECRET", "vercel-secret");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("routed-state");

    const response = await app.request("/api/integrations/vercel/start", sameOrigin);

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(
      "https://vercel.com/integrations/responder/new",
    );
    expect(location.searchParams.get("state")).toBe("routed-state");
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      provider: "vercel",
      returnTo: undefined,
      routingUrl: "https://responder.example/api/integrations/vercel/callback",
    });
  });

  it("asks Slack for write scopes only when the workspace is post-only", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("SLACK_CLIENT_ID", "slack-client");
    vi.stubEnv("SLACK_CLIENT_SECRET", "slack-secret");
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("slack-state");
    vi.mocked(organizationHasCapability).mockImplementation(
      async (_organizationId, capability) => capability === "slack_post_only",
    );

    const response = await app.request("/api/integrations/slack/start", sameOrigin);

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    const scopes = location.searchParams.get("scope")?.split(",") ?? [];
    expect(scopes).toEqual(expect.arrayContaining(["chat:write", "chat:write.public", "channels:read"]));
    expect(scopes).not.toContain("app_mentions:read");
    expect(scopes).not.toContain("channels:history");
    expect(scopes).not.toContain("groups:history");
    expect(scopes).not.toContain("im:history");
    expect(location.searchParams.has("user_scope")).toBe(false);
  });

  function connectSlack(options: { allowed?: boolean; userToken?: boolean } = {}) {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: null,
      metadata: {},
    });
    vi.mocked(exchangeSlackCode).mockResolvedValue({
      access_token: "xoxb-token",
      app_id: "A123",
      authed_user: options.userToken === false
        ? { id: "U123" }
        : {
          access_token: "xoxp-token",
          id: "U123",
          scope: "search:read",
          token_type: "user",
        },
      bot_user_id: "B123",
      scope: "app_mentions:read,chat:write",
      team: { id: "T123", name: "Acme" },
      token_type: "bot",
    } as never);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(connectSlackTeamAccount).mockResolvedValue(
      options.allowed === false ? null : "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(listSlackChannels).mockResolvedValue([]);
    return app.request(
      "/api/integrations/slack/callback?state=oauth-state&code=oauth-code",
    );
  }

  it("refuses a Slack team another workspace holds unless the user may connect it", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);

    const response = await connectSlack({ allowed: false });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=slack&status=error&reason=slack_team_connected_elsewhere",
    );
    expect(connectSlackTeamAccount).toHaveBeenCalledWith(expect.objectContaining({
      externalAccountId: "T123",
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
    }));
    expect(listSlackChannels).not.toHaveBeenCalled();
    expect(startDefaultSlackThreadMode).not.toHaveBeenCalled();
  });

  it("turns tag mode on when Slack connects", async () => {
    vi.mocked(startDefaultSlackThreadMode).mockResolvedValue();

    const response = await connectSlack();

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("status=connected");
    expect(startDefaultSlackThreadMode).toHaveBeenCalledWith({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
    });
  });

  it("connects a Slack install that has no user token", async () => {
    vi.mocked(startDefaultSlackThreadMode).mockResolvedValue();

    const response = await connectSlack({ userToken: false });

    expect(response.headers.get("location")).toContain("status=connected");
    expect(encryptCredentials).toHaveBeenCalledWith({
      accessToken: "xoxb-token",
      tokenType: "bot",
    });
    expect(connectSlackTeamAccount).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ userScopes: [] }),
    }));
  });

  it("keeps Slack connected when tag mode can't start", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(startDefaultSlackThreadMode).mockRejectedValue(new Error("boom"));

    const response = await connectSlack();

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("status=connected");
    expect(setIntegrationAccountStatus).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(JSON.stringify({
      error: "boom",
      event: "integration_callback_failed",
      provider: "slack tag mode",
    }));
  });

  it("queues a Slack Connect channel when the operator's Slack is set up", async () => {
    vi.stubEnv("SLACK_CONNECT_HOST_TOKEN", "xoxb-host");
    vi.mocked(startDefaultSlackThreadMode).mockResolvedValue();
    vi.mocked(queueSlackConnect).mockResolvedValue("job-id");

    const response = await connectSlack();

    expect(response.headers.get("location")).toContain("status=connected");
    expect(queueSlackConnect).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      kind: "slack_connect",
      organizationId: tenant.organizationId,
      queuedAt: expect.any(String),
      slackUserId: "U123",
      userId: tenant.user.id,
    });
  });

  it("does not queue a Slack Connect channel without the operator's Slack", async () => {
    vi.stubEnv("SLACK_CONNECT_HOST_TOKEN", "");
    vi.mocked(startDefaultSlackThreadMode).mockResolvedValue();

    const response = await connectSlack();

    expect(response.headers.get("location")).toContain("status=connected");
    expect(queueSlackConnect).not.toHaveBeenCalled();
  });

  it("keeps Slack connected when the Slack Connect job can't be queued", async () => {
    vi.stubEnv("SLACK_CONNECT_HOST_TOKEN", "xoxb-host");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(startDefaultSlackThreadMode).mockResolvedValue();
    vi.mocked(queueSlackConnect).mockRejectedValue(new Error("queue down"));

    const response = await connectSlack();

    expect(response.headers.get("location")).toContain("status=connected");
  });

  it("stores a Vercel installation and synchronizes its projects", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("VERCEL_INTEGRATION_SLUG", "responder");
    vi.stubEnv("VERCEL_CLIENT_ID", "vercel-client");
    vi.stubEnv("VERCEL_CLIENT_SECRET", "vercel-secret");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: null,
      metadata: {},
    });
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            access_token: "vercel-token",
            team_id: "team_1",
            user_id: "user-1",
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            id: "icfg_1",
            projectSelection: "selected",
            projects: ["prj-1"],
            scopes: [
              "read:deployment",
              "read:domain",
              "read:logs",
              "read:project",
            ],
            slug: "responder",
            status: "ready",
            teamId: "team_1",
          }),
        )
        .mockResolvedValueOnce(
          Response.json({ id: "team_1", name: "Acme", slug: "acme" }),
        )
        .mockResolvedValueOnce(
          Response.json({
            projects: [{ id: "prj-1", name: "web", framework: "nextjs" }],
            pagination: { next: null },
          }),
        ),
    );

    const response = await app.request(
      "/api/integrations/vercel/callback" +
        "?code=one-time-code" +
        "&configurationId=icfg_1" +
        "&teamId=team_1" +
        "&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=vercel" +
        "&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(encryptCredentials).toHaveBeenCalledWith({
      accessToken: "vercel-token",
      configurationId: "icfg_1",
      teamId: "team_1",
      userId: "user-1",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: tenant.organizationId,
        provider: "vercel",
        externalAccountId: "icfg_1",
        displayName: "Acme",
        encryptedCredentials: "encrypted-credentials",
      }),
    );
    expect(replaceIntegrationResources).toHaveBeenCalledWith(
      "30000000-0000-4000-8000-000000000000",
      "vercel_project",
      [expect.objectContaining({ externalId: "prj-1", displayName: "web" })],
    );
    expect(consumeIntegrationConnectionState).toHaveBeenCalledWith(
      "vercel",
      "connection-state",
      {
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
      },
    );
  });

  it("authenticates and consumes a Vercel denial before returning to its initiating page", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: null,
      metadata: {},
    });

    const response = await app.request(
      "/api/integrations/vercel/callback" +
        "?error=access_denied&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=vercel&status=error&reason=cancelled",
    );
    expect(consumeIntegrationConnectionState).toHaveBeenCalledWith(
      "vercel",
      "connection-state",
      {
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
      },
    );
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("consumes Vercel state before rejecting malformed callback fields", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: null,
      metadata: {},
    });

    const response = await app.request(
      "/api/integrations/vercel/callback" +
        "?configurationId=not-an-installation&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=vercel&status=error&reason=invalid_callback",
    );
    expect(consumeIntegrationConnectionState).toHaveBeenCalledWith(
      "vercel",
      "connection-state",
      {
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
      },
    );
  });

  it("rejects a Vercel callback whose team differs from the token", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("VERCEL_INTEGRATION_SLUG", "responder");
    vi.stubEnv("VERCEL_CLIENT_ID", "vercel-client");
    vi.stubEnv("VERCEL_CLIENT_SECRET", "vercel-secret");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: null,
      metadata: {},
    });
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        access_token: "vercel-token",
        team_id: "team_other",
        user_id: "user-1",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request(
      "/api/integrations/vercel/callback" +
        "?code=one-time-code&configurationId=icfg_1" +
        "&teamId=team_1&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("accepts Sentry's code-less verified-install completion redirect", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");

    const response = await app.request(
      "/api/integrations/sentry/callback" +
        "?installationId=40000000-0000-4000-8000-000000000000" +
        "&orgSlug=example" +
        "&state=responder-v1.routed-callback.one-time-nonce",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings?integration=sentry&status=finishing",
    );
    expect(consumeIntegrationConnectionState).not.toHaveBeenCalled();
  });

  it("offers GitHub App installation as the first connection flow", async () => {
    configureGitHub();
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "github",
        connectUrl: "/api/integrations/github/start?mode=install",
        configurationUrl: "/api/integrations/github/start?mode=install",
      }),
    );
  });

  it("hides Discord when automations are not enabled for the organization", async () => {
    vi.mocked(organizationHasCapability).mockResolvedValue(false);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).not.toContainEqual(
      expect.objectContaining({ id: "discord" }),
    );
  });

  it("does not expose the Discord installation route without the capability", async () => {
    vi.mocked(organizationHasCapability).mockResolvedValue(false);

    const response = await app.request("/api/integrations/discord/start", sameOrigin);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "Unknown integration provider",
    });
  });

  it("starts Linear OAuth without replacing the connected account", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("LINEAR_CLIENT_ID", "linear-client");
    vi.stubEnv("LINEAR_CLIENT_SECRET", "linear-secret");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(createLinearPkce).mockReturnValue({
      codeChallenge: "pkce-challenge",
      codeVerifier: "pkce-verifier",
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("linear-state");
    vi.mocked(linearAuthorizeUrl).mockReturnValue(
      "https://linear.app/oauth/authorize?state=linear-state",
    );

    const response = await app.request(
      "/api/integrations/linear/start?returnTo=%2Fagents%2Fnew",
      sameOrigin,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://linear.app/oauth/authorize?state=linear-state",
    );
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      provider: "linear",
      codeVerifier: "pkce-verifier",
      returnTo: "/agents/new",
      routingUrl: "https://responder.example/api/integrations/linear/callback",
    });
    expect(linearAuthorizeUrl).toHaveBeenCalledWith({
      codeChallenge: "pkce-challenge",
      redirectUri: "https://responder.example/api/integrations/linear/callback",
      state: "linear-state",
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("finishes Linear app OAuth before marking the account connected", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("LINEAR_CLIENT_ID", "linear-client");
    vi.stubEnv("LINEAR_CLIENT_SECRET", "linear-secret");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: "pkce-verifier",
      metadata: {},
    });
    vi.mocked(exchangeLinearOAuthCode).mockResolvedValue({
      accessToken: "linear-access-token",
      authType: "linear_oauth",
      expiresAt: Date.now() + 86_400_000,
      mcpUrl: "https://mcp.linear.app/mcp",
      refreshToken: "linear-refresh-token",
      scope: "read write",
      tokenType: "Bearer",
    });
    vi.mocked(getLinearWorkspace).mockResolvedValue({
      id: "linear-workspace-id",
      name: "Example Linear",
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(12);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-connected-oauth");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/linear/callback?state=linear-state&code=linear-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=linear&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(exchangeLinearOAuthCode).toHaveBeenCalledWith({
      authorizationCode: "linear-code",
      codeVerifier: "pkce-verifier",
      redirectUri: "https://responder.example/api/integrations/linear/callback",
    });
    expect(verifyCustomMcpConnection).toHaveBeenCalledWith({
      accessToken: "linear-access-token",
      mcpUrl: "https://mcp.linear.app/mcp/readonly",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "Example Linear",
        externalAccountId: "linear-workspace-id",
        metadata: expect.objectContaining({
          actor: "app",
          clientId: "linear-client",
          mentionable: true,
        }),
        provider: "linear",
        status: "connected",
      }),
    );
    expect(getOrganizationIntegrationAccount).not.toHaveBeenCalled();
  });

  it("requires the same Responder identity to finish Linear account linking", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue({
      ...tenant,
      user: {
        ...tenant.user,
        id: "20000000-0000-4000-8000-000000000099",
      },
    });
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: "pkce-verifier",
      metadata: {},
    });

    const response = await app.request(
      "/api/integrations/linear/callback?state=linear-state&code=linear-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=linear&status=error&reason=invalid_state",
    );
    expect(exchangeLinearOAuthCode).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("does not consume Linear connection state without a Responder session", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue({
      ok: false,
      error: "Unauthorized",
      status: 401,
    });

    const response = await app.request(
      "/api/integrations/linear/callback?state=linear-state&code=linear-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=linear&status=error&reason=invalid_state",
    );
    expect(consumeIntegrationConnectionState).not.toHaveBeenCalled();
    expect(exchangeLinearOAuthCode).not.toHaveBeenCalled();
  });

  it.each([
    [
      "axiom",
      "/api/integrations/axiom/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "custom_mcp",
      "/api/integrations/custom_mcp/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "linear",
      "/api/integrations/linear/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "clickstack",
      "/api/integrations/clickstack/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "sentry",
      "/api/integrations/sentry/callback?state=oauth-state&code=oauth-code" +
        "&installationId=40000000-0000-4000-8000-000000000000&orgSlug=example",
    ],
    [
      "slack",
      "/api/integrations/slack/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "discord",
      "/api/integrations/discord/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "supabase",
      "/api/integrations/supabase/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "github",
      "/api/integrations/github/callback?state=oauth-state&code=oauth-code",
    ],
    [
      "vercel",
      "/api/integrations/vercel/callback?state=oauth-state&code=oauth-code" +
        "&configurationId=icfg_1",
    ],
  ])("rejects a %s callback completed by a different Responder identity", async (
    provider,
    callbackUrl,
  ) => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: "20000000-0000-4000-8000-000000000099",
      returnTo: "/agents/new",
      codeVerifier: "pkce-verifier",
      metadata: {},
    });

    const response = await app.request(callbackUrl);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `https://responder.example/settings?integration=${provider}` +
        "&status=error&reason=invalid_state",
    );
    expect(consumeIntegrationConnectionState).toHaveBeenCalledWith(
      provider,
      "oauth-state",
      {
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
      },
    );
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("offers GitHub authorization when an installation already exists", async () => {
    configureGitHub();
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        provider: "github",
        externalAccountId: "12345",
        displayName: "example",
        status: "connected",
        metadata: {},
        updatedAt: new Date("2026-08-02T17:00:00Z"),
        resourceCount: 2,
      },
    ]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "github",
        connectUrl: "/api/integrations/github/start",
        configurationUrl: "/api/integrations/github/start?mode=install",
      }),
    );
  });

  it("asks Linear connections made as a person or without mentions to reconnect", async () => {
    vi.stubEnv("LINEAR_CLIENT_ID", "linear-client");
    vi.stubEnv("LINEAR_CLIENT_SECRET", "linear-secret");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    const linearAccount = {
      provider: "linear" as const,
      status: "connected" as const,
      updatedAt: new Date("2026-10-02T09:00:00Z"),
      resourceCount: 0,
    };
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([
      {
        ...linearAccount,
        id: "30000000-0000-4000-8000-000000000001",
        externalAccountId: "person-workspace",
        displayName: "Person",
        metadata: { authVersion: "linear_oauth_v1" },
      },
      {
        ...linearAccount,
        id: "30000000-0000-4000-8000-000000000002",
        externalAccountId: "app-workspace",
        displayName: "App",
        metadata: { actor: "app", authVersion: "linear_oauth_v1" },
      },
      {
        ...linearAccount,
        id: "30000000-0000-4000-8000-000000000003",
        externalAccountId: "mentionable-workspace",
        displayName: "Mentionable",
        metadata: {
          actor: "app",
          authVersion: "linear_oauth_v1",
          mentionable: true,
        },
      },
    ]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    const linear = body.integrations.find(
      (integration: { id: string }) => integration.id === "linear",
    );
    expect(linear.state).toBe("connected");
    expect(linear.accounts).toEqual([
      expect.objectContaining({ displayName: "Person", reconnectRecommended: true }),
      expect.objectContaining({ displayName: "App", reconnectRecommended: true }),
      expect.not.objectContaining({ reconnectRecommended: true }),
    ]);
  });

  it("offers automatic Sentry recovery when an account already exists", async () => {
    vi.stubEnv("SENTRY_APP_SLUG", "responder-test");
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client");
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        provider: "sentry",
        externalAccountId: "40000000-0000-4000-8000-000000000000",
        displayName: "example",
        status: "error",
        metadata: { organizationSlug: "example" },
        updatedAt: new Date("2026-08-18T08:38:21Z"),
        resourceCount: 2,
      },
    ]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "sentry",
        connectUrl: "/api/integrations/sentry/start",
      }),
    );
  });

  it("reports a misconfigured GitHub client without logging provider details", async () => {
    configureGitHub();
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: null,
      metadata: {},
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          error: "incorrect_client_credentials",
          error_description: "The client secret was rejected",
        }),
      ),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/github/callback" +
        "?code=one-time-code" +
        "&installation_id=12345" +
        "&setup_action=install" +
        "&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=github" +
        "&status=error" +
        "&reason=integration_misconfigured",
    );
    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        error:
          "GitHub OAuth token exchange failed: incorrect_client_credentials",
        event: "integration_callback_failed",
        provider: "github",
      }),
    );
    expect(errorLog).not.toHaveBeenCalledWith(
      expect.stringContaining("The client secret was rejected"),
    );
  });

  it("resumes a pending GitHub flow when GitHub drops the setup state", async () => {
    configureGitHub();
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getPendingIntegrationConnectionState).mockResolvedValue({
      metadata: { source: "onboarding" },
      returnTo: "/agents/new",
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("fresh-state");
    vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/github/callback" +
        "?code=untrusted-code" +
        "&installation_id=12345" +
        "&setup_action=update",
    );

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(
      "https://github.com/login/oauth/authorize",
    );
    expect(location.searchParams.get("state")).toBe("fresh-state");
    expect(getPendingIntegrationConnectionState).toHaveBeenCalledWith("github", {
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
    });
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      metadata: { installationId: 12345, source: "onboarding" },
      organizationId: tenant.organizationId,
      provider: "github",
      returnTo: "/agents/new",
      routingUrl: "https://responder.example/api/integrations/github/callback",
      userId: tenant.user.id,
    });
    expect(consumeIntegrationConnectionState).not.toHaveBeenCalled();
  });

  it("rejects a GitHub setup callback without state when no flow is pending", async () => {
    configureGitHub();
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getPendingIntegrationConnectionState).mockResolvedValue(null);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/github/callback" +
        "?code=untrusted-code" +
        "&installation_id=12345" +
        "&setup_action=update",
    );

    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=github&status=error&reason=invalid_state",
    );
    expect(createIntegrationConnectionState).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: "github_setup_callback_without_state",
        outcome: "no_pending_flow",
      }),
    );
  });

  it("rejects a GitHub callback without state or installation", async () => {
    configureGitHub();
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/github/callback?code=untrusted-code",
    );

    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=github&status=error&reason=invalid_state",
    );
    expect(getActiveTenant).not.toHaveBeenCalled();
    expect(createIntegrationConnectionState).not.toHaveBeenCalled();
  });

  it("offers the Datadog API key connection endpoint", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "datadog",
        connectUrl: "/api/integrations/datadog/connect",
      }),
    );
  });

  it("offers the Axiom OAuth connection endpoint", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "axiom",
        connectUrl: "/api/integrations/axiom/start",
      }),
    );
  });

  it("offers the Upstash account connection endpoint", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "upstash",
        connectUrl: "/api/integrations/upstash/connect",
      }),
    );
  });

  it("offers the Langfuse project connection endpoint", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "langfuse",
        connectUrl: "/api/integrations/langfuse/connect",
      }),
    );
  });

  it("offers the Supabase project connection endpoint", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "supabase",
        connectUrl: "/api/integrations/supabase/connect",
      }),
    );
  });

  it("offers custom MCP connections", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "custom_mcp",
        connectUrl: "/api/integrations/custom-mcp/connect",
      }),
    );
  });

  it("prepares AWS quick create with a presigned S3 template", async () => {
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(createAwsExternalId).mockReturnValue(
      "responder_abcdefghijklmnopqrstuvwxyz1234567890",
    );
    vi.mocked(createAwsCloudFormationTemplateUrl).mockResolvedValue(
      "https://responder-templates.s3.eu-west-3.amazonaws.com/responder-aws-access.yaml?X-Amz-Signature=test",
    );
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-aws-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({ accountId: "123456789012" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.accountId).toBe("30000000-0000-4000-8000-000000000000");
    expect(body.cloudFormationUrl).toContain("#/stacks/create/review?");
    expect(body.cloudFormationUrl).toContain(
      encodeURIComponent(
        "https://responder-templates.s3.eu-west-3.amazonaws.com/responder-aws-access.yaml?X-Amz-Signature=test",
      ),
    );
    expect(body.template).toContain("AIOpsAssistantPolicy");
    expect(body.template).toContain(
      "Default: 'arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker'",
    );
    expect(body.template).toContain(
      "Default: 'responder_abcdefghijklmnopqrstuvwxyz1234567890'",
    );
    expect(body.cloudFormationUrl).not.toContain("ngrok");
    expect(encryptCredentials).toHaveBeenCalledWith({
      accountId: "123456789012",
      externalId: "responder_abcdefghijklmnopqrstuvwxyz1234567890",
      roleArn:
        "arn:aws:iam::123456789012:role/ResponderInvestigationRole",
    });
  });

  it("reuses an existing connected AWS role without rotating its external ID", async () => {
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue({
      encryptedCredentials: "existing-encrypted-credentials",
      id: "30000000-0000-4000-8000-000000000000",
      metadata: {},
      status: "connected",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accountId: "123456789012",
      externalId: "responder_existing_external_id_1234567890",
      roleArn: "arn:aws:iam::123456789012:role/ResponderInvestigationRole",
    });
    vi.mocked(createAwsCloudFormationTemplateUrl).mockResolvedValue(null);

    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({ accountId: "123456789012" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.accountId).toBe("30000000-0000-4000-8000-000000000000");
    expect(body.template).toContain(
      "Default: 'responder_existing_external_id_1234567890'",
    );
    expect(createAwsExternalId).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("replaces unreadable AWS credentials so the connection can recover", async () => {
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue({
      encryptedCredentials: "unreadable-credentials",
      id: "30000000-0000-4000-8000-000000000000",
      metadata: {},
      status: "connected",
    });
    vi.mocked(decryptCredentials).mockImplementation(() => {
      throw new Error("Unable to decrypt credentials");
    });
    vi.mocked(createAwsExternalId).mockReturnValue(
      "responder_replacement_external_id_1234567890",
    );
    vi.mocked(encryptCredentials).mockReturnValue("replacement-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(createAwsCloudFormationTemplateUrl).mockResolvedValue(null);

    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({ accountId: "123456789012" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "replacement-credentials",
        status: "pending",
      }),
    );
  });

  it("keeps template download available without S3 configuration", async () => {
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(createAwsExternalId).mockReturnValue(
      "responder_abcdefghijklmnopqrstuvwxyz1234567890",
    );
    vi.mocked(createAwsCloudFormationTemplateUrl).mockResolvedValue(null);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-aws-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({ accountId: "123456789012" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      cloudFormationUrl: null,
      template: expect.stringContaining("ResponderInvestigationRole"),
    });
  });

  it("prepares one-click AWS setup without an account ID", async () => {
    const topicArn = "arn:aws:sns:eu-west-3:111122223333:ResponderAwsRegistration";
    vi.stubEnv("AWS_INTEGRATION_REGISTRATION_TOPIC_ARN", topicArn);
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );
    vi.mocked(getPendingIntegrationRegistration).mockResolvedValue(null);
    vi.mocked(createAwsExternalId).mockReturnValue(
      "responder_abcdefghijklmnopqrstuvwxyz1234567890",
    );
    vi.mocked(createAwsCloudFormationTemplateUrl).mockResolvedValue(
      "https://responder-templates.s3.eu-west-3.amazonaws.com/responder-aws-access.yaml?X-Amz-Signature=test",
    );
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-registration");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({ returnTo: "/signal/setup/telemetry/aws" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.accountId).toBe("30000000-0000-4000-8000-000000000000");
    const cloudFormationUrl = new URL(body.cloudFormationUrl);
    expect(cloudFormationUrl.origin).toBe("https://eu-west-3.console.aws.amazon.com");
    expect(cloudFormationUrl.searchParams.get("region")).toBe("eu-west-3");
    expect(
      new URLSearchParams(cloudFormationUrl.hash.split("?")[1]).get(
        "param_RegistrationTopicArn",
      ),
    ).toBe(topicArn);
    // The download can be deployed in any region, so it leaves the topic out.
    expect(body.template).not.toContain(topicArn);
    expect(encryptCredentials).toHaveBeenCalledWith({
      externalId: "responder_abcdefghijklmnopqrstuvwxyz1234567890",
      registration: true,
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "encrypted-registration",
        externalAccountId: expect.stringMatching(/^registration:[0-9a-f]{64}$/),
        organizationId: tenant.organizationId,
        provider: "aws",
        status: "pending",
      }),
    );
    expect(getOrganizationIntegrationAccountByExternalId).not.toHaveBeenCalled();
  });

  it("reuses the organization's open one-click AWS setup", async () => {
    vi.stubEnv(
      "AWS_INTEGRATION_REGISTRATION_TOPIC_ARN",
      "arn:aws:sns:eu-west-3:111122223333:ResponderAwsRegistration",
    );
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );
    vi.mocked(getPendingIntegrationRegistration).mockResolvedValue({
      encryptedCredentials: "encrypted-registration",
      id: "30000000-0000-4000-8000-000000000000",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      externalId: "responder_existing_external_id_1234567890",
      registration: true,
    });
    vi.mocked(createAwsCloudFormationTemplateUrl).mockResolvedValue(null);

    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      accountId: "30000000-0000-4000-8000-000000000000",
      cloudFormationUrl: null,
    });
    expect(body.template).toContain(
      "Default: 'responder_existing_external_id_1234567890'",
    );
    expect(getPendingIntegrationRegistration).toHaveBeenCalledWith({
      externalAccountIdPrefix: "registration:",
      organizationId: tenant.organizationId,
      provider: "aws",
    });
    expect(createAwsExternalId).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("reports one-click AWS setup as unavailable without a registration topic", async () => {
    vi.stubEnv("AWS_INTEGRATION_REGISTRATION_TOPIC_ARN", "");
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );

    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({ returnTo: "/signal/setup/telemetry/aws" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "One-click AWS setup is not available in this region",
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("still rejects an invalid AWS account ID", async () => {
    const response = await app.request("/api/integrations/aws/connect", {
      body: JSON.stringify({ accountId: "1234" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(400);
    expect(getPendingIntegrationRegistration).not.toHaveBeenCalled();
  });

  it("accepts AWS registration deliveries without a session", async () => {
    const response = await app.request("/api/integrations/aws/registrations", {
      body: "not json",
      headers: { "content-type": "text/plain; charset=UTF-8" },
      method: "POST",
    });

    expect(response.status).toBe(400);
    expect(getActiveTenant).not.toHaveBeenCalled();
  });

  it("verifies the customer role before connecting AWS", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      encryptedCredentials: "encrypted-aws-credentials",
      id: "30000000-0000-4000-8000-000000000000",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accountId: "123456789012",
      externalId: "responder_abcdefghijklmnopqrstuvwxyz1234567890",
      roleArn:
        "arn:aws:iam::123456789012:role/ResponderInvestigationRole",
    });
    vi.mocked(verifyAwsInvestigationRole).mockResolvedValue(undefined);
    vi.mocked(setIntegrationAccountStatus).mockResolvedValue(undefined);

    const response = await app.request("/api/integrations/aws/verify", {
      body: JSON.stringify({
        integrationAccountId: "30000000-0000-4000-8000-000000000000",
        returnTo: "/agents/new",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(verifyAwsInvestigationRole).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "123456789012" }),
    );
    expect(setIntegrationAccountStatus).toHaveBeenCalledWith(
      "30000000-0000-4000-8000-000000000000",
      "connected",
    );
    await expect(response.json()).resolves.toMatchObject({
      redirectUrl:
        "https://responder.example/agents/new?integration=aws&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    });
  });

  it("starts Google OAuth for a one-time GCP project setup", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv(
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker",
    );
    vi.stubEnv("GCP_OAUTH_CLIENT_ID", "gcp-client");
    vi.stubEnv("GCP_OAUTH_CLIENT_SECRET", "gcp-secret");
    vi.mocked(createGcpPkce).mockReturnValue({
      codeChallenge: "pkce-challenge",
      codeVerifier: "pkce-verifier",
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("gcp-state");
    vi.mocked(gcpAuthorizeUrl).mockReturnValue(
      "https://accounts.google.com/o/oauth2/v2/auth?state=gcp-state",
    );

    const response = await app.request(
      "/api/integrations/gcp/start?returnTo=%2Fagents%2Fnew",
      sameOrigin,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth?state=gcp-state",
    );
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      provider: "gcp",
      codeVerifier: "pkce-verifier",
      returnTo: "/agents/new",
      routingUrl: "https://responder.example/api/integrations/gcp/callback",
    });
    expect(gcpAuthorizeUrl).toHaveBeenCalledWith({
      codeChallenge: "pkce-challenge",
      redirectUri: "https://responder.example/api/integrations/gcp/callback",
      state: "gcp-state",
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("offers the projects visible to the Google account after OAuth", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    const projects = [
      { name: "Northwind", projectId: "northwind-prod", projectNumber: "123456789012" },
    ];
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: "pkce-verifier",
      metadata: {},
    });
    vi.mocked(exchangeGcpOAuthCode).mockResolvedValue({
      accessToken: "google-token",
      expiresAt: Date.now() + 3_600_000,
    });
    vi.mocked(listGcpProjects).mockResolvedValue(projects);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-selection");
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("selection-state");

    const response = await app.request(
      "/api/integrations/gcp/callback?code=auth-code&state=gcp-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings?integration=gcp&status=select_project&selection_state=selection-state",
    );
    expect(exchangeGcpOAuthCode).toHaveBeenCalledWith({
      authorizationCode: "auth-code",
      codeVerifier: "pkce-verifier",
      redirectUri: "https://responder.example/api/integrations/gcp/callback",
    });
    expect(encryptCredentials).toHaveBeenCalledWith({
      accessToken: "google-token",
      projects,
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("starts a background setup job for the chosen project", async () => {
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: null,
      metadata: { encryptedCredentials: "encrypted-selection" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "google-token",
      projects: [
        { name: "Northwind", projectId: "northwind-prod", projectNumber: "123456789012" },
      ],
    });
    vi.mocked(createGcpSessionName).mockReturnValue(
      "responder-gcp-abcdefghijklmnopqrstuvwxyz123456",
    );
    vi.mocked(encryptCredentials).mockImplementation((value) =>
      "accessToken" in (value as object) ? "encrypted-token" : "encrypted-connection"
    );
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(updateIntegrationAccountSetup).mockResolvedValue(true);
    vi.mocked(queueGcpProjectSetup).mockResolvedValue("job-id");

    const unauthorized = await app.request("/api/integrations/gcp/select-project", {
      body: JSON.stringify({ projectIds: ["northwind-prod", "someone-else"], selectionState: "selection-state" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(unauthorized.status).toBe(403);
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    expect(queueGcpProjectSetup).not.toHaveBeenCalled();

    const response = await app.request("/api/integrations/gcp/select-project", {
      body: JSON.stringify({ projectIds: ["northwind-prod"], selectionState: "selection-state" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accounts: [{
        accountId: "30000000-0000-4000-8000-000000000000",
        projectId: "northwind-prod",
        setup: { status: "running", step: "starting" },
      }],
    });
    expect(encryptCredentials).toHaveBeenCalledWith({
      projectId: "northwind-prod",
      projectNumber: "123456789012",
      sessionName: "responder-gcp-abcdefghijklmnopqrstuvwxyz123456",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "GCP · northwind-prod",
        externalAccountId: "northwind-prod",
        provider: "gcp",
        status: "pending",
      }),
    );
    expect(encryptCredentials).toHaveBeenCalledWith({ accessToken: "google-token" });
    const setup = vi.mocked(updateIntegrationAccountSetup).mock.calls[0]![0];
    expect(setup).toMatchObject({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      setup: { status: "running", step: "starting" },
    });
    expect(queueGcpProjectSetup).toHaveBeenCalledWith(expect.objectContaining({
      encryptedAccessToken: "encrypted-token",
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      kind: "gcp_project_setup",
      organizationId: tenant.organizationId,
      runId: setup.setup.runId,
      userId: tenant.user.id,
    }));
  });

  it("starts one setup per chosen project and marks them all running before queueing", async () => {
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: null,
      metadata: { encryptedCredentials: "encrypted-selection" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "google-token",
      projects: [
        { name: "Northwind", projectId: "northwind-prod", projectNumber: "123456789012" },
        { name: "Northwind staging", projectId: "northwind-staging", projectNumber: "223456789012" },
        { name: "Other", projectId: "other-project", projectNumber: "323456789012" },
      ],
    });
    vi.mocked(createGcpSessionName).mockReturnValue(
      "responder-gcp-abcdefghijklmnopqrstuvwxyz123456",
    );
    vi.mocked(encryptCredentials).mockReturnValue("encrypted");
    vi.mocked(upsertIntegrationAccount)
      .mockResolvedValueOnce("30000000-0000-4000-8000-000000000001")
      .mockResolvedValueOnce("30000000-0000-4000-8000-000000000002");
    const order: string[] = [];
    vi.mocked(updateIntegrationAccountSetup).mockImplementation(async (input) => {
      order.push(`${input.setup.status}:${input.integrationAccountId}`);
      return true;
    });
    vi.mocked(queueGcpProjectSetup).mockImplementation(async (job) => {
      order.push(`queue:${job.integrationAccountId}`);
      if (job.integrationAccountId.endsWith("2")) throw new Error("queue down");
      return "job-id";
    });

    const response = await app.request("/api/integrations/gcp/select-project", {
      body: JSON.stringify({
        projectIds: ["northwind-prod", "northwind-staging", "northwind-prod"],
        selectionState: "selection-state",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accounts: [
        {
          accountId: "30000000-0000-4000-8000-000000000001",
          projectId: "northwind-prod",
          setup: { status: "running" },
        },
        {
          accountId: "30000000-0000-4000-8000-000000000002",
          projectId: "northwind-staging",
          setup: { status: "failed" },
        },
      ],
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledTimes(2);
    expect(order).toEqual([
      "running:30000000-0000-4000-8000-000000000001",
      "running:30000000-0000-4000-8000-000000000002",
      "queue:30000000-0000-4000-8000-000000000001",
      "queue:30000000-0000-4000-8000-000000000002",
      "failed:30000000-0000-4000-8000-000000000002",
    ]);
  });

  it("marks a new GCP account as failed when its setup cannot be queued", async () => {
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: null,
      metadata: { encryptedCredentials: "encrypted-selection" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessToken: "google-token",
      projects: [
        { name: "Northwind", projectId: "northwind-prod", projectNumber: "123456789012" },
      ],
    });
    vi.mocked(createGcpSessionName).mockReturnValue(
      "responder-gcp-abcdefghijklmnopqrstuvwxyz123456",
    );
    vi.mocked(encryptCredentials).mockReturnValue("encrypted");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(updateIntegrationAccountSetup).mockResolvedValue(true);
    vi.mocked(queueGcpProjectSetup).mockRejectedValue(new Error("queue down"));

    const response = await app.request("/api/integrations/gcp/select-project", {
      body: JSON.stringify({ projectIds: ["northwind-prod"], selectionState: "selection-state" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(502);
    expect(updateIntegrationAccountSetup).toHaveBeenLastCalledWith(
      expect.objectContaining({
        integrationAccountId: "30000000-0000-4000-8000-000000000000",
        setup: expect.objectContaining({ status: "failed" }),
        status: "error",
      }),
    );
  });

  it("reports a GCP setup whose worker stopped as failed", async () => {
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      encryptedCredentials: "encrypted-connection",
      id: "30000000-0000-4000-8000-000000000000",
      metadata: {
        setup: {
          round: 4,
          runId: "40000000-0000-4000-8000-000000000000",
          startedAt: new Date(Date.now() - 25 * 60 * 1_000).toISOString(),
          status: "running",
          step: "granting_access",
          updatedAt: new Date(Date.now() - 24 * 60 * 1_000).toISOString(),
        },
      },
      status: "pending",
    });

    const response = await app.request(
      "/api/integrations/gcp/30000000-0000-4000-8000-000000000000/setup",
    );

    await expect(response.json()).resolves.toMatchObject({
      message: expect.stringMatching(/stopped before it finished/u),
      status: "failed",
    });
  });

  it("reports background GCP setup progress for the organization's account", async () => {
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      encryptedCredentials: "encrypted-connection",
      id: "30000000-0000-4000-8000-000000000000",
      metadata: {
        projectNumber: "123456789012",
        setup: {
          runId: "40000000-0000-4000-8000-000000000000",
          startedAt: new Date(Date.now() - 60_000).toISOString(),
          status: "running",
          step: "granting_access",
          updatedAt: "2026-10-01T16:01:00.000Z",
        },
      },
      status: "pending",
    });

    const response = await app.request(
      "/api/integrations/gcp/30000000-0000-4000-8000-000000000000/setup",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "running",
      step: "granting_access",
      updatedAt: "2026-10-01T16:01:00.000Z",
    });
    expect(getOrganizationIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "gcp",
    });
  });

  it("removes one GCP project account without touching other providers", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({ status: "removed" });

    const response = await app.request(
      "/api/integrations/gcp/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ removed: true });
    expect(deleteIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "gcp",
    });
  });

  it("refuses to remove a GCP project that an automation still uses", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({
      automationNames: ["Triage Cloud Run errors"],
      status: "in_use",
    });

    const response = await app.request(
      "/api/integrations/gcp/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error:
        'This project is used by the automation "Triage Cloud Run errors". Remove it from that automation first.',
    });
  });

  it("deletes an AWS connection's log subscriptions only once nothing else blocks the removal", async () => {
    const id = "30000000-0000-4000-8000-000000000000";
    const remove = () => app.request(`/api/integrations/aws/accounts/${id}`, { method: "DELETE" });
    const target = { integrationAccountId: id, organizationId: tenant.organizationId, provider: "aws" };

    vi.mocked(deleteIntegrationAccount).mockResolvedValueOnce({ automationNames: ["Nightly triage"], status: "in_use" });
    expect((await remove()).status).toBe(409);
    expect(deleteIntegrationAccount).toHaveBeenCalledWith({ ...target, dryRun: true });
    expect(removeAwsLogSubscriptionsBeforeDisconnect).not.toHaveBeenCalled();

    vi.mocked(removeAwsLogSubscriptionsBeforeDisconnect).mockResolvedValueOnce({ error: "Superlog could not remove the log subscriptions in us-east-1", ok: false });
    vi.mocked(deleteIntegrationAccount).mockResolvedValueOnce({ status: "removable" });
    const blocked = await remove();
    expect(blocked.status).toBe(409);
    await expect(blocked.json()).resolves.toEqual({ error: "Superlog could not remove the log subscriptions in us-east-1" });
    expect(deleteIntegrationAccount).toHaveBeenCalledTimes(2);

    vi.mocked(deleteIntegrationAccount).mockResolvedValueOnce({ status: "removable" }).mockResolvedValueOnce({ status: "removed" });
    const removed = await remove();
    expect(removed.status).toBe(200);
    expect(removeAwsLogSubscriptionsBeforeDisconnect).toHaveBeenCalledWith({ integrationAccountId: id, organizationId: tenant.organizationId });
    expect(deleteIntegrationAccount).toHaveBeenLastCalledWith(target);
    // The subscriptions go before the connection does.
    const cleanupOrder = vi.mocked(removeAwsLogSubscriptionsBeforeDisconnect).mock.invocationCallOrder.at(-1)!;
    const deleteOrder = vi.mocked(deleteIntegrationAccount).mock.invocationCallOrder.at(-1)!;
    expect(cleanupOrder).toBeLessThan(deleteOrder);
    expect(restoreAwsLogSubscriptions).not.toHaveBeenCalled();
  });

  it("puts an AWS connection's subscriptions back when it becomes used during the removal", async () => {
    const id = "30000000-0000-4000-8000-000000000000";
    vi.mocked(removeAwsLogSubscriptionsBeforeDisconnect).mockResolvedValueOnce({ left: [], ok: true, removed: ["eu-west-1"] });
    vi.mocked(deleteIntegrationAccount)
      .mockResolvedValueOnce({ status: "removable" })
      .mockResolvedValueOnce({ automationNames: ["Nightly triage"], status: "in_use" });
    const response = await app.request(`/api/integrations/aws/accounts/${id}`, { method: "DELETE" });
    expect(response.status).toBe(409);
    expect(restoreAwsLogSubscriptions).toHaveBeenCalledWith({ integrationAccountId: id, organizationId: tenant.organizationId, regions: ["eu-west-1"] });
  });

  it("offers the AWS template for review, with the Firewall role when asked", async () => {
    const plain = await app.request("/api/integrations/aws/cloudformation-template");
    expect(plain.headers.get("content-disposition")).toContain('"responder-aws-access.yaml"');
    expect(await plain.text()).not.toContain("ResponderFirewallRole");
    const firewall = await app.request("/api/integrations/aws/cloudformation-template?firewall=true");
    expect(firewall.headers.get("content-disposition")).toContain('"responder-aws-access-firewall.yaml"');
    expect(await firewall.text()).toContain("RoleName: ResponderFirewallRole");
  });

  it("keeps an AWS connection when Firewall's rule cannot be removed", async () => {
    const id = "30000000-0000-4000-8000-000000000000";
    vi.mocked(removeAwsLogSubscriptionsBeforeDisconnect).mockResolvedValue({ left: [], ok: true, removed: ["eu-west-1"] });
    vi.mocked(deleteIntegrationAccount).mockReset().mockResolvedValue({ status: "removable" });
    vi.mocked(releaseExtensionFirewall).mockResolvedValueOnce({ error: "AWS denied the change", ok: false });
    const refused = await app.request(`/api/integrations/aws/accounts/${id}`, { method: "DELETE" });
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toEqual({ error: "AWS denied the change" });
    vi.mocked(releaseExtensionFirewall).mockRejectedValueOnce(new Error("unreachable"));
    expect((await app.request(`/api/integrations/aws/accounts/${id}`, { method: "DELETE" })).status).toBe(409);
    // Only the checks ran, and the subscriptions were put back both times.
    expect(vi.mocked(deleteIntegrationAccount).mock.calls.every(([call]) => call.dryRun)).toBe(true);
    expect(restoreAwsLogSubscriptions).toHaveBeenCalledTimes(2);
  });

  it("removes Firewall's rules before a Vercel connection's drains, and keeps the connection when it cannot", async () => {
    const id = "30000000-0000-4000-8000-000000000000";
    const key = { integrationAccountId: id, organizationId: tenant.organizationId };
    const remove = () => app.request(`/api/integrations/vercel/accounts/${id}`, { method: "DELETE" });
    vi.mocked(deleteIntegrationAccount).mockReset().mockResolvedValue({ status: "removable" });
    vi.mocked(removeVercelSourcesBeforeDisconnect).mockClear();
    vi.mocked(releaseExtensionFirewall).mockResolvedValueOnce({ error: "Vercel did not answer", ok: false });
    const refused = await remove();
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toEqual({ error: "Vercel did not answer" });
    vi.mocked(releaseExtensionFirewall).mockRejectedValueOnce(new Error("unreachable"));
    const unreachable = await remove();
    expect(unreachable.status).toBe(409);
    await expect(unreachable.json()).resolves.toEqual({ error: "Superlog could not remove Firewall's rule from this team's projects. Try again." });
    expect(removeVercelSourcesBeforeDisconnect).not.toHaveBeenCalled();
    expect(vi.mocked(deleteIntegrationAccount).mock.calls.every(([call]) => call.dryRun)).toBe(true);

    vi.mocked(deleteIntegrationAccount).mockResolvedValueOnce({ status: "removable" }).mockResolvedValueOnce({ status: "removed" });
    expect((await remove()).status).toBe(200);
    expect(releaseExtensionFirewall).toHaveBeenLastCalledWith(key);
    expect(removeVercelSourcesBeforeDisconnect).toHaveBeenCalledWith(key);
    expect(vi.mocked(releaseExtensionFirewall).mock.invocationCallOrder.at(-1)!)
      .toBeLessThan(vi.mocked(removeVercelSourcesBeforeDisconnect).mock.invocationCallOrder.at(-1)!);
  });

  it("removes a Signal source's connection for its own provider only", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({ status: "removed" });

    const response = await app.request(
      "/api/integrations/datadog/accounts/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ removed: true });
    expect(deleteIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "datadog",
    });
  });

  it("removes an Axiom connection from Signal setup", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({ status: "removed" });

    const response = await app.request(
      "/api/integrations/axiom/accounts/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    expect(deleteIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "axiom",
    });
  });

  it("removes a Langfuse connection from Signal setup", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({ status: "removed" });

    const response = await app.request(
      "/api/integrations/langfuse/accounts/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    expect(deleteIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "langfuse",
    });
  });

  it("removes a Braintrust connection from Signal setup", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({ status: "removed" });

    const response = await app.request(
      "/api/integrations/braintrust/accounts/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    expect(deleteIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "braintrust",
    });
  });

  it("explains which automations keep a connection from being removed", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({
      automationNames: ["Nightly triage", "Sentry follow-up"],
      status: "in_use",
    });

    const response = await app.request(
      "/api/integrations/sentry/accounts/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error:
        'This connection is used by the automations "Nightly triage", "Sentry follow-up". Remove it from those automations first.',
    });
  });

  it("keeps a Linear connection that ticket records use and says to reconnect it", async () => {
    vi.mocked(deleteIntegrationAccount).mockResolvedValue({ status: "has_linear_tickets" });

    const response = await app.request(
      "/api/integrations/linear/accounts/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Linear ticket records use this connection, so it can't be removed. Reconnect it instead.",
    });
  });

  it("keeps connections Signal setup does not manage out of the removal route", async () => {
    const github = await app.request(
      "/api/integrations/github/accounts/30000000-0000-4000-8000-000000000000",
      { method: "DELETE" },
    );
    const invalid = await app.request("/api/integrations/datadog/accounts/not-a-uuid", { method: "DELETE" });

    expect(github.status).toBe(404);
    expect(invalid.status).toBe(400);
    expect(deleteIntegrationAccount).not.toHaveBeenCalled();
  });

  it("lists what each connected account is without its credentials", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([
      {
        id: "30000000-0000-4000-8000-000000000000",
        provider: "datadog",
        externalAccountId: "datadog-org",
        displayName: "Acme",
        status: "connected",
        metadata: { mcpUrl: "https://mcp.datadoghq.com", site: "datadoghq.com", siteName: "US1", userHandle: "ash@acme.com" },
        updatedAt: new Date("2026-11-07T10:00:00Z"),
        resourceCount: 0,
      },
    ]);

    const response = await app.request("/api/integrations");

    const body = await response.json();
    const datadog = body.integrations.find((integration: { id: string }) => integration.id === "datadog");
    expect(datadog.accounts).toEqual([
      expect.objectContaining({
        details: { site: "datadoghq.com", siteName: "US1", userHandle: "ash@acme.com" },
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain("mcp.datadoghq.com");
  });

  it("starts Supabase OAuth with a server-generated project discovery scope", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://api.supabase.com/v1/oauth/authorize?state=oauth-state",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const response = await app.request("/api/integrations/supabase/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accessMode: "read_only",
        returnTo: "/agents/new",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      redirectUrl: "https://api.supabase.com/v1/oauth/authorize?state=oauth-state",
    });
    const mcpUrl =
      "https://mcp.supabase.com/mcp?features=account&read_only=true";
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      organizationId: tenant.organizationId,
      provider: "supabase",
      returnTo: "/agents/new",
      routingUrl:
        "https://responder.example/api/integrations/supabase/callback",
      userId: tenant.user.id,
    });
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl,
      redirectUrl:
        "https://responder.example/api/integrations/supabase/callback",
    });
    expect(updateIntegrationConnectionStateMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: tenant.organizationId,
        provider: "supabase",
        state: "oauth-state",
        userId: tenant.user.id,
      }),
    );
  });

  it("discovers and automatically connects a sole Supabase project", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      metadata: { encryptedCredentials: "encrypted-pending-credentials" },
      codeVerifier: null,
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessMode: "read_only",
      authType: "oauth",
      mcpUrl: "https://mcp.supabase.com/mcp?features=account&read_only=true",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: { access_token: "oauth-access-token", token_type: "bearer" },
    });
    vi.mocked(callCustomMcpTool).mockResolvedValue({
      projects: [{
        id: "project-id",
        ref: "abcdefghijklmnopqrst",
        organization_id: "organization-id",
        organization_slug: "acme",
        name: "Production",
        status: "ACTIVE_HEALTHY",
        created_at: "2026-09-01T00:00:00Z",
        region: "eu-west-1",
      }],
    });
    vi.mocked(listCustomMcpTools).mockResolvedValue([
      "get_logs",
      "execute_sql",
      "list_extensions",
      "list_tables",
      "apply_migration",
    ]);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-final-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/supabase/callback?code=authorization-code&state=oauth-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new?integration=supabase&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(callCustomMcpTool).toHaveBeenCalledWith({
      accessToken: "oauth-access-token",
      mcpUrl: "https://mcp.supabase.com/mcp?features=account&read_only=true",
      name: "list_projects",
    });
    expect(listCustomMcpTools).toHaveBeenCalledWith({
      accessToken: "oauth-access-token",
      mcpUrl:
        "https://mcp.supabase.com/mcp?project_ref=abcdefghijklmnopqrst&features=debugging%2Cdatabase&read_only=true",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName:
          "Production (abcdefghijklmnopqrst) · Logs and read-only data",
        encryptedCredentials: "encrypted-final-credentials",
        externalAccountId: "abcdefghijklmnopqrst:read_only",
        organizationId: tenant.organizationId,
        provider: "supabase",
        status: "connected",
      }),
    );
  });

  it("keeps OAuth server-side while the user chooses among Supabase projects", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      metadata: { encryptedCredentials: "encrypted-pending-credentials" },
      codeVerifier: null,
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessMode: "logs",
      authType: "oauth",
      mcpUrl: "https://mcp.supabase.com/mcp?features=account&read_only=true",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: { access_token: "oauth-access-token", token_type: "bearer" },
    });
    vi.mocked(callCustomMcpTool).mockResolvedValue({
      projects: [
        {
          ref: "abcdefghijklmnopqrst",
          organization_id: "organization-id",
          organization_slug: "acme",
          name: "Production",
        },
        {
          ref: "zyxwvutsrqponmlkjihg",
          organization_id: "organization-id",
          organization_slug: "acme",
          name: "Staging",
        },
      ],
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("selection-state");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-selection");

    const response = await app.request(
      "/api/integrations/supabase/callback?code=authorization-code&state=oauth-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings?integration=supabase&status=select_project&selection_state=selection-state",
    );
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      metadata: { encryptedCredentials: "encrypted-selection" },
      organizationId: tenant.organizationId,
      provider: "supabase",
      returnTo: "/settings",
      userId: tenant.user.id,
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("returns and connects only a project saved in the Supabase selection state", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    const selection = {
      accessMode: "logs",
      authType: "oauth",
      mcpUrl: "https://mcp.supabase.com/mcp?features=account&read_only=true",
      oauth: { tokens: { access_token: "oauth-access-token" } },
      projects: [
        {
          ref: "abcdefghijklmnopqrst",
          organizationId: "organization-id",
          organizationSlug: "acme",
          name: "Production",
        },
        {
          ref: "zyxwvutsrqponmlkjihg",
          organizationId: "organization-id",
          organizationSlug: "acme",
          name: "Staging",
        },
      ],
    };
    const connectionState = {
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      metadata: { encryptedCredentials: "encrypted-selection" },
      codeVerifier: null,
    };
    vi.mocked(getIntegrationConnectionState).mockResolvedValue(connectionState);
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue(connectionState);
    vi.mocked(decryptCredentials).mockReturnValue(selection);

    const projectsResponse = await app.request(
      "/api/integrations/supabase/projects?state=selection-state",
    );
    expect(projectsResponse.status).toBe(200);
    await expect(projectsResponse.json()).resolves.toEqual({
      accessMode: "logs",
      projects: selection.projects,
    });

    vi.mocked(listCustomMcpTools).mockResolvedValue(["get_logs"]);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-final-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    const selectResponse = await app.request(
      "/api/integrations/supabase/select-project",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectRef: "abcdefghijklmnopqrst",
          selectionState: "selection-state",
        }),
      },
    );
    expect(selectResponse.status).toBe(200);
    await expect(selectResponse.json()).resolves.toEqual({
      redirectUrl:
        "https://responder.example/settings?integration=supabase&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    });
  });

  it("rejects a Supabase project that was not returned by OAuth discovery", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      metadata: { encryptedCredentials: "encrypted-selection" },
      codeVerifier: null,
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessMode: "logs",
      authType: "oauth",
      mcpUrl: "https://mcp.supabase.com/mcp?features=account&read_only=true",
      oauth: { tokens: { access_token: "oauth-access-token" } },
      projects: [
        {
          ref: "abcdefghijklmnopqrst",
          organizationId: "organization-id",
          organizationSlug: "acme",
          name: "Production",
        },
        {
          ref: "zyxwvutsrqponmlkjihg",
          organizationId: "organization-id",
          organizationSlug: "acme",
          name: "Staging",
        },
      ],
    });

    const response = await app.request(
      "/api/integrations/supabase/select-project",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectRef: "unauthorizedproj1234",
          selectionState: "selection-state",
        }),
      },
    );

    expect(response.status).toBe(403);
    expect(listCustomMcpTools).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("validates and encrypts a custom MCP API token", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(validateCustomMcpUrl).mockResolvedValue(
      new URL("https://mcp.example.com/mcp"),
    );
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(7);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    const metricLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/custom-mcp/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        apiToken: "secret-token",
        authType: "api_token",
        displayName: "Production metrics",
        mcpUrl: "https://mcp.example.com/mcp",
        returnTo: "/agents/new",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accountId: "30000000-0000-4000-8000-000000000000",
      redirectUrl:
        "https://responder.example/agents/new?integration=custom_mcp&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    });
    expect(verifyCustomMcpConnection).toHaveBeenCalledWith({
      accessToken: "secret-token",
      mcpUrl: "https://mcp.example.com/mcp",
    });
    expect(encryptCredentials).toHaveBeenCalledWith({
      apiToken: "secret-token",
      authType: "api_token",
      mcpUrl: "https://mcp.example.com/mcp",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "Production metrics",
        externalAccountId: "https://mcp.example.com/mcp",
        organizationId: tenant.organizationId,
        provider: "custom_mcp",
      }),
    );
    expect(metricLog.mock.calls.flat().join(" ")).toContain(
      '"outcome":"connected"',
    );
  });

  it("keeps a custom MCP server's tool list when it is reconnected", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(validateCustomMcpUrl).mockResolvedValue(
      new URL("https://mcp.example.com/mcp"),
    );
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue({
      encryptedCredentials: "encrypted-credentials",
      id: "30000000-0000-4000-8000-000000000000",
      metadata: { allowedTools: ["list_orders"], authType: "api_token" },
      status: "connected",
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(2);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/custom-mcp/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        apiToken: "new-token",
        authType: "api_token",
        displayName: "Production metrics",
        mcpUrl: "https://mcp.example.com/mcp",
      }),
    });

    expect(response.status).toBe(200);
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          allowedTools: ["list_orders"],
          authType: "api_token",
          mcpUrl: "https://mcp.example.com/mcp",
          toolCount: 2,
        },
      }),
    );
  });

  it("lists a custom MCP server's tools with the connection's tool list", async () => {
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      encryptedCredentials: "encrypted-credentials",
      id: "30000000-0000-4000-8000-000000000000",
      metadata: { allowedTools: ["list_orders"] },
      status: "connected",
    });
    vi.mocked(decryptCredentials).mockReturnValue({});
    vi.mocked(parseCustomMcpCredentials).mockReturnValue({
      apiToken: "secret-token",
      authType: "api_token",
      mcpUrl: "https://mcp.example.com/mcp",
    });
    vi.mocked(listCustomMcpToolSummaries).mockResolvedValue([
      { name: "list_orders", readOnly: true },
      { description: "Refunds an order", name: "refund_order", readOnly: false },
    ]);

    const response = await app.request(
      "/api/integrations/custom-mcp/30000000-0000-4000-8000-000000000000/tools",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      allowedTools: ["list_orders"],
      tools: [
        { name: "list_orders", readOnly: true },
        { description: "Refunds an order", name: "refund_order", readOnly: false },
      ],
    });
    expect(listCustomMcpToolSummaries).toHaveBeenCalledWith({
      accessToken: "secret-token",
      mcpUrl: "https://mcp.example.com/mcp",
    });
  });

  it("saves or clears a custom MCP connection's tool list", async () => {
    vi.mocked(setCustomMcpAllowedTools).mockResolvedValue(true);
    const accountPath =
      "/api/integrations/custom-mcp/30000000-0000-4000-8000-000000000000/tools";

    const limited = await app.request(accountPath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowedTools: ["search", "list_orders", "search"] }),
    });
    expect(limited.status).toBe(200);
    await expect(limited.json()).resolves.toEqual({
      allowedTools: ["list_orders", "search"],
    });
    expect(setCustomMcpAllowedTools).toHaveBeenLastCalledWith({
      allowedTools: ["list_orders", "search"],
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
    });

    const cleared = await app.request(accountPath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowedTools: null }),
    });
    expect(cleared.status).toBe(200);
    await expect(cleared.json()).resolves.toEqual({ allowedTools: null });
    expect(setCustomMcpAllowedTools).toHaveBeenLastCalledWith({
      allowedTools: null,
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
    });

    const invalid = await app.request(accountPath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowedTools: [""] }),
    });
    expect(invalid.status).toBe(400);

    vi.mocked(setCustomMcpAllowedTools).mockResolvedValue(false);
    const missing = await app.request(accountPath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowedTools: ["search"] }),
    });
    expect(missing.status).toBe(404);
  });

  it("logs a useful custom MCP failure without echoing remote secrets", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(validateCustomMcpUrl).mockResolvedValue(
      new URL("https://mcp.example.com/mcp"),
    );
    vi.mocked(verifyCustomMcpConnection).mockRejectedValue(
      new Error("remote response echoed secret-token"),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const metricLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/custom-mcp/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        apiToken: "secret-token",
        authType: "api_token",
        displayName: "Production metrics",
        mcpUrl: "https://mcp.example.com/mcp",
      }),
    });

    expect(response.status).toBe(502);
    const logged = errorLog.mock.calls.flat().join(" ");
    expect(logged).toContain('"message":"Error"');
    expect(logged).not.toContain("secret-token");
    expect(metricLog.mock.calls.flat().join(" ")).toContain(
      '"outcome":"verify_failed"',
    );
  });

  it("counts invalid custom MCP connection requests", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    const metricLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/custom-mcp/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_token" }),
    });

    expect(response.status).toBe(400);
    expect(metricLog.mock.calls.flat().join(" ")).toContain(
      '"outcome":"validation_failed"',
    );
  });

  it("starts custom MCP OAuth with tenant-bound state", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(validateCustomMcpUrl).mockResolvedValue(
      new URL("https://mcp.example.com/mcp"),
    );
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://auth.example.com/authorize?state=oauth-state",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationAccountCredentials).mockResolvedValue(true);
    const metricLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/custom-mcp/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authType: "oauth",
        displayName: "Production metrics",
        mcpUrl: "https://mcp.example.com/mcp",
        returnTo: "/agents/new",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      redirectUrl: "https://auth.example.com/authorize?state=oauth-state",
    });
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      provider: "custom_mcp",
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
      }),
      returnTo: "/agents/new",
      routingUrl: "https://responder.example/api/integrations/custom_mcp/callback",
    });
    expect(updateIntegrationAccountCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        integrationAccountId: "30000000-0000-4000-8000-000000000000",
        organizationId: tenant.organizationId,
        provider: "custom_mcp",
        status: "pending",
      }),
    );
    expect(metricLog.mock.calls.flat().join(" ")).toContain(
      '"outcome":"oauth_started"',
    );
  });

  it("logs the account ID when custom MCP OAuth setup fails", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(validateCustomMcpUrl).mockResolvedValue(
      new URL("https://mcp.example.com/mcp"),
    );
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockRejectedValue(new Error("OAuth failed"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/custom-mcp/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authType: "oauth",
        displayName: "Production metrics",
        mcpUrl: "https://mcp.example.com/mcp",
      }),
    });

    expect(response.status).toBe(502);
    expect(errorLog.mock.calls.flat().join(" ")).toContain(
      '"accountId":"30000000-0000-4000-8000-000000000000"',
    );
  });

  it("builds a low-cardinality CloudWatch counter event", () => {
    expect(customMcpConnectionMetricEvent("connected", 123)).toEqual({
      _aws: {
        Timestamp: 123,
        CloudWatchMetrics: [
          {
            Dimensions: [["outcome"]],
            Metrics: [{ Name: "custom_mcp.connection.total", Unit: "Count" }],
            Namespace: "Responder",
          },
        ],
      },
      outcome: "connected",
      "custom_mcp.connection.total": 1,
    });
  });

  it("finishes custom MCP OAuth for the account bound to state", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      metadata: {},
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
      }),
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "encrypted-pending-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({ pending: true });
    vi.mocked(parseCustomMcpCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: "https://mcp.example.com/mcp",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: { access_token: "oauth-access-token", token_type: "bearer" },
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(4);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-final-credentials");
    vi.mocked(updateIntegrationAccountCredentials).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/custom_mcp/callback?code=authorization-code&state=oauth-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new?integration=custom_mcp&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(getOrganizationIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "custom_mcp",
    });
    expect(finishCustomMcpOAuth).toHaveBeenCalledWith({
      authorizationCode: "authorization-code",
      mcpUrl: "https://mcp.example.com/mcp",
      oauth: { codeVerifier: "pkce-verifier" },
      redirectUrl:
        "https://responder.example/api/integrations/custom_mcp/callback",
    });
    expect(updateIntegrationAccountCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "encrypted-final-credentials",
        integrationAccountId: "30000000-0000-4000-8000-000000000000",
        organizationId: tenant.organizationId,
        provider: "custom_mcp",
        status: "connected",
      }),
    );
  });

  it("logs an expired custom MCP OAuth state before redirecting", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue(null);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/custom_mcp/callback?code=authorization-code&state=expired-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings?integration=custom_mcp&status=error&reason=invalid_state",
    );
    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        event: "integration_oauth_state_invalid",
        provider: "custom_mcp",
        reason: "missing_or_expired",
      }),
    );
  });

  it("logs a failed custom MCP OAuth state lookup before redirecting", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockRejectedValue(
      new Error("Database unavailable"),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/custom_mcp/callback?code=authorization-code&state=oauth-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings?integration=custom_mcp&status=error&reason=connection_failed",
    );
    expect(errorLog.mock.calls.flat().join(" ")).toContain(
      '"event":"custom_mcp_connection_failed"',
    );
  });

  it("logs a failed OAuth account status update and preserves the redirect", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      metadata: {},
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
      }),
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "encrypted-pending-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({ pending: true });
    vi.mocked(parseCustomMcpCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: "https://mcp.example.com/mcp",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockRejectedValue(new Error("OAuth failed"));
    vi.mocked(setIntegrationAccountStatus).mockRejectedValue(
      new Error("Database unavailable"),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/custom_mcp/callback?code=authorization-code&state=oauth-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new?integration=custom_mcp&status=error&reason=connection_failed",
    );
    expect(errorLog.mock.calls.flat().join(" ")).toContain(
      '"event":"custom_mcp_status_update_failed"',
    );
    expect(errorLog.mock.calls.flat().join(" ")).toContain(
      '"accountId":"30000000-0000-4000-8000-000000000000"',
    );
    expect(errorLog.mock.calls.map(([entry]) => String(entry))).toEqual([
      expect.stringContaining('"event":"custom_mcp_connection_failed"'),
      expect.stringContaining('"event":"custom_mcp_status_update_failed"'),
    ]);
  });

  it("counts an OAuth callback connection verification failure", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      metadata: {},
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
      }),
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "encrypted-pending-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({ pending: true });
    vi.mocked(parseCustomMcpCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: "https://mcp.example.com/mcp",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: { access_token: "oauth-access-token", token_type: "bearer" },
    });
    vi.mocked(verifyCustomMcpConnection).mockRejectedValue(
      new Error("Connection refused"),
    );
    vi.mocked(setIntegrationAccountStatus).mockResolvedValue(undefined);
    const metricLog = vi.spyOn(console, "info").mockImplementation(() => {});
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/custom_mcp/callback?code=authorization-code&state=oauth-state",
    );

    expect(response.status).toBe(302);
    expect(metricLog.mock.calls.flat().join(" ")).toContain(
      '"outcome":"verify_failed"',
    );
    const connectionError = errorLog.mock.calls
      .flat()
      .map(String)
      .find((entry) => entry.includes('"event":"custom_mcp_connection_failed"'));
    expect(connectionError).toContain(
      '"accountId":"30000000-0000-4000-8000-000000000000"',
    );
  });

  it("offers the ClickStack credential connection endpoint", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "clickstack",
        connectUrl: "/api/integrations/clickstack/connect",
      }),
    );
  });

  it("validates and encrypts Datadog API credentials", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: {
          id: "user-1",
          attributes: {
            handle: "operator@example.com",
            name: "Operator",
            service_account: false,
          },
          relationships: { org: { data: { id: "org-1" } } },
        },
        included: [
          { id: "org-1", type: "orgs", attributes: { name: "Example EU" } },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/integrations/datadog/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        apiKey: "api-key",
        applicationKey: "application-key",
        returnTo: "/agents/new",
        site: "datadoghq.eu",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accountId: "30000000-0000-4000-8000-000000000000",
      redirectUrl:
        "https://responder.example/agents/new?integration=datadog&status=connected",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.datadoghq.eu/api/v2/current_user",
      expect.objectContaining({
        headers: expect.objectContaining({
          "dd-api-key": "api-key",
          "dd-application-key": "application-key",
        }),
      }),
    );
    expect(encryptCredentials).toHaveBeenCalledWith({
      authType: "api_keys",
      apiKey: "api-key",
      applicationKey: "application-key",
      datacenter: "EU1",
      mcpUrl: "https://mcp.datadoghq.eu/v1/mcp",
      site: "datadoghq.eu",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "encrypted-credentials",
        externalAccountId: "org-1",
        organizationId: tenant.organizationId,
        provider: "datadog",
      }),
    );
  });

  it("starts Axiom hosted MCP OAuth", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue(
      null as never,
    );
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://axiom.example/authorize",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/axiom/start?returnTo=%2Fagents%2Fnew",
      sameOrigin,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://axiom.example/authorize",
    );
    expect(createIntegrationConnectionState).toHaveBeenCalledWith({
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        preserveExistingAccount: false,
      }),
      organizationId: tenant.organizationId,
      provider: "axiom",
      returnTo: "/agents/new",
      routingUrl: "https://responder.example/api/integrations/axiom/callback",
      userId: tenant.user.id,
    });
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl: "https://mcp.axiom.co/mcp",
      redirectUrl: "https://responder.example/api/integrations/axiom/callback",
    });
    expect(updateIntegrationConnectionStateMetadata).toHaveBeenCalledWith({
      metadata: { encryptedCredentials: "encrypted-credentials" },
      organizationId: tenant.organizationId,
      provider: "axiom",
      state: "oauth-state",
      userId: tenant.user.id,
    });
  });

  it("keeps a connected Axiom account active while reconnecting", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "working-credentials",
      metadata: {},
      status: "connected",
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockRejectedValue(new Error("OAuth failed"));

    const response = await app.request("/api/integrations/axiom/start", sameOrigin);

    expect(response.status).toBe(302);
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    expect(updateIntegrationAccountCredentials).not.toHaveBeenCalled();
    expect(setIntegrationAccountStatus).not.toHaveBeenCalled();
  });

  it("finishes Axiom OAuth and stores the encrypted MCP session", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        preserveExistingAccount: false,
      }),
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "encrypted-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: "https://mcp.axiom.co/mcp",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: { access_token: "oauth-access-token", token_type: "bearer" },
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(18);
    vi.mocked(encryptCredentials).mockReturnValue("updated-credentials");
    vi.mocked(updateIntegrationAccountCredentials).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/axiom/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=axiom&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(finishCustomMcpOAuth).toHaveBeenCalledWith({
      authorizationCode: "oauth-code",
      mcpUrl: "https://mcp.axiom.co/mcp",
      oauth: { codeVerifier: "pkce-verifier" },
      redirectUrl: "https://responder.example/api/integrations/axiom/callback",
    });
    expect(updateIntegrationAccountCredentials).toHaveBeenCalledWith({
      encryptedCredentials: "updated-credentials",
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "axiom",
      status: "connected",
    });
  });

  it("does not disable a connected Axiom account when reconnect is cancelled", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        preserveExistingAccount: true,
      }),
      metadata: { encryptedCredentials: "pending-credentials" },
    });

    const response = await app.request(
      "/api/integrations/axiom/callback?state=oauth-state&error=access_denied",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=axiom&status=error&reason=cancelled",
    );
    expect(setIntegrationAccountStatus).not.toHaveBeenCalled();
  });

  it("does not describe an Axiom provider failure as a cancellation", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        preserveExistingAccount: false,
      }),
      metadata: { encryptedCredentials: "pending-credentials" },
    });

    const response = await app.request(
      "/api/integrations/axiom/callback?state=oauth-state&error=invalid_target",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=axiom&status=error&reason=connection_failed",
    );
  });

  it("starts Dash0 OAuth for the organization MCP endpoint", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(normalizeDash0McpUrl).mockResolvedValue(
      "https://mcp.eu-west-1.aws.dash0.com/mcp",
    );
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://auth.dash0.com/authorize",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationAccountCredentials).mockResolvedValue(true);

    const response = await app.request("/api/integrations/dash0/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mcpUrl: "https://mcp.eu-west-1.aws.dash0.com/mcp",
        returnTo: "/agents/new",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      redirectUrl: "https://auth.dash0.com/authorize",
    });
    expect(createIntegrationConnectionState).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: tenant.organizationId,
        provider: "dash0",
        returnTo: "/agents/new",
        routingUrl: "https://responder.example/api/integrations/dash0/callback",
        userId: tenant.user.id,
      }),
    );
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl: "https://mcp.eu-west-1.aws.dash0.com/mcp",
      redirectUrl: "https://responder.example/api/integrations/dash0/callback",
    });
  });

  it("finishes Dash0 OAuth and preserves its webhook secret", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        externalAccountId: "40000000-0000-4000-8000-000000000000",
      }),
      metadata: {},
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "pending-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: "https://mcp.eu-west-1.aws.dash0.com/mcp",
      oauth: { codeVerifier: "pkce-verifier" },
      webhookSecret: "s".repeat(43),
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: {
        access_token: "oauth-access-token",
        token_type: "bearer",
      },
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(12);
    vi.mocked(encryptCredentials).mockReturnValue("connected-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/dash0/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=dash0&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(encryptCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        oauth: expect.objectContaining({
          tokens: expect.objectContaining({ access_token: "oauth-access-token" }),
        }),
        webhookSecret: "s".repeat(43),
      }),
    );
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "Dash0",
        provider: "dash0",
        status: "connected",
      }),
    );
  });

  it("returns the authenticated Dash0 webhook configuration", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "connected-credentials",
      metadata: {},
      status: "connected",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: "https://mcp.eu-west-1.aws.dash0.com/mcp",
      oauth: { tokens: { access_token: "access-token" } },
      webhookSecret: "s".repeat(43),
    });

    const response = await app.request(
      "/api/integrations/dash0/30000000-0000-4000-8000-000000000000/webhook-config",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      authorization: `Bearer ${"s".repeat(43)}`,
      webhookUrl:
        "https://responder.example/api/webhooks/dash0/30000000-0000-4000-8000-000000000000",
    });
  });

  it("starts PostHog OAuth against the fixed read-only MCP endpoint", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://us.posthog.com/oauth/authorize",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/posthog/start?returnTo=%2Fagents%2Fnew",
      sameOrigin,
    );

    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://us.posthog.com/oauth/authorize",
    );
    expect(createIntegrationConnectionState).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: tenant.organizationId,
        provider: "posthog",
        returnTo: "/agents/new",
        routingUrl: "https://responder.example/api/integrations/posthog/callback",
        userId: tenant.user.id,
      }),
    );
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl: POSTHOG_MCP_URL,
      redirectUrl: "https://responder.example/api/integrations/posthog/callback",
      scope: postHogOAuthScope("read_only"),
    });
    expect(encryptCredentials).toHaveBeenLastCalledWith(
      expect.objectContaining({
        accessLevel: "read_only",
        authType: "oauth",
        mcpUrl: POSTHOG_MCP_URL,
        oauth: { codeVerifier: "pkce-verifier" },
      }),
    );
  });

  it("starts read-write PostHog OAuth against the read-write MCP endpoint", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://us.posthog.com/oauth/authorize",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/posthog/start?returnTo=%2Fautomations%2Fnew&mode=read_write",
      sameOrigin,
    );

    expect(response.status).toBe(302);
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl: POSTHOG_READ_WRITE_MCP_URL,
      redirectUrl: "https://responder.example/api/integrations/posthog/callback",
      scope: postHogOAuthScope("read_write"),
    });
    expect(encryptCredentials).toHaveBeenLastCalledWith(
      expect.objectContaining({
        accessLevel: "read_write",
        mcpUrl: POSTHOG_READ_WRITE_MCP_URL,
      }),
    );
  });

  it("starts Signal PostHog OAuth read-only with Signal's scopes", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://us.posthog.com/oauth/authorize",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/posthog/start?returnTo=%2Fsignal%2Fsetup%2Fposthog&mode=signal",
      sameOrigin,
    );

    expect(response.status).toBe(302);
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl: POSTHOG_MCP_URL,
      redirectUrl: "https://responder.example/api/integrations/posthog/callback",
      scope: postHogOAuthScope("signal"),
    });
    expect(encryptCredentials).toHaveBeenLastCalledWith(
      expect.objectContaining({ accessLevel: "read_only", mcpUrl: POSTHOG_MCP_URL }),
    );
  });

  it("finishes read-write PostHog OAuth as a separate read-write connection", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/automations/new",
      codeVerifier: JSON.stringify({
        externalAccountId: "40000000-0000-4000-8000-000000000000",
      }),
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessLevel: "read_write",
      authType: "oauth",
      mcpUrl: POSTHOG_READ_WRITE_MCP_URL,
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: { access_token: "oauth-access-token", token_type: "bearer" },
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(40);
    vi.mocked(encryptCredentials).mockReturnValue("connected-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/posthog/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(verifyCustomMcpConnection).toHaveBeenCalledWith({
      accessToken: "oauth-access-token",
      mcpUrl: POSTHOG_READ_WRITE_MCP_URL,
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "PostHog · read-write",
        metadata: expect.objectContaining({ accessLevel: "read_write" }),
        provider: "posthog",
        status: "connected",
      }),
    );
  });

  it("finishes PostHog OAuth", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        externalAccountId: "40000000-0000-4000-8000-000000000000",
      }),
      metadata: {},
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "pending-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: POSTHOG_MCP_URL,
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: {
        access_token: "oauth-access-token",
        token_type: "bearer",
      },
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(14);
    vi.mocked(encryptCredentials).mockReturnValue("connected-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/posthog/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=posthog&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(finishCustomMcpOAuth).toHaveBeenCalledWith({
      authorizationCode: "oauth-code",
      mcpUrl: POSTHOG_MCP_URL,
      oauth: { codeVerifier: "pkce-verifier" },
      redirectUrl: "https://responder.example/api/integrations/posthog/callback",
    });
    expect(encryptCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        oauth: expect.objectContaining({
          tokens: expect.objectContaining({ access_token: "oauth-access-token" }),
        }),
      }),
    );
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "PostHog",
        provider: "posthog",
        status: "connected",
      }),
    );
  });

  it("starts Cloudflare OAuth with only the identity scopes", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://mcp.cloudflare.com/authorize",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/cloudflare/start?returnTo=%2Fautomations%2Fnew",
      sameOrigin,
    );

    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://mcp.cloudflare.com/authorize");
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl: CLOUDFLARE_MCP_URL,
      redirectUrl: "https://responder.example/api/integrations/cloudflare/callback",
      scope: "user:read account:read offline_access",
    });
    expect(updateIntegrationConnectionStateMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { encryptedCredentials: "encrypted-credentials" },
        provider: "cloudflare",
        state: "oauth-state",
      }),
    );
  });

  it("finishes Cloudflare OAuth as the Cloudflare user and keeps the accounts", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/automations/new",
      codeVerifier: null,
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: CLOUDFLARE_MCP_URL,
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: {
        access_token: "oauth-access-token",
        scope: "user:read account:read offline_access workers-observability.read zone.read",
        token_type: "bearer",
      },
    });
    vi.mocked(callCustomMcpTool).mockImplementation(async ({ name }) =>
      name === "whoami"
        ? { email: "ops@acme.example", id: "user:cf-user-1" }
        : [{ id: "a1", name: "Acme" }, { id: "b2", name: "Acme Staging" }]
    );
    vi.mocked(encryptCredentials).mockReturnValue("connected-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/cloudflare/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/automations/new" +
        "?integration=cloudflare&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(decryptCredentials).toHaveBeenCalledWith("pending-credentials");
    expect(callCustomMcpTool).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "oauth-access-token", mcpUrl: CLOUDFLARE_MCP_URL, name: "whoami" }),
    );
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "ops@acme.example · 2 accounts",
        encryptedCredentials: "connected-credentials",
        externalAccountId: "user:cf-user-1",
        metadata: expect.objectContaining({
          accounts: [{ id: "a1", name: "Acme" }, { id: "b2", name: "Acme Staging" }],
          email: "ops@acme.example",
        }),
        provider: "cloudflare",
        status: "connected",
      }),
    );
  });

  it("starts Railway OAuth with redeploy access when asked", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://backboard.railway.com/oauth/auth",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const redeploy = await app.request(
      "/api/integrations/railway/start?mode=redeploy&returnTo=%2Fsettings%2Ftag-mode",
      sameOrigin,
    );
    const readOnly = await app.request("/api/integrations/railway/start?mode=admin", sameOrigin);

    expect(redeploy.status).toBe(302);
    expect(readOnly.status).toBe(302);
    expect(redeploy.headers.get("location")).toBe("https://backboard.railway.com/oauth/auth");
    // Both ask for member access, which Railway needs to read logs; the mode
    // decides whether runs may redeploy.
    expect(vi.mocked(beginCustomMcpOAuth).mock.calls.map(([input]) => input.scope)).toEqual([
      "openid email profile offline_access workspace:member",
      "openid email profile offline_access workspace:member",
    ]);
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith(expect.objectContaining({
      clientMetadataUrl: "https://responder.example/api/integrations/railway/client-metadata.json",
      mcpUrl: "https://backboard.railway.com",
      redirectUrl: "https://responder.example/api/integrations/railway/callback",
    }));
    expect(vi.mocked(encryptCredentials).mock.calls.map(([credentials]) => (credentials as { accessLevel: string }).accessLevel))
      .toEqual(["redeploy", "read_only"]);
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("serves the Railway client metadata document at its client ID", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");

    const response = await app.request("/api/integrations/railway/client-metadata.json");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      client_id: "https://responder.example/api/integrations/railway/client-metadata.json",
      client_name: "Superlog",
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: ["https://responder.example/api/integrations/railway/callback"],
      token_endpoint_auth_method: "none",
    });
  });

  it("finishes Railway OAuth and keeps the shared workspaces", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings/tag-mode",
      codeVerifier: null,
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessLevel: "redeploy",
      authType: "oauth",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: {
        access_token: "railway-access-token",
        expires_in: 3600,
        refresh_token: "railway-refresh-token",
        scope: "openid email profile offline_access workspace:member",
        token_type: "bearer",
      },
    });
    vi.mocked(railwayConnectionProfile).mockResolvedValue({
      displayName: "Acme · redeploy",
      email: "ops@acme.example",
      externalAccountId: "user-1:redeploy",
      workspaces: [{ id: "w1", name: "Acme" }],
    });
    vi.mocked(encryptCredentials).mockReturnValue("connected-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/railway/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings/tag-mode" +
        "?integration=railway&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(finishCustomMcpOAuth).toHaveBeenCalledWith(expect.objectContaining({
      authorizationCode: "oauth-code",
      mcpUrl: "https://backboard.railway.com",
    }));
    expect(railwayConnectionProfile).toHaveBeenCalledWith({
      accessLevel: "redeploy",
      accessToken: "railway-access-token",
    });
    expect(encryptCredentials).toHaveBeenCalledWith(expect.objectContaining({
      accessLevel: "redeploy",
      tokenIssuedAt: expect.any(Number),
    }));
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(expect.objectContaining({
      displayName: "Acme · redeploy",
      encryptedCredentials: "connected-credentials",
      externalAccountId: "user-1:redeploy",
      metadata: expect.objectContaining({
        accessLevel: "redeploy",
        workspaces: [{ id: "w1", name: "Acme" }],
      }),
      provider: "railway",
      status: "connected",
    }));
  });

  it("refuses a Railway grant beyond member access", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: null,
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      accessLevel: "read_only",
      authType: "oauth",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: {
        access_token: "railway-access-token",
        scope: "openid workspace:admin",
        token_type: "bearer",
      },
    });

    const response = await app.request(
      "/api/integrations/railway/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings?integration=railway&status=error&reason=write_scopes",
    );
    expect(railwayConnectionProfile).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("refuses a Cloudflare grant that can change resources", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/settings",
      codeVerifier: null,
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: CLOUDFLARE_MCP_URL,
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: {
        access_token: "oauth-access-token",
        scope: "user:read account:read offline_access workers-scripts.write",
        token_type: "bearer",
      },
    });

    const response = await app.request(
      "/api/integrations/cloudflare/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/settings" +
        "?integration=cloudflare&status=error&reason=write_scopes",
    );
    expect(callCustomMcpTool).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("finishes PostHog OAuth from expiring flow credentials without a pending account", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: JSON.stringify({
        externalAccountId: "40000000-0000-4000-8000-000000000000",
      }),
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "pending-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: POSTHOG_MCP_URL,
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: {
        access_token: "oauth-access-token",
        token_type: "bearer",
      },
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(14);
    vi.mocked(encryptCredentials).mockReturnValue("connected-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );

    const response = await app.request(
      "/api/integrations/posthog/callback?state=oauth-state&code=oauth-code",
    );

    expect(getOrganizationIntegrationAccount).not.toHaveBeenCalled();
    expect(decryptCredentials).toHaveBeenCalledWith("pending-credentials");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=posthog&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(finishCustomMcpOAuth).toHaveBeenCalledWith({
      authorizationCode: "oauth-code",
      mcpUrl: POSTHOG_MCP_URL,
      oauth: { codeVerifier: "pkce-verifier" },
      redirectUrl: "https://responder.example/api/integrations/posthog/callback",
    });
    expect(encryptCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        oauth: expect.objectContaining({
          tokens: expect.objectContaining({ access_token: "oauth-access-token" }),
        }),
      }),
    );
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "PostHog",
        provider: "posthog",
        status: "connected",
      }),
    );
  });

  it("validates and encrypts an Upstash account API key", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json([
        { database_id: "db-1", database_name: "production-cache" },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/integrations/upstash/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        apiKey: "developer-api-key",
        email: "operator@example.com",
        returnTo: "/agents/new",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId: "30000000-0000-4000-8000-000000000000",
      redirectUrl:
        "https://responder.example/agents/new?integration=upstash&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    });
    expect(encryptCredentials).toHaveBeenCalledWith({
      apiKey: "developer-api-key",
      authType: "api_key",
      email: "operator@example.com",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "encrypted-credentials",
        externalAccountId: "operator@example.com",
        organizationId: tenant.organizationId,
        provider: "upstash",
      }),
    );
  });

  it("validates and encrypts Langfuse project keys", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(langfuseProject).mockResolvedValue({
      baseUrl: "https://cloud.langfuse.com",
      displayName: "Example / Production",
      externalAccountId: "https://cloud.langfuse.com:project-1",
      metadata: {
        baseUrl: "https://cloud.langfuse.com",
        organizationId: "org-1",
        organizationName: "Example",
        projectId: "project-1",
        projectName: "Production",
      },
      projectId: "project-1",
    });

    const response = await app.request("/api/integrations/langfuse/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        baseUrl: "https://cloud.langfuse.com",
        publicKey: "pk-lf-public",
        returnTo: "/agents/new",
        secretKey: "sk-lf-secret",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId: "30000000-0000-4000-8000-000000000000",
      redirectUrl:
        "https://responder.example/agents/new?integration=langfuse&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    });
    expect(encryptCredentials).toHaveBeenCalledWith({
      authType: "basic",
      baseUrl: "https://cloud.langfuse.com",
      projectId: "project-1",
      publicKey: "pk-lf-public",
      secretKey: "sk-lf-secret",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "encrypted-credentials",
        externalAccountId: "https://cloud.langfuse.com:project-1",
        organizationId: tenant.organizationId,
        provider: "langfuse",
      }),
    );
  });

  it("validates and encrypts a Braintrust API key with its organization's data plane", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(braintrustAccount).mockResolvedValue({
      apiUrl: "https://api-eu.braintrust.dev",
      displayName: "Example",
      externalAccountId: "org-1",
      metadata: {
        apiUrl: "https://api-eu.braintrust.dev",
        organizationId: "org-1",
        organizationName: "Example",
      },
      orgId: "org-1",
      orgName: "Example",
    });

    const response = await app.request("/api/integrations/braintrust/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-example-key", returnTo: "/agents/new" }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId: "30000000-0000-4000-8000-000000000000",
      redirectUrl:
        "https://responder.example/agents/new?integration=braintrust&status=connected&integration_account_id=30000000-0000-4000-8000-000000000000",
    });
    expect(braintrustAccount).toHaveBeenCalledWith({ apiKey: "sk-example-key" });
    expect(encryptCredentials).toHaveBeenCalledWith({
      apiKey: "sk-example-key",
      apiUrl: "https://api-eu.braintrust.dev",
      authType: "api_key",
      orgId: "org-1",
      orgName: "Example",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        encryptedCredentials: "encrypted-credentials",
        externalAccountId: "org-1",
        organizationId: tenant.organizationId,
        provider: "braintrust",
      }),
    );
  });

  it("asks for the Braintrust organization when the key reaches several", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(braintrustAccount).mockRejectedValue(
      new BraintrustOrganizationError(
        "This API key reaches several Braintrust organizations. Enter the organization name.",
      ),
    );

    const response = await app.request("/api/integrations/braintrust/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-example-key" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "This API key reaches several Braintrust organizations. Enter the organization name.",
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("offers the Grafana connection endpoint", async () => {
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);

    const response = await app.request("/api/integrations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.integrations).toContainEqual(
      expect.objectContaining({
        id: "grafana",
        connectUrl: "/api/integrations/grafana/connect",
      }),
    );
  });

  it("starts Grafana Cloud OAuth for the stack with read and query scopes", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue(
      null as never,
    );
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockResolvedValue({
      authorizationUrl: "https://mcp.grafana.com/mcp/oauth/authorize?client_id=1",
      oauth: { codeVerifier: "pkce-verifier" },
    });
    vi.mocked(updateIntegrationConnectionStateMetadata).mockResolvedValue(true);

    const response = await app.request("/api/integrations/grafana/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deployment: "cloud",
        returnTo: "/agents/new",
        stackUrl: "https://Acme.grafana.net/dashboards",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      redirectUrl: "https://mcp.grafana.com/mcp/oauth/authorize?client_id=1",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "acme.grafana.net",
        externalAccountId: "cloud:acme.grafana.net",
        provider: "grafana",
        status: "pending",
      }),
    );
    expect(beginCustomMcpOAuth).toHaveBeenCalledWith({
      connectionState: "oauth-state",
      mcpUrl: "https://mcp.grafana.com/mcp/acme.grafana.net",
      redirectUrl: "https://responder.example/api/integrations/grafana/callback",
      scope: "grafana:read grafana:query",
    });
    expect(encryptCredentials).toHaveBeenLastCalledWith({
      authType: "oauth",
      mcpUrl: "https://mcp.grafana.com/mcp/acme.grafana.net",
      oauth: { codeVerifier: "pkce-verifier" },
      stackUrl: "https://acme.grafana.net",
    });
    expect(updateIntegrationConnectionStateMetadata).toHaveBeenCalledWith({
      metadata: { encryptedCredentials: "encrypted-credentials" },
      organizationId: tenant.organizationId,
      provider: "grafana",
      state: "oauth-state",
      userId: tenant.user.id,
    });
  });

  it("keeps a connected Grafana Cloud stack active while reconnecting", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "working-credentials",
      metadata: {},
      status: "connected",
    });
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("oauth-state");
    vi.mocked(beginCustomMcpOAuth).mockRejectedValue(new Error("OAuth failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/grafana/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deployment: "cloud", stackUrl: "acme" }),
    });

    expect(response.status).toBe(502);
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    expect(setIntegrationAccountStatus).not.toHaveBeenCalled();
  });

  it("rejects Grafana Cloud stacks outside grafana.net", async () => {
    const response = await app.request("/api/integrations/grafana/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deployment: "cloud",
        stackUrl: "https://grafana.example.com",
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Enter a Grafana Cloud stack URL ending in .grafana.net",
    });
    expect(beginCustomMcpOAuth).not.toHaveBeenCalled();
  });

  it("finishes Grafana Cloud OAuth and stores the stack session", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
      returnTo: "/agents/new",
      codeVerifier: JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        preserveExistingAccount: false,
      }),
      metadata: { encryptedCredentials: "pending-credentials" },
    });
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000000",
      encryptedCredentials: "encrypted-credentials",
      metadata: {},
      status: "pending",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "oauth",
      mcpUrl: "https://mcp.grafana.com/mcp/acme.grafana.net",
      oauth: { codeVerifier: "pkce-verifier" },
      stackUrl: "https://acme.grafana.net",
    });
    vi.mocked(finishCustomMcpOAuth).mockResolvedValue({
      tokens: { access_token: "oauth-access-token", token_type: "bearer" },
    });
    vi.mocked(verifyCustomMcpConnection).mockResolvedValue(42);
    vi.mocked(encryptCredentials).mockReturnValue("updated-credentials");
    vi.mocked(updateIntegrationAccountCredentials).mockResolvedValue(true);

    const response = await app.request(
      "/api/integrations/grafana/callback?state=oauth-state&code=oauth-code",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=grafana&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    );
    expect(verifyCustomMcpConnection).toHaveBeenCalledWith({
      accessToken: "oauth-access-token",
      mcpUrl: "https://mcp.grafana.com/mcp/acme.grafana.net",
    });
    expect(encryptCredentials).toHaveBeenCalledWith({
      authType: "oauth",
      mcpUrl: "https://mcp.grafana.com/mcp/acme.grafana.net",
      oauth: {
        tokens: { access_token: "oauth-access-token", token_type: "bearer" },
      },
      stackUrl: "https://acme.grafana.net",
    });
    expect(updateIntegrationAccountCredentials).toHaveBeenCalledWith({
      encryptedCredentials: "updated-credentials",
      integrationAccountId: "30000000-0000-4000-8000-000000000000",
      organizationId: tenant.organizationId,
      provider: "grafana",
      status: "connected",
    });
  });

  it("validates and encrypts a self-hosted Grafana service account", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({ id: 1, name: "Main Org." }),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/grafana/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deployment: "self_hosted",
        grafanaUrl: "https://grafana.example.com/grafana/",
        returnTo: "/agents/new",
        serviceAccountToken: "glsa_token",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId: "30000000-0000-4000-8000-000000000000",
      redirectUrl:
        "https://responder.example/agents/new?integration=grafana&status=connected" +
        "&integration_account_id=30000000-0000-4000-8000-000000000000",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://grafana.example.com/grafana/api/org",
      expect.objectContaining({
        headers: {
          accept: "application/json",
          authorization: "Bearer glsa_token",
        },
        redirect: "manual",
      }),
    );
    expect(encryptCredentials).toHaveBeenCalledWith({
      authType: "service_account",
      grafanaUrl: "https://grafana.example.com/grafana",
      serviceAccountToken: "glsa_token",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "grafana.example.com · Main Org.",
        externalAccountId: "https://grafana.example.com/grafana:1",
        organizationId: tenant.organizationId,
        provider: "grafana",
      }),
    );
  });

  it("rejects a self-hosted Grafana token that Grafana refuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/grafana/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deployment: "self_hosted",
        grafanaUrl: "https://grafana.example.com",
        serviceAccountToken: "glsa_revoked",
      }),
    });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "Grafana rejected the service account token",
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("requires HTTPS for self-hosted Grafana outside localhost", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/integrations/grafana/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deployment: "self_hosted",
        grafanaUrl: "http://grafana.example.com",
        serviceAccountToken: "glsa_token",
      }),
    });

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates and encrypts a self-hosted ClickStack connection", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({ data: { id: "team-1", name: "Production" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request("/api/integrations/clickstack/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accessKey: "personal-access-key",
        deployment: "self_hosted",
        mcpUrl: "https://clickstack.example.com/api/mcp",
        returnTo: "/agents/new",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accountId: "30000000-0000-4000-8000-000000000000",
      redirectUrl:
        "https://responder.example/agents/new?integration=clickstack&status=connected",
    });
    expect(encryptCredentials).toHaveBeenCalledWith({
      authType: "access_key",
      accessKey: "personal-access-key",
      mcpUrl: "https://clickstack.example.com/api/mcp",
    });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        externalAccountId: "https://clickstack.example.com:team-1",
        organizationId: tenant.organizationId,
        provider: "clickstack",
      }),
    );
    expect(infoLog).toHaveBeenCalledWith(
      JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        deployment: "self_hosted",
        event: "clickstack_connected",
        organizationId: tenant.organizationId,
        provider: "clickstack",
      }),
    );
  });

  it("logs rejected self-hosted ClickStack credentials with tenant context", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/clickstack/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accessKey: "rejected-access-key",
        deployment: "self_hosted",
        mcpUrl: "https://clickstack.example/api/mcp",
      }),
    });

    expect(response.status).toBe(401);
    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        deployment: "self_hosted",
        error: "ClickStack rejected the Personal API Access Key",
        event: "clickstack_connect_failed",
        organizationId: tenant.organizationId,
        provider: "clickstack",
      }),
    );
    expect(errorLog.mock.calls.flat().join(" ")).not.toContain(
      "rejected-access-key",
    );
  });

  it("logs unexpected self-hosted ClickStack failures with tenant context", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ data: {} })),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/clickstack/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accessKey: "personal-access-key",
        deployment: "self_hosted",
        mcpUrl: "https://clickstack.example/api/mcp",
      }),
    });

    expect(response.status).toBe(502);
    expect(JSON.parse(String(errorLog.mock.calls.at(-1)?.[0]))).toMatchObject({
      deployment: "self_hosted",
      error: expect.any(String),
      event: "integration_callback_failed",
      organizationId: tenant.organizationId,
      provider: "clickstack",
    });
    expect(errorLog.mock.calls.flat().join(" ")).not.toContain(
      "personal-access-key",
    );
  });

  it("starts ClickStack Cloud OAuth with PKCE and the managed URL", async () => {
    vi.stubEnv("RESPONDER_PUBLIC_URL", "https://responder.example");
    vi.stubEnv("BETTER_AUTH_URL", "https://cell.responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(createIntegrationConnectionState).mockResolvedValue(
      "connection-state",
    );
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({ client_id: "dynamic-client-id" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/integrations/clickstack/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deployment: "cloud",
        returnTo: "/agents/new",
        serviceId: "60000000-0000-4000-8000-000000000000",
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    const authorizeUrl = new URL(body.redirectUrl);
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe(
      "https://mcp.clickhouse.cloud/authorize",
    );
    expect(authorizeUrl.searchParams.get("client_id")).toBe(
      "dynamic-client-id",
    );
    expect(authorizeUrl.searchParams.get("resource")).toBe(
      "https://mcp.clickhouse.cloud/clickstack",
    );
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(createIntegrationConnectionState).toHaveBeenCalledWith(
      expect.objectContaining({
        codeVerifier: expect.any(String),
        metadata: {
          clientId: "dynamic-client-id",
          serviceId: "60000000-0000-4000-8000-000000000000",
        },
        provider: "clickstack",
        // The state names this cell's own callback; providers redirect to the
        // public one.
        routingUrl:
          "https://cell.responder.example/api/integrations/clickstack/callback",
      }),
    );
  });

  it("logs ClickStack Cloud setup failures with tenant context", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/integrations/clickstack/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deployment: "cloud",
        serviceId: "60000000-0000-4000-8000-000000000000",
      }),
    });

    expect(response.status).toBe(502);
    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        deployment: "cloud",
        error: "ClickStack client registration failed",
        event: "clickstack_connect_failed",
        organizationId: tenant.organizationId,
        provider: "clickstack",
      }),
    );
  });

  it("stores encrypted ClickStack Cloud OAuth credentials", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      codeVerifier: "pkce-verifier",
      metadata: {
        clientId: "dynamic-client-id",
        serviceId: "60000000-0000-4000-8000-000000000000",
      },
      organizationId: tenant.organizationId,
      returnTo: "/agents/new",
      userId: tenant.user.id,
    });
    vi.mocked(encryptCredentials).mockReturnValue("encrypted-credentials");
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(
      "30000000-0000-4000-8000-000000000000",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          access_token: "cloud-access-token",
          expires_in: 3600,
          refresh_token: "cloud-refresh-token",
          token_type: "Bearer",
        }),
      ),
    );
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/clickstack/callback?code=oauth-code&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/agents/new" +
        "?integration=clickstack&status=connected",
    );
    expect(encryptCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: "cloud-access-token",
        authType: "oauth",
        clientId: "dynamic-client-id",
        mcpUrl: "https://mcp.clickhouse.cloud/clickstack",
        refreshToken: "cloud-refresh-token",
        serviceId: "60000000-0000-4000-8000-000000000000",
      }),
    );
    expect(infoLog).toHaveBeenCalledWith(
      JSON.stringify({
        accountId: "30000000-0000-4000-8000-000000000000",
        deployment: "cloud",
        event: "clickstack_connected",
        organizationId: tenant.organizationId,
        provider: "clickstack",
      }),
    );
  });

  it("logs ClickStack Cloud OAuth denials with tenant context", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      codeVerifier: "pkce-verifier",
      metadata: {
        clientId: "dynamic-client-id",
        serviceId: "60000000-0000-4000-8000-000000000000",
      },
      organizationId: tenant.organizationId,
      returnTo: "/agents/new",
      userId: tenant.user.id,
    });
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/clickstack/callback" +
        "?error=access_denied&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(
      "integration=clickstack&status=error&reason=access_denied",
    );
    expect(infoLog).toHaveBeenCalledWith(
      JSON.stringify({
        event: "clickstack_oauth_denied",
        oauthError: "access_denied",
        organizationId: tenant.organizationId,
        provider: "clickstack",
      }),
    );
  });

  it("logs incomplete ClickStack Cloud callbacks with tenant context", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      codeVerifier: "pkce-verifier",
      metadata: {
        clientId: "dynamic-client-id",
        serviceId: "60000000-0000-4000-8000-000000000000",
      },
      organizationId: tenant.organizationId,
      returnTo: "/agents/new",
      userId: tenant.user.id,
    });
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/clickstack/callback?state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(
      "integration=clickstack&status=error&reason=missing_code",
    );
    expect(infoLog).toHaveBeenCalledWith(
      JSON.stringify({
        event: "clickstack_callback_incomplete",
        organizationId: tenant.organizationId,
        provider: "clickstack",
        reason: "missing_code",
      }),
    );
  });

  it("logs invalid ClickStack Cloud callback metadata", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      codeVerifier: "pkce-verifier",
      metadata: {},
      organizationId: tenant.organizationId,
      returnTo: "/agents/new",
      userId: tenant.user.id,
    });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/clickstack/callback" +
        "?code=authorization-code&state=connection-state",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(
      "integration=clickstack&status=error&reason=invalid_state",
    );
    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        deployment: "cloud",
        error: "invalid_callback_metadata",
        event: "clickstack_callback_invalid_metadata",
        organizationId: tenant.organizationId,
        provider: "clickstack",
      }),
    );
  });

  it("correlates ClickStack Cloud callback failures to the tenant", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
      codeVerifier: "pkce-verifier",
      metadata: {
        clientId: "dynamic-client-id",
        serviceId: "60000000-0000-4000-8000-000000000000",
      },
      organizationId: tenant.organizationId,
      returnTo: "/agents/new",
      userId: tenant.user.id,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request(
      "/api/integrations/clickstack/callback?code=authorization-code&state=oauth-state",
    );

    expect(response.status).toBe(302);
    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        deployment: "cloud",
        organizationId: tenant.organizationId,
        returnTo: "/agents/new",
        error: "ClickStack authorization failed",
        event: "integration_callback_failed",
        provider: "clickstack",
      }),
    );
  });
});

describe("DevRev connections", () => {
  const accountId = "30000000-0000-4000-8000-000000000000";
  const organization = {
    displayName: "Acme",
    id: "don:identity:dvrv-us-1:devo/1abc",
    slug: "acme",
  };

  function connect(token = "devrev-token") {
    return app.request("/api/integrations/devrev/connect", {
      body: JSON.stringify({ returnTo: "/automations/new", token }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  }

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("RESPONDER_PUBLIC_URL", "https://hooks.responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(organizationHasCapability).mockResolvedValue(true);
    vi.mocked(encryptCredentials).mockImplementation((value) => JSON.stringify(value));
    vi.mocked(getDevRevOrganization).mockResolvedValue(organization);
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue(null as never);
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(accountId);
    vi.mocked(createDevRevTicketWebhook).mockResolvedValue({ id: "webhook-2", secret: "secret-2" });
    vi.mocked(deleteDevRevWebhook).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("registers a new-ticket webhook that names the new connection", async () => {
    const response = await connect();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId,
      redirectUrl: "https://responder.example/automations/new?integration=devrev&status=connected",
    });
    expect(getDevRevOrganization).toHaveBeenCalledWith("devrev-token");
    expect(createDevRevTicketWebhook).toHaveBeenCalledWith({
      token: "devrev-token",
      url: `https://hooks.responder.example/api/webhooks/devrev/${accountId}`,
    });
    const writes = vi.mocked(upsertIntegrationAccount).mock.calls.map(([input]) => input);
    expect(writes).toEqual([
      expect.objectContaining({
        encryptedCredentials: JSON.stringify({ authType: "personal_access_token", token: "devrev-token" }),
        status: "pending",
      }),
      {
        credentialKeyVersion: 1,
        displayName: "Acme",
        encryptedCredentials: JSON.stringify({
          authType: "personal_access_token",
          token: "devrev-token",
          webhookId: "webhook-2",
          webhookSecret: "secret-2",
        }),
        externalAccountId: organization.id,
        metadata: { organizationName: "Acme", organizationSlug: "acme" },
        organizationId: tenant.organizationId,
        provider: "devrev",
        status: "connected",
      },
    ]);
    expect(deleteDevRevWebhook).not.toHaveBeenCalled();
  });

  it("replaces the webhook of an existing connection", async () => {
    vi.mocked(getOrganizationIntegrationAccountByExternalId).mockResolvedValue({
      encryptedCredentials: "previous",
      id: accountId,
      metadata: {},
      status: "connected",
    });
    vi.mocked(decryptCredentials).mockReturnValue({
      authType: "personal_access_token",
      token: "old-token",
      webhookId: "webhook-1",
      webhookSecret: "secret-1",
    });

    expect((await connect()).status).toBe(200);

    expect(upsertIntegrationAccount).toHaveBeenCalledTimes(1);
    expect(upsertIntegrationAccount).toHaveBeenCalledWith(expect.objectContaining({ status: "connected" }));
    expect(deleteDevRevWebhook).toHaveBeenCalledWith({ id: "webhook-1", token: "old-token" });
  });

  it("deletes the new webhook when the connection cannot be saved", async () => {
    vi.mocked(upsertIntegrationAccount)
      .mockResolvedValueOnce(accountId)
      .mockRejectedValueOnce(new Error("database unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await connect();

    expect(response.status).toBe(502);
    expect(deleteDevRevWebhook).toHaveBeenCalledWith({ id: "webhook-2", token: "devrev-token" });
    expect(setIntegrationAccountStatus).toHaveBeenCalledWith(accountId, "error");
  });

  it("rejects a token DevRev does not accept", async () => {
    vi.mocked(getDevRevOrganization).mockRejectedValue(new DevRevApiError("dev-orgs.get", 401));

    const response = await connect();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "DevRev rejected the token" });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("marks a new connection failed when its token cannot create webhooks", async () => {
    vi.mocked(createDevRevTicketWebhook).mockRejectedValue(new DevRevApiError("webhooks.create", 403));

    const response = await connect();

    expect(response.status).toBe(403);
    expect(setIntegrationAccountStatus).toHaveBeenCalledWith(accountId, "error");
    expect(upsertIntegrationAccount).toHaveBeenCalledTimes(1);
  });

  it("is available only with automations", async () => {
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);
    const listed = await (await app.request("/api/integrations")).json();
    expect(listed.integrations).toContainEqual(expect.objectContaining({
      connectUrl: "/api/integrations/devrev/connect",
      id: "devrev",
    }));

    vi.mocked(organizationHasCapability).mockResolvedValue(false);
    const hidden = await (await app.request("/api/integrations")).json();
    expect(hidden.integrations).not.toContainEqual(expect.objectContaining({ id: "devrev" }));
    expect((await connect()).status).toBe(404);
    expect(getDevRevOrganization).not.toHaveBeenCalled();
  });
});

describe("Jira connections", () => {
  const accountId = "30000000-0000-4000-8000-000000000000";

  function connect(body: Record<string, unknown> = {}) {
    return app.request("/api/integrations/jira/connect", {
      body: JSON.stringify({
        email: "dev@example.com",
        returnTo: "/signal/setup/notifications",
        siteUrl: "example.atlassian.net/jira/your-work",
        token: "jira-token",
        ...body,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  }

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(organizationHasCapability).mockResolvedValue(true);
    vi.mocked(encryptCredentials).mockImplementation((value) => JSON.stringify(value));
    vi.mocked(getJiraAccount).mockResolvedValue({ accountId: "account-1", displayName: "Dev Example", siteName: "Example" });
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(accountId);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("checks the token against the site and saves one connection per site", async () => {
    const response = await connect();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId,
      redirectUrl: "https://responder.example/signal/setup/notifications?integration=jira&status=connected",
    });
    const auth = { siteUrl: "https://example.atlassian.net", email: "dev@example.com", token: "jira-token" };
    expect(getJiraAccount).toHaveBeenCalledWith(auth);
    expect(upsertIntegrationAccount).toHaveBeenCalledWith({
      credentialKeyVersion: 1,
      displayName: "Example",
      encryptedCredentials: JSON.stringify({ authType: "api_token", ...auth }),
      externalAccountId: "example.atlassian.net",
      metadata: { siteUrl: "https://example.atlassian.net", accountName: "Dev Example", atlassianAccountId: "account-1" },
      organizationId: tenant.organizationId,
      provider: "jira",
    });
  });

  it("answers with a connection error when the connection cannot be saved", async () => {
    vi.mocked(upsertIntegrationAccount).mockRejectedValue(new Error("database unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await connect();

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: "Unable to save the Jira connection" });
  });

  it("refuses sites that are not Jira Cloud", async () => {
    const response = await connect({ siteUrl: "https://jira.internal.example" });

    expect(response.status).toBe(400);
    expect(getJiraAccount).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("rejects an email and token Jira does not accept", async () => {
    vi.mocked(getJiraAccount).mockRejectedValue(new JiraApiError("account lookup", 401));

    const response = await connect();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Jira rejected the email and API token for this site" });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("is available only with Signal", async () => {
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);
    const listed = await (await app.request("/api/integrations")).json();
    expect(listed.integrations).toContainEqual(expect.objectContaining({
      connectUrl: "/api/integrations/jira/connect",
      id: "jira",
      oauthConnectUrl: null,
    }));

    vi.mocked(organizationHasCapability).mockImplementation(async (_organizationId, capability) => capability !== "signal");
    const hidden = await (await app.request("/api/integrations")).json();
    expect(hidden.integrations).not.toContainEqual(expect.objectContaining({ id: "jira" }));
    expect((await connect()).status).toBe(404);
    expect(getJiraAccount).not.toHaveBeenCalled();
  });

  describe("with Atlassian OAuth", () => {
    const tokens = { accessToken: "jira-access", refreshToken: "jira-refresh", expiresAt: 1_900_000_000_000, scope: "read:jira-work write:jira-work offline_access" };
    const site = { cloudId: "cloud-1", siteUrl: "https://example.atlassian.net", name: "Example" };
    const otherSite = { cloudId: "cloud-2", siteUrl: "https://example-dev.atlassian.net", name: "Example Dev" };

    beforeEach(() => {
      vi.stubEnv("JIRA_CLIENT_ID", "jira-client");
      vi.stubEnv("JIRA_CLIENT_SECRET", "jira-secret");
      vi.mocked(consumeIntegrationConnectionState).mockResolvedValue({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        returnTo: "/signal/setup/notifications",
        codeVerifier: null,
        metadata: {},
      });
      vi.mocked(exchangeJiraOAuthCode).mockResolvedValue(tokens);
    });

    it("offers the consent screen instead of the token form", async () => {
      vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);
      const listed = await (await app.request("/api/integrations")).json();
      expect(listed.integrations).toContainEqual(expect.objectContaining({
        connectUrl: "/api/integrations/jira/connect",
        id: "jira",
        oauthConnectUrl: "/api/integrations/jira/start",
      }));

      vi.mocked(createIntegrationConnectionState).mockResolvedValue("jira-state");
      const response = await app.request("/api/integrations/jira/start?returnTo=%2Fsignal%2Fsetup%2Fnotifications", sameOrigin);

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe("https://auth.atlassian.com/authorize");
      expect(Object.fromEntries(location.searchParams)).toEqual({
        audience: "api.atlassian.com",
        client_id: "jira-client",
        prompt: "consent",
        redirect_uri: "https://responder.example/api/integrations/jira/callback",
        response_type: "code",
        scope: "read:jira-work write:jira-work offline_access",
        state: "jira-state",
      });
      expect(createIntegrationConnectionState).toHaveBeenCalledWith({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "jira",
        returnTo: "/signal/setup/notifications",
        routingUrl: "https://responder.example/api/integrations/jira/callback",
      });
    });

    it("saves the one granted site without the Atlassian account", async () => {
      vi.mocked(listJiraAccessibleSites).mockResolvedValue([site]);

      const response = await app.request("/api/integrations/jira/callback?state=jira-state&code=jira-code");

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        `https://responder.example/signal/setup/notifications?integration=jira&status=connected&integration_account_id=${accountId}`,
      );
      expect(exchangeJiraOAuthCode).toHaveBeenCalledWith({
        code: "jira-code",
        redirectUri: "https://responder.example/api/integrations/jira/callback",
      });
      expect(listJiraAccessibleSites).toHaveBeenCalledWith("jira-access");
      expect(upsertIntegrationAccount).toHaveBeenCalledWith({
        credentialKeyVersion: 1,
        displayName: "Example",
        encryptedCredentials: JSON.stringify({ authType: "jira_oauth", siteUrl: site.siteUrl, cloudId: "cloud-1", ...tokens }),
        externalAccountId: "example.atlassian.net",
        metadata: { authType: "jira_oauth", cloudId: "cloud-1", siteUrl: site.siteUrl },
        organizationId: tenant.organizationId,
        provider: "jira",
        status: "connected",
      });
    });

    it("lets the member choose when several sites were granted", async () => {
      vi.mocked(listJiraAccessibleSites).mockResolvedValue([site, otherSite]);
      vi.mocked(createIntegrationConnectionState).mockResolvedValue("selection-state");

      const callback = await app.request("/api/integrations/jira/callback?state=jira-state&code=jira-code");

      expect(callback.headers.get("location")).toBe(
        "https://responder.example/signal/setup/context/jira?next=notifications&integration=jira&status=select_site&selection_state=selection-state",
      );
      expect(upsertIntegrationAccount).not.toHaveBeenCalled();
      const selection = { tokens, sites: [site, otherSite] };
      expect(createIntegrationConnectionState).toHaveBeenCalledWith({
        organizationId: tenant.organizationId,
        provider: "jira",
        userId: tenant.user.id,
        metadata: { encryptedCredentials: JSON.stringify(selection) },
        returnTo: "/signal/setup/notifications",
      });

      const pending = { organizationId: tenant.organizationId, userId: tenant.user.id, returnTo: "/signal/setup/notifications", codeVerifier: null, metadata: { encryptedCredentials: "encrypted-selection" } };
      vi.mocked(getIntegrationConnectionState).mockResolvedValue(pending);
      vi.mocked(consumeIntegrationConnectionState).mockResolvedValue(pending);
      vi.mocked(decryptCredentials).mockReturnValue(selection);

      const sites = await app.request("/api/integrations/jira/sites?state=selection-state");
      await expect(sites.json()).resolves.toEqual({ sites: [site, otherSite] });

      const choose = (cloudId: string) => app.request("/api/integrations/jira/select-site", {
        body: JSON.stringify({ cloudId, selectionState: "selection-state" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      vi.mocked(consumeIntegrationConnectionState).mockClear();
      expect((await choose("cloud-3")).status).toBe(403);
      expect(upsertIntegrationAccount).not.toHaveBeenCalled();
      // A refused choice leaves the selection for another try.
      expect(consumeIntegrationConnectionState).not.toHaveBeenCalled();

      const chosen = await choose("cloud-2");
      expect(chosen.status).toBe(200);
      await expect(chosen.json()).resolves.toEqual({
        accountId,
        redirectUrl: `https://responder.example/signal/setup/notifications?integration=jira&status=connected&integration_account_id=${accountId}`,
      });
      expect(upsertIntegrationAccount).toHaveBeenCalledWith(expect.objectContaining({
        externalAccountId: "example-dev.atlassian.net",
        metadata: { authType: "jira_oauth", cloudId: "cloud-2", siteUrl: otherSite.siteUrl },
      }));
    });

    it("reports a grant with no Jira site", async () => {
      vi.mocked(listJiraAccessibleSites).mockResolvedValue([]);

      const response = await app.request("/api/integrations/jira/callback?state=jira-state&code=jira-code");

      expect(response.headers.get("location")).toBe(
        "https://responder.example/signal/setup/notifications?integration=jira&status=error&reason=no_jira_site",
      );
      expect(upsertIntegrationAccount).not.toHaveBeenCalled();
    });

    it("reports a cancelled consent", async () => {
      const response = await app.request("/api/integrations/jira/callback?state=jira-state&error=access_denied");

      expect(response.headers.get("location")).toBe(
        "https://responder.example/signal/setup/notifications?integration=jira&status=error&reason=cancelled",
      );
      expect(exchangeJiraOAuthCode).not.toHaveBeenCalled();
    });
  });
});

describe("SigNoz connections", () => {
  const accountId = "30000000-0000-4000-8000-000000000000";

  function connect(body: Record<string, unknown> = {}) {
    return app.request("/api/integrations/signoz/connect", {
      body: JSON.stringify({
        apiKey: "signoz-api-key",
        instanceUrl: "acme.us.signoz.cloud/home",
        returnTo: "/automations/new",
        ...body,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  }

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("RESPONDER_PUBLIC_URL", "https://hooks.responder.example");
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64"));
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(organizationHasCapability).mockResolvedValue(true);
    vi.mocked(encryptCredentials).mockImplementation((value) => JSON.stringify(value));
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(accountId);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("verifies the service account key against the instance and stores it encrypted", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      data: { id: "sa-1", name: "Responder", orgId: "org-1" },
      status: "success",
    }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await connect();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId,
      redirectUrl: "https://responder.example/automations/new?integration=signoz&status=connected",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://acme.us.signoz.cloud/api/v1/service_accounts/me",
      expect.objectContaining({
        headers: expect.objectContaining({ "SIGNOZ-API-KEY": "signoz-api-key" }),
        redirect: "error",
      }),
    );
    expect(upsertIntegrationAccount).toHaveBeenCalledWith({
      credentialKeyVersion: 1,
      displayName: "acme.us.signoz.cloud",
      encryptedCredentials: JSON.stringify({
        apiKey: "signoz-api-key",
        authType: "api_key",
        instanceUrl: "https://acme.us.signoz.cloud",
      }),
      externalAccountId: "acme.us.signoz.cloud",
      metadata: {
        instanceUrl: "https://acme.us.signoz.cloud",
        mcpUrl: "https://mcp.us.signoz.cloud/mcp",
        region: "us",
        serviceAccountName: "Responder",
        signozOrganizationId: "org-1",
      },
      organizationId: tenant.organizationId,
      provider: "signoz",
    });
  });

  it("accepts only SigNoz Cloud instances", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await connect({ instanceUrl: "https://169.254.169.254" });

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("rejects a key SigNoz does not accept", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ status: "error" }, { status: 401 })));

    const response = await connect();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "SigNoz rejected the API key" });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("reports an instance URL that SigNoz Cloud does not serve", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<!DOCTYPE html>", {
      headers: { "content-type": "text/html" },
      status: 404,
    })));

    const response = await connect();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: expect.stringContaining("SigNoz has no instance at this URL"),
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("shows the alert channel setup for a connected instance", async () => {
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({ status: "connected" } as never);

    const response = await app.request(`/api/integrations/signoz/${accountId}/webhook-config`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({
      bearerToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
      webhookUrl: `https://hooks.responder.example/api/webhooks/signoz/${accountId}`,
    });
    expect(getOrganizationIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: accountId,
      organizationId: tenant.organizationId,
      provider: "signoz",
    });
  });

  it("is available only with automations", async () => {
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);
    const listed = await (await app.request("/api/integrations")).json();
    expect(listed.integrations).toContainEqual(expect.objectContaining({
      connectUrl: "/api/integrations/signoz/connect",
      id: "signoz",
    }));

    vi.mocked(organizationHasCapability).mockResolvedValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const hidden = await (await app.request("/api/integrations")).json();
    expect(hidden.integrations).not.toContainEqual(expect.objectContaining({ id: "signoz" }));
    expect((await connect()).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Honeycomb connections", () => {
  const accountId = "40000000-0000-4000-8000-000000000000";

  function connect(body: Record<string, unknown> = {}) {
    return app.request("/api/integrations/honeycomb/connect", {
      body: JSON.stringify({
        keyId: "hcxmk_01",
        keySecret: "honeycomb-secret",
        region: "eu",
        returnTo: "/automations/new",
        ...body,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  }

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("RESPONDER_PUBLIC_URL", "https://hooks.responder.example");
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64"));
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(organizationHasCapability).mockResolvedValue(true);
    vi.mocked(encryptCredentials).mockImplementation((value) => JSON.stringify(value));
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(accountId);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("verifies the management key in the team's region and stores it encrypted", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      data: {
        attributes: { key_type: "management", name: "Responder", scopes: ["environments:read", "mcp:read"] },
        id: "hcxmk_01",
        relationships: { team: { data: { id: "team-1", type: "teams" } } },
        type: "api-keys",
      },
      included: [{ attributes: { name: "Acme", slug: "acme" }, id: "team-1", type: "teams" }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await connect();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId,
      redirectUrl: "https://responder.example/automations/new?integration=honeycomb&status=connected",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.eu1.honeycomb.io/2/auth",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer hcxmk_01:honeycomb-secret" }),
        redirect: "error",
      }),
    );
    expect(upsertIntegrationAccount).toHaveBeenCalledWith({
      credentialKeyVersion: 1,
      displayName: "Acme",
      encryptedCredentials: JSON.stringify({
        authType: "api_key",
        keyId: "hcxmk_01",
        keySecret: "honeycomb-secret",
        region: "eu",
      }),
      externalAccountId: "eu:team-1",
      metadata: {
        keyName: "Responder",
        mcpUrl: "https://mcp.eu1.honeycomb.io/mcp",
        region: "eu",
        teamId: "team-1",
        teamSlug: "acme",
        teamUrl: "https://ui.eu1.honeycomb.io/acme",
      },
      organizationId: tenant.organizationId,
      provider: "honeycomb",
    });
  });

  it("rejects a key without MCP and environment read access", async () => {
    const auth = (scopes: string[]) => Response.json({
      data: {
        attributes: { name: "Responder", scopes },
        id: "hcxmk_01",
        relationships: { team: { data: { id: "team-1", type: "teams" } } },
        type: "api-keys",
      },
      included: [{ attributes: { name: "Acme", slug: "acme" }, id: "team-1", type: "teams" }],
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(auth(["mcp:read"]))
      .mockResolvedValueOnce(auth(["environments:read", "boards:read"]))
      .mockResolvedValueOnce(auth(["environments:write", "mcp:write"]));
    vi.stubGlobal("fetch", fetchMock);

    const missingEnvironments = await connect();
    const missingMcp = await connect();
    const write = await connect();

    expect(missingEnvironments.status).toBe(400);
    await expect(missingEnvironments.json()).resolves.toEqual({
      error: "The Honeycomb key needs read access to Model Context Protocol and Environments.",
    });
    expect(missingMcp.status).toBe(400);
    expect(write.status).toBe(200);
    expect(upsertIntegrationAccount).toHaveBeenCalledTimes(1);
  });

  it("accepts only Honeycomb's regions", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await connect({ region: "https://169.254.169.254" });

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("rejects a key Honeycomb does not accept", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "unknown API key" }, { status: 401 })));

    const response = await connect();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: expect.stringContaining("Honeycomb rejected the API key"),
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("shows the webhook recipient setup for a connected team", async () => {
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({ status: "connected" } as never);

    const response = await app.request(`/api/integrations/honeycomb/${accountId}/webhook-config`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      sharedSecret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
      webhookUrl: `https://hooks.responder.example/api/webhooks/honeycomb/${accountId}`,
    });
    expect(getOrganizationIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: accountId,
      organizationId: tenant.organizationId,
      provider: "honeycomb",
    });
  });

  it("is available only with automations", async () => {
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);
    const listed = await (await app.request("/api/integrations")).json();
    expect(listed.integrations).toContainEqual(expect.objectContaining({
      connectUrl: "/api/integrations/honeycomb/connect",
      id: "honeycomb",
    }));

    vi.mocked(organizationHasCapability).mockResolvedValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const hidden = await (await app.request("/api/integrations")).json();
    expect(hidden.integrations).not.toContainEqual(expect.objectContaining({ id: "honeycomb" }));
    expect((await connect()).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Better Stack connections", () => {
  const accountId = "50000000-0000-4000-8000-000000000000";

  function connect(body: Record<string, unknown> = {}) {
    return app.request("/api/integrations/betterstack/connect", {
      body: JSON.stringify({
        apiToken: "betterstack-token",
        returnTo: "/automations/new",
        ...body,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  }

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("RESPONDER_PUBLIC_URL", "https://hooks.responder.example");
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64"));
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(organizationHasCapability).mockResolvedValue(true);
    vi.mocked(encryptCredentials).mockImplementation((value) => JSON.stringify(value));
    vi.mocked(upsertIntegrationAccount).mockResolvedValue(accountId);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("verifies the token against Better Stack's MCP server and stores it encrypted", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: 1, jsonrpc: "2.0", result: {} }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await connect();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accountId,
      redirectUrl: "https://responder.example/automations/new?integration=betterstack&status=connected",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://mcp.betterstack.com",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer betterstack-token" }),
        method: "POST",
        redirect: "error",
      }),
    );
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ method: "initialize" });
    expect(upsertIntegrationAccount).toHaveBeenCalledWith({
      credentialKeyVersion: 1,
      displayName: "Better Stack",
      encryptedCredentials: JSON.stringify({ apiToken: "betterstack-token", authType: "api_token" }),
      externalAccountId: "https://mcp.betterstack.com",
      metadata: { mcpUrl: "https://mcp.betterstack.com" },
      organizationId: tenant.organizationId,
      provider: "betterstack",
    });
  });

  it("rejects a token Better Stack does not accept", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "invalid_token" }, { status: 401 })));

    const response = await connect();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: expect.stringContaining("Better Stack rejected the API token"),
    });
    expect(upsertIntegrationAccount).not.toHaveBeenCalled();
  });

  it("asks for a token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await connect({ apiToken: "  " });

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the webhook setup for a connected organization", async () => {
    vi.mocked(getOrganizationIntegrationAccount).mockResolvedValue({ status: "connected" } as never);

    const response = await app.request(`/api/integrations/betterstack/${accountId}/webhook-config`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      password: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
      username: "responder",
      webhookUrl: `https://hooks.responder.example/api/webhooks/betterstack/${accountId}`,
    });
    expect(getOrganizationIntegrationAccount).toHaveBeenCalledWith({
      integrationAccountId: accountId,
      organizationId: tenant.organizationId,
      provider: "betterstack",
    });
  });

  it("is available only with automations", async () => {
    vi.mocked(listOrganizationIntegrationAccounts).mockResolvedValue([]);
    const listed = await (await app.request("/api/integrations")).json();
    expect(listed.integrations).toContainEqual(expect.objectContaining({
      connectUrl: "/api/integrations/betterstack/connect",
      id: "betterstack",
    }));

    vi.mocked(organizationHasCapability).mockResolvedValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const hidden = await (await app.request("/api/integrations")).json();
    expect(hidden.integrations).not.toContainEqual(expect.objectContaining({ id: "betterstack" }));
    expect((await connect()).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("connection start links", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://responder.example");
    vi.stubEnv("SLACK_CLIENT_ID", "slack-client");
    vi.stubEnv("SLACK_CLIENT_SECRET", "slack-secret");
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    vi.mocked(getActiveTenant).mockResolvedValue(tenant);
    vi.mocked(organizationHasCapability).mockResolvedValue(true);
    vi.mocked(createIntegrationConnectionState).mockResolvedValue("slack-state");
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ["another site", { "sec-fetch-site": "cross-site" }],
    ["a sibling address", { "sec-fetch-site": "same-site" }],
    ["outside a browser page", { "sec-fetch-site": "none" }],
    ["a browser that does not say", {}],
  ])("asks before connecting from a link opened from %s", async (_from, headers) => {
    const response = await app.request(
      "/api/integrations/slack/start?returnTo=%2Fsettings%3Ftab%3D1",
      { headers },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const page = await response.text();
    expect(page).toContain("Connect Slack?");
    expect(page).toContain("Acme &lt;Ops&gt;");
    expect(page).toContain(
      '<form method="post" action="/api/integrations/slack/start?returnTo=%2Fsettings%3Ftab%3D1">',
    );
    expect(createIntegrationConnectionState).not.toHaveBeenCalled();
  });

  it("starts right away from Superlog's own pages", async () => {
    const response = await app.request("/api/integrations/slack/start", sameOrigin);

    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).origin).toBe("https://slack.com");
    expect(createIntegrationConnectionState).toHaveBeenCalledOnce();
  });

  it("starts from the confirmation page's same-origin post", async () => {
    const response = await app.request("/api/integrations/slack/start?returnTo=%2Fsettings", {
      headers: { "sec-fetch-site": "same-origin" },
      method: "POST",
    });

    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("state")).toBe("slack-state");
    expect(createIntegrationConnectionState).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "slack", returnTo: "/settings" }),
    );
  });

  it("starts from a post that names this application's origin when the browser does not say where it came from", async () => {
    const response = await app.request("/api/integrations/slack/start", {
      headers: { origin: "https://responder.example" },
      method: "POST",
    });

    expect(response.status).toBe(302);
  });

  it.each([
    ["another site", { "sec-fetch-site": "cross-site", origin: "https://attacker.example" }],
    ["a sibling address", { "sec-fetch-site": "same-site", origin: "https://docs.responder.example" }],
    ["an unknown origin", { origin: "https://attacker.example" }],
    ["no origin at all", {}],
  ])("refuses a post from %s", async (_from, headers) => {
    const response = await app.request("/api/integrations/slack/start", {
      headers,
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(createIntegrationConnectionState).not.toHaveBeenCalled();
  });

  it("still asks signed-out visitors to sign in first", async () => {
    vi.mocked(getActiveTenant).mockResolvedValue({ ok: false, error: "Unauthorized", status: 401 });

    const response = await app.request("/api/integrations/slack/start", {
      headers: { "sec-fetch-site": "cross-site" },
    });

    expect(response.status).toBe(401);
  });
});
