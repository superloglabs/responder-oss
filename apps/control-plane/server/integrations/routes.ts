import { integrationAccountDetails } from "./account-details.js";
import { chatConnectionRoutes } from "./chat-connection.js";
import { customMcpToolRoutes } from "./custom-mcp-tools.js";
import { awsLogSubscriptionRoutes, removeAwsLogSubscriptionsBeforeDisconnect, restoreAwsLogSubscriptions } from "./aws-log-subscriptions.js";
import { renderConnectionRoutes } from "./render.js";
import { createVercelSourceAfterConnect, removeVercelSourcesBeforeDisconnect } from "../telemetry/vercel-sources.js";
import { awsFirewallPrincipalArn } from "../../../../packages/core/src/integrations/aws-firewall.js";
import { awsFirewallRoutes } from "./aws-firewall.js";
import { releaseExtensionFirewall } from "../extensions.js";
import { awsLogSubscriptionPrincipalArnForStacks } from "../../../../packages/core/src/integrations/aws-log-subscriptions.js";
import {
  AWS_REGISTRATION_UNAVAILABLE_ERROR,
  awsRegistrationRoutes,
  startAwsRegistration,
} from "./aws-registration.js";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { captureAnalyticsEvent } from "@responder/core/analytics";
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
  getRecoverableSentryIntegrationAccount,
  listConnectedSentryIntegrationAccounts,
  listOrganizationIntegrationAccounts,
  replaceGitHubInstallationAccount,
  replaceIntegrationResources,
  replaceIntegrationResourcesIfCredentialsMatch,
  replaceRepositories,
  setIntegrationAccountStatus,
  setIntegrationAccountStatusIfCredentialsMatch,
  updateIntegrationAccountCredentials,
  updateIntegrationAccountSetup,
  updateIntegrationConnectionStateMetadata,
  upsertGitHubInstallationAccount,
  upsertIntegrationAccount,
} from "../../../../packages/core/src/db/integrations.js";
import {
  disableAgentsWithUnavailableRepositories,
  startDefaultSlackThreadMode,
} from "../../../../packages/core/src/db/agents.js";
import {
  beginCustomMcpOAuth,
  callCustomMcpTool,
  customMcpAllowedTools,
  finishCustomMcpOAuth,
  listCustomMcpTools,
  parseCustomMcpCredentials,
  type StoredCustomMcpOAuthState,
  validateCustomMcpUrl,
  verifyCustomMcpConnection,
} from "../../../../packages/core/src/integrations/custom-mcp.js";
import {
  createDash0WebhookSecret,
  normalizeDash0McpUrl,
  parseDash0Credentials,
} from "../../../../packages/core/src/integrations/dash0.js";
import {
  parsePostHogCredentials,
  postHogAccessLevelSchema,
  postHogMcpUrl,
  postHogOAuthScope,
} from "../../../../packages/core/src/integrations/posthog.js";
import {
  assertCloudflareReadOnlyGrant,
  CLOUDFLARE_MCP_URL,
  CLOUDFLARE_OAUTH_SCOPE,
  CloudflareWriteScopeError,
  parseCloudflareCredentials,
} from "../../../../packages/core/src/integrations/cloudflare.js";
import {
  assertRailwayGrant,
  parseRailwayCredentials,
  RAILWAY_API_ORIGIN,
  RAILWAY_RESOURCE_INDICATOR,
  railwayAccessLevelSchema,
  railwayOAuthScope,
  RailwayScopeError,
} from "../../../../packages/core/src/integrations/railway.js";
import {
  GRAFANA_CLOUD_OAUTH_SCOPE,
  normalizeGrafanaCloudStackUrl,
  normalizeGrafanaUrl,
  parseGrafanaCredentials,
} from "../../../../packages/core/src/integrations/grafana.js";
import { getActiveTenant } from "../tenant.js";
import { organizationHasCapability } from "../../../../packages/core/src/db/organization-capabilities.js";
import {
  automationOnlyIntegrationIds,
  getIntegrationDefinition,
  integrationCatalog,
  integrationIsConfigured,
  productIntegrationIds,
  signalOnlyIntegrationIds,
} from "./catalog.js";
import {
  exchangeGitHubCode,
  GitHubInstallationAccessError,
  githubInstallationAccessProblem,
  GitHubOAuthError,
  githubAuthorizeUrl,
  githubInstallUrl,
  listGitHubUserInstallationRepositoryAccess,
  listGitHubUserInstallations,
  listGitHubRepositories,
  verifyGitHubUserInstallation,
} from "./github.js";
import {
  connectionStartConfirmation,
  openedFromSameOrigin,
  postedFromSameOrigin,
} from "./start-confirmation.js";
import {
  completeGitHubPullRequestAuthorConnection,
  GitHubPullRequestAuthorError,
  githubPullRequestAuthorPurpose,
  githubPullRequestAuthorRoutes,
} from "./github-pull-request-author.js";
import {
  exchangeSlackCode,
  listSlackChannels,
  slackAuthorizeUrl,
} from "./slack.js";
import {
  discordAuthorizeUrl,
  exchangeDiscordCode,
  listDiscordChannels,
  registerDiscordAutomationCommand,
} from "./discord.js";
import {
  datadogAccount,
  DatadogCredentialsError,
} from "./datadog.js";
import { getDatadogSite } from "../../../../packages/core/src/integrations/datadog.js";
import {
  signozAccount,
  SignozCredentialsError,
  SignozInstanceNotFoundError,
} from "./signoz.js";
import {
  parseSignozInstanceUrl,
  signozWebhookSecret,
} from "../../../../packages/core/src/integrations/signoz.js";
import {
  honeycombAccount,
  HoneycombCredentialsError,
  HoneycombScopesError,
} from "./honeycomb.js";
import {
  getHoneycombRegion,
  honeycombRegionIds,
  honeycombWebhookSecret,
} from "../../../../packages/core/src/integrations/honeycomb.js";
import {
  betterStackAccount,
  BetterStackCredentialsError,
} from "./betterstack.js";
import { betterStackWebhookSecret } from "../../../../packages/core/src/integrations/betterstack.js";
import {
  createDevRevTicketWebhook,
  deleteDevRevWebhook,
  DevRevApiError,
  getDevRevOrganization,
  parseDevRevCredentials,
} from "../../../../packages/core/src/integrations/devrev.js";
import {
  exchangeJiraOAuthCode,
  getJiraAccount,
  JiraApiError,
  jiraAuthorizeUrl,
  jiraOAuthConfigured,
  jiraOAuthCredentials,
  listJiraAccessibleSites,
  parseJiraSiteUrl,
  type JiraOAuthTokens,
  type JiraSite,
} from "../../../../packages/core/src/integrations/jira.js";
import {
  AXIOM_MCP_URL,
  AXIOM_WEBHOOK_BODY_TEMPLATE,
  axiomWebhookSecret,
  parseAxiomCredentials,
} from "../../../../packages/core/src/integrations/axiom.js";
import {
  createLinearPkce,
  exchangeLinearOAuthCode,
  getLinearWorkspace,
  LINEAR_APP_ACTOR,
  LINEAR_AUTH_VERSION,
  LINEAR_MCP_URL,
  LINEAR_READONLY_MCP_URL,
  linearAuthorizeUrl,
  linearDefaultClientId,
} from "../../../../packages/core/src/integrations/linear.js";
import {
  CLICKSTACK_CLOUD_MCP_URL,
  clickStackAccount,
  clickStackCloudAuthorizeUrl,
  ClickStackCredentialsError,
  ClickStackOAuthError,
  createClickStackPkce,
  exchangeClickStackCloudCode,
  registerClickStackCloudClient,
} from "./clickstack.js";
import {
  exchangeSentryGrant,
  listSentryProjects,
  SentryApiError,
  sentryErrorNeedsReconnect,
  sentryInstallUrl,
  verifySentryInstallation,
} from "./sentry.js";
import {
  getFreshSentryCredentials,
  getSentryOrganizationSlug,
  SentryConnectionChangedError,
  StoredSentryConnectionError,
} from "./sentry-credentials.js";
import {
  upstashAccount,
  UpstashCredentialsError,
} from "./upstash.js";
import {
  GrafanaCredentialsError,
  grafanaServiceAccountOrganization,
} from "./grafana.js";
import { cloudflareConnectionProfile } from "./cloudflare.js";
import {
  railwayClientMetadataDocument,
  railwayClientMetadataUrl,
  railwayConnectionProfile,
} from "./railway.js";
import {
  langfuseProject,
  LangfuseCredentialsError,
} from "./langfuse.js";
import {
  BraintrustCredentialsError,
  BraintrustMcpUnavailableError,
  BraintrustOrganizationError,
} from "@responder/core/integrations/braintrust";
import { braintrustAccount } from "./braintrust.js";
import {
  exchangeVercelCode,
  getVercelAccount,
  getVercelConfiguration,
  listVercelProjects,
  vercelInstallUrl,
} from "./vercel.js";
import {
  axiomWebhookUrl,
  devrevWebhookUrl,
  signozWebhookUrl,
  honeycombWebhookUrl,
  betterStackWebhookUrl,
  dash0WebhookUrl,
  cellCallbackUrl,
  integrationCallbackUrl,
  settingsRedirect,
} from "./urls.js";
import {
  awsAccountIdSchema,
  awsCloudFormationQuickCreateUrl,
  awsCloudFormationTemplate,
  awsParameterizedCloudFormationTemplate,
  awsConnectionCredentialsSchema,
  createAwsCloudFormationTemplateUrl,
  awsIntegrationPrincipalArn,
  awsInvestigationRoleArn,
  createAwsExternalId,
  verifyAwsInvestigationRole,
} from "../../../../packages/core/src/integrations/aws.js";
import {
  createGcpSessionName,
  gcpConnectionCredentialsSchema,
  gcpProjectIdSchema,
} from "../../../../packages/core/src/integrations/gcp.js";
import {
  createGcpPkce,
  exchangeGcpOAuthCode,
  gcpAuthorizeUrl,
  type GcpProject,
  gcpProjectSchema,
  listGcpProjects,
  revokeGcpOAuthToken,
} from "../../../../packages/core/src/integrations/gcp-setup.js";
import {
  gcpSetupStateSchema,
  startGcpProjectSetup,
} from "../../../../packages/core/src/integrations/gcp-setup-job.js";
import {
  queueGcpProjectSetup,
  queueSlackConnect,
} from "../investigations/queue.js";
import { slackConnectConfig } from "../../../../packages/core/src/integrations/slack-connect.js";
import {
  hasRequiredSupabaseTools,
  parseSupabaseProjects,
  supabaseAccessModeSchema,
  type SupabaseAccessMode,
  supabaseCredentialsSchema,
  supabaseDiscoveryMcpUrl,
  supabaseDisplayName,
  supabaseExternalAccountId,
  supabaseMcpUrl,
  type SupabaseProject,
  supabaseProjectRefSchema,
  supabaseProjectSchema,
} from "../../../../packages/core/src/integrations/supabase.js";

const providerSchema = z.enum(productIntegrationIds);
// Without an account ID, the connection starts one-click setup and the stack
// reports its account.
const awsConnectionSchema = z.object({
  accountId: awsAccountIdSchema.optional(),
  // Asks for the stack with the Firewall role too.
  firewall: z.boolean().optional(),
  returnTo: z.string().max(2_048).optional(),
});
const awsVerificationSchema = z.object({
  integrationAccountId: z.uuid(),
  returnTo: z.string().max(2_048).optional(),
});
const gcpProjectSelectionSchema = z.object({
  projectIds: z.array(gcpProjectIdSchema).min(1).max(50),
  selectionState: z.string().min(1).max(512),
});
const gcpSelectionCredentialsSchema = z.object({
  accessToken: z.string().min(1),
  projects: z.array(gcpProjectSchema).min(1).max(1_000),
});

// Setup fails itself after 15 minutes. A run still marked running well past
// that lost its worker job, so report it as failed instead of in progress.
const STALLED_GCP_SETUP_MS = 20 * 60 * 1_000;

function publicGcpSetupState(
  metadata: Record<string, unknown>,
  now = Date.now(),
) {
  const setup = gcpSetupStateSchema.safeParse(metadata.setup);
  if (!setup.success) return null;
  const { message, startedAt, status, step, updatedAt } = setup.data;
  if (status === "running" && now - Date.parse(startedAt) > STALLED_GCP_SETUP_MS) {
    return {
      message: "Setup stopped before it finished. Reconnect the project to try again.",
      status: "failed" as const,
      step,
      updatedAt,
    };
  }
  return { message, status, step, updatedAt };
}
const pendingConnectionCredentialsSchema = z.object({
  encryptedCredentials: z.string().min(1),
});

function recoverAwsConnectionCredentials(encryptedCredentials: string) {
  try {
    return awsConnectionCredentialsSchema.safeParse(
      decryptCredentials<Record<string, unknown>>(encryptedCredentials),
    );
  } catch {
    return null;
  }
}

function recoverGcpConnectionCredentials(encryptedCredentials: string) {
  try {
    return gcpConnectionCredentialsSchema.safeParse(
      decryptCredentials<Record<string, unknown>>(encryptedCredentials),
    );
  } catch {
    return null;
  }
}

async function prepareGcpAccount(input: {
  organizationId: string;
  project: GcpProject;
}): Promise<{ accountId: string; connected: boolean }> {
  const existing = await getOrganizationIntegrationAccountByExternalId({
    externalAccountId: input.project.projectId,
    organizationId: input.organizationId,
    provider: "gcp",
  });
  const existingCredentials = existing?.encryptedCredentials
    ? recoverGcpConnectionCredentials(existing.encryptedCredentials)
    : null;
  // Reconnecting keeps the broker session name, so the setup repairs the
  // existing Google binding instead of trusting a second principal.
  if (
    existing?.status === "connected" && existingCredentials?.success &&
    existingCredentials.data.projectNumber === input.project.projectNumber
  ) {
    return { accountId: existing.id, connected: true };
  }
  const accountId = await upsertIntegrationAccount({
    organizationId: input.organizationId,
    provider: "gcp",
    externalAccountId: input.project.projectId,
    displayName: `GCP · ${input.project.projectId}`,
    encryptedCredentials: encryptCredentials({
      projectId: input.project.projectId,
      projectNumber: input.project.projectNumber,
      sessionName: existingCredentials?.success
        ? existingCredentials.data.sessionName
        : createGcpSessionName(),
    }),
    credentialKeyVersion: 1,
    metadata: {
      permissionRoles: [
        "roles/cloudasset.viewer",
        "roles/logging.viewer",
        "roles/monitoring.viewer",
      ],
      projectName: input.project.name,
      projectNumber: input.project.projectNumber,
      serviceAccountId: "responder-investigation",
    },
    status: "pending",
  });
  return { accountId, connected: false };
}
const datadogConnectionSchema = z.object({
  apiKey: z.string().trim().min(1).max(512),
  applicationKey: z.string().trim().min(1).max(512),
  returnTo: z.string().max(2_048).optional(),
  site: z.string().min(1),
});
const signozConnectionSchema = z.object({
  apiKey: z.string().trim().min(1).max(4_096),
  instanceUrl: z.string().trim().min(1).max(2_048),
  returnTo: z.string().max(2_048).optional(),
});
const honeycombConnectionSchema = z.object({
  keyId: z.string().trim().min(1).max(512),
  keySecret: z.string().trim().min(1).max(4_096),
  region: z.enum(honeycombRegionIds),
  returnTo: z.string().max(2_048).optional(),
});
const betterStackConnectionSchema = z.object({
  apiToken: z.string().trim().min(1).max(4_096),
  returnTo: z.string().max(2_048).optional(),
});
const dash0ConnectionSchema = z.object({
  mcpUrl: z.string().trim().url().max(2_048),
  returnTo: z.string().max(2_048).optional(),
});
const upstashConnectionSchema = z.object({
  apiKey: z.string().trim().min(1).max(4_096),
  email: z.string().trim().email().max(320),
  returnTo: z.string().max(2_048).optional(),
});
const jiraSiteSelectionSchema = z.object({
  cloudId: z.string().min(1).max(256),
  selectionState: z.string().min(1).max(512),
});
const jiraSelectionSchema = z.object({
  tokens: z.object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: z.number().int().positive(),
    scope: z.string(),
  }),
  sites: z.array(z.object({ cloudId: z.string().min(1), siteUrl: z.string().url(), name: z.string() })).min(1),
});
const jiraConnectionSchema = z.object({
  email: z.string().trim().email().max(320),
  returnTo: z.string().max(2_048).optional(),
  siteUrl: z.string().trim().min(1).max(2_048),
  token: z.string().trim().min(1).max(4_096),
});
const devrevConnectionSchema = z.object({
  returnTo: z.string().max(2_048).optional(),
  token: z.string().trim().min(1).max(4_096),
});
const langfuseConnectionSchema = z.object({
  baseUrl: z.string().trim().url().max(2_048),
  publicKey: z.string().trim().min(1).max(512),
  returnTo: z.string().max(2_048).optional(),
  secretKey: z.string().trim().min(1).max(4_096),
});
const braintrustConnectionSchema = z.object({
  apiKey: z.string().trim().min(1).max(4_096),
  orgName: z.string().trim().min(1).max(256).optional(),
  returnTo: z.string().max(2_048).optional(),
});
const supabaseConnectionSchema = z.object({
  accessMode: supabaseAccessModeSchema,
  returnTo: z.string().max(2_048).optional(),
});
const supabaseProjectSelectionSchema = z.object({
  projectRef: supabaseProjectRefSchema,
  selectionState: z.string().min(1).max(8_192),
});
const supabaseOAuthSetupSchema = supabaseCredentialsSchema.omit({
  projectRef: true,
});
const supabaseSelectionCredentialsSchema = supabaseOAuthSetupSchema.extend({
  projects: z.array(supabaseProjectSchema).min(2).max(1_000),
});
const customMcpConnectionSchema = z.discriminatedUnion("authType", [
  z.object({
    apiToken: z.string().trim().min(1).max(16_384),
    authType: z.literal("api_token"),
    displayName: z.string().trim().min(1).max(120),
    mcpUrl: z.string().trim().url().max(2_048),
    returnTo: z.string().max(2_048).optional(),
  }),
  z.object({
    authType: z.literal("oauth"),
    displayName: z.string().trim().min(1).max(120),
    mcpUrl: z.string().trim().url().max(2_048),
    returnTo: z.string().max(2_048).optional(),
  }),
]);
const clickStackConnectionSchema = z.discriminatedUnion("deployment", [
  z.object({
    deployment: z.literal("cloud"),
    returnTo: z.string().max(2_048).optional(),
    serviceId: z.uuid(),
  }),
  z.object({
    accessKey: z.string().trim().min(1).max(2_048),
    deployment: z.literal("self_hosted"),
    mcpUrl: z.string().trim().url().max(2_048),
    returnTo: z.string().max(2_048).optional(),
  }),
]);
const grafanaConnectionSchema = z.discriminatedUnion("deployment", [
  z.object({
    deployment: z.literal("cloud"),
    returnTo: z.string().max(2_048).optional(),
    stackUrl: z.string().trim().min(1).max(2_048),
  }),
  z.object({
    deployment: z.literal("self_hosted"),
    grafanaUrl: z.string().trim().url().max(2_048),
    returnTo: z.string().max(2_048).optional(),
    serviceAccountToken: z.string().trim().min(1).max(4_096),
  }),
]);
const vercelCallbackSchema = z.object({
  code: z.string().trim().min(1).max(2_048),
  configurationId: z.string().regex(/^icfg_[A-Za-z0-9]+$/u),
  teamId: z.string().regex(/^team_[A-Za-z0-9]+$/u).optional(),
});

type BrowserOAuthProvider =
  | "axiom"
  | "clickstack"
  | "cloudflare"
  | "custom_mcp"
  | "dash0"
  | "discord"
  | "gcp"
  | "github"
  | "grafana"
  | "jira"
  | "linear"
  | "posthog"
  | "railway"
  | "sentry"
  | "slack"
  | "supabase"
  | "vercel";

async function consumeBrowserOAuthConnectionState(input: {
  headers: Headers;
  provider: BrowserOAuthProvider;
  state: string;
}): Promise<Awaited<ReturnType<typeof consumeIntegrationConnectionState>>> {
  // Provider state proves that the callback belongs to a flow, but it does not
  // prove that the browser completing that flow is the Responder user who
  // started it. Authenticate before consuming state so signed-out callbacks do
  // not destroy a legitimate user's pending flow.
  const tenant = await getActiveTenant(input.headers);
  if (tenant.ok === false) return null;

  const connectionState = await consumeIntegrationConnectionState(
    input.provider,
    input.state,
    {
      organizationId: tenant.organizationId,
      userId: tenant.user.id,
    },
  );
  if (
    !connectionState ||
    connectionState.userId !== tenant.user.id ||
    connectionState.organizationId !== tenant.organizationId
  ) {
    return null;
  }
  return connectionState;
}

function callbackErrorReason(error: unknown): string {
  if (error instanceof GitHubPullRequestAuthorError) return error.reason;
  if (error instanceof GitHubInstallationAccessError) return error.reason;
  if (error instanceof GitHubOAuthError) {
    if (error.githubCode === "incorrect_client_credentials") {
      return "integration_misconfigured";
    }
    if (error.githubCode === "redirect_uri_mismatch") return "callback_mismatch";
    if (error.githubCode === "bad_verification_code") return "expired_code";
    if (error.githubCode === "unverified_user_email") {
      return "unverified_email";
    }
  }
  return "connection_failed";
}

// GitHub can return from the setup page of an app that is already installed
// without the state Responder sent, for example after the user changes the
// installation's repositories. Without state, the callback's code and
// installation cannot be trusted. When the signed-in user has a GitHub flow
// pending, continue it through user authorization, which keeps the state and
// checks that the user can access the installation.
async function resumeGitHubSetupWithoutState(input: {
  headers: Headers;
  installationId: string | undefined;
  setupAction: string | undefined;
}): Promise<string> {
  const invalidState = settingsRedirect("/settings", "github", "error", "invalid_state");
  const log = (outcome: string) =>
    console.info(JSON.stringify({ event: "github_setup_callback_without_state", outcome }));

  const installationId = z.coerce.number().int().positive().safeParse(input.installationId);
  if (
    !installationId.success ||
    (input.setupAction !== "install" && input.setupAction !== "update")
  ) {
    log("invalid_callback");
    return invalidState;
  }
  const tenant = await getActiveTenant(input.headers);
  if (tenant.ok === false) {
    log("signed_out");
    return invalidState;
  }
  const pending = await getPendingIntegrationConnectionState("github", {
    organizationId: tenant.organizationId,
    userId: tenant.user.id,
  });
  if (!pending) {
    log("no_pending_flow");
    return invalidState;
  }

  const state = await createIntegrationConnectionState({
    metadata: { ...pending.metadata, installationId: installationId.data },
    organizationId: tenant.organizationId,
    provider: "github",
    returnTo: pending.returnTo,
    routingUrl: cellCallbackUrl("github"),
    userId: tenant.user.id,
  });
  log("resumed");
  return githubAuthorizeUrl(state);
}

function browserOAuthErrorReason(error: string | undefined): string {
  return error === "access_denied" ? "cancelled" : "connection_failed";
}

function logCallbackError(
  provider: string,
  error: unknown,
  context?: Record<string, unknown>,
): void {
  const message = error instanceof Error ? error.message : "Unknown integration error";
  const httpStatus = error instanceof SentryApiError
    ? error.httpStatus
    : undefined;
  if (context) {
    console.error(
      JSON.stringify({
        ...context,
        error: message,
        event: "integration_callback_failed",
        ...(httpStatus ? { httpStatus } : {}),
        provider: provider.toLowerCase(),
      }),
    );
  } else {
    console.error(
      JSON.stringify({
        error: message,
        event: "integration_callback_failed",
        ...(httpStatus ? { httpStatus } : {}),
        provider: provider.toLowerCase(),
      }),
    );
  }
}

function logClickStackConnectError(
  error: ClickStackCredentialsError | ClickStackOAuthError,
  organizationId: string,
  deployment: "cloud" | "self_hosted",
): void {
  console.error(
    JSON.stringify({
      deployment,
      error: error.message,
      event: "clickstack_connect_failed",
      organizationId,
      provider: "clickstack",
    }),
  );
}

const safeCustomMcpErrorMessages = new Set([
  "MCP URLs cannot contain credentials",
  "MCP URLs must use HTTPS",
  "MCP URLs must use a public host",
  "MCP URLs must resolve only to public addresses",
  "MCP request redirected too many times",
  "The MCP OAuth access token is missing",
  "The MCP server did not return an access token",
  "The MCP server did not start an OAuth authorization flow",
  "The custom MCP connection is not using OAuth",
  "The custom MCP connection was not updated",
  "The pending custom MCP connection was not found",
]);

function safeCustomMcpErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return "UnknownError";
  if (safeCustomMcpErrorMessages.has(error.message)) return error.message;
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)
    ? `${error.name} (${code})`
    : error.name;
}

function logCustomMcpError(
  stage: "callback" | "connect" | "webhook-config",
  error: unknown,
  accountId?: string,
): void {
  console.error(
    JSON.stringify({
      ...(accountId ? { accountId } : {}),
      errorType: error instanceof Error ? error.name : "UnknownError",
      event: "custom_mcp_connection_failed",
      message: safeCustomMcpErrorMessage(error),
      stage,
    }),
  );
}

type CustomMcpConnectionOutcome =
  | "connected"
  | "oauth_started"
  | "validation_failed"
  | "verify_failed";

export function customMcpConnectionMetricEvent(
  outcome: CustomMcpConnectionOutcome,
  timestamp = Date.now(),
) {
  return {
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Dimensions: [["outcome"]],
          Metrics: [
            { Name: "custom_mcp.connection.total", Unit: "Count" },
          ],
          Namespace: "Responder",
        },
      ],
    },
    outcome,
    "custom_mcp.connection.total": 1,
  };
}

function recordCustomMcpConnectionOutcome(
  outcome: CustomMcpConnectionOutcome,
): void {
  console.info(JSON.stringify(customMcpConnectionMetricEvent(outcome)));
}

function withIntegrationAccountId(url: string, accountId: string): string {
  const redirect = new URL(url);
  redirect.searchParams.set("integration_account_id", accountId);
  return redirect.toString();
}

function withSelectionState(
  url: string,
  selectionState: string,
): string {
  const redirect = new URL(url);
  redirect.searchParams.set("selection_state", selectionState);
  return redirect.toString();
}

async function completeSupabaseConnection(input: {
  accessMode: SupabaseAccessMode;
  oauth: StoredCustomMcpOAuthState;
  organizationId: string;
  project: SupabaseProject;
  userId: string;
}): Promise<string> {
  const mcpUrl = supabaseMcpUrl({
    accessMode: input.accessMode,
    projectRef: input.project.ref,
  });
  const accessToken = input.oauth.tokens?.access_token;
  if (!accessToken) throw new Error("The Supabase OAuth access token is missing");
  const tools = await listCustomMcpTools({ accessToken, mcpUrl });
  if (!hasRequiredSupabaseTools({ accessMode: input.accessMode, tools })) {
    throw new Error("Supabase did not expose the required context tools");
  }
  const accountId = await upsertIntegrationAccount({
    organizationId: input.organizationId,
    provider: "supabase",
    externalAccountId: supabaseExternalAccountId({
      accessMode: input.accessMode,
      projectRef: input.project.ref,
    }),
    displayName: supabaseDisplayName({
      accessMode: input.accessMode,
      projectName: input.project.name,
      projectRef: input.project.ref,
    }),
    encryptedCredentials: encryptCredentials({
      accessMode: input.accessMode,
      authType: "oauth",
      mcpUrl,
      oauth: input.oauth,
      projectRef: input.project.ref,
    }),
    credentialKeyVersion: 1,
    metadata: {
      accessMode: input.accessMode,
      mcpUrl,
      organizationId: input.project.organizationId,
      organizationSlug: input.project.organizationSlug,
      projectName: input.project.name,
      projectRef: input.project.ref,
    },
    status: "connected",
  });
  await captureAnalyticsEvent({
    distinctId: input.userId,
    event: "integration connected",
    organizationId: input.organizationId,
    properties: {
      access_mode: input.accessMode,
      integration_account_id: accountId,
      provider: "supabase",
      project_ref: input.project.ref,
      tool_count: tools.length,
    },
  });
  return accountId;
}

async function completeSentrySetup(input: {
  accessToken: string;
  accountId: string;
  expectedEncryptedCredentials?: string;
  installationId: string;
  organizationId?: string;
  organizationSlug: string;
}): Promise<number> {
  const projects = await listSentryProjects(
    input.accessToken,
    input.organizationSlug,
  );
  await verifySentryInstallation(input.accessToken, input.installationId);
  if (input.expectedEncryptedCredentials && input.organizationId) {
    const updated = await replaceIntegrationResourcesIfCredentialsMatch({
      encryptedCredentials: input.expectedEncryptedCredentials,
      integrationAccountId: input.accountId,
      kind: "sentry_project",
      organizationId: input.organizationId,
      provider: "sentry",
      resources: projects,
    });
    if (!updated) throw new SentryConnectionChangedError();
  } else {
    await replaceIntegrationResources(input.accountId, "sentry_project", projects);
    await setIntegrationAccountStatus(input.accountId, "connected");
  }
  return projects.length;
}

async function retrySentrySetup(organizationId: string): Promise<{
  accountId: string;
  resourceCount: number;
} | null> {
  const account = await getRecoverableSentryIntegrationAccount(organizationId);
  if (!account?.encryptedCredentials) return null;
  let expectedEncryptedCredentials = account.encryptedCredentials;
  try {
    const fresh = await getFreshSentryCredentials({
      accountId: account.id,
      allowedStatuses: ["connected", "error", "pending"],
      forceRefresh: true,
      organizationId,
    });
    expectedEncryptedCredentials = fresh.encryptedCredentials;
    const organizationSlug = getSentryOrganizationSlug(account.metadata);
    const resourceCount = await completeSentrySetup({
      accessToken: fresh.credentials.accessToken,
      accountId: account.id,
      expectedEncryptedCredentials,
      installationId: fresh.credentials.installationId,
      organizationId,
      organizationSlug,
    });
    return { accountId: account.id, resourceCount };
  } catch (error) {
    if (
      error instanceof StoredSentryConnectionError ||
      sentryErrorNeedsReconnect(error)
    ) {
      await setIntegrationAccountStatusIfCredentialsMatch({
        encryptedCredentials: expectedEncryptedCredentials,
        integrationAccountId: account.id,
        organizationId,
        provider: "sentry",
        status: "error",
      });
    }
    throw error;
  }
}

export async function startIntegrationConnection(input: {
  provider: string;
  organizationId: string;
  user: { id: string };
  returnTo?: string;
  mode?: string;
}): Promise<Response> {
  const tenant = input;
  const parsedProvider = providerSchema.safeParse(input.provider);
  if (!parsedProvider.success) {
    return Response.json({ error: "Unknown integration provider" }, { status: 404 });
  }

  const definition = getIntegrationDefinition(parsedProvider.data);
  if (!definition?.implemented) {
    return Response.json({ error: "Integration is not available yet" }, { status: 501 });
  }

  if (
    automationOnlyIntegrationIds.has(parsedProvider.data) &&
    !(await organizationHasCapability(tenant.organizationId, "automations"))
  ) {
    return Response.json({ error: "Unknown integration provider" }, { status: 404 });
  }
  if (
    signalOnlyIntegrationIds.has(parsedProvider.data) &&
    !(await organizationHasCapability(tenant.organizationId, "signal"))
  ) {
    return Response.json({ error: "Unknown integration provider" }, { status: 404 });
  }
  if (!integrationIsConfigured(definition)) {
    return Response.json({ error: "Integration application is not configured" }, { status: 503 });
  }
  // Jira connects through Atlassian's consent screen when the OAuth app is
  // configured, and with an API token otherwise.
  if (parsedProvider.data === "jira" && jiraOAuthConfigured()) {
    try {
      const state = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "jira",
        returnTo: input.returnTo,
        routingUrl: cellCallbackUrl("jira"),
      });
      return Response.redirect(
        jiraAuthorizeUrl({ redirectUri: integrationCallbackUrl("jira"), state }),
      );
    } catch (error) {
      logCallbackError("Jira", error, { organizationId: tenant.organizationId, stage: "start" });
      return Response.redirect(
        settingsRedirect(input.returnTo ?? jiraSetupPath, "jira", "error", "connection_failed"),
      );
    }
  }
  if (
    parsedProvider.data === "aws" ||
    parsedProvider.data === "datadog" ||
    parsedProvider.data === "devrev" ||
    parsedProvider.data === "dash0" ||
    parsedProvider.data === "grafana" ||
    parsedProvider.data === "clickstack" ||
    parsedProvider.data === "upstash" ||
    parsedProvider.data === "langfuse" ||
    parsedProvider.data === "braintrust" ||
    parsedProvider.data === "supabase" ||
    parsedProvider.data === "signoz" ||
    parsedProvider.data === "honeycomb" ||
    parsedProvider.data === "betterstack" ||
    parsedProvider.data === "jira" ||
    parsedProvider.data === "render"
  ) {
    return Response.json({ error: `Use the ${definition.name} connection endpoint` }, { status: 405 });
  }
  if (parsedProvider.data === "custom_mcp") {
    return Response.json({ error: "Use the custom MCP connection endpoint" }, { status: 405 });
  }
  if (parsedProvider.data === "sentry") {
    try {
      const retriedAccount = await retrySentrySetup(tenant.organizationId);
      if (retriedAccount) {
        await captureAnalyticsEvent({
          distinctId: tenant.user.id,
          event: "integration connected",
          organizationId: tenant.organizationId,
          properties: {
            integration_account_id: retriedAccount.accountId,
            provider: "sentry",
            resource_count: retriedAccount.resourceCount,
          },
        });
        return Response.redirect(
          settingsRedirect(
            input.returnTo ?? "/settings",
            "sentry",
            "connected",
          ),
        );
      }
    } catch (error) {
      logCallbackError("Sentry retry", error);
    }
  }
  if (parsedProvider.data === "gcp") {
    try {
      const pkce = createGcpPkce();
      const gcpState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "gcp",
        codeVerifier: pkce.codeVerifier,
        returnTo: input.returnTo,
        routingUrl: cellCallbackUrl("gcp"),
      });
      return Response.redirect(
        gcpAuthorizeUrl({
          codeChallenge: pkce.codeChallenge,
          redirectUri: integrationCallbackUrl("gcp"),
          state: gcpState,
        }),
      );
    } catch (error) {
      logCallbackError("GCP", error, {
        organizationId: tenant.organizationId,
        stage: "start",
      });
      return Response.redirect(
        settingsRedirect(
          input.returnTo ?? "/settings",
          "gcp",
          "error",
          "connection_failed",
        ),
      );
    }
  }
  if (parsedProvider.data === "linear") {
    try {
      const pkce = createLinearPkce();
      const linearState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "linear",
        codeVerifier: pkce.codeVerifier,
        returnTo: input.returnTo,
        routingUrl: cellCallbackUrl("linear"),
      });
      return Response.redirect(
        linearAuthorizeUrl({
          codeChallenge: pkce.codeChallenge,
          redirectUri: integrationCallbackUrl("linear"),
          state: linearState,
        }),
      );
    } catch (error) {
      logCustomMcpError("connect", error);
      return Response.redirect(
        settingsRedirect(
          input.returnTo ?? "/settings",
          "linear",
          "error",
          "connection_failed",
        ),
      );
    }
  }
  if (parsedProvider.data === "axiom") {
    let accountId: string | undefined;
    let preserveExistingAccount = false;
    try {
      const existing = await getOrganizationIntegrationAccountByExternalId({
        externalAccountId: AXIOM_MCP_URL,
        organizationId: tenant.organizationId,
        provider: "axiom",
      });
      preserveExistingAccount = Boolean(existing);
      accountId =
        existing?.id ??
        (await upsertIntegrationAccount({
          organizationId: tenant.organizationId,
          provider: "axiom",
          externalAccountId: AXIOM_MCP_URL,
          displayName: "Axiom",
          encryptedCredentials: encryptCredentials({
            authType: "oauth",
            mcpUrl: AXIOM_MCP_URL,
            oauth: {},
          }),
          credentialKeyVersion: 1,
          metadata: { authType: "oauth", mcpUrl: AXIOM_MCP_URL },
          status: "pending",
        }));
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "axiom",
        codeVerifier: JSON.stringify({ accountId, preserveExistingAccount }),
        returnTo: input.returnTo,
        routingUrl: cellCallbackUrl("axiom"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        connectionState,
        mcpUrl: AXIOM_MCP_URL,
        redirectUrl: integrationCallbackUrl("axiom"),
      });
      const updated = await updateIntegrationConnectionStateMetadata({
        metadata: {
          encryptedCredentials: encryptCredentials({
            authType: "oauth",
            mcpUrl: AXIOM_MCP_URL,
            oauth: oauthResult.oauth,
          }),
        },
        organizationId: tenant.organizationId,
        provider: "axiom",
        state: connectionState,
        userId: tenant.user.id,
      });
      if (!updated) throw new Error("The Axiom OAuth state was not updated");
      return Response.redirect(oauthResult.authorizationUrl);
    } catch (error) {
      logCustomMcpError("connect", error, accountId);
      if (accountId && !preserveExistingAccount) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          () => undefined,
        );
      }
      return Response.redirect(
        settingsRedirect(
          input.returnTo ?? "/settings",
          "axiom",
          "error",
          "connection_failed",
        ),
      );
    }
  }
  if (parsedProvider.data === "posthog") {
    // `mode=read_write` lets automations make changes too. Without it the
    // connection only reads. `mode=signal` reads only what Signal uses.
    const signal = input.mode === "signal";
    const accessLevel = signal ? "read_only" : postHogAccessLevelSchema.catch("read_only").parse(input.mode);
    const mcpUrl = postHogMcpUrl(accessLevel);
    try {
      // Keep incomplete OAuth credentials in the expiring flow, not an account.
      // Replacing or expiring the flow therefore leaves no pending accounts.
      const externalAccountId = randomUUID();
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "posthog",
        codeVerifier: JSON.stringify({ externalAccountId }),
        returnTo: input.returnTo,
        routingUrl: cellCallbackUrl("posthog"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        connectionState,
        mcpUrl,
        redirectUrl: integrationCallbackUrl("posthog"),
        scope: postHogOAuthScope(signal ? "signal" : accessLevel),
      });
      const updated = await updateIntegrationConnectionStateMetadata({
        metadata: { encryptedCredentials: encryptCredentials({
          accessLevel, authType: "oauth", mcpUrl, oauth: oauthResult.oauth,
        }) },
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "posthog",
        state: connectionState,
      });
      if (!updated) throw new Error("The PostHog OAuth state was superseded");
      return Response.redirect(oauthResult.authorizationUrl);
    } catch (error) {
      logCustomMcpError("connect", error);
      return Response.redirect(settingsRedirect(input.returnTo ?? "/settings", "posthog", "error", "connection_failed"));
    }
  }
  if (parsedProvider.data === "cloudflare") {
    try {
      // The Cloudflare user is known only after consent, so the incomplete
      // OAuth credentials stay in the expiring flow.
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "cloudflare",
        returnTo: input.returnTo,
        routingUrl: cellCallbackUrl("cloudflare"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        connectionState,
        mcpUrl: CLOUDFLARE_MCP_URL,
        redirectUrl: integrationCallbackUrl("cloudflare"),
        scope: CLOUDFLARE_OAUTH_SCOPE,
      });
      const updated = await updateIntegrationConnectionStateMetadata({
        metadata: { encryptedCredentials: encryptCredentials({
          authType: "oauth", mcpUrl: CLOUDFLARE_MCP_URL, oauth: oauthResult.oauth,
        }) },
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "cloudflare",
        state: connectionState,
      });
      if (!updated) throw new Error("The Cloudflare OAuth state was superseded");
      return Response.redirect(oauthResult.authorizationUrl);
    } catch (error) {
      logCustomMcpError("connect", error);
      return Response.redirect(settingsRedirect(input.returnTo ?? "/settings", "cloudflare", "error", "connection_failed"));
    }
  }
  if (parsedProvider.data === "railway") {
    // Both modes ask Railway for member access, which logs need. With
    // `mode=redeploy`, tag mode and automations may also redeploy and
    // restart; without it the connection only reads.
    const accessLevel = railwayAccessLevelSchema.catch("read_only").parse(input.mode);
    try {
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "railway",
        returnTo: input.returnTo,
        routingUrl: cellCallbackUrl("railway"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        clientMetadataUrl: railwayClientMetadataUrl(),
        connectionState,
        mcpUrl: RAILWAY_API_ORIGIN,
        resourceIndicator: RAILWAY_RESOURCE_INDICATOR,
        redirectUrl: integrationCallbackUrl("railway"),
        scope: railwayOAuthScope(),
      });
      const updated = await updateIntegrationConnectionStateMetadata({
        metadata: { encryptedCredentials: encryptCredentials({
          accessLevel, authType: "oauth", oauth: oauthResult.oauth,
        }) },
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "railway",
        state: connectionState,
      });
      if (!updated) throw new Error("The Railway OAuth state was superseded");
      return Response.redirect(oauthResult.authorizationUrl);
    } catch (error) {
      logCustomMcpError("connect", error);
      return Response.redirect(settingsRedirect(input.returnTo ?? "/settings", "railway", "error", "connection_failed"));
    }
  }
  const state = await createIntegrationConnectionState({
    organizationId: tenant.organizationId,
    userId: tenant.user.id,
    provider: parsedProvider.data,
    // `mode=drains` (Signal setup) creates a Vercel connection's drains as
    // soon as it connects.
    ...(parsedProvider.data === "vercel" && input.mode === "drains" ? { metadata: { createDrains: true } } : {}),
    returnTo: input.returnTo,
    routingUrl: cellCallbackUrl(parsedProvider.data),
  });

  if (parsedProvider.data === "slack") {
    return Response.redirect(slackAuthorizeUrl(state, {
      postOnly: await organizationHasCapability(tenant.organizationId, "slack_post_only"),
    }));
  }
  if (parsedProvider.data === "discord") {
    return Response.redirect(discordAuthorizeUrl(state));
  }
  if (parsedProvider.data === "sentry") {
    return Response.redirect(sentryInstallUrl(state));
  }
  if (parsedProvider.data === "github") {
    if (input.mode === "install") {
      return Response.redirect(githubInstallUrl(state));
    }
    return Response.redirect(githubAuthorizeUrl(state));
  }
  if (parsedProvider.data === "vercel") {
    return Response.redirect(vercelInstallUrl(state));
  }

  return Response.json({ error: "Integration is not available yet" }, { status: 501 });
}

// Signal's Jira page. The context step works during Signal's setup and once
// it is complete.
const jiraSetupPath = "/signal/setup/context/jira";

// Where a member picks one of several granted Jira sites: Signal's Jira page,
// which returns to the notifications settings when they started there.
function jiraSiteSelectionPath(returnTo: string): string {
  return returnTo === "/settings/signal/notifications" || returnTo === "/signal/setup/notifications" ? `${jiraSetupPath}?next=notifications` : jiraSetupPath;
}

// One connection per site, so an OAuth connection replaces an API token
// connection to the same site. Only the site is kept, not the Atlassian
// account that granted it.
async function saveJiraOAuthConnection(input: {
  organizationId: string;
  site: JiraSite;
  tokens: JiraOAuthTokens;
  userId: string;
}): Promise<string> {
  const accountId = await upsertIntegrationAccount({
    organizationId: input.organizationId,
    provider: "jira",
    externalAccountId: new URL(input.site.siteUrl).hostname,
    displayName: input.site.name,
    encryptedCredentials: encryptCredentials(jiraOAuthCredentials(input.tokens, input.site)),
    credentialKeyVersion: 1,
    metadata: { authType: "jira_oauth", cloudId: input.site.cloudId, siteUrl: input.site.siteUrl },
    status: "connected",
  });
  await captureAnalyticsEvent({
    distinctId: input.userId,
    event: "integration connected",
    organizationId: input.organizationId,
    properties: { auth_type: "oauth", integration_account_id: accountId, provider: "jira" },
  });
  console.info(JSON.stringify({ accountId, authType: "oauth", event: "jira_connected", organizationId: input.organizationId, provider: "jira" }));
  return accountId;
}

// Connections Signal setup can remove. Removing one deletes the stored
// credentials; it does not revoke access on the provider's side.
const removableProviderSchema = z.enum(["aws", "axiom", "braintrust", "datadog", "gcp", "grafana", "jira", "langfuse", "linear", "posthog", "railway", "render", "sentry", "vercel"]);

async function removeIntegrationAccount(input: {
  headers: Headers;
  provider: z.infer<typeof removableProviderSchema>;
  integrationAccountId: string | undefined;
  // What people call the account, e.g. "project" or "connection".
  noun: string;
  invalid: string;
  notFound: string;
}) {
  const tenant = await getActiveTenant(input.headers);
  if (tenant.ok === false) {
    return Response.json({ error: tenant.error }, { status: tenant.status });
  }
  const accountId = z.uuid().safeParse(input.integrationAccountId);
  if (!accountId.success) {
    return Response.json({ error: input.invalid }, { status: 400 });
  }
  const target = {
    integrationAccountId: accountId.data,
    organizationId: tenant.organizationId,
    provider: input.provider,
  };
  const blocked = (removal: Awaited<ReturnType<typeof deleteIntegrationAccount>>) => {
    if (removal.status === "not_found") {
      return Response.json({ error: input.notFound }, { status: 404 });
    }
    if (removal.status === "has_linear_tickets") {
      return Response.json(
        {
          error: `Linear ticket records use this ${input.noun}, so it can't be removed. Reconnect it instead.`,
        },
        { status: 409 },
      );
    }
    if (removal.status === "in_use") {
      const one = removal.automationNames.length === 1;
      const names = removal.automationNames.map((name) => `"${name}"`).join(", ");
      return Response.json(
        {
          error: `This ${input.noun} is used by ${one ? "the automation" : "the automations"} ${names}. Remove it from ${one ? "that automation" : "those automations"} first.`,
        },
        { status: 409 },
      );
    }
    return null;
  };
  // An AWS connection's log subscriptions are deleted before it is removed,
  // once nothing else blocks the removal. If some cannot be deleted, the
  // connection stays, so Superlog keeps the credentials to retry.
  let restoreRegions: string[] = [];
  if (input.provider === "aws") {
    const check = blocked(await deleteIntegrationAccount({ ...target, dryRun: true }));
    if (check) return check;
    let cleanup: Awaited<ReturnType<typeof removeAwsLogSubscriptionsBeforeDisconnect>>;
    try {
      cleanup = await removeAwsLogSubscriptionsBeforeDisconnect({
        integrationAccountId: accountId.data,
        organizationId: tenant.organizationId,
      });
    } catch (error) {
      logCallbackError("AWS", error, { accountId: accountId.data, organizationId: tenant.organizationId, stage: "log_subscription_cleanup" });
      return Response.json({ error: "Superlog could not remove this account's log subscriptions. Try again." }, { status: 502 });
    }
    if (!cleanup.ok) return Response.json({ error: cleanup.error }, { status: 409 });
    restoreRegions = cleanup.removed;
    // Firewall's rule and block lists live in the customer's AWS WAF, so they
    // are removed while Superlog still has the access to do it. If something
    // blocks the removal after this, the connection stays without Firewall,
    // and its settings page adds it again.
    let released: Awaited<ReturnType<typeof releaseExtensionFirewall>>;
    try {
      released = await releaseExtensionFirewall({ integrationAccountId: accountId.data, organizationId: tenant.organizationId });
    } catch (error) {
      logCallbackError("AWS", error, { accountId: accountId.data, organizationId: tenant.organizationId, stage: "firewall_cleanup" });
      released = { error: "Superlog could not remove Firewall's rule from this account's AWS WAF. Try again.", ok: false };
    }
    if (!released.ok) {
      await restoreAwsLogSubscriptions({ integrationAccountId: accountId.data, organizationId: tenant.organizationId, regions: restoreRegions });
      return Response.json({ error: released.error }, { status: 409 });
    }
  }
  // A Vercel connection's drains are deleted first, for the same reason.
  // Drains cannot be put back without a new key, so a removal blocked after
  // this leaves the connection without them; its manage page creates them
  // again.
  if (input.provider === "vercel") {
    const check = blocked(await deleteIntegrationAccount({ ...target, dryRun: true }));
    if (check) return check;
    // Firewall's rules live in the customer's projects, so they are removed
    // before anything else, while nothing has changed yet. Neither they nor
    // the drains can be put back here. If deleting the drains fails, the
    // connection stays without Firewall, and its settings page adds it again.
    let released: Awaited<ReturnType<typeof releaseExtensionFirewall>>;
    try {
      released = await releaseExtensionFirewall({ integrationAccountId: accountId.data, organizationId: tenant.organizationId });
    } catch (error) {
      logCallbackError("Vercel", error, { accountId: accountId.data, organizationId: tenant.organizationId, stage: "firewall_cleanup" });
      released = { error: "Superlog could not remove Firewall's rule from this team's projects. Try again.", ok: false };
    }
    if (!released.ok) return Response.json({ error: released.error }, { status: 409 });
    let cleanup: Awaited<ReturnType<typeof removeVercelSourcesBeforeDisconnect>>;
    try {
      cleanup = await removeVercelSourcesBeforeDisconnect({
        integrationAccountId: accountId.data,
        organizationId: tenant.organizationId,
      });
    } catch (error) {
      logCallbackError("Vercel", error, { accountId: accountId.data, organizationId: tenant.organizationId, stage: "drain_cleanup" });
      return Response.json({ error: "Superlog could not remove this connection's drains. Try again." }, { status: 502 });
    }
    if (!cleanup.ok) return Response.json({ error: cleanup.error }, { status: 502 });
  }
  const removal = blocked(await deleteIntegrationAccount(target));
  if (removal) {
    // Something started using the connection after the check, so it stays:
    // give it back the subscriptions removed above.
    await restoreAwsLogSubscriptions({ integrationAccountId: accountId.data, organizationId: tenant.organizationId, regions: restoreRegions });
    return removal;
  }
  return Response.json({ removed: true });
}

export const integrationRoutes = new Hono()
  .route("/chat", chatConnectionRoutes)
  .route("/custom-mcp", customMcpToolRoutes)
  .route("/github/pull-request-author", githubPullRequestAuthorRoutes)
  .route("/aws", awsRegistrationRoutes)
  .route("/aws/log-subscriptions", awsLogSubscriptionRoutes)
  .route("/aws/firewall", awsFirewallRoutes)
  .route("/render", renderConnectionRoutes)
  .get("/", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const [accounts, automationsEnabled, signalEnabled] = await Promise.all([
      listOrganizationIntegrationAccounts(tenant.organizationId),
      organizationHasCapability(tenant.organizationId, "automations"),
      organizationHasCapability(tenant.organizationId, "signal"),
    ]);

    return context.json({
      integrations: integrationCatalog
        .filter((definition) =>
          (!automationOnlyIntegrationIds.has(definition.id) || automationsEnabled) &&
          (!signalOnlyIntegrationIds.has(definition.id) || signalEnabled)
        )
        .map((definition) => {
        const providerAccounts = accounts.filter(
          (account) => account.provider === definition.id,
        );
        const connectedAccounts = providerAccounts.filter(
          (account) =>
            account.status === "connected" &&
            (definition.id !== "linear" ||
              account.metadata.authVersion === LINEAR_AUTH_VERSION),
        );
        const configured = integrationIsConfigured(definition);
        const resourceCount = providerAccounts.reduce(
          (total, account) => total + account.resourceCount,
          0,
        );

        return {
          id: definition.id,
          name: definition.name,
          description: definition.description,
          state: connectedAccounts.length > 0
            ? "connected"
            : !definition.implemented
              ? "coming_soon"
              : configured
                ? "available"
                : "setup_required",
          accountCount: providerAccounts.length,
          resourceCount,
          accounts: providerAccounts.map((account) => ({
            id: account.id,
            displayName: account.displayName,
            status:
              definition.id === "linear" &&
                account.metadata.authVersion !== LINEAR_AUTH_VERSION
                ? "error"
                : account.status,
            resourceCount: account.resourceCount,
            updatedAt: account.updatedAt,
            details: integrationAccountDetails(account),
            // Older Linear connections act as the person who connected them,
            // or lack the scopes that let people mention the app. Reconnecting
            // switches them to the mentionable Linear app identity.
            ...(definition.id === "linear" &&
              (account.metadata.actor !== LINEAR_APP_ACTOR ||
                account.metadata.mentionable !== true)
              ? { reconnectRecommended: true }
              : {}),
            ...(definition.id === "custom_mcp"
              ? { allowedTools: customMcpAllowedTools(account.metadata) }
              : {}),
            ...(definition.id === "gcp"
              ? {
                  projectId: account.externalAccountId,
                  setup: publicGcpSetupState(account.metadata),
                  ...(typeof account.metadata.projectNumber === "string"
                    ? { projectNumber: account.metadata.projectNumber }
                    : {}),
                }
              : {}),
          })),
          connectUrl:
            definition.implemented && configured
              ? definition.id === "aws" ||
                  definition.id === "datadog" ||
                  definition.id === "devrev" ||
                  definition.id === "dash0" ||
                  definition.id === "grafana" ||
                  definition.id === "clickstack" ||
                  definition.id === "upstash" ||
                  definition.id === "langfuse" ||
                  definition.id === "braintrust" ||
                  definition.id === "supabase" ||
                  definition.id === "signoz" ||
                  definition.id === "honeycomb" ||
                  definition.id === "betterstack" ||
                  definition.id === "jira" ||
                  definition.id === "render"
                ? `/api/integrations/${definition.id}/connect`
                : definition.id === "custom_mcp"
                  ? "/api/integrations/custom-mcp/connect"
                : definition.id === "github" && providerAccounts.length === 0
                  ? "/api/integrations/github/start?mode=install"
                : definition.id === "sentry" && providerAccounts.length > 0
                  ? "/api/integrations/sentry/start"
                  : `/api/integrations/${definition.id}/start`
              : null,
          // Jira also connects through Atlassian sign-in once its OAuth app
          // is configured; connectUrl stays the API token endpoint.
          ...(definition.id === "jira"
            ? { oauthConnectUrl: jiraOAuthConfigured() ? "/api/integrations/jira/start" : null }
            : {}),
          configurationUrl:
            definition.id === "github" && configured
              ? "/api/integrations/github/start?mode=install"
              : null,
        };
      }),
    });
  })
  .get("/aws/cloudformation-template", (context) => {
    // `firewall=true` picks the template with the Firewall role.
    const firewall = context.req.query("firewall") === "true";
    return context.body(awsCloudFormationTemplate({ firewall }), 200, {
      "cache-control": "public, max-age=3600",
      "content-disposition": `inline; filename="responder-aws-access${firewall ? "-firewall" : ""}.yaml"`,
      "content-type": "application/yaml; charset=utf-8",
    });
  })
  .post("/sentry/check", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const accounts = await listConnectedSentryIntegrationAccounts(
      tenant.organizationId,
    );
    const checkedAccounts = await Promise.all(
      accounts.map(async (account) => {
        let expectedEncryptedCredentials = account.encryptedCredentials;
        try {
          if (!account.encryptedCredentials) {
            throw new StoredSentryConnectionError();
          }
          const fresh = await getFreshSentryCredentials({
            accountId: account.id,
            organizationId: tenant.organizationId,
          });
          expectedEncryptedCredentials = fresh.encryptedCredentials;
          const organizationSlug = getSentryOrganizationSlug(account.metadata);
          let projects;
          try {
            projects = await listSentryProjects(
              fresh.credentials.accessToken,
              organizationSlug,
            );
          } catch (error) {
            if (!sentryErrorNeedsReconnect(error)) throw error;
            const recovered = await getFreshSentryCredentials({
              accountId: account.id,
              forceRefresh: true,
              organizationId: tenant.organizationId,
            });
            expectedEncryptedCredentials = recovered.encryptedCredentials;
            projects = await listSentryProjects(
              recovered.credentials.accessToken,
              organizationSlug,
            );
          }
          const updated = await replaceIntegrationResourcesIfCredentialsMatch({
            encryptedCredentials: expectedEncryptedCredentials,
            integrationAccountId: account.id,
            kind: "sentry_project",
            organizationId: tenant.organizationId,
            provider: "sentry",
            resources: projects,
          });
          if (!updated) throw new SentryConnectionChangedError();
          return {
            id: account.id,
            resourceCount: projects.length,
            status: "working" as const,
          };
        } catch (error) {
          const needsReconnect =
            error instanceof StoredSentryConnectionError ||
            sentryErrorNeedsReconnect(error);
          if (needsReconnect) {
            if (expectedEncryptedCredentials) {
              await setIntegrationAccountStatusIfCredentialsMatch({
                encryptedCredentials: expectedEncryptedCredentials,
                integrationAccountId: account.id,
                organizationId: tenant.organizationId,
                provider: "sentry",
                status: "error",
              });
            }
          }
          console.error(
            JSON.stringify({
              error: error instanceof Error ? error.message : "Unknown error",
              event: "sentry_connection_check_failed",
              ...(error instanceof SentryApiError
                ? { httpStatus: error.httpStatus }
                : {}),
              integrationAccountId: account.id,
              organizationId: tenant.organizationId,
              status: needsReconnect ? "needs_reconnect" : "unavailable",
            }),
          );
          return {
            id: account.id,
            status: needsReconnect
              ? "needs_reconnect" as const
              : "unavailable" as const,
          };
        }
      }),
    );

    return context.json({ accounts: checkedAccounts });
  })
  // A start link opened from outside Superlog's own pages asks before it
  // connects anything; see start-confirmation.ts.
  .get("/:provider/start", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (!tenant.ok) return context.json({ error: tenant.error }, tenant.status);
    const provider = providerSchema.safeParse(context.req.param("provider"));
    const definition = provider.success ? getIntegrationDefinition(provider.data) : null;
    if (definition && !openedFromSameOrigin(context.req.raw.headers)) {
      const url = new URL(context.req.url);
      return connectionStartConfirmation({
        action: `${url.pathname}${url.search}`,
        organizationId: tenant.organizationId,
        providerName: definition.name,
      });
    }
    return startIntegrationConnection({
      ...tenant,
      provider: context.req.param("provider"),
      returnTo: context.req.query("returnTo"),
      mode: context.req.query("mode"),
    });
  })
  .post("/:provider/start", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (!tenant.ok) return context.json({ error: tenant.error }, tenant.status);
    if (!postedFromSameOrigin(context.req.raw.headers)) {
      return context.json({ error: "Start the connection from Superlog" }, 403);
    }
    return startIntegrationConnection({
      ...tenant,
      provider: context.req.param("provider"),
      returnTo: context.req.query("returnTo"),
      mode: context.req.query("mode"),
    });
  })
  .post("/aws/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const parsed = awsConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter a 12-digit AWS account ID" }, 400);
    }
    const awsAccountId = parsed.data.accountId;
    const firewallPrincipalArn = parsed.data.firewall ? awsFirewallPrincipalArn() : null;
    if (parsed.data.firewall && !firewallPrincipalArn) {
      return context.json({ error: "Firewall is not available here" }, 503);
    }
    if (awsAccountId === undefined) {
      try {
        const registration = await startAwsRegistration(tenant.organizationId, { firewallPrincipalArn });
        if (!registration.available) {
          return context.json({ error: AWS_REGISTRATION_UNAVAILABLE_ERROR }, 503);
        }
        return context.json({
          accountId: registration.accountId,
          cloudFormationUrl: registration.cloudFormationUrl,
          template: registration.template,
        });
      } catch (error) {
        logCallbackError("AWS", error, {
          organizationId: tenant.organizationId,
          stage: "registration",
        });
        return context.json(
          { error: "Unable to prepare the AWS connection" },
          502,
        );
      }
    }

    try {
      const principalArn = awsIntegrationPrincipalArn();
      const existing = await getOrganizationIntegrationAccountByExternalId({
        externalAccountId: awsAccountId,
        organizationId: tenant.organizationId,
        provider: "aws",
      });
      const existingCredentials = existing?.encryptedCredentials
        ? recoverAwsConnectionCredentials(existing.encryptedCredentials)
        : null;
      const externalId = existingCredentials?.success
        ? existingCredentials.data.externalId
        : createAwsExternalId();
      const credentials = {
        accountId: awsAccountId,
        externalId,
        roleArn: awsInvestigationRoleArn(awsAccountId),
      };
      const accountId =
        existing?.status === "connected" && existingCredentials?.success
          ? existing.id
          : await upsertIntegrationAccount({
              organizationId: tenant.organizationId,
              provider: "aws",
              externalAccountId: awsAccountId,
              displayName: `AWS · ${awsAccountId}`,
              encryptedCredentials: encryptCredentials(credentials),
              credentialKeyVersion: 1,
              metadata: {
                permissionPolicy: "AIOpsAssistantPolicy",
                roleName: "ResponderInvestigationRole",
              },
              status: "pending",
            });
      const templateUrl = await createAwsCloudFormationTemplateUrl(process.env, { firewall: firewallPrincipalArn !== null });
      const logSubscriptionPrincipalArn = awsLogSubscriptionPrincipalArnForStacks();
      return context.json({
        accountId,
        cloudFormationUrl: templateUrl
          ? awsCloudFormationQuickCreateUrl({
              externalId,
              firewallPrincipalArn,
              logSubscriptionPrincipalArn,
              principalArn,
              templateUrl,
            })
          : null,
        template: awsParameterizedCloudFormationTemplate({
          externalId,
          firewallPrincipalArn,
          logSubscriptionPrincipalArn,
          principalArn,
        }),
      });
    } catch (error) {
      logCallbackError("AWS", error, {
        organizationId: tenant.organizationId,
        stage: "setup",
      });
      return context.json(
        { error: "Unable to prepare the AWS connection" },
        502,
      );
    }
  })
  .post("/aws/verify", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const parsed = awsVerificationSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "The AWS setup session is invalid" }, 400);
    }

    const account = await getOrganizationIntegrationAccount({
      integrationAccountId: parsed.data.integrationAccountId,
      organizationId: tenant.organizationId,
      provider: "aws",
    });
    if (!account?.encryptedCredentials) {
      return context.json({ error: "Start the AWS connection again" }, 404);
    }
    try {
      const credentials = awsConnectionCredentialsSchema.parse(
        decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
      );
      await verifyAwsInvestigationRole(credentials);
      await setIntegrationAccountStatus(account.id, "connected");
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: account.id,
          provider: "aws",
        },
      });
      return context.json({
        accountId: account.id,
        redirectUrl: withIntegrationAccountId(
          settingsRedirect(
            parsed.data.returnTo ?? "/settings",
            "aws",
            "connected",
          ),
          account.id,
        ),
      });
    } catch (error) {
      await setIntegrationAccountStatus(account.id, "error");
      logCallbackError("AWS", error, {
        accountId: account.id,
        organizationId: tenant.organizationId,
        stage: "verify",
      });
      return context.json(
        {
          error:
            "Responder could not assume the role yet. Wait for the CloudFormation stack to finish, then try again.",
        },
        401,
      );
    }
  })
  .delete("/gcp/:integrationAccountId", (context) =>
    removeIntegrationAccount({
      headers: context.req.raw.headers,
      provider: "gcp",
      integrationAccountId: context.req.param("integrationAccountId"),
      noun: "project",
      invalid: "The Google Cloud account is invalid",
      notFound: "Google Cloud project connection not found",
    }))
  .delete("/:provider/accounts/:integrationAccountId", (context) => {
    const provider = removableProviderSchema.safeParse(context.req.param("provider"));
    if (!provider.success) {
      return context.json({ error: "This connection cannot be removed here" }, 404);
    }
    return removeIntegrationAccount({
      headers: context.req.raw.headers,
      provider: provider.data,
      integrationAccountId: context.req.param("integrationAccountId"),
      noun: "connection",
      invalid: "The connection is invalid",
      notFound: "Connection not found",
    });
  })
  .get("/gcp/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "gcp", "error", "invalid_state"),
      );
    }
    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "gcp",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "gcp", "error", "invalid_state"),
      );
    }
    try {
      const codeVerifier = z.string().min(1).parse(connectionState.codeVerifier);
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const { accessToken } = await exchangeGcpOAuthCode({
        authorizationCode,
        codeVerifier,
        redirectUri: integrationCallbackUrl("gcp"),
      });
      const projects = await listGcpProjects(accessToken);
      if (projects.length === 0) {
        await revokeGcpOAuthToken(accessToken);
        return context.redirect(
          settingsRedirect(connectionState.returnTo, "gcp", "error", "no_projects"),
        );
      }
      const selectionState = await createIntegrationConnectionState({
        organizationId: connectionState.organizationId,
        provider: "gcp",
        userId: connectionState.userId,
        metadata: {
          encryptedCredentials: encryptCredentials({ accessToken, projects }),
        },
        returnTo: connectionState.returnTo,
      });
      return context.redirect(
        withSelectionState(
          settingsRedirect(connectionState.returnTo, "gcp", "select_project"),
          selectionState,
        ),
      );
    } catch (error) {
      logCallbackError("GCP", error, {
        organizationId: connectionState.organizationId,
        stage: "callback",
      });
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "gcp",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/gcp/projects", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const state = context.req.query("state");
    if (!state) {
      return context.json({ error: "Project selection expired" }, 400);
    }
    try {
      const connectionState = await getIntegrationConnectionState("gcp", state, {
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
      });
      if (!connectionState) {
        return context.json({ error: "Project selection expired" }, 410);
      }
      const selection = gcpSelectionCredentialsSchema.parse(
        decryptCredentials<Record<string, unknown>>(
          pendingConnectionCredentialsSchema.parse(connectionState.metadata)
            .encryptedCredentials,
        ),
      );
      return context.json({ projects: selection.projects });
    } catch (error) {
      logCallbackError("GCP", error, {
        organizationId: tenant.organizationId,
        stage: "projects",
      });
      return context.json({ error: "Unable to load Google Cloud projects" }, 502);
    }
  })
  .post("/gcp/select-project", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const parsed = gcpProjectSelectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Choose a valid Google Cloud project" }, 400);
    }
    try {
      const connectionState = await consumeIntegrationConnectionState(
        "gcp",
        parsed.data.selectionState,
        { organizationId: tenant.organizationId, userId: tenant.user.id },
      );
      if (!connectionState) {
        return context.json({ error: "Project selection expired" }, 410);
      }
      const selection = gcpSelectionCredentialsSchema.parse(
        decryptCredentials<Record<string, unknown>>(
          pendingConnectionCredentialsSchema.parse(connectionState.metadata)
            .encryptedCredentials,
        ),
      );
      const projectIds = [...new Set(parsed.data.projectIds)];
      const projects = selection.projects.filter((candidate) =>
        projectIds.includes(candidate.projectId)
      );
      if (projects.length !== projectIds.length) {
        return context.json({ error: "Choose an authorized Google Cloud project" }, 403);
      }
      // Every setup is marked running before any job is queued. The worker
      // revokes the shared Google token only when no other setup from this
      // user is still running, so a fast first project cannot revoke it under
      // the rest.
      const started = [];
      for (const project of projects) {
        const { accountId, connected } = await prepareGcpAccount({
          organizationId: tenant.organizationId,
          project,
        });
        const { job, setup } = startGcpProjectSetup({
          accessToken: selection.accessToken,
          integrationAccountId: accountId,
          organizationId: tenant.organizationId,
          userId: tenant.user.id,
        });
        // Setup continues in the worker, so it finishes even if the browser
        // window closes. Progress is read back from the account's metadata.
        await updateIntegrationAccountSetup({ integrationAccountId: accountId, setup });
        started.push({ accountId, connected, job, project, setup });
      }
      const accounts = [];
      let queued = 0;
      for (const { accountId, connected, job, project, setup } of started) {
        try {
          await queueGcpProjectSetup(job);
          queued += 1;
          accounts.push({
            accountId,
            projectId: project.projectId,
            setup: publicGcpSetupState({ setup }),
          });
        } catch (error) {
          logCallbackError("GCP", error, {
            organizationId: tenant.organizationId,
            stage: "queue_project_setup",
          });
          const failed = {
            ...setup,
            message: "Responder could not start the setup. Try again.",
            status: "failed" as const,
          };
          await updateIntegrationAccountSetup({
            integrationAccountId: accountId,
            owner: { round: setup.round, runId: setup.runId },
            setup: failed,
            // A failed reconnect leaves a working connection untouched.
            status: connected ? undefined : "error",
          });
          accounts.push({
            accountId,
            projectId: project.projectId,
            setup: publicGcpSetupState({ setup: failed }),
          });
        }
      }
      if (queued === 0) {
        return context.json({ error: "Unable to prepare the Google Cloud project" }, 502);
      }
      return context.json({ accounts });
    } catch (error) {
      logCallbackError("GCP", error, {
        organizationId: tenant.organizationId,
        stage: "select_project",
      });
      return context.json({ error: "Unable to prepare the Google Cloud project" }, 502);
    }
  })
  .get("/gcp/:integrationAccountId/setup", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const accountId = z.uuid().safeParse(context.req.param("integrationAccountId"));
    if (!accountId.success) {
      return context.json({ error: "The Google Cloud account is invalid" }, 400);
    }
    const account = await getOrganizationIntegrationAccount({
      integrationAccountId: accountId.data,
      organizationId: tenant.organizationId,
      provider: "gcp",
    });
    const setup = account ? publicGcpSetupState(account.metadata) : null;
    if (!setup) {
      return context.json({ error: "Google Cloud setup not found" }, 404);
    }
    return context.json(setup);
  })
  .post("/datadog/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = datadogConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter both Datadog keys and choose a site" }, 400);
    }

    try {
      const site = getDatadogSite(parsed.data.site);
      const account = await datadogAccount({
        apiKey: parsed.data.apiKey,
        applicationKey: parsed.data.applicationKey,
        site,
      });
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "datadog",
        externalAccountId: account.externalAccountId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          authType: "api_keys",
          apiKey: parsed.data.apiKey,
          applicationKey: parsed.data.applicationKey,
          datacenter: site.name,
          mcpUrl: site.mcpUrl,
          site: site.id,
        }),
        credentialKeyVersion: 1,
        metadata: account.metadata,
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "datadog",
        },
      });
      console.info("Datadog API key connection completed", {
        accountId,
        site: site.name,
      });
      return context.json({
        accountId,
        redirectUrl: settingsRedirect(
          parsed.data.returnTo ?? "/settings",
          "datadog",
          "connected",
        ),
      });
    } catch (error) {
      if (error instanceof DatadogCredentialsError) {
        return context.json({ error: error.message }, 401);
      }
      logCallbackError("Datadog", error);
      return context.json(
        { error: "Unable to verify the Datadog connection" },
        502,
      );
    }
  })
  .post("/signoz/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    if (!(await organizationHasCapability(tenant.organizationId, "automations"))) {
      return context.json({ error: "Unknown integration provider" }, 404);
    }

    const parsed = signozConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter the SigNoz instance URL and an API key" }, 400);
    }
    const instance = parseSignozInstanceUrl(parsed.data.instanceUrl);
    if (!instance) {
      return context.json(
        { error: "Enter a SigNoz Cloud instance URL, such as https://acme.us.signoz.cloud" },
        400,
      );
    }

    try {
      const account = await signozAccount({ apiKey: parsed.data.apiKey, instance });
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "signoz",
        externalAccountId: account.externalAccountId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          apiKey: parsed.data.apiKey,
          authType: "api_key",
          instanceUrl: instance.instanceUrl,
        }),
        credentialKeyVersion: 1,
        metadata: account.metadata,
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "signoz",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          event: "signoz_connected",
          organizationId: tenant.organizationId,
          region: instance.region,
        }),
      );
      return context.json({
        accountId,
        redirectUrl: settingsRedirect(
          parsed.data.returnTo ?? "/settings",
          "signoz",
          "connected",
        ),
      });
    } catch (error) {
      if (error instanceof SignozCredentialsError) {
        return context.json({ error: error.message }, 401);
      }
      if (error instanceof SignozInstanceNotFoundError) {
        return context.json({ error: error.message }, 400);
      }
      logCallbackError("SigNoz", error, { organizationId: tenant.organizationId });
      return context.json({ error: "Unable to verify the SigNoz connection" }, 502);
    }
  })
  .post("/honeycomb/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    if (!(await organizationHasCapability(tenant.organizationId, "automations"))) {
      return context.json({ error: "Unknown integration provider" }, 404);
    }

    const parsed = honeycombConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter the Honeycomb region, key ID, and key secret" }, 400);
    }
    const region = getHoneycombRegion(parsed.data.region);

    try {
      const account = await honeycombAccount({
        keyId: parsed.data.keyId,
        keySecret: parsed.data.keySecret,
        region,
      });
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "honeycomb",
        externalAccountId: account.externalAccountId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          authType: "api_key",
          keyId: parsed.data.keyId,
          keySecret: parsed.data.keySecret,
          region: region.id,
        }),
        credentialKeyVersion: 1,
        metadata: account.metadata,
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "honeycomb",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          event: "honeycomb_connected",
          organizationId: tenant.organizationId,
          region: region.id,
        }),
      );
      return context.json({
        accountId,
        redirectUrl: settingsRedirect(
          parsed.data.returnTo ?? "/settings",
          "honeycomb",
          "connected",
        ),
      });
    } catch (error) {
      if (error instanceof HoneycombCredentialsError) {
        return context.json({ error: error.message }, 401);
      }
      if (error instanceof HoneycombScopesError) {
        return context.json({ error: error.message }, 400);
      }
      logCallbackError("Honeycomb", error, { organizationId: tenant.organizationId });
      return context.json({ error: "Unable to verify the Honeycomb connection" }, 502);
    }
  })
  .post("/betterstack/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    if (!(await organizationHasCapability(tenant.organizationId, "automations"))) {
      return context.json({ error: "Unknown integration provider" }, 404);
    }

    const parsed = betterStackConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter a Better Stack API token" }, 400);
    }

    try {
      const account = await betterStackAccount({ apiToken: parsed.data.apiToken });
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "betterstack",
        externalAccountId: account.externalAccountId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          apiToken: parsed.data.apiToken,
          authType: "api_token",
        }),
        credentialKeyVersion: 1,
        metadata: account.metadata,
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "betterstack",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          event: "betterstack_connected",
          organizationId: tenant.organizationId,
        }),
      );
      return context.json({
        accountId,
        redirectUrl: settingsRedirect(
          parsed.data.returnTo ?? "/settings",
          "betterstack",
          "connected",
        ),
      });
    } catch (error) {
      if (error instanceof BetterStackCredentialsError) {
        return context.json({ error: error.message }, 401);
      }
      logCallbackError("Better Stack", error, { organizationId: tenant.organizationId });
      return context.json({ error: "Unable to verify the Better Stack connection" }, 502);
    }
  })
  .post("/jira/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    if (!(await organizationHasCapability(tenant.organizationId, "signal"))) {
      return context.json({ error: "Unknown integration provider" }, 404);
    }

    const parsed = jiraConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter your Jira site, your Atlassian email, and an API token" }, 400);
    }
    const siteUrl = parseJiraSiteUrl(parsed.data.siteUrl);
    if (!siteUrl) {
      return context.json(
        { error: "Enter a Jira Cloud site address, such as https://acme.atlassian.net" },
        400,
      );
    }
    const auth = { siteUrl, email: parsed.data.email, token: parsed.data.token };

    let account: Awaited<ReturnType<typeof getJiraAccount>>;
    try {
      account = await getJiraAccount(auth);
    } catch (error) {
      if (error instanceof JiraApiError && (error.unauthorized || error.status === 404)) {
        return context.json({ error: "Jira rejected the email and API token for this site" }, 401);
      }
      logCallbackError("Jira", error, { organizationId: tenant.organizationId });
      return context.json({ error: `Could not reach Jira at ${new URL(siteUrl).hostname}. Check the site address.` }, 502);
    }

    // One connection per site: connecting the same site again replaces the
    // stored token.
    const host = new URL(siteUrl).hostname;
    let accountId: string;
    try {
      accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "jira",
        externalAccountId: host,
        displayName: account.siteName,
        encryptedCredentials: encryptCredentials({ authType: "api_token", ...auth }),
        credentialKeyVersion: 1,
        metadata: { siteUrl, accountName: account.displayName, atlassianAccountId: account.accountId },
      });
    } catch (error) {
      logCallbackError("Jira", error, { organizationId: tenant.organizationId, stage: "save_connection" });
      return context.json({ error: "Unable to save the Jira connection" }, 502);
    }
    await captureAnalyticsEvent({
      distinctId: tenant.user.id,
      event: "integration connected",
      organizationId: tenant.organizationId,
      properties: {
        integration_account_id: accountId,
        provider: "jira",
      },
    });
    console.info(JSON.stringify({ accountId, event: "jira_connected", organizationId: tenant.organizationId, provider: "jira" }));
    return context.json({
      accountId,
      redirectUrl: settingsRedirect(
        parsed.data.returnTo ?? "/settings/signal/notifications",
        "jira",
        "connected",
      ),
    });
  })
  .post("/devrev/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    if (!(await organizationHasCapability(tenant.organizationId, "automations"))) {
      return context.json({ error: "Unknown integration provider" }, 404);
    }

    const parsed = devrevConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter a DevRev personal access token" }, 400);
    }
    const { token } = parsed.data;

    let organization: Awaited<ReturnType<typeof getDevRevOrganization>>;
    try {
      organization = await getDevRevOrganization(token);
    } catch (error) {
      if (error instanceof DevRevApiError && error.unauthorized) {
        return context.json({ error: "DevRev rejected the token" }, 401);
      }
      logCallbackError("DevRev", error, { organizationId: tenant.organizationId });
      return context.json({ error: "Unable to verify the DevRev token" }, 502);
    }

    const account = {
      displayName: organization.displayName,
      externalAccountId: organization.id,
      metadata: { organizationName: organization.displayName, organizationSlug: organization.slug },
      organizationId: tenant.organizationId,
      provider: "devrev" as const,
    };
    const existing = await getOrganizationIntegrationAccountByExternalId({
      externalAccountId: organization.id,
      organizationId: tenant.organizationId,
      provider: "devrev",
    });
    let previous: ReturnType<typeof parseDevRevCredentials> | null = null;
    try {
      previous = existing?.encryptedCredentials
        ? parseDevRevCredentials(decryptCredentials(existing.encryptedCredentials))
        : null;
    } catch {
      previous = null;
    }
    // A new connection is stored first so the webhook URL can name it. It
    // stays pending until the webhook exists.
    const accountId = existing?.id ?? await upsertIntegrationAccount({
      ...account,
      credentialKeyVersion: 1,
      encryptedCredentials: encryptCredentials({ authType: "personal_access_token", token }),
      status: "pending",
    });

    let webhook: Awaited<ReturnType<typeof createDevRevTicketWebhook>>;
    try {
      webhook = await createDevRevTicketWebhook({ token, url: devrevWebhookUrl(accountId) });
    } catch (error) {
      if (!existing) {
        await setIntegrationAccountStatus(accountId, "error").catch(() => undefined);
      }
      if (error instanceof DevRevApiError && error.unauthorized) {
        return context.json(
          { error: "DevRev did not let this token create a webhook. Use a token from a DevRev admin." },
          403,
        );
      }
      logCallbackError("DevRev", error, { accountId, organizationId: tenant.organizationId });
      return context.json({ error: "Unable to register the DevRev webhook" }, 502);
    }

    try {
      await upsertIntegrationAccount({
        ...account,
        credentialKeyVersion: 1,
        encryptedCredentials: encryptCredentials({
          authType: "personal_access_token",
          token,
          webhookId: webhook.id,
          webhookSecret: webhook.secret,
        }),
        status: "connected",
      });
    } catch (error) {
      // Without its secret stored, the new webhook's deliveries would all be
      // refused.
      await deleteDevRevWebhook({ id: webhook.id, token }).catch(() => undefined);
      if (!existing) {
        await setIntegrationAccountStatus(accountId, "error").catch(() => undefined);
      }
      logCallbackError("DevRev", error, { accountId, organizationId: tenant.organizationId, stage: "save_connection" });
      return context.json({ error: "Unable to save the DevRev connection" }, 502);
    }
    // The replaced webhook would otherwise keep sending every ticket.
    if (previous?.webhookId && previous.webhookId !== webhook.id) {
      await deleteDevRevWebhook({ id: previous.webhookId, token: previous.token })
        .catch((error: unknown) => {
          logCallbackError("DevRev", error, { accountId, organizationId: tenant.organizationId, stage: "delete_previous_webhook" });
        });
    }
    await captureAnalyticsEvent({
      distinctId: tenant.user.id,
      event: "integration connected",
      organizationId: tenant.organizationId,
      properties: {
        integration_account_id: accountId,
        provider: "devrev",
      },
    });
    console.info(
      JSON.stringify({
        accountId,
        event: "devrev_connected",
        organizationId: tenant.organizationId,
        provider: "devrev",
        reconnected: Boolean(existing),
      }),
    );
    return context.json({
      accountId,
      redirectUrl: settingsRedirect(
        parsed.data.returnTo ?? "/settings",
        "devrev",
        "connected",
      ),
    });
  })
  .post("/dash0/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = dash0ConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter the MCP endpoint copied from Dash0" }, 400);
    }

    let accountId: string | undefined;
    try {
      const mcpUrl = await normalizeDash0McpUrl(parsed.data.mcpUrl);
      const externalAccountId = randomUUID();
      const webhookSecret = createDash0WebhookSecret();
      accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "dash0",
        externalAccountId,
        displayName: "Dash0",
        encryptedCredentials: encryptCredentials({
          authType: "oauth",
          mcpUrl,
          oauth: {},
          webhookSecret,
        }),
        credentialKeyVersion: 1,
        metadata: { authType: "oauth", mcpUrl },
        status: "pending",
      });
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "dash0",
        codeVerifier: JSON.stringify({ accountId, externalAccountId }),
        returnTo: parsed.data.returnTo,
        routingUrl: cellCallbackUrl("dash0"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        connectionState,
        mcpUrl,
        redirectUrl: integrationCallbackUrl("dash0"),
      });
      const updated = await updateIntegrationAccountCredentials({
        encryptedCredentials: encryptCredentials({
          authType: "oauth",
          mcpUrl,
          oauth: oauthResult.oauth,
          webhookSecret,
        }),
        integrationAccountId: accountId,
        organizationId: tenant.organizationId,
        provider: "dash0",
        status: "pending",
      });
      if (!updated) throw new Error("The pending Dash0 connection was not updated");
      return context.json({ redirectUrl: oauthResult.authorizationUrl });
    } catch (error) {
      if (accountId) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          () => undefined,
        );
      }
      logCustomMcpError("connect", error, accountId);
      return context.json({ error: "Unable to start Dash0 OAuth" }, 502);
    }
  })
  .get("/dash0/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "dash0", "error", "invalid_state"),
      );
    }

    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    let accountId: string | undefined;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "dash0",
        state,
      });
      if (!connectionState) {
        return context.redirect(
          settingsRedirect("/settings", "dash0", "error", "invalid_state"),
        );
      }
      const callbackState = z
        .object({ accountId: z.uuid(), externalAccountId: z.uuid() })
        .parse(JSON.parse(connectionState.codeVerifier ?? "null"));
      accountId = callbackState.accountId;
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const account = await getOrganizationIntegrationAccount({
        integrationAccountId: accountId,
        organizationId: connectionState.organizationId,
        provider: "dash0",
      });
      if (!account?.encryptedCredentials || account.status !== "pending") {
        throw new Error("The pending Dash0 connection was not found");
      }
      const credentials = parseDash0Credentials(
        decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
      );
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth,
        redirectUrl: integrationCallbackUrl("dash0"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The Dash0 OAuth access token is missing");
      const toolCount = await verifyCustomMcpConnection({
        accessToken,
        mcpUrl: credentials.mcpUrl,
      });
      const connectedAccountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "dash0",
        externalAccountId: callbackState.externalAccountId,
        displayName: "Dash0",
        encryptedCredentials: encryptCredentials({ ...credentials, oauth }),
        credentialKeyVersion: 1,
        metadata: {
          authType: "oauth",
          mcpUrl: credentials.mcpUrl,
          toolCount,
        },
        status: "connected",
      });
      if (connectedAccountId !== accountId) {
        throw new Error("The Dash0 connection changed during OAuth");
      }
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "dash0",
          tool_count: toolCount,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "dash0", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error, accountId);
      if (accountId) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          () => undefined,
        );
      }
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "dash0",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/dash0/:accountId/webhook-config", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const accountId = z.uuid().safeParse(context.req.param("accountId"));
    if (!accountId.success) {
      return context.json({ error: "Dash0 connection not found" }, 404);
    }
    const account = await getOrganizationIntegrationAccount({
      integrationAccountId: accountId.data,
      organizationId: tenant.organizationId,
      provider: "dash0",
    });
    if (!account?.encryptedCredentials || account.status !== "connected") {
      return context.json({ error: "Dash0 connection not found" }, 404);
    }
    try {
      const credentials = parseDash0Credentials(
        decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
      );
      context.header("cache-control", "no-store");
      return context.json({
        authorization: `Bearer ${credentials.webhookSecret}`,
        webhookUrl: dash0WebhookUrl(accountId.data),
      });
    } catch (error) {
      logCustomMcpError("webhook-config", error, accountId.data);
      return context.json({ error: "Unable to load Dash0 webhook setup" }, 500);
    }
  })
  // Where an Axiom custom webhook notifier sends monitor alerts so they can
  // start automations.
  .get("/axiom/:accountId/webhook-config", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const accountId = z.uuid().safeParse(context.req.param("accountId"));
    if (!accountId.success) {
      return context.json({ error: "Axiom connection not found" }, 404);
    }
    const account = await getOrganizationIntegrationAccount({
      integrationAccountId: accountId.data,
      organizationId: tenant.organizationId,
      provider: "axiom",
    });
    if (account?.status !== "connected") {
      return context.json({ error: "Axiom connection not found" }, 404);
    }
    context.header("cache-control", "no-store");
    return context.json({
      authorization: `Bearer ${axiomWebhookSecret(accountId.data)}`,
      bodyTemplate: AXIOM_WEBHOOK_BODY_TEMPLATE,
      webhookUrl: axiomWebhookUrl(accountId.data),
    });
  })
  // Where a SigNoz webhook notification channel sends alerts so they can
  // start automations.
  .get("/signoz/:accountId/webhook-config", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const accountId = z.uuid().safeParse(context.req.param("accountId"));
    if (!accountId.success) {
      return context.json({ error: "SigNoz connection not found" }, 404);
    }
    const account = await getOrganizationIntegrationAccount({
      integrationAccountId: accountId.data,
      organizationId: tenant.organizationId,
      provider: "signoz",
    });
    if (account?.status !== "connected") {
      return context.json({ error: "SigNoz connection not found" }, 404);
    }
    context.header("cache-control", "no-store");
    return context.json({
      bearerToken: signozWebhookSecret(accountId.data),
      webhookUrl: signozWebhookUrl(accountId.data),
    });
  })
  // Where a Honeycomb webhook recipient sends trigger and SLO alerts so they
  // can start automations.
  .get("/honeycomb/:accountId/webhook-config", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const accountId = z.uuid().safeParse(context.req.param("accountId"));
    if (!accountId.success) {
      return context.json({ error: "Honeycomb connection not found" }, 404);
    }
    const account = await getOrganizationIntegrationAccount({
      integrationAccountId: accountId.data,
      organizationId: tenant.organizationId,
      provider: "honeycomb",
    });
    if (account?.status !== "connected") {
      return context.json({ error: "Honeycomb connection not found" }, 404);
    }
    context.header("cache-control", "no-store");
    return context.json({
      sharedSecret: honeycombWebhookSecret(accountId.data),
      webhookUrl: honeycombWebhookUrl(accountId.data),
    });
  })
  // Where a Better Stack outgoing incident webhook sends incidents so they can
  // start automations. Better Stack sends the secret as the basic auth
  // password.
  .get("/betterstack/:accountId/webhook-config", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const accountId = z.uuid().safeParse(context.req.param("accountId"));
    if (!accountId.success) {
      return context.json({ error: "Better Stack connection not found" }, 404);
    }
    const account = await getOrganizationIntegrationAccount({
      integrationAccountId: accountId.data,
      organizationId: tenant.organizationId,
      provider: "betterstack",
    });
    if (account?.status !== "connected") {
      return context.json({ error: "Better Stack connection not found" }, 404);
    }
    context.header("cache-control", "no-store");
    return context.json({
      password: betterStackWebhookSecret(accountId.data),
      username: "responder",
      webhookUrl: betterStackWebhookUrl(accountId.data),
    });
  })
  .post("/grafana/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = grafanaConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(
        { error: "Choose Grafana Cloud or enter self-hosted credentials" },
        400,
      );
    }

    if (parsed.data.deployment === "self_hosted") {
      try {
        normalizeGrafanaUrl(parsed.data.grafanaUrl);
      } catch (error) {
        return context.json(
          { error: error instanceof Error ? error.message : "Invalid Grafana URL" },
          400,
        );
      }
      try {
        const organization = await grafanaServiceAccountOrganization(
          parsed.data,
        );
        const accountId = await upsertIntegrationAccount({
          organizationId: tenant.organizationId,
          provider: "grafana",
          externalAccountId: organization.externalAccountId,
          displayName: organization.displayName,
          encryptedCredentials: encryptCredentials({
            authType: "service_account",
            grafanaUrl: organization.grafanaUrl,
            serviceAccountToken: parsed.data.serviceAccountToken,
          }),
          credentialKeyVersion: 1,
          metadata: organization.metadata,
        });
        await captureAnalyticsEvent({
          distinctId: tenant.user.id,
          event: "integration connected",
          organizationId: tenant.organizationId,
          properties: {
            deployment: "self_hosted",
            integration_account_id: accountId,
            provider: "grafana",
          },
        });
        console.info(
          JSON.stringify({
            accountId,
            deployment: "self_hosted",
            event: "grafana_connected",
            organizationId: tenant.organizationId,
            provider: "grafana",
          }),
        );
        return context.json({
          accountId,
          redirectUrl: withIntegrationAccountId(
            settingsRedirect(
              parsed.data.returnTo ?? "/settings",
              "grafana",
              "connected",
            ),
            accountId,
          ),
        });
      } catch (error) {
        if (error instanceof GrafanaCredentialsError) {
          return context.json({ error: error.message }, 401);
        }
        logCallbackError("Grafana", error, {
          deployment: "self_hosted",
          organizationId: tenant.organizationId,
        });
        return context.json(
          { error: "Unable to verify the Grafana connection" },
          502,
        );
      }
    }

    let stack: ReturnType<typeof normalizeGrafanaCloudStackUrl>;
    try {
      stack = normalizeGrafanaCloudStackUrl(parsed.data.stackUrl);
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : "Invalid Grafana Cloud stack" },
        400,
      );
    }
    const externalAccountId = `cloud:${stack.stackHost}`;
    let accountId: string | undefined;
    let preserveExistingAccount = false;
    try {
      const existing = await getOrganizationIntegrationAccountByExternalId({
        externalAccountId,
        organizationId: tenant.organizationId,
        provider: "grafana",
      });
      preserveExistingAccount = Boolean(existing);
      accountId =
        existing?.id ??
        (await upsertIntegrationAccount({
          organizationId: tenant.organizationId,
          provider: "grafana",
          externalAccountId,
          displayName: stack.stackHost,
          encryptedCredentials: encryptCredentials({
            authType: "oauth",
            mcpUrl: stack.mcpUrl,
            oauth: {},
            stackUrl: stack.stackUrl,
          }),
          credentialKeyVersion: 1,
          metadata: {
            authType: "oauth",
            mcpUrl: stack.mcpUrl,
            stackUrl: stack.stackUrl,
          },
          status: "pending",
        }));
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "grafana",
        codeVerifier: JSON.stringify({ accountId, preserveExistingAccount }),
        returnTo: parsed.data.returnTo,
        routingUrl: cellCallbackUrl("grafana"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        connectionState,
        mcpUrl: stack.mcpUrl,
        redirectUrl: integrationCallbackUrl("grafana"),
        scope: GRAFANA_CLOUD_OAUTH_SCOPE,
      });
      const updated = await updateIntegrationConnectionStateMetadata({
        metadata: {
          encryptedCredentials: encryptCredentials({
            authType: "oauth",
            mcpUrl: stack.mcpUrl,
            oauth: oauthResult.oauth,
            stackUrl: stack.stackUrl,
          }),
        },
        organizationId: tenant.organizationId,
        provider: "grafana",
        state: connectionState,
        userId: tenant.user.id,
      });
      if (!updated) throw new Error("The Grafana OAuth state was not updated");
      return context.json({ redirectUrl: oauthResult.authorizationUrl });
    } catch (error) {
      logCustomMcpError("connect", error, accountId);
      if (accountId && !preserveExistingAccount) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          () => undefined,
        );
      }
      return context.json({ error: "Unable to start Grafana Cloud OAuth" }, 502);
    }
  })
  .get("/grafana/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "grafana", "error", "invalid_state"),
      );
    }

    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    let accountId: string | undefined;
    let preserveExistingAccount = false;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "grafana",
        state,
      });
      if (!connectionState) {
        return context.redirect(
          settingsRedirect("/settings", "grafana", "error", "invalid_state"),
        );
      }
      const callbackState = z
        .object({
          accountId: z.uuid(),
          preserveExistingAccount: z.boolean().default(false),
        })
        .parse(JSON.parse(connectionState.codeVerifier ?? "null"));
      accountId = callbackState.accountId;
      preserveExistingAccount = callbackState.preserveExistingAccount;
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const account = await getOrganizationIntegrationAccount({
        integrationAccountId: accountId,
        organizationId: connectionState.organizationId,
        provider: "grafana",
      });
      if (!account || (!preserveExistingAccount && account.status !== "pending")) {
        throw new Error("The pending Grafana connection was not found");
      }
      const pendingCredentials = z
        .object({ encryptedCredentials: z.string().min(1) })
        .parse(connectionState.metadata);
      const credentials = parseGrafanaCredentials(
        decryptCredentials<Record<string, unknown>>(
          pendingCredentials.encryptedCredentials,
        ),
      );
      if (credentials.authType !== "oauth") {
        throw new Error("The pending Grafana connection is not an OAuth connection");
      }
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth,
        redirectUrl: integrationCallbackUrl("grafana"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The Grafana OAuth access token is missing");
      const toolCount = await verifyCustomMcpConnection({
        accessToken,
        mcpUrl: credentials.mcpUrl,
      });
      const updated = await updateIntegrationAccountCredentials({
        encryptedCredentials: encryptCredentials({ ...credentials, oauth }),
        integrationAccountId: accountId,
        organizationId: connectionState.organizationId,
        provider: "grafana",
        status: "connected",
      });
      if (!updated) throw new Error("The Grafana connection was not updated");
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          deployment: "cloud",
          integration_account_id: accountId,
          provider: "grafana",
          tool_count: toolCount,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "grafana", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error, accountId);
      if (accountId && !preserveExistingAccount) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          () => undefined,
        );
      }
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "grafana",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/posthog/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "posthog", "error", "invalid_state"),
      );
    }

    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    let accountId: string | undefined;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "posthog",
        state,
      });
      if (!connectionState) {
        return context.redirect(
          settingsRedirect("/settings", "posthog", "error", "invalid_state"),
        );
      }
      const callbackState = z
        .object({ accountId: z.uuid().optional(), externalAccountId: z.uuid() })
        .parse(JSON.parse(connectionState.codeVerifier ?? "null"));
      accountId = callbackState.accountId;
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      let encryptedCredentials: string;
      if (accountId) {
        // Complete links issued before flow-scoped credential storage.
        const account = await getOrganizationIntegrationAccount({
          integrationAccountId: accountId,
          organizationId: connectionState.organizationId,
          provider: "posthog",
        });
        if (!account?.encryptedCredentials || account.status !== "pending") {
          throw new Error("The pending PostHog connection was not found");
        }
        encryptedCredentials = account.encryptedCredentials;
      } else {
        encryptedCredentials = pendingConnectionCredentialsSchema.parse(connectionState.metadata).encryptedCredentials;
      }
      const credentials = parsePostHogCredentials(
        decryptCredentials<Record<string, unknown>>(encryptedCredentials),
      );
      const tokenIssuedAt = Date.now();
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth,
        redirectUrl: integrationCallbackUrl("posthog"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The PostHog OAuth access token is missing");
      const toolCount = await verifyCustomMcpConnection({
        accessToken,
        mcpUrl: credentials.mcpUrl,
      });
      const connectedAccountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "posthog",
        externalAccountId: callbackState.externalAccountId,
        displayName: credentials.accessLevel === "read_write" ? "PostHog · read-write" : "PostHog",
        encryptedCredentials: encryptCredentials({ ...credentials, oauth, tokenIssuedAt }),
        credentialKeyVersion: 1,
        metadata: {
          accessLevel: credentials.accessLevel,
          authType: "oauth",
          mcpUrl: credentials.mcpUrl,
          toolCount,
        },
        status: "connected",
      });
      if (accountId && connectedAccountId !== accountId) {
        throw new Error("The PostHog connection changed during OAuth");
      }
      accountId = connectedAccountId;
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "posthog",
          tool_count: toolCount,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "posthog", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error, accountId);
      if (accountId) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          () => undefined,
        );
      }
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "posthog",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/cloudflare/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "cloudflare", "error", "invalid_state"),
      );
    }

    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "cloudflare",
        state,
      });
      if (!connectionState) {
        return context.redirect(
          settingsRedirect("/settings", "cloudflare", "error", "invalid_state"),
        );
      }
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const credentials = parseCloudflareCredentials(
        decryptCredentials<Record<string, unknown>>(
          pendingConnectionCredentialsSchema.parse(connectionState.metadata)
            .encryptedCredentials,
        ),
      );
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth,
        redirectUrl: integrationCallbackUrl("cloudflare"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The Cloudflare OAuth access token is missing");
      // The consent screen lets people pick any scope; a grant that can
      // change resources is refused before anything is stored.
      assertCloudflareReadOnlyGrant(oauth.tokens);
      const profile = await cloudflareConnectionProfile({
        accessToken,
        mcpUrl: credentials.mcpUrl,
      });
      const accountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "cloudflare",
        externalAccountId: profile.externalAccountId,
        displayName: profile.displayName,
        encryptedCredentials: encryptCredentials({ ...credentials, oauth }),
        credentialKeyVersion: 1,
        metadata: {
          accounts: profile.accounts,
          authType: "oauth",
          ...(profile.email ? { email: profile.email } : {}),
          mcpUrl: credentials.mcpUrl,
        },
        status: "connected",
      });
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "cloudflare",
          resource_count: profile.accounts.length,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "cloudflare", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error);
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "cloudflare",
          "error",
          error instanceof CloudflareWriteScopeError
            ? "write_scopes"
            : browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  // Railway fetches this document to identify Responder's OAuth client.
  .get("/railway/client-metadata.json", (context) => {
    context.header("cache-control", "public, max-age=300");
    return context.json(railwayClientMetadataDocument());
  })
  .get("/railway/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "railway", "error", "invalid_state"),
      );
    }

    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "railway",
        state,
      });
      if (!connectionState) {
        return context.redirect(
          settingsRedirect("/settings", "railway", "error", "invalid_state"),
        );
      }
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const credentials = parseRailwayCredentials(
        decryptCredentials<Record<string, unknown>>(
          pendingConnectionCredentialsSchema.parse(connectionState.metadata)
            .encryptedCredentials,
        ),
      );
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: RAILWAY_API_ORIGIN,
        resourceIndicator: RAILWAY_RESOURCE_INDICATOR,
        oauth: credentials.oauth,
        redirectUrl: integrationCallbackUrl("railway"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The Railway OAuth access token is missing");
      assertRailwayGrant(oauth.tokens);
      const profile = await railwayConnectionProfile({
        accessLevel: credentials.accessLevel,
        accessToken,
      });
      const accountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "railway",
        externalAccountId: profile.externalAccountId,
        displayName: profile.displayName,
        encryptedCredentials: encryptCredentials({
          ...credentials,
          oauth,
          tokenIssuedAt: Date.now(),
        }),
        credentialKeyVersion: 1,
        metadata: {
          accessLevel: credentials.accessLevel,
          authType: "oauth",
          ...(profile.email ? { email: profile.email } : {}),
          workspaces: profile.workspaces,
        },
        status: "connected",
      });
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          access_level: credentials.accessLevel,
          integration_account_id: accountId,
          provider: "railway",
          resource_count: profile.workspaces.length,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "railway", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error);
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "railway",
          "error",
          error instanceof RailwayScopeError
            ? "write_scopes"
            : browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/axiom/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "axiom", "error", "invalid_state"),
      );
    }

    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    let accountId: string | undefined;
    let preserveExistingAccount = false;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "axiom",
        state,
      });
      if (!connectionState) {
        return context.redirect(
          settingsRedirect("/settings", "axiom", "error", "invalid_state"),
        );
      }
      const callbackState = z
        .object({
          accountId: z.uuid(),
          preserveExistingAccount: z.boolean().default(false),
        })
        .parse(JSON.parse(connectionState.codeVerifier ?? "null"));
      accountId = callbackState.accountId;
      preserveExistingAccount = callbackState.preserveExistingAccount;
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const account = await getOrganizationIntegrationAccount({
        integrationAccountId: accountId,
        organizationId: connectionState.organizationId,
        provider: "axiom",
      });
      if (!account || (!preserveExistingAccount && account.status !== "pending")) {
        throw new Error("The pending Axiom connection was not found");
      }
      const pendingCredentials = z
        .object({ encryptedCredentials: z.string().min(1) })
        .parse(connectionState.metadata);
      const credentials = parseAxiomCredentials(
        decryptCredentials<Record<string, unknown>>(
          pendingCredentials.encryptedCredentials,
        ),
      );
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth,
        redirectUrl: integrationCallbackUrl("axiom"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The Axiom OAuth access token is missing");
      const toolCount = await verifyCustomMcpConnection({
        accessToken,
        mcpUrl: credentials.mcpUrl,
      });
      const updated = await updateIntegrationAccountCredentials({
        encryptedCredentials: encryptCredentials({
          authType: "oauth",
          mcpUrl: credentials.mcpUrl,
          oauth,
        }),
        integrationAccountId: accountId,
        organizationId: connectionState.organizationId,
        provider: "axiom",
        status: "connected",
      });
      if (!updated) throw new Error("The Axiom connection was not updated");
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "axiom",
          tool_count: toolCount,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "axiom", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error, accountId);
      if (accountId && !preserveExistingAccount) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          () => undefined,
        );
      }
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "axiom",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .post("/upstash/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = upstashConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(
        { error: "Enter your Upstash account email and API key" },
        400,
      );
    }

    try {
      const account = await upstashAccount(parsed.data);
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "upstash",
        externalAccountId: account.externalAccountId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          apiKey: parsed.data.apiKey,
          authType: "api_key",
          email: account.externalAccountId,
        }),
        credentialKeyVersion: 1,
        metadata: account.metadata,
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "upstash",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          event: "upstash_connected",
          organizationId: tenant.organizationId,
          provider: "upstash",
        }),
      );
      return context.json({
        accountId,
        redirectUrl: withIntegrationAccountId(
          settingsRedirect(
            parsed.data.returnTo ?? "/settings",
            "upstash",
            "connected",
          ),
          accountId,
        ),
      });
    } catch (error) {
      if (error instanceof UpstashCredentialsError) {
        return context.json({ error: error.message }, 401);
      }
      logCallbackError("Upstash", error, {
        organizationId: tenant.organizationId,
      });
      return context.json(
        { error: "Unable to verify the Upstash connection" },
        502,
      );
    }
  })
  .post("/langfuse/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = langfuseConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(
        { error: "Enter the Langfuse deployment URL and project API keys" },
        400,
      );
    }

    try {
      const project = await langfuseProject(parsed.data);
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "langfuse",
        externalAccountId: project.externalAccountId,
        displayName: project.displayName,
        encryptedCredentials: encryptCredentials({
          authType: "basic",
          baseUrl: project.baseUrl,
          projectId: project.projectId,
          publicKey: parsed.data.publicKey,
          secretKey: parsed.data.secretKey,
        }),
        credentialKeyVersion: 1,
        metadata: project.metadata,
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "langfuse",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          event: "langfuse_connected",
          organizationId: tenant.organizationId,
          projectId: project.projectId,
          provider: "langfuse",
        }),
      );
      return context.json({
        accountId,
        redirectUrl: withIntegrationAccountId(
          settingsRedirect(
            parsed.data.returnTo ?? "/settings",
            "langfuse",
            "connected",
          ),
          accountId,
        ),
      });
    } catch (error) {
      if (error instanceof LangfuseCredentialsError) {
        return context.json({ error: error.message }, 401);
      }
      logCallbackError("Langfuse", error, {
        organizationId: tenant.organizationId,
      });
      return context.json(
        { error: "Unable to verify the Langfuse connection" },
        502,
      );
    }
  })
  .post("/braintrust/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = braintrustConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Enter a Braintrust API key" }, 400);
    }

    try {
      const account = await braintrustAccount({
        apiKey: parsed.data.apiKey,
        orgName: parsed.data.orgName,
      });
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "braintrust",
        externalAccountId: account.externalAccountId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          apiKey: parsed.data.apiKey,
          apiUrl: account.apiUrl,
          authType: "api_key",
          orgId: account.orgId,
          orgName: account.orgName,
        }),
        credentialKeyVersion: 1,
        metadata: account.metadata,
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "braintrust",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          event: "braintrust_connected",
          organizationId: tenant.organizationId,
          provider: "braintrust",
        }),
      );
      return context.json({
        accountId,
        redirectUrl: withIntegrationAccountId(
          settingsRedirect(
            parsed.data.returnTo ?? "/settings",
            "braintrust",
            "connected",
          ),
          accountId,
        ),
      });
    } catch (error) {
      if (error instanceof BraintrustCredentialsError) {
        return context.json({ error: error.message }, 401);
      }
      if (error instanceof BraintrustOrganizationError) {
        return context.json({ error: error.message }, 400);
      }
      if (error instanceof BraintrustMcpUnavailableError) {
        return context.json({ error: error.message }, 502);
      }
      logCallbackError("Braintrust", error, {
        organizationId: tenant.organizationId,
      });
      return context.json(
        { error: "Unable to verify the Braintrust connection" },
        502,
      );
    }
  })
  .post("/supabase/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = supabaseConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Choose a valid Supabase access level" }, 400);
    }

    try {
      const mcpUrl = supabaseDiscoveryMcpUrl();
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "supabase",
        returnTo: parsed.data.returnTo,
        routingUrl: cellCallbackUrl("supabase"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        connectionState,
        mcpUrl,
        redirectUrl: integrationCallbackUrl("supabase"),
      });
      const updated = await updateIntegrationConnectionStateMetadata({
        metadata: {
          encryptedCredentials: encryptCredentials({
            accessMode: parsed.data.accessMode,
            authType: "oauth",
            mcpUrl,
            oauth: oauthResult.oauth,
          }),
        },
        organizationId: tenant.organizationId,
        provider: "supabase",
        state: connectionState,
        userId: tenant.user.id,
      });
      if (!updated) throw new Error("The Supabase OAuth state was not updated");
      return context.json({ redirectUrl: oauthResult.authorizationUrl });
    } catch (error) {
      logCustomMcpError("connect", error);
      return context.json(
        { error: "Unable to start Supabase authorization" },
        502,
      );
    }
  })
  .get("/supabase/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "supabase", "error", "invalid_state"),
      );
    }

    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "supabase",
        state,
      });
      if (!connectionState) {
        return context.redirect(
          settingsRedirect("/settings", "supabase", "error", "invalid_state"),
        );
      }
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const pendingCredentials = z
        .object({ encryptedCredentials: z.string().min(1) })
        .parse(connectionState.metadata);
      const credentials = supabaseOAuthSetupSchema.parse(
        decryptCredentials<Record<string, unknown>>(
          pendingCredentials.encryptedCredentials,
        ),
      );
      if (credentials.mcpUrl !== supabaseDiscoveryMcpUrl()) {
        throw new Error("The Supabase project discovery scope is invalid");
      }
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth as StoredCustomMcpOAuthState,
        redirectUrl: integrationCallbackUrl("supabase"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The Supabase OAuth access token is missing");
      const projects = parseSupabaseProjects(
        await callCustomMcpTool({
          accessToken,
          mcpUrl: credentials.mcpUrl,
          name: "list_projects",
        }),
      );
      if (projects.length === 0) {
        throw new Error("Supabase returned no projects for the authorized organization");
      }
      if (projects.length === 1) {
        const accountId = await completeSupabaseConnection({
          accessMode: credentials.accessMode,
          oauth,
          organizationId: connectionState.organizationId,
          project: projects[0]!,
          userId: connectionState.userId,
        });
        return context.redirect(
          withIntegrationAccountId(
            settingsRedirect(connectionState.returnTo, "supabase", "connected"),
            accountId,
          ),
        );
      }
      const selectionState = await createIntegrationConnectionState({
        organizationId: connectionState.organizationId,
        provider: "supabase",
        userId: connectionState.userId,
        metadata: {
          encryptedCredentials: encryptCredentials({
            ...credentials,
            oauth,
            projects,
          }),
        },
        returnTo: connectionState.returnTo,
      });
      return context.redirect(
        withSelectionState(
          settingsRedirect(
            connectionState.returnTo,
            "supabase",
            "select_project",
          ),
          selectionState,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error);
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "supabase",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/supabase/projects", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const state = context.req.query("state");
    if (!state) {
      return context.json({ error: "Project selection expired" }, 400);
    }
    try {
      const connectionState = await getIntegrationConnectionState(
        "supabase",
        state,
        { organizationId: tenant.organizationId, userId: tenant.user.id },
      );
      if (!connectionState) {
        return context.json({ error: "Project selection expired" }, 410);
      }
      const metadata = z.object({ encryptedCredentials: z.string().min(1) })
        .parse(connectionState.metadata);
      const selection = supabaseSelectionCredentialsSchema.parse(
        decryptCredentials<Record<string, unknown>>(
          metadata.encryptedCredentials,
        ),
      );
      if (selection.mcpUrl !== supabaseDiscoveryMcpUrl()) {
        throw new Error("The Supabase project discovery scope is invalid");
      }
      return context.json({
        accessMode: selection.accessMode,
        projects: selection.projects,
      });
    } catch (error) {
      logCustomMcpError("connect", error);
      return context.json({ error: "Unable to load Supabase projects" }, 502);
    }
  })
  .post("/supabase/select-project", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const parsed = supabaseProjectSelectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json({ error: "Choose a valid Supabase project" }, 400);
    }
    try {
      const connectionState = await consumeIntegrationConnectionState(
        "supabase",
        parsed.data.selectionState,
        { organizationId: tenant.organizationId, userId: tenant.user.id },
      );
      if (!connectionState) {
        return context.json({ error: "Project selection expired" }, 410);
      }
      const metadata = z.object({ encryptedCredentials: z.string().min(1) })
        .parse(connectionState.metadata);
      const selection = supabaseSelectionCredentialsSchema.parse(
        decryptCredentials<Record<string, unknown>>(
          metadata.encryptedCredentials,
        ),
      );
      if (selection.mcpUrl !== supabaseDiscoveryMcpUrl()) {
        throw new Error("The Supabase project discovery scope is invalid");
      }
      const project = selection.projects.find(
        (candidate) => candidate.ref === parsed.data.projectRef,
      );
      if (!project) {
        return context.json({ error: "Choose an authorized Supabase project" }, 403);
      }
      const accountId = await completeSupabaseConnection({
        accessMode: selection.accessMode,
        oauth: selection.oauth as StoredCustomMcpOAuthState,
        organizationId: connectionState.organizationId,
        project,
        userId: connectionState.userId,
      });
      return context.json({
        redirectUrl: withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "supabase", "connected"),
          accountId,
        ),
      });
    } catch (error) {
      logCustomMcpError("connect", error);
      return context.json({ error: "Unable to connect Supabase project" }, 502);
    }
  })
  .post("/custom-mcp/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = customMcpConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      recordCustomMcpConnectionOutcome("validation_failed");
      return context.json(
        { error: "Enter a name, a valid MCP URL, and the required authentication" },
        400,
      );
    }

    let failureOutcome: Extract<
      CustomMcpConnectionOutcome,
      "validation_failed" | "verify_failed"
    > = "validation_failed";
    let accountId: string | undefined;
    try {
      const mcpUrl = (
        await validateCustomMcpUrl(parsed.data.mcpUrl, {
          allowLocal: process.env.NODE_ENV !== "production",
        })
      ).toString();
      // Reconnecting a server keeps the tools its agents were limited to. The
      // list is read just before each write, after any remote verification.
      const preservedToolAccess = async () => {
        const existing = await getOrganizationIntegrationAccountByExternalId({
          externalAccountId: mcpUrl,
          organizationId: tenant.organizationId,
          provider: "custom_mcp",
        });
        return existing && "allowedTools" in existing.metadata
          ? { allowedTools: customMcpAllowedTools(existing.metadata) }
          : {};
      };

      if (parsed.data.authType === "api_token") {
        failureOutcome = "verify_failed";
        const toolCount = await verifyCustomMcpConnection({
          accessToken: parsed.data.apiToken,
          mcpUrl,
        });
        accountId = await upsertIntegrationAccount({
          organizationId: tenant.organizationId,
          provider: "custom_mcp",
          externalAccountId: mcpUrl,
          displayName: parsed.data.displayName,
          encryptedCredentials: encryptCredentials({
            apiToken: parsed.data.apiToken,
            authType: "api_token",
            mcpUrl,
          }),
          credentialKeyVersion: 1,
          metadata: {
            authType: "api_token",
            mcpUrl,
            toolCount,
            ...(await preservedToolAccess()),
          },
        });
        await captureAnalyticsEvent({
          distinctId: tenant.user.id,
          event: "integration connected",
          organizationId: tenant.organizationId,
          properties: {
            integration_account_id: accountId,
            provider: "custom_mcp",
            tool_count: toolCount,
          },
        });
        recordCustomMcpConnectionOutcome("connected");
        return context.json({
          accountId,
          redirectUrl: withIntegrationAccountId(
            settingsRedirect(
              parsed.data.returnTo ?? "/settings",
              "custom_mcp",
              "connected",
            ),
            accountId,
          ),
        });
      }

      accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "custom_mcp",
        externalAccountId: mcpUrl,
        displayName: parsed.data.displayName,
        encryptedCredentials: encryptCredentials({
          authType: "oauth",
          mcpUrl,
          oauth: {},
        }),
        credentialKeyVersion: 1,
        metadata: { authType: "oauth", mcpUrl, ...(await preservedToolAccess()) },
        status: "pending",
      });
      const connectionState = await createIntegrationConnectionState({
        organizationId: tenant.organizationId,
        userId: tenant.user.id,
        provider: "custom_mcp",
        codeVerifier: JSON.stringify({ accountId }),
        returnTo: parsed.data.returnTo,
        routingUrl: cellCallbackUrl("custom_mcp"),
      });
      const oauthResult = await beginCustomMcpOAuth({
        connectionState,
        mcpUrl,
        redirectUrl: integrationCallbackUrl("custom_mcp"),
      });
      const updated = await updateIntegrationAccountCredentials({
        encryptedCredentials: encryptCredentials({
          authType: "oauth",
          mcpUrl,
          oauth: oauthResult.oauth,
        }),
        integrationAccountId: accountId,
        organizationId: tenant.organizationId,
        provider: "custom_mcp",
        status: "pending",
      });
      if (!updated) throw new Error("The custom MCP connection was not updated");
      recordCustomMcpConnectionOutcome("oauth_started");
      return context.json({ redirectUrl: oauthResult.authorizationUrl });
    } catch (error) {
      recordCustomMcpConnectionOutcome(failureOutcome);
      logCustomMcpError("connect", error, accountId);
      return context.json(
        { error: "Unable to verify or authorize the custom MCP connection" },
        502,
      );
    }
  })
  .get("/custom_mcp/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "custom_mcp", "error", "invalid_state"),
      );
    }
    let connectionState: Awaited<
      ReturnType<typeof consumeIntegrationConnectionState>
    > = null;
    let accountId: string | undefined;
    let callbackErrorLogged = false;
    try {
      connectionState = await consumeBrowserOAuthConnectionState({
        headers: context.req.raw.headers,
        provider: "custom_mcp",
        state,
      });
      if (!connectionState) {
        console.error(
          JSON.stringify({
            event: "integration_oauth_state_invalid",
            provider: "custom_mcp",
            reason: "missing_or_expired",
          }),
        );
        return context.redirect(
          settingsRedirect(
            "/settings",
            "custom_mcp",
            "error",
            "invalid_state",
          ),
        );
      }
      accountId = z
        .object({ accountId: z.uuid() })
        .parse(JSON.parse(connectionState.codeVerifier ?? "null")).accountId;
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const account = await getOrganizationIntegrationAccount({
        integrationAccountId: accountId,
        organizationId: connectionState.organizationId,
        provider: "custom_mcp",
      });
      if (!account?.encryptedCredentials || account.status !== "pending") {
        throw new Error("The pending custom MCP connection was not found");
      }
      const credentials = parseCustomMcpCredentials(
        decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
      );
      if (credentials.authType !== "oauth") {
        throw new Error("The custom MCP connection is not using OAuth");
      }
      const oauth = await finishCustomMcpOAuth({
        authorizationCode,
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth,
        redirectUrl: integrationCallbackUrl("custom_mcp"),
      });
      const accessToken = oauth.tokens?.access_token;
      if (!accessToken) throw new Error("The MCP OAuth access token is missing");
      let toolCount: number;
      try {
        toolCount = await verifyCustomMcpConnection({
          accessToken,
          mcpUrl: credentials.mcpUrl,
        });
      } catch (error) {
        logCustomMcpError("callback", error, accountId);
        callbackErrorLogged = true;
        recordCustomMcpConnectionOutcome("verify_failed");
        throw error;
      }
      const updated = await updateIntegrationAccountCredentials({
        encryptedCredentials: encryptCredentials({
          authType: "oauth",
          mcpUrl: credentials.mcpUrl,
          oauth,
        }),
        integrationAccountId: accountId,
        organizationId: connectionState.organizationId,
        provider: "custom_mcp",
        status: "connected",
      });
      if (!updated) throw new Error("The custom MCP connection was not updated");
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "custom_mcp",
          tool_count: toolCount,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(
            connectionState.returnTo,
            "custom_mcp",
            "connected",
          ),
          accountId,
        ),
      );
    } catch (error) {
      if (!callbackErrorLogged) logCustomMcpError("callback", error, accountId);
      if (accountId) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          (statusError: unknown) => {
            console.error(
              JSON.stringify({
                accountId,
                errorType:
                  statusError instanceof Error
                    ? statusError.name
                    : "UnknownError",
                event: "custom_mcp_status_update_failed",
              }),
            );
          },
        );
      }
      return context.redirect(
        settingsRedirect(
          connectionState?.returnTo ?? "/settings",
          "custom_mcp",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/linear/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "linear", "error", "invalid_state"),
      );
    }

    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "linear",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "linear", "error", "invalid_state"),
      );
    }
    let accountId: string | undefined;
    try {
      const codeVerifier = z.string().min(1).parse(connectionState.codeVerifier);
      const authorizationCode = z.string().min(1).parse(context.req.query("code"));
      const credentials = await exchangeLinearOAuthCode({
        authorizationCode,
        codeVerifier,
        redirectUri: integrationCallbackUrl("linear"),
      });
      const workspace = await getLinearWorkspace({
        accessToken: credentials.accessToken,
      });
      const toolCount = await verifyCustomMcpConnection({
        accessToken: credentials.accessToken,
        mcpUrl: LINEAR_READONLY_MCP_URL,
      });
      const connectedAccountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "linear",
        // A workspace is the external account. Keying every connection by the
        // shared MCP URL would overwrite credentials in-place and silently
        // redirect existing immutable agent versions to another workspace.
        externalAccountId: workspace.id,
        displayName: workspace.name,
        encryptedCredentials: encryptCredentials(credentials),
        credentialKeyVersion: 1,
        metadata: {
          actor: LINEAR_APP_ACTOR,
          authType: "linear_oauth",
          authVersion: LINEAR_AUTH_VERSION,
          clientId: linearDefaultClientId(),
          mcpUrl: LINEAR_MCP_URL,
          mentionable: true,
          toolCount,
          workspaceId: workspace.id,
        },
        status: "connected",
      });
      accountId = connectedAccountId;
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "linear",
          tool_count: toolCount,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "linear", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCustomMcpError("callback", error, accountId);
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "linear",
          "error",
          browserOAuthErrorReason(context.req.query("error")),
        ),
      );
    }
  })
  .get("/jira/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(settingsRedirect(jiraSetupPath, "jira", "error", "invalid_state"));
    }
    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "jira",
      state,
    });
    if (!connectionState) {
      return context.redirect(settingsRedirect(jiraSetupPath, "jira", "error", "invalid_state"));
    }
    const providerError = context.req.query("error");
    if (providerError) {
      return context.redirect(
        settingsRedirect(connectionState.returnTo, "jira", "error", browserOAuthErrorReason(providerError)),
      );
    }
    try {
      const code = z.string().min(1).parse(context.req.query("code"));
      const tokens = await exchangeJiraOAuthCode({ code, redirectUri: integrationCallbackUrl("jira") });
      const sites = await listJiraAccessibleSites(tokens.accessToken);
      if (sites.length === 0) {
        return context.redirect(settingsRedirect(connectionState.returnTo, "jira", "error", "no_jira_site"));
      }
      if (sites.length === 1) {
        const accountId = await saveJiraOAuthConnection({
          organizationId: connectionState.organizationId,
          site: sites[0]!,
          tokens,
          userId: connectionState.userId,
        });
        return context.redirect(
          withIntegrationAccountId(settingsRedirect(connectionState.returnTo, "jira", "connected"), accountId),
        );
      }
      // The Atlassian account has granted this app more than one site, and
      // Atlassian does not say which one was just picked, so the member
      // chooses.
      const selectionState = await createIntegrationConnectionState({
        organizationId: connectionState.organizationId,
        provider: "jira",
        userId: connectionState.userId,
        metadata: { encryptedCredentials: encryptCredentials({ tokens, sites }) },
        returnTo: connectionState.returnTo,
      });
      return context.redirect(
        withSelectionState(
          settingsRedirect(jiraSiteSelectionPath(connectionState.returnTo), "jira", "select_site"),
          selectionState,
        ),
      );
    } catch (error) {
      logCallbackError("Jira", error, { organizationId: connectionState.organizationId, stage: "callback" });
      return context.redirect(settingsRedirect(connectionState.returnTo, "jira", "error", "connection_failed"));
    }
  })
  .get("/jira/sites", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const state = context.req.query("state");
    if (!state) {
      return context.json({ error: "Site selection expired. Connect Jira again." }, 400);
    }
    const connectionState = await getIntegrationConnectionState(
      "jira",
      state,
      { organizationId: tenant.organizationId, userId: tenant.user.id },
    );
    if (!connectionState) {
      return context.json({ error: "Site selection expired. Connect Jira again." }, 410);
    }
    try {
      const metadata = z.object({ encryptedCredentials: z.string().min(1) }).parse(connectionState.metadata);
      const selection = jiraSelectionSchema.parse(
        decryptCredentials<Record<string, unknown>>(metadata.encryptedCredentials),
      );
      return context.json({ sites: selection.sites });
    } catch (error) {
      logCallbackError("Jira", error, { organizationId: tenant.organizationId, stage: "list_sites" });
      return context.json({ error: "Unable to load Jira sites" }, 502);
    }
  })
  .post("/jira/select-site", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }
    const parsed = jiraSiteSelectionSchema.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) {
      return context.json({ error: "Choose a Jira site" }, 400);
    }
    const owner = { organizationId: tenant.organizationId, userId: tenant.user.id };
    // Read first, so a refused choice leaves the selection for another try.
    const pending = await getIntegrationConnectionState("jira", parsed.data.selectionState, owner);
    if (!pending) {
      return context.json({ error: "Site selection expired. Connect Jira again." }, 410);
    }
    try {
      const metadata = z.object({ encryptedCredentials: z.string().min(1) }).parse(pending.metadata);
      const selection = jiraSelectionSchema.parse(
        decryptCredentials<Record<string, unknown>>(metadata.encryptedCredentials),
      );
      const site = selection.sites.find((candidate) => candidate.cloudId === parsed.data.cloudId);
      if (!site) {
        return context.json({ error: "Choose one of the Jira sites you granted" }, 403);
      }
      // Consuming makes the selection single-use.
      const connectionState = await consumeIntegrationConnectionState("jira", parsed.data.selectionState, owner);
      if (!connectionState) {
        return context.json({ error: "Site selection expired. Connect Jira again." }, 410);
      }
      const accountId = await saveJiraOAuthConnection({
        organizationId: connectionState.organizationId,
        site,
        tokens: selection.tokens,
        userId: connectionState.userId,
      });
      return context.json({
        accountId,
        redirectUrl: withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "jira", "connected"),
          accountId,
        ),
      });
    } catch (error) {
      logCallbackError("Jira", error, { organizationId: tenant.organizationId, stage: "select_site" });
      return context.json({ error: "Unable to save the Jira connection" }, 502);
    }
  })
  .post("/clickstack/connect", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) {
      return context.json({ error: tenant.error }, tenant.status);
    }

    const parsed = clickStackConnectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(
        { error: "Choose ClickStack Cloud or enter self-hosted credentials" },
        400,
      );
    }

    try {
      if (parsed.data.deployment === "cloud") {
        const redirectUri = integrationCallbackUrl("clickstack");
        const clientId = await registerClickStackCloudClient(redirectUri);
        const pkce = createClickStackPkce();
        const state = await createIntegrationConnectionState({
          organizationId: tenant.organizationId,
          userId: tenant.user.id,
          provider: "clickstack",
          codeVerifier: pkce.codeVerifier,
          metadata: {
            clientId,
            serviceId: parsed.data.serviceId,
          },
          returnTo: parsed.data.returnTo,
          routingUrl: cellCallbackUrl("clickstack"),
        });
        return context.json({
          redirectUrl: clickStackCloudAuthorizeUrl({
            clientId,
            codeChallenge: pkce.codeChallenge,
            redirectUri,
            state,
          }),
        });
      }

      const account = await clickStackAccount(parsed.data);
      const accountId = await upsertIntegrationAccount({
        organizationId: tenant.organizationId,
        provider: "clickstack",
        externalAccountId: account.externalAccountId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          authType: "access_key",
          accessKey: parsed.data.accessKey,
          mcpUrl: account.mcpUrl,
        }),
        credentialKeyVersion: 1,
        metadata: {
          deployment: "self_hosted",
          mcpUrl: account.mcpUrl,
          teamId: account.teamId,
        },
      });
      await captureAnalyticsEvent({
        distinctId: tenant.user.id,
        event: "integration connected",
        organizationId: tenant.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "clickstack",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          deployment: "self_hosted",
          event: "clickstack_connected",
          organizationId: tenant.organizationId,
          provider: "clickstack",
        }),
      );
      return context.json({
        accountId,
        redirectUrl: settingsRedirect(
          parsed.data.returnTo ?? "/settings",
          "clickstack",
          "connected",
        ),
      });
    } catch (error) {
      if (error instanceof ClickStackCredentialsError) {
        logClickStackConnectError(
          error,
          tenant.organizationId,
          parsed.data.deployment,
        );
        return context.json({ error: error.message }, 401);
      }
      if (error instanceof ClickStackOAuthError) {
        logClickStackConnectError(
          error,
          tenant.organizationId,
          parsed.data.deployment,
        );
        return context.json({ error: error.message }, 502);
      }
      logCallbackError("ClickStack", error, {
        deployment: parsed.data.deployment,
        organizationId: tenant.organizationId,
      });
      return context.json(
        { error: "Unable to verify the ClickStack connection" },
        502,
      );
    }
  })
  .get("/clickstack/callback", async (context) => {
    const state = context.req.query("state");
    const code = context.req.query("code");
    const oauthError = context.req.query("error");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "clickstack", "error", "invalid_state"),
      );
    }

    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "clickstack",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "clickstack", "error", "invalid_state"),
      );
    }
    if (oauthError || !code || !connectionState.codeVerifier) {
      if (oauthError) {
        console.info(
          JSON.stringify({
            event: "clickstack_oauth_denied",
            oauthError,
            organizationId: connectionState.organizationId,
            provider: "clickstack",
          }),
        );
      } else {
        console.info(
          JSON.stringify({
            event: "clickstack_callback_incomplete",
            organizationId: connectionState.organizationId,
            provider: "clickstack",
            reason: !code ? "missing_code" : "missing_code_verifier",
          }),
        );
      }
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "clickstack",
          "error",
          oauthError ? "access_denied" : "missing_code",
        ),
      );
    }

    const metadata = z
      .object({ clientId: z.string().min(1), serviceId: z.uuid() })
      .safeParse(connectionState.metadata);
    if (!metadata.success) {
      console.error(
        JSON.stringify({
          deployment: "cloud",
          error: "invalid_callback_metadata",
          event: "clickstack_callback_invalid_metadata",
          organizationId: connectionState.organizationId,
          provider: "clickstack",
        }),
      );
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "clickstack",
          "error",
          "invalid_state",
        ),
      );
    }

    try {
      const token = await exchangeClickStackCloudCode({
        clientId: metadata.data.clientId,
        code,
        codeVerifier: connectionState.codeVerifier,
        redirectUri: integrationCallbackUrl("clickstack"),
      });
      const accountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "clickstack",
        externalAccountId: metadata.data.serviceId,
        displayName: `ClickStack Cloud · ${metadata.data.serviceId.slice(0, 8)}`,
        encryptedCredentials: encryptCredentials({
          authType: "oauth",
          accessToken: token.access_token,
          clientId: metadata.data.clientId,
          expiresAt: Date.now() + token.expires_in * 1_000,
          mcpUrl: CLICKSTACK_CLOUD_MCP_URL,
          refreshToken: token.refresh_token,
          scope: token.scope,
          serviceId: metadata.data.serviceId,
          tokenType: token.token_type,
        }),
        credentialKeyVersion: 1,
        metadata: {
          deployment: "cloud",
          mcpUrl: CLICKSTACK_CLOUD_MCP_URL,
          serviceId: metadata.data.serviceId,
        },
      });
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "clickstack",
        },
      });
      console.info(
        JSON.stringify({
          accountId,
          deployment: "cloud",
          event: "clickstack_connected",
          organizationId: connectionState.organizationId,
          provider: "clickstack",
        }),
      );
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "clickstack",
          "connected",
        ),
      );
    } catch (error) {
      logCallbackError("ClickStack", error, {
        deployment: "cloud",
        organizationId: connectionState.organizationId,
        returnTo: connectionState.returnTo,
      });
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "clickstack",
          "error",
          "connection_failed",
        ),
      );
    }
  })
  .get("/vercel/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "vercel", "error", "invalid_state"),
      );
    }
    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "vercel",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "vercel", "error", "invalid_state"),
      );
    }
    if (context.req.query("error")) {
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "vercel",
          "error",
          "cancelled",
        ),
      );
    }
    const callback = vercelCallbackSchema.safeParse({
      code: context.req.query("code"),
      configurationId: context.req.query("configurationId"),
      teamId: context.req.query("teamId"),
    });
    if (!callback.success) {
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "vercel",
          "error",
          "invalid_callback",
        ),
      );
    }

    try {
      const token = await exchangeVercelCode({
        code: callback.data.code,
        redirectUri: integrationCallbackUrl("vercel"),
      });
      const teamId = token.team_id ?? null;
      if (teamId !== (callback.data.teamId ?? null)) {
        throw new Error("The Vercel callback team did not match the token");
      }
      const configuration = await getVercelConfiguration({
        accessToken: token.access_token,
        configurationId: callback.data.configurationId,
        teamId,
      });
      const account = await getVercelAccount({
        accessToken: token.access_token,
        teamId,
        userId: token.user_id,
      });
      let projects = await listVercelProjects({
        accessToken: token.access_token,
        teamId,
      });
      if (configuration.projectSelection === "selected") {
        const selectedProjectIds = new Set(configuration.projects);
        projects = projects.filter((project) =>
          selectedProjectIds.has(project.externalId),
        );
        if (
          new Set(projects.map((project) => project.externalId)).size !==
          selectedProjectIds.size
        ) {
          throw new Error("The Vercel selected-project set could not be verified");
        }
      }
      const accountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "vercel",
        externalAccountId: callback.data.configurationId,
        displayName: account.displayName,
        encryptedCredentials: encryptCredentials({
          accessToken: token.access_token,
          configurationId: callback.data.configurationId,
          teamId,
          userId: token.user_id ?? null,
        }),
        credentialKeyVersion: 1,
        metadata: {
          ...account.metadata,
          configurationId: callback.data.configurationId,
          projectSelection: configuration.projectSelection,
          scopes: configuration.scopes,
          scopeExternalAccountId: account.externalAccountId,
        },
      });
      await replaceIntegrationResources(accountId, "vercel_project", projects);
      if (connectionState.metadata.createDrains === true) {
        // The connection stands either way; its manage page offers the
        // drains again with the reason they failed.
        const drains = await createVercelSourceAfterConnect({
          integrationAccountId: accountId,
          organizationId: connectionState.organizationId,
          userId: connectionState.userId,
        }).catch((error: unknown) => {
          logCallbackError("Vercel drains", error, { accountId, organizationId: connectionState.organizationId });
          return "failed" as const;
        });
        console.info(JSON.stringify({ event: "vercel_drains_after_connect", integrationAccountId: accountId, organizationId: connectionState.organizationId, outcome: drains }));
      }
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "vercel",
          resource_count: projects.length,
        },
      });
      return context.redirect(
        withIntegrationAccountId(
          settingsRedirect(connectionState.returnTo, "vercel", "connected"),
          accountId,
        ),
      );
    } catch (error) {
      logCallbackError("Vercel", error, {
        configurationId: callback.data.configurationId,
        organizationId: connectionState.organizationId,
      });
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "vercel",
          "error",
          callbackErrorReason(error),
        ),
      );
    }
  })
  .get("/sentry/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "sentry", "error", "invalid_state"),
      );
    }

    const callback = {
      code: context.req.query("code"),
      installationId: context.req.query("installationId"),
      orgSlug: context.req.query("orgSlug"),
    };
    const parsedCompletion = z
      .object({
        installationId: z.uuid(),
        orgSlug: z.string().min(1),
      })
      .safeParse(callback);

    // With install verification enabled, Sentry follows the authorization
    // callback with a browser redirect that repeats the installation details
    // but omits the one-time code. The coded callback owns state consumption;
    // this follow-up only needs to land the user back in Responder.
    if (
      !callback.code &&
      parsedCompletion.success &&
      state.startsWith("responder-v1.")
    ) {
      return context.redirect(
        settingsRedirect("/settings", "sentry", "finishing"),
      );
    }

    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "sentry",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "sentry", "error", "invalid_state"),
      );
    }

    const parsedCallback = z
      .object({
        code: z.string().min(1),
        installationId: z.uuid(),
        orgSlug: z.string().min(1),
      })
      .safeParse({
        code: callback.code,
        installationId: callback.installationId,
        orgSlug: callback.orgSlug,
      });
    if (!parsedCallback.success) {
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "sentry",
          "error",
          "invalid_callback",
        ),
      );
    }

    let accountId: string | null = null;
    try {
      const authorization = await exchangeSentryGrant(parsedCallback.data);
      accountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "sentry",
        externalAccountId: parsedCallback.data.installationId,
        displayName: parsedCallback.data.orgSlug,
        status: "pending",
        encryptedCredentials: encryptCredentials({
          accessToken: authorization.token,
          refreshToken: authorization.refreshToken,
          expiresAt: authorization.expiresAt ?? null,
          installationId: parsedCallback.data.installationId,
        }),
        credentialKeyVersion: 1,
        metadata: {
          installationId: parsedCallback.data.installationId,
          organizationSlug: parsedCallback.data.orgSlug,
        },
      });
      const resourceCount = await completeSentrySetup({
        accessToken: authorization.token,
        accountId,
        installationId: parsedCallback.data.installationId,
        organizationSlug: parsedCallback.data.orgSlug,
      });
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "sentry",
          resource_count: resourceCount,
        },
      });

      return context.redirect(
        settingsRedirect(connectionState.returnTo, "sentry", "connected"),
      );
    } catch (error) {
      if (accountId) {
        await setIntegrationAccountStatus(accountId, "error").catch(
          (statusError: unknown) => {
            logCallbackError("Sentry status update", statusError);
          },
        );
      }
      logCallbackError("Sentry", error);
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "sentry",
          "error",
          callbackErrorReason(error),
        ),
      );
    }
  })
  .get("/slack/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "slack", "error", "invalid_state"),
      );
    }

    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "slack",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "slack", "error", "invalid_state"),
      );
    }
    if (context.req.query("error")) {
      return context.redirect(
        settingsRedirect(connectionState.returnTo, "slack", "error", "cancelled"),
      );
    }

    const code = context.req.query("code");
    if (!code) {
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "slack",
          "error",
          "missing_code",
        ),
      );
    }

    try {
      const installation = await exchangeSlackCode(code);
      const encryptedCredentials = encryptCredentials({
        accessToken: installation.access_token,
        tokenType: installation.token_type,
        ...(installation.authed_user.access_token
          ? {
            userAccessToken: installation.authed_user.access_token,
            userTokenType: installation.authed_user.token_type,
          }
          : {}),
      });
      const accountId = await connectSlackTeamAccount({
        organizationId: connectionState.organizationId,
        externalAccountId: installation.team.id,
        displayName: installation.team.name,
        encryptedCredentials,
        credentialKeyVersion: 1,
        metadata: {
          appId: installation.app_id,
          botUserId: installation.bot_user_id,
          connectedBySlackUserId: installation.authed_user.id,
          enterpriseId: installation.enterprise?.id ?? null,
          scopes: installation.scope.split(",").filter(Boolean),
          userScopes: (installation.authed_user.scope ?? "").split(",").filter(Boolean),
        },
        userId: connectionState.userId,
      });
      if (!accountId) {
        console.info(JSON.stringify({
          event: "slack_team_connection_refused",
          organizationId: connectionState.organizationId,
        }));
        return context.redirect(
          settingsRedirect(
            connectionState.returnTo,
            "slack",
            "error",
            "slack_team_connected_elsewhere",
          ),
        );
      }
      const channels = await listSlackChannels(installation.access_token);
      await replaceIntegrationResources(accountId, "slack_channel", channels);
      // Slack stays connected when tag mode can't start; it can be turned on
      // from its settings.
      await startDefaultSlackThreadMode({
        organizationId: connectionState.organizationId,
        userId: connectionState.userId,
      }).catch((error: unknown) => {
        logCallbackError("Slack tag mode", error);
      });
      // Shares a Slack Connect channel with the operator's Slack. Slack stays
      // connected when the job can't be queued.
      if (slackConnectConfig()) {
        await queueSlackConnect({
          integrationAccountId: accountId,
          kind: "slack_connect",
          organizationId: connectionState.organizationId,
          queuedAt: new Date().toISOString(),
          slackUserId: installation.authed_user.id,
          userId: connectionState.userId,
        }).catch((error: unknown) => {
          logCallbackError("Slack Connect", error);
        });
      }
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "slack",
          resource_count: channels.length,
        },
      });

      return context.redirect(
        settingsRedirect(connectionState.returnTo, "slack", "connected"),
      );
    } catch (error) {
      logCallbackError("Slack", error);
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "slack",
          "error",
          callbackErrorReason(error),
        ),
      );
    }
  })
  .get("/discord/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        settingsRedirect("/settings", "discord", "error", "invalid_state"),
      );
    }

    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "discord",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "discord", "error", "invalid_state"),
      );
    }
    if (
      !(await organizationHasCapability(
        connectionState.organizationId,
        "automations",
      ))
    ) {
      return context.redirect(
        settingsRedirect("/settings", "discord", "error", "invalid_state"),
      );
    }
    if (context.req.query("error")) {
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "discord",
          "error",
          "cancelled",
        ),
      );
    }

    const code = context.req.query("code");
    if (!code) {
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "discord",
          "error",
          "missing_code",
        ),
      );
    }

    let discordAccountId: string | undefined;
    try {
      const installation = await exchangeDiscordCode(code);
      await registerDiscordAutomationCommand(installation.guild.id);
      const accountId = await upsertIntegrationAccount({
        organizationId: connectionState.organizationId,
        provider: "discord",
        externalAccountId: installation.guild.id,
        displayName: installation.guild.name,
        metadata: {
          applicationId: process.env.DISCORD_APPLICATION_ID,
          scopes: installation.scope.split(" ").filter(Boolean),
        },
        status: "pending",
      });
      discordAccountId = accountId;
      const channels = await listDiscordChannels(installation.guild.id);
      await replaceIntegrationResources(accountId, "discord_channel", channels);
      await setIntegrationAccountStatus(accountId, "connected");
      await captureAnalyticsEvent({
        distinctId: connectionState.userId,
        event: "integration connected",
        organizationId: connectionState.organizationId,
        properties: {
          integration_account_id: accountId,
          provider: "discord",
          resource_count: channels.length,
        },
      });
      return context.redirect(
        settingsRedirect(connectionState.returnTo, "discord", "connected"),
      );
    } catch (error) {
      if (discordAccountId) {
        await setIntegrationAccountStatus(discordAccountId, "error").catch(
          () => undefined,
        );
      }
      logCallbackError("Discord", error);
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "discord",
          "error",
          callbackErrorReason(error),
        ),
      );
    }
  })
  .get("/github/callback", async (context) => {
    const state = context.req.query("state");
    if (!state) {
      return context.redirect(
        await resumeGitHubSetupWithoutState({
          headers: context.req.raw.headers,
          installationId: context.req.query("installation_id"),
          setupAction: context.req.query("setup_action"),
        }),
      );
    }

    const connectionState = await consumeBrowserOAuthConnectionState({
      headers: context.req.raw.headers,
      provider: "github",
      state,
    });
    if (!connectionState) {
      return context.redirect(
        settingsRedirect("/settings", "github", "error", "invalid_state"),
      );
    }
    if (context.req.query("error")) {
      return context.redirect(
        settingsRedirect(connectionState.returnTo, "github", "error", "cancelled"),
      );
    }

    if (connectionState.metadata.purpose === githubPullRequestAuthorPurpose) {
      const code = context.req.query("code");
      if (!code) {
        return context.redirect(
          settingsRedirect(connectionState.returnTo, "github", "error", "invalid_callback"),
        );
      }
      try {
        await completeGitHubPullRequestAuthorConnection({
          code,
          organizationId: connectionState.organizationId,
          userId: connectionState.userId,
        });
        return context.redirect(
          settingsRedirect(connectionState.returnTo, "github", "connected"),
        );
      } catch (error) {
        logCallbackError("GitHub", error, { stage: "pull_request_author" });
        return context.redirect(
          settingsRedirect(
            connectionState.returnTo,
            "github",
            "error",
            callbackErrorReason(error),
          ),
        );
      }
    }

    const parsedCallback = z
      .object({
        code: z.string().min(1).optional(),
        installationId: z.coerce.number().int().positive().optional(),
        setupAction: z.enum(["install", "update"]).optional(),
      })
      .safeParse({
        code: context.req.query("code"),
        installationId: context.req.query("installation_id"),
        setupAction: context.req.query("setup_action"),
      });
    if (!parsedCallback.success) {
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "github",
          "error",
          "invalid_callback",
        ),
      );
    }

    try {
      if (!parsedCallback.data.code) {
        if (
          !parsedCallback.data.installationId ||
          !parsedCallback.data.setupAction
        ) {
          return context.redirect(
            settingsRedirect(
              connectionState.returnTo,
              "github",
              "error",
              "invalid_callback",
            ),
          );
        }

        // Connection state intentionally allows one live flow per user and
        // provider. Starting another GitHub connection replaces this state,
        // so an older tab fails closed instead of completing with stale state.
        const authorizationState = await createIntegrationConnectionState({
          metadata: {
            ...connectionState.metadata,
            installationId: parsedCallback.data.installationId,
          },
          organizationId: connectionState.organizationId,
          provider: "github",
          returnTo: connectionState.returnTo,
          routingUrl: cellCallbackUrl("github"),
          userId: connectionState.userId,
        });
        return context.redirect(githubAuthorizeUrl(authorizationState));
      }

      const storedInstallationId = z.coerce
        .number()
        .int()
        .positive()
        .safeParse(connectionState.metadata.installationId);
      const installationId =
        storedInstallationId.success
          ? storedInstallationId.data
          : parsedCallback.data.installationId;
      const userToken = await exchangeGitHubCode(
        parsedCallback.data.code,
        parsedCallback.data.setupAction
          ? ""
          : integrationCallbackUrl("github"),
      );
      const candidates = installationId
        ? [
            await verifyGitHubUserInstallation(
              userToken.access_token,
              installationId,
            ),
          ]
        : await listGitHubUserInstallations(userToken.access_token);
      if (candidates.length === 0) {
        throw new Error("No GitHub App installations are available to this user");
      }

      // A connection lets Superlog change code in every repository the
      // installation covers, so only installations whose repositories the
      // user can all see and write to are connected. When the two lists
      // disagree in any way, the installation is skipped.
      const installations: Array<{
        installation: (typeof candidates)[number];
        repositories: Awaited<ReturnType<typeof listGitHubRepositories>>;
      }> = [];
      let refusal: GitHubInstallationAccessError | null = null;
      for (const installation of candidates) {
        const repositories = await listGitHubRepositories(installation.id);
        const problem = githubInstallationAccessProblem(
          repositories,
          await listGitHubUserInstallationRepositoryAccess(
            userToken.access_token,
            installation.id,
          ),
        );
        if (problem) {
          console.info(JSON.stringify({
            event: "github_installation_access_refused",
            installationId: installation.id,
            reason: problem,
          }));
          refusal ??= new GitHubInstallationAccessError(installation.id, problem);
          continue;
        }
        installations.push({ installation, repositories });
      }
      if (installations.length === 0) {
        throw refusal ?? new Error("No GitHub App installations are available to this user");
      }

      const connectedAccounts: Array<{
        accountId: string;
        repositoryCount: number;
      }> = [];
      for (const { installation, repositories } of installations) {
        const { id: accountId, replacedAccountIds } =
          await upsertGitHubInstallationAccount({
            organizationId: connectionState.organizationId,
            installationId: installation.id,
            displayName: installation.account.login,
            metadata: {
              accountId: installation.account.id,
              accountType: installation.account.type,
              repositorySelection: installation.repository_selection,
            },
          });
        await replaceRepositories(accountId, repositories);
        for (const replacedAccountId of replacedAccountIds) {
          await replaceGitHubInstallationAccount({ accountId, replacedAccountId });
        }
        connectedAccounts.push({
          accountId,
          repositoryCount: repositories.length,
        });
      }

      const disabledAgents = await disableAgentsWithUnavailableRepositories(
        connectionState.organizationId,
      );

      await Promise.all(
        connectedAccounts.map((account) =>
          captureAnalyticsEvent({
            distinctId: connectionState.userId,
            event: "integration connected",
            organizationId: connectionState.organizationId,
            properties: {
              integration_account_id: account.accountId,
              provider: "github",
              resource_count: account.repositoryCount,
            },
          }),
        ),
      );

      const redirectUrl = new URL(
        settingsRedirect(connectionState.returnTo, "github", "connected"),
      );
      if (disabledAgents.length > 0) {
        redirectUrl.searchParams.set(
          "disabled_agents",
          String(disabledAgents.length),
        );
      }
      return context.redirect(redirectUrl.toString());
    } catch (error) {
      logCallbackError("GitHub", error);
      return context.redirect(
        settingsRedirect(
          connectionState.returnTo,
          "github",
          "error",
          callbackErrorReason(error),
        ),
      );
    }
  });
