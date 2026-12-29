import { defaultInvestigationPromptParts, type InvestigationPromptParts } from "../investigations/prompt-parts.js";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  InvestigationReportSubmission,
  IssueEvidence,
  IssueRemediation,
  IssueTimelineEntry,
  StructuredInvestigationReport,
} from "../investigations/report.js";
import type { SuggestionCodeChange } from "../suggestions/model.js";
import type { TelemetryArchiveHourPlan, TelemetryArchiveStatus } from "../telemetry/archive/archive.js";
import type { MemoryType } from "../memories/config.js";
import type {
  AlertAggregation,
  AlertComparator,
  AlertFilter,
  AlertGroupMode,
  AlertUpdate,
  AlertSource,
} from "../telemetry/alerts.js";
import type {
  DashboardVariable,
  DashboardWidgetConfig,
  DashboardWidgetLayout,
  DashboardWidgetType,
} from "../telemetry/dashboards.js";
import type {
  ErrorIssueActivityType,
  ErrorIssueActor,
  ErrorIssueClaim,
  ErrorIssueKind,
  ErrorIssueSample,
  ErrorIssueStatus,
} from "../telemetry/error-issues.js";
import type {
  AutomationConfigurationHarness,
  AutomationConfigurationModelProvider,
  AutomationInferenceSource,
  AutomationModelProvider,
  AutomationNotification,
  AutomationTrigger,
} from "../automations/config.js";
import type { SuggestedAutomationTemplate } from "../automations/suggested-templates.js";
import type { LogMaskingDetectorId, LogMaskingRule } from "../telemetry/log-masking.js";
import type {
  SyntheticAssertion,
  SyntheticAssertionResult,
  SyntheticHeader,
  SyntheticMethod,
  SyntheticResponse,
  SyntheticRunStatus,
  SyntheticTimings,
} from "../synthetics/types.js";
import { organization, session, user } from "./auth-schema.js";

/**
 * Email-keyed handoff markers for accounts that originated in the legacy
 * Superlog product. This lives in the application schema (rather than the
 * generated Better Auth schema) so auth-schema regeneration cannot erase it.
 * The marker is intentionally not tied to a Responder user: an old user may
 * authenticate through OAuth for the first time after the import, at which
 * point Better Auth creates the local user row.
 */
export const legacyAccountRedirect = pgTable(
  "legacy_account_redirect",
  {
    emailNormalized: text("email_normalized").primaryKey(),
    oldUserId: text("old_user_id").notNull(),
    redirectEnabled: boolean("redirect_enabled").default(true).notNull(),
    sourceSnapshot: text("source_snapshot").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("legacy_account_redirect_enabled_idx").on(table.redirectEnabled)],
);

/**
 * Where a person's account was created: which page the sign-up started on and
 * the campaign tags that page's address carried. Written once, when the
 * account is created, so operators can tell ad, website, MCP, and invitation
 * sign-ups apart. It holds no click ids or other identifiers.
 */
export const userSignupSources = pgTable("user_signup_sources", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  // mcp (an MCP client's sign-in page), invitation, web, freebuff (Freebuff
  // instant setup), or unknown.
  entry: text("entry").notNull(),
  // The sign-up page's path, without its query string.
  entryPath: text("entry_path"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const integrationProvider = pgEnum("integration_provider", [
  "aws",
  "gcp",
  "github",
  "slack",
  "sentry",
  "datadog",
  "dash0",
  "posthog",
  "grafana",
  "cloudflare",
  "railway",
  "axiom",
  "clickstack",
  "upstash",
  "langfuse",
  "braintrust",
  "supabase",
  "vercel",
  "custom_mcp",
  "linear",
  "discord",
  "devrev",
  "signoz",
  "honeycomb",
  "betterstack",
  "jira",
  "render",
]);

export const integrationResourceKind = pgEnum("integration_resource_kind", [
  "slack_channel",
  "sentry_project",
  "datadog_monitor",
  "vercel_project",
  "discord_channel",
]);

export const triggerKind = pgEnum("trigger_kind", [
  "sentry_issue",
  "datadog_monitor",
  "dash0_alert",
  "slack_channel",
  "slack_mention",
]);

export const investigationStatus = pgEnum("investigation_status", [
  "pending",
  "investigating",
  "resolved",
  "failed",
]);

export const investigationReplayRequestStatus = pgEnum(
  "investigation_replay_request_status",
  ["pending", "processing", "queued", "completed", "failed"],
);

export const severity = pgEnum("severity", ["SEV-1", "SEV-2", "SEV-3"]);

export const issueRelationship = pgEnum("issue_relationship", [
  "new",
  "recurrence",
]);

export type RuntimeProfileModelOptions = Record<string, unknown>;
export type AgentPurpose = "standard" | "slack_thread" | "scan";
export type InvestigationExecutionMode = "standard" | "slack_thread";

export const runtimeProfiles = pgTable(
  "runtime_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    version: serial("version").notNull(),
    systemPrompt: text("system_prompt").notNull(),
    promptParts: jsonb("prompt_parts").$type<InvestigationPromptParts>().notNull().default(sql.raw(`'${JSON.stringify(defaultInvestigationPromptParts).replaceAll("'", "''")}'::jsonb`)),
    model: text("model").notNull(),
    modelOptions: jsonb("model_options")
      .$type<RuntimeProfileModelOptions>()
      .notNull()
      .default({}),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("runtime_profiles_version_idx").on(table.version)],
);

export const instanceConfiguration = pgTable("instance_configuration", {
  id: text("id").primaryKey(),
  activeRuntimeProfileId: uuid("active_runtime_profile_id").references(
    () => runtimeProfiles.id,
    { onDelete: "restrict" },
  ),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const automationModelBrokerGrants = pgTable(
  "automation_model_broker_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    leaseId: uuid("lease_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    inferenceSource: text("inference_source")
      .$type<AutomationInferenceSource>()
      .notNull(),
    provider: text("provider").$type<AutomationModelProvider>().notNull(),
    model: text("model").notNull(),
    // Responder-funded grants hold no customer credential.
    encryptedCredentials: text("encrypted_credentials"),
    credentialKeyVersion: integer("credential_key_version").notNull().default(1),
    contextOnly: boolean("context_only").notNull().default(false),
    remainingRequests: integer("remaining_requests").notNull(),
    remainingOutputTokens: integer("remaining_output_tokens").notNull(),
    maxOutputTokensPerRequest: integer("max_output_tokens_per_request").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // Set when the broker refused a request because the organization's usage
    // allowance could not cover it, so the worker can say why the run failed.
    allowanceExhaustedAt: timestamp("allowance_exhausted_at", { withTimezone: true }),
    // Set when a model request failed on Responder's side, such as a provider
    // outage or the broker itself, so the worker can waive the failed turn.
    providerFailedAt: timestamp("provider_failed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("automation_model_broker_grants_token_hash_idx").on(
      table.tokenHash,
    ),
    index("automation_model_broker_grants_expires_idx").on(table.expiresAt),
    index("automation_model_broker_grants_organization_run_idx").on(
      table.organizationId,
      table.runId,
    ),
    check(
      "automation_model_broker_grants_request_budget_check",
      sql`${table.remainingRequests} >= 0`,
    ),
    check(
      "automation_model_broker_grants_output_budget_check",
      sql`${table.remainingOutputTokens} >= 0 and ${table.maxOutputTokensPerRequest} > 0`,
    ),
    check(
      "automation_model_broker_grants_credential_check",
      sql`${table.inferenceSource} in ('responder', 'byok', 'byos')
        and (${table.inferenceSource} = 'responder') = (${table.encryptedCredentials} is null)`,
    ),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    purpose: text("purpose")
      .$type<AgentPurpose>()
      .notNull()
      .default("standard"),
    activeVersionId: uuid("active_version_id"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("agents_organization_idx").on(table.organizationId),
    uniqueIndex("agents_organization_slack_thread_idx")
      .on(table.organizationId)
      .where(sql`${table.purpose} = 'slack_thread'`),
    uniqueIndex("agents_organization_scan_idx")
      .on(table.organizationId)
      .where(sql`${table.purpose} = 'scan'`),
  ],
);

export type AgentTriggerConfig =
  | {
      integrationAccountId: string;
      projectIds: string[];
    }
  | {
      integrationAccountId: string;
      monitorIds: string[];
    }
  | {
      integrationAccountId: string;
    }
  | {
      integrationAccountId: string;
      channelId: string;
    }
  | {
      integrationAccountId: string;
      channelIds: string[];
    };

export type AgentReportConfig =
  | {
      mode: "thread";
    }
  | {
      mode: "output_channel" | "both";
      integrationAccountId: string;
      outputChannelId: string;
      severities?: Array<"SEV-1" | "SEV-2" | "SEV-3">;
    };

export type AgentPrMode = "disabled" | "manual" | "always";

export const agentConfigVersions = pgTable(
  "agent_config_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    prompt: text("prompt").notNull(),
    model: text("model").notNull(),
    trigger: triggerKind("trigger").notNull(),
    triggerConfig: jsonb("trigger_config").$type<AgentTriggerConfig>().notNull(),
    reportConfig: jsonb("report_config").$type<AgentReportConfig>().notNull(),
    contextAccountIds: jsonb("context_account_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    contextResourceIds: jsonb("context_resource_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    legacyPrMode: boolean("pr_mode").notNull().default(false),
    prMode: text("pr_mode_policy")
      .$type<AgentPrMode>()
      .notNull()
      .default("disabled"),
    initialTriageEnabled: boolean("initial_triage_enabled")
      .notNull()
      .default(false),
    createLinearTickets: boolean("create_linear_tickets").notNull().default(false),
    linearIssueTemplate: text("linear_issue_template")
      .notNull()
      .default("## Responder issue\n[{{issue_id}}]({{issue_url}})\n\n## Description\n{{description}}\n\n## Evidence\n{{evidence}}\n\n## Recommended remediation\n{{remediation}}"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("agent_config_versions_agent_version_idx").on(table.agentId, table.version),
    index("agent_config_versions_agent_idx").on(table.agentId),
  ],
);

export const integrationAccounts = pgTable(
  "integration_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: integrationProvider("provider").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    displayName: text("display_name").notNull(),
    status: text("status").notNull().default("connected"),
    encryptedCredentials: text("encrypted_credentials"),
    credentialKeyVersion: integer("credential_key_version"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("integration_accounts_organization_provider_external_idx").on(
      table.organizationId,
      table.provider,
      table.externalAccountId,
    ),
    index("integration_accounts_organization_idx").on(table.organizationId),
    // Finds the organizations connected to an external account, such as a
    // Slack workspace.
    index("integration_accounts_provider_external_idx").on(
      table.provider,
      table.externalAccountId,
    ),
  ],
);

// One CloudWatch Logs account-level subscription that Superlog keeps in a
// customer's AWS account, per region (ADR 0015). The policy named
// superlog-<region> sends that region's matching log lines to Superlog's log
// destination there. An AWS account streams to one workspace.
export const awsLogSubscriptions = pgTable(
  "aws_log_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    awsAccountId: text("aws_account_id").notNull(),
    region: text("region").notNull(),
    filterPattern: text("filter_pattern").notNull(),
    // pending: not applied yet; active: the policy is in place; failed: the
    // last attempt failed; removing: the policy is being deleted.
    status: text("status").$type<"active" | "failed" | "pending" | "removing">().notNull().default("pending"),
    lastError: text("last_error"),
    // When AWS last confirmed the policy, set on every successful apply.
    // Logs are routed only once it is set.
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    // An API process working on the row holds it until then, so several
    // processes do not apply or remove the same subscription at once.
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    // Which claim holds the row, so a late release cannot free a newer one.
    claimToken: uuid("claim_token"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("aws_log_subscriptions_status_check", sql`${table.status} IN ('pending', 'active', 'failed', 'removing')`),
    uniqueIndex("aws_log_subscriptions_account_region_idx").on(table.awsAccountId, table.region),
    index("aws_log_subscriptions_integration_account_idx").on(table.integrationAccountId),
    index("aws_log_subscriptions_status_idx").on(table.status).where(sql`${table.status} <> 'active'`),
    index("aws_log_subscriptions_claim_token_idx").on(table.claimToken).where(sql`${table.claimToken} is not null`),
  ],
);

// The Slack Connect channel shared between a workspace's Slack and the
// operator's Slack, made once per workspace when it first connects Slack.
export const slackConnectChannels = pgTable(
  "slack_connect_channels",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The channel in the operator's Slack, set once it is created.
    channelId: text("channel_id"),
    channelName: text("channel_name"),
    // The channel's ID in the workspace's Slack, returned when its Slack app
    // accepts the invitation.
    workspaceChannelId: text("workspace_channel_id"),
    // pending: the channel is being created or shared; accepted: the
    // workspace's Slack app joined it, and the member who connected Slack is
    // still to be added; joined: that member was added; invited: the member
    // was sent an email invitation; failed: neither way worked.
    status: text("status")
      .$type<"accepted" | "failed" | "invited" | "joined" | "pending">()
      .notNull()
      .default("pending"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "slack_connect_channels_status_check",
      sql`${table.status} IN ('pending', 'accepted', 'joined', 'invited', 'failed')`,
    ),
  ],
);

export const integrationConnectionStates = pgTable(
  "integration_connection_states",
  {
    stateHash: text("state_hash").primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: integrationProvider("provider").notNull(),
    codeVerifier: text("code_verifier"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    returnTo: text("return_to").notNull().default("/settings"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("integration_connection_states_expires_idx").on(table.expiresAt),
    index("integration_connection_states_organization_idx").on(table.organizationId),
    uniqueIndex("integration_connection_states_owner_provider_idx").on(
      table.organizationId,
      table.userId,
      table.provider,
    ),
  ],
);

export const integrationResources = pgTable(
  "integration_resources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    kind: integrationResourceKind("kind").notNull(),
    externalId: text("external_id").notNull(),
    displayName: text("display_name").notNull(),
    available: boolean("available").notNull().default(true),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("integration_resources_account_kind_external_idx").on(
      table.integrationAccountId,
      table.kind,
      table.externalId,
    ),
    index("integration_resources_account_idx").on(table.integrationAccountId),
  ],
);

// The people and apps that posted in Slack channels an automation watches,
// newest first, so a Slack trigger can offer them as authors to ignore.
// Thread replies count, which channel history does not show.
export const slackMessageAuthors = pgTable(
  "slack_message_authors",
  {
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    channelId: text("channel_id").notNull(),
    authorId: text("author_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind").$type<"app" | "person">().notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.integrationAccountId, table.channelId, table.authorId] }),
  ],
);

// The people the app has welcomed in its Slack messages tab. Slack asks apps
// to welcome each person once, the first time they open the tab. A claim
// without a sent time expires, so a welcome lost mid-post is tried again.
export const slackDirectMessageWelcomes = pgTable(
  "slack_direct_message_welcomes",
  {
    teamId: text("team_id").notNull(),
    userId: text("user_id").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.userId] })],
);

export const repositories = pgTable(
  "repositories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    fullName: text("full_name").notNull(),
    defaultBranch: text("default_branch").notNull().default("main"),
    private: boolean("private").notNull().default(true),
    available: boolean("available").notNull().default(true),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("repositories_installation_external_idx").on(
      table.integrationAccountId,
      table.externalId,
    ),
  ],
);

export const scanConfigurations = pgTable(
  "scan_configurations",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .unique()
      .references(() => agents.id, { onDelete: "set null" }),
    frequencyHours: integer("frequency_hours"),
    slackChannelResourceId: uuid("slack_channel_resource_id").references(
      () => integrationResources.id,
      { onDelete: "set null" },
    ),
    contextAccountIds: jsonb("context_account_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    contextResourceIds: jsonb("context_resource_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    repositoryIds: jsonb("repository_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    runLeaseId: uuid("run_lease_id"),
    runLeaseExpiresAt: timestamp("run_lease_expires_at", { withTimezone: true }),
    updatedBy: uuid("updated_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "scan_configurations_frequency_hours_check",
      sql`${table.frequencyHours} is null or ${table.frequencyHours} in (1, 6)`,
    ),
    index("scan_configurations_due_idx").on(table.nextRunAt),
  ],
);

export const agentVersionRepositories = pgTable(
  "agent_version_repositories",
  {
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.agentConfigVersionId, table.repositoryId] }),
  ],
);

export const workspaceSecrets = pgTable(
  "workspace_secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    // Set when Daytona is configured. Daytona never returns a value.
    daytonaSecretId: text("daytona_secret_id"),
    daytonaSecretName: text("daytona_secret_name"),
    // AES-256-GCM, as for other stored credentials. Vercel takes the value at
    // each sandbox start. Empty for secrets saved before this column existed.
    encryptedValue: text("encrypted_value"),
    allowedHosts: jsonb("allowed_hosts").$type<string[]>().notNull(),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_secrets_organization_name_idx").on(
      table.organizationId,
      table.name,
    ),
    uniqueIndex("workspace_secrets_daytona_id_idx").on(table.daytonaSecretId),
    uniqueIndex("workspace_secrets_daytona_name_idx").on(
      table.daytonaSecretName,
    ),
    // A secret with neither copy could not reach a sandbox on any provider.
    check(
      "workspace_secrets_value_present",
      sql`${table.encryptedValue} is not null or ${table.daytonaSecretId} is not null`,
    ),
  ],
);

// No row means the default settings: restricted to the starting list in
// sandbox-network.ts. A restricted workspace's sandboxes reach only the listed
// domains, Superlog, and each secret's hosts.
export const sandboxNetworkSettings = pgTable("sandbox_network_settings", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  restricted: boolean("restricted").notNull().default(false),
  // Kept while unrestricted, so turning the restriction back on restores it.
  allowedDomains: jsonb("allowed_domains").$type<string[]>().notNull().default([]),
  updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// What a workspace adds to its sandboxes. See sandbox-image.ts.
export const sandboxImageSettings = pgTable(
  "sandbox_image_settings",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    packages: jsonb("packages").$type<string[]>().notNull().default([]),
    setupScript: text("setup_script").notNull().default(""),
    startCommand: text("start_command").notNull().default(""),
    vcpus: integer("vcpus").notNull().default(2),
    installDependencies: boolean("install_dependencies").notNull().default(false),
    // When the packages or setup script last changed, or a rebuild was asked
    // for, so settings can show a build as queued until the worker starts it.
    imageRequestedAt: timestamp("image_requested_at", { withTimezone: true }),
    // When an admin asked to rebuild an image whose settings did not change.
    rebuildRequestedAt: timestamp("rebuild_requested_at", { withTimezone: true }),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("sandbox_image_settings_vcpus_check", sql`${table.vcpus} IN (2, 4, 8)`),
  ],
);

// A workspace's snapshot build: the build last started, and the last
// snapshot that built, which runs keep using while a newer one builds.
export const sandboxImages = pgTable(
  "sandbox_images",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    status: text("status").$type<"building" | "failed" | "ready">().notNull(),
    error: text("error"),
    // The end of the build output.
    log: text("log").notNull().default(""),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    snapshotId: text("snapshot_id"),
    snapshotKey: text("snapshot_key"),
    snapshotBaseId: text("snapshot_base_id"),
    snapshotRegion: text("snapshot_region"),
    snapshotBuiltAt: timestamp("snapshot_built_at", { withTimezone: true }),
    // The start command runs on this snapshot use, recorded when it is.
    snapshotStartCommand: text("snapshot_start_command"),
  },
  (table) => [
    check(
      "sandbox_images_status_check",
      sql`${table.status} IN ('building', 'failed', 'ready')`,
    ),
  ],
);

// Workspace snapshots to delete from Vercel. A trigger on sandbox_images adds
// the snapshot a row stops pointing to, including when a workspace is
// deleted, so no snapshot is forgotten while it still costs storage. The
// worker deletes each once `deleteAfter` passes, and retries failures.
export const sandboxImageSnapshotDeletions = pgTable(
  "sandbox_image_snapshot_deletions",
  {
    snapshotId: text("snapshot_id").primaryKey(),
    deleteAfter: timestamp("delete_after", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sandbox_image_snapshot_deletions_due_idx").on(table.deleteAfter),
  ],
);

export const agentVersionSecrets = pgTable(
  "agent_version_secrets",
  {
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "cascade" }),
    workspaceSecretId: uuid("workspace_secret_id")
      .notNull()
      .references(() => workspaceSecrets.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({
      columns: [table.agentConfigVersionId, table.workspaceSecretId],
    }),
  ],
);

// Instructions and reference files the agent reads before a task, written to
// the sandbox as a SKILL.md folder. The SKILL.md body is `instructions`; its
// front matter comes from `name` and `description`.
export const workspaceSkills = pgTable(
  "workspace_skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    instructions: text("instructions").notNull(),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_skills_organization_name_idx").on(
      table.organizationId,
      table.name,
    ),
  ],
);

export const workspaceSkillFiles = pgTable(
  "workspace_skill_files",
  {
    skillId: uuid("skill_id")
      .notNull()
      .references(() => workspaceSkills.id, { onDelete: "cascade" }),
    // Relative to the skill folder, such as `reference/openapi.yaml`.
    path: text("path").notNull(),
    content: text("content").notNull(),
  },
  (table) => [primaryKey({ columns: [table.skillId, table.path] })],
);

// Secrets a skill needs. An automation that uses the skill receives them.
export const workspaceSkillSecrets = pgTable(
  "workspace_skill_secrets",
  {
    skillId: uuid("skill_id")
      .notNull()
      .references(() => workspaceSkills.id, { onDelete: "cascade" }),
    workspaceSecretId: uuid("workspace_secret_id")
      .notNull()
      .references(() => workspaceSecrets.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.skillId, table.workspaceSecretId] }),
  ],
);

// Facts members saved for agents, in Claude Code's memory format. Every
// automation run and tag mode thread reads them; runs cannot change them.
export const workspaceMemories = pgTable(
  "workspace_memories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    type: text("type").$type<MemoryType>().notNull(),
    body: text("body").notNull(),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedBy: uuid("updated_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_memories_organization_name_idx").on(
      table.organizationId,
      table.name,
    ),
  ],
);

export const organizationCapabilityValues = [
  "signal",
  "shield",
  "automations",
  "simplified_navigation",
  "telemetry",
  "dashboards",
  "alerts",
  // Lets a workspace invite teammates whatever its plan, for a deal agreed
  // by hand.
  "unlimited_seats",
  // Makes the workspace's logs at WARN level error issues too, for a team
  // that logs real failures as warnings.
  "warning_issues",
  // Connects Slack with write scopes only: Superlog posts to the workspace's
  // Slack but cannot read its messages, so tag mode is off.
  "slack_post_only",
  // Shows Firewall: Signal reads the workspace's AWS access logs and blocks
  // bad addresses with AWS WAF.
  "firewall",
  // Bills the workspace's telemetry per GB received, after a trial that
  // needs a card. Workspaces created through an MCP client's sign-in get
  // it; ingest is refused until the trial has started.
  "telemetry_payg",
  // The workspace is new: it chooses Signal or Telemetry and sets it up. The
  // application opens on that until setup is finished.
  "onboarding",
] as const;

export type OrganizationCapability = (typeof organizationCapabilityValues)[number];

export const organizationCapabilities = pgTable(
  "organization_capabilities",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    capability: text("capability").$type<OrganizationCapability>().notNull(),
    enabled: boolean("enabled").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.capability] }),
  ],
);

// Workspaces whose telemetry alerts and error issues are checked but announce
// nothing: no Slack posts, alert automations, or error automations. Operators
// set it from the control room, for example while a workspace runs beside the
// system it replaces. Activations opened while paused stay unannounced.
export const telemetryNotificationPauses = pgTable("telemetry_notification_pauses", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  pausedBy: uuid("paused_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Projects of the old Superlog product whose MCP requests the old server may
// forward to a workspace in this cell, and the workspace each one moved to.
// A forwarded request for a project without a row is refused. Operators add
// a row when they cut a project over; there is no app setting for it.
export const legacyMcpForwards = pgTable("legacy_mcp_forwards", {
  legacyProjectId: uuid("legacy_project_id").primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// The IDs of forwarded MCP assertions already accepted, kept until each
// expires, so a captured assertion cannot be used a second time.
export const legacyMcpForwardAssertions = pgTable(
  "legacy_mcp_forward_assertions",
  {
    jti: text("jti").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("legacy_mcp_forward_assertions_expires_at_idx").on(table.expiresAt)],
);

// A workspace that pays a price per run instead of a usage plan. Until it
// moves to a paid plan, its automations run only on this model and harness,
// which they name only as the plan's model; each
// successful run counts once against `feature_id` for the Autumn customer
// `customer_id`, and model and sandbox usage are not charged. Operators set
// these rows; there is no app setting for them.
export const runBillingAccounts = pgTable("run_billing_accounts", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  featureId: text("feature_id").notNull(),
  harness: text("harness").notNull(),
  modelProvider: text("model_provider").notNull(),
  model: text("model").notNull(),
  // The name the model picker shows for the model.
  modelName: text("model_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// A key an application sends telemetry with. The ingest endpoint tags what it
// receives with the key's workspace. Only its digest is stored.
export const telemetryIngestKeys = pgTable(
  "telemetry_ingest_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // The first characters of the key, shown so people can tell keys apart.
    prefix: text("prefix").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("telemetry_ingest_keys_token_hash_idx").on(table.tokenHash),
    index("telemetry_ingest_keys_organization_idx").on(table.organizationId),
  ],
);

// A coding agent's request for an ingest key, approved in the browser. The
// agent creates the session and polls it with its poll token; the person
// signs in at the session's link, checks that the code matches the one the
// agent shows, and approves it for a workspace. The first poll after that
// creates the key and returns it once. Only digests of the poll token are
// stored, and never the key itself.
export const agentSetupSessions = pgTable(
  "agent_setup_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pollTokenHash: text("poll_token_hash").notNull(),
    userCode: text("user_code").notNull(),
    status: text("status")
      .$type<"approved" | "delivered" | "denied" | "expired" | "pending">()
      .notNull()
      .default("pending"),
    clientName: text("client_name"),
    organizationId: uuid("organization_id").references(() => organization.id, { onDelete: "cascade" }),
    approvedBy: uuid("approved_by").references(() => user.id, { onDelete: "set null" }),
    // The approver's sign-in, kept until delivery so the workspace API key
    // is created only while it still exists. Signing out or a password reset
    // deletes the session and clears this.
    approvedSessionId: uuid("approved_session_id").references(() => session.id, { onDelete: "set null" }),
    ingestKeyId: uuid("ingest_key_id").references(() => telemetryIngestKeys.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (table) => [
    index("agent_setup_sessions_pending_idx").on(table.expiresAt).where(sql`${table.status} = 'pending'`),
    check(
      "agent_setup_sessions_status_check",
      sql`${table.status} IN ('pending', 'approved', 'delivered', 'denied', 'expired')`,
    ),
  ],
);

// Freebuff instant setup: Freebuff vouches for a developer's verified email
// and Superlog answers with a workspace API key for their coding run. Each
// Freebuff developer (`subject`, the assertion's `sub`, stable per
// advertiser) gets one workspace, which later setups reuse.
export const freebuffInstantSetups = pgTable("freebuff_instant_setups", {
  subject: text("subject").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Ids of Freebuff assertions already used, kept until the assertion expires,
// so a replayed assertion is refused.
export const freebuffAssertionIds = pgTable(
  "freebuff_assertion_ids",
  {
    jti: text("jti").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("freebuff_assertion_ids_expires_at_idx").on(table.expiresAt)],
);

// A workspace billed per GB whose telemetry ingest accepts before a card is
// added, until `ends_at`. After that, the trial that needs a card applies.
export const telemetryCardlessTrials = pgTable("telemetry_cardless_trials", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Telemetry a workspace billed per GB sent, by hour and signal: the
// uncompressed OTLP bytes Superlog accepted. Ingest adds to `bytes`; the
// worker reports what is past `reported_bytes` to billing. While a report is
// in flight, `reporting_bytes` holds the total it reports, so a report cut
// off midway is resent with the same idempotency key. Rows are kept after
// they are reported, as the record of what each workspace was billed for and
// to reconcile rows left unreported after the retry window; that is at most
// three rows per workspace an hour.
export const telemetryUsage = pgTable(
  "telemetry_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    signal: text("signal").$type<"logs" | "metrics" | "traces">().notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
    reportedBytes: bigint("reported_bytes", { mode: "number" }).notNull().default(0),
    reportingBytes: bigint("reporting_bytes", { mode: "number" }),
    reportingStartedAt: timestamp("reporting_started_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("telemetry_usage_organization_signal_hour_idx").on(table.organizationId, table.signal, table.hour),
    index("telemetry_usage_unreported_idx").on(table.updatedAt).where(sql`${table.bytes} > ${table.reportedBytes}`),
  ],
);

// A workspace's settings for its Home and Usage and billing pages: a monthly
// spend limit for telemetry billed per GB, the limit notices already sent
// for a month, and whether the Home setup card was dismissed. Telemetry keeps
// arriving past the limit; owners and admins get an email at 80% and 100%.
export const telemetryWorkspaceSettings = pgTable(
  "telemetry_workspace_settings",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Whole cents. Null when there is no limit.
    spendLimitCents: integer("spend_limit_cents"),
    // The month, as YYYY-MM in UTC, the notices below were sent for.
    spendNoticeMonth: text("spend_notice_month"),
    // The thresholds, in percent, already noticed in that month.
    spendNoticeThresholds: integer("spend_notice_thresholds").array().notNull().default(sql`'{}'::integer[]`),
    setupDismissedAt: timestamp("setup_dismissed_at", { withTimezone: true }),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("telemetry_workspace_settings_spend_limit_idx").on(table.organizationId).where(sql`${table.spendLimitCents} IS NOT NULL`),
    check("telemetry_workspace_settings_spend_limit_check", sql`${table.spendLimitCents} IS NULL OR ${table.spendLimitCents} > 0`),
  ],
);

// A workspace's log masking: the built-in detectors it turned on and its own
// rules. Ingest replaces what they match in log bodies and attributes before
// the logs are stored. See telemetry/log-masking.ts.
export const telemetryLogMasking = pgTable("telemetry_log_masking", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  detectors: text("detectors").array().$type<LogMaskingDetectorId[]>().notNull().default(sql`'{}'::text[]`),
  rules: jsonb("rules").$type<LogMaskingRule[]>().notNull().default(sql`'[]'::jsonb`),
  updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// A workspace's telemetry archive: every finished hour of its telemetry,
// written as Parquet files to an S3 bucket in the customer's AWS account
// through a role the customer's CloudFormation stack creates.
export const telemetryArchives = pgTable(
  "telemetry_archives",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    // awaiting_stack: saved, waiting for the customer's stack and account ID.
    // checking: the worker is about to test access. active: exporting.
    // failed: access was refused; exports wait for another check.
    status: text("status").$type<TelemetryArchiveStatus>().notNull().default("awaiting_stack"),
    region: text("region").notNull(),
    bucket: text("bucket").notNull(),
    // Empty, or ending in a slash without a leading one.
    prefix: text("prefix").notNull().default(""),
    createBucket: boolean("create_bucket").notNull().default(false),
    roleName: text("role_name").notNull(),
    // Null until someone enters the account that deployed the stack.
    accountId: text("account_id"),
    // The role's external ID, encrypted.
    encryptedExternalId: text("encrypted_external_id").notNull(),
    // Exclusive end of the last exported hour. Exports start at the hour the
    // archive was first checked.
    exportedThrough: timestamp("exported_through", { withTimezone: true }),
    // The hour being exported: its files, decided before the first upload.
    hourPlan: jsonb("hour_plan").$type<TelemetryArchiveHourPlan>(),
    lastExportedAt: timestamp("last_exported_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    // Hours skipped because they were no longer stored. Kept until the next
    // gap, so a later export does not hide it.
    lastGap: text("last_gap"),
    lastGapAt: timestamp("last_gap_at", { withTimezone: true }),
    // Retryable failures in a row. Each one waits longer before the next try.
    failureCount: integer("failure_count").notNull().default(0),
    // Held by the worker exporting or checking the archive. After a retryable
    // failure, the time the next try may start.
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    // Set by each claim. Worker writes match it, so a worker whose lease ran
    // out cannot change the archive after another worker claims it.
    leaseToken: uuid("lease_token"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Two workspaces writing the same keys would overwrite each other.
    uniqueIndex("telemetry_archives_bucket_prefix_idx").on(table.bucket, table.prefix),
    index("telemetry_archives_due_idx").on(table.status, table.exportedThrough),
    check(
      "telemetry_archives_status_check",
      sql`${table.status} IN ('awaiting_stack', 'checking', 'active', 'failed')`,
    ),
    check(
      "telemetry_archives_prefix_check",
      sql`${table.prefix} = '' OR (right(${table.prefix}, 1) = '/' AND left(${table.prefix}, 1) <> '/')`,
    ),
  ],
);

// A cloud provider that sends telemetry to the workspace:
// Vercel drains, an AWS CloudFormation stack that streams through Firehose,
// or a Google Cloud project, Railway environment, PostHog project, or Render
// service or workspace that the worker reads. The external ID is the Vercel
// installation, the AWS stack's resource prefix, the Google Cloud project
// ID, the Railway environment ID, the PostHog project ID, or the Render
// service or workspace ID. State holds what the provider needs, such as
// drain IDs or read cursors.
export const telemetrySources = pgTable(
  "telemetry_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"aws" | "gcp" | "posthog" | "railway" | "render" | "vercel">().notNull(),
    externalId: text("external_id").notNull(),
    displayName: text("display_name").notNull(),
    integrationAccountId: uuid("integration_account_id").references(() => integrationAccounts.id, {
      onDelete: "cascade",
    }),
    ingestKeyId: uuid("ingest_key_id").references(() => telemetryIngestKeys.id, { onDelete: "set null" }),
    status: text("status").$type<"active" | "failed" | "pending">().notNull().default("pending"),
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    lastError: text("last_error"),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("telemetry_sources_organization_provider_external_idx").on(
      table.organizationId,
      table.provider,
      table.externalId,
    ),
    index("telemetry_sources_provider_status_idx").on(table.provider, table.status),
  ],
);

// A dashboard over the workspace's telemetry.
export const telemetryDashboards = pgTable(
  "telemetry_dashboards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    variables: jsonb("variables").$type<DashboardVariable[]>().notNull().default([]),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("telemetry_dashboards_organization_idx").on(table.organizationId)],
);

export const telemetryDashboardWidgets = pgTable(
  "telemetry_dashboard_widgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dashboardId: uuid("dashboard_id")
      .notNull()
      .references(() => telemetryDashboards.id, { onDelete: "cascade" }),
    type: text("type").$type<DashboardWidgetType>().notNull(),
    title: text("title").notNull(),
    config: jsonb("config").$type<DashboardWidgetConfig>().notNull(),
    layout: jsonb("layout").$type<DashboardWidgetLayout>().notNull(),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("telemetry_dashboard_widgets_dashboard_idx").on(table.dashboardId)],
);

// A workspace's own price for a model, used instead of the catalogue price
// for every call to it, such as a negotiated rate or a fine-tuned model. An
// empty provider matches the model from any provider.
export const aiModelPriceOverrides = pgTable(
  "ai_model_price_overrides",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default(""),
    model: text("model").notNull(),
    // USD per million tokens. Cached tokens without a price are charged as input.
    inputMtok: doublePrecision("input_mtok").notNull(),
    cacheReadMtok: doublePrecision("cache_read_mtok"),
    cacheWriteMtok: doublePrecision("cache_write_mtok"),
    outputMtok: doublePrecision("output_mtok").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("ai_model_price_overrides_model_unique").on(table.organizationId, table.provider, table.model),
  ],
);

// A threshold rule on the workspace's telemetry.
export type LogWatchFilters = {
  attributes?: { key: string; value: string }[];
  resourceAttributes?: { key: string; op?: "eq" | "neq" | "not_contains"; value: string }[];
  search?: string;
  service?: string;
  severity?: string;
};

export const telemetryAlerts = pgTable(
  "telemetry_alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Posted with the firing message, such as what to check or a runbook link.
    description: text("description"),
    enabled: boolean("enabled").notNull().default(true),
    source: text("source").$type<AlertSource>().notNull(),
    metricName: text("metric_name"),
    // The log or span field an aggregation other than a count reads.
    field: text("field"),
    filter: jsonb("filter").$type<AlertFilter>().notNull().default({}),
    groupBy: text("group_by"),
    groupMode: text("group_mode").$type<AlertGroupMode>().notNull().default("single"),
    aggregation: text("aggregation").$type<AlertAggregation>().notNull(),
    comparator: text("comparator").$type<AlertComparator>().notNull(),
    threshold: doublePrecision("threshold").notNull(),
    windowMinutes: integer("window_minutes").notNull().default(5),
    evaluationIntervalSeconds: integer("evaluation_interval_seconds").notNull().default(60),
    // Where firing and recovery are posted. Null posts nowhere.
    slackIntegrationAccountId: uuid("slack_integration_account_id").references(() => integrationAccounts.id, {
      onDelete: "set null",
    }),
    slackChannelId: text("slack_channel_id"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    lastEvaluatedAt: timestamp("last_evaluated_at", { withTimezone: true }),
    // Why the last check failed, cleared by the next one that succeeds.
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("telemetry_alerts_organization_idx").on(table.organizationId),
    index("telemetry_alerts_due_idx").on(table.lastEvaluatedAt).where(sql`${table.enabled}`),
  ],
);

// A live tail an agent started over MCP: the worker reads the workspace's new
// logs that match the filters and wakes the agent's conversation through
// Wakeshift. Logs up to checkedThrough have been read. A worker claims a due
// watch by moving nextCheckAt past the length of a check.
export const logWatches = pgTable(
  "log_watches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    filters: jsonb("filters").$type<LogWatchFilters>().notNull(),
    checkedThrough: timestamp("checked_through", { withTimezone: true }).notNull(),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull(),
    // When the worker last asked Wakeshift whether a conversation still
    // listens.
    subscribersCheckedAt: timestamp("subscribers_checked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason").$type<"expired" | "unsubscribed">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("log_watches_due_idx").on(table.nextCheckAt).where(sql`${table.endedAt} is null`),
    index("log_watches_organization_idx").on(table.organizationId).where(sql`${table.endedAt} is null`),
    index("log_watches_expiry_idx").on(table.expiresAt).where(sql`${table.endedAt} is null`),
    index("log_watches_ended_idx").on(table.endedAt).where(sql`${table.endedAt} is not null`),
  ],
);

// One continuous breach of an alert, per group.
export const telemetryAlertEpisodes = pgTable(
  "telemetry_alert_episodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => telemetryAlerts.id, { onDelete: "cascade" }),
    groupKey: text("group_key").notNull().default(""),
    state: text("state").$type<"firing" | "resolved">().notNull().default("firing"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    openValue: doublePrecision("open_value").notNull(),
    // Furthest past the threshold while firing.
    peakValue: doublePrecision("peak_value").notNull(),
    lastValue: doublePrecision("last_value").notNull(),
    // New activations retain their original configuration; older ones remain unknown.
    ruleSnapshot: jsonb("rule_snapshot").$type<AlertUpdate>(),
    endReason: text("end_reason").$type<"recovered" | "configuration_changed">(),
    // The channel and message that announced the episode; recovery replies
    // in its thread.
    slackIntegrationAccountId: uuid("slack_integration_account_id").references(() => integrationAccounts.id, {
      onDelete: "set null",
    }),
    slackChannelId: text("slack_channel_id"),
    slackMessageTs: text("slack_message_ts"),
    // Set once the recovery is posted, or when there is nothing to post.
    recoveryNotifiedAt: timestamp("recovery_notified_at", { withTimezone: true }),
    // Opened while the workspace's notifications were paused, so it is never
    // announced.
    notificationsPaused: boolean("notifications_paused").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("telemetry_alert_episodes_alert_idx").on(table.alertId, table.startedAt),
    uniqueIndex("telemetry_alert_episodes_open_idx")
      .on(table.alertId, table.groupKey)
      .where(sql`${table.state} = 'firing'`),
  ],
);

// Exceptions from the workspace's telemetry, grouped by fingerprint.
export const errorIssues = pgTable(
  "error_issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    fingerprint: text("fingerprint").notNull(),
    // Whether the first occurrence was a span event or a log.
    kind: text("kind").$type<ErrorIssueKind>().notNull(),
    service: text("service"),
    exceptionType: text("exception_type").notNull(),
    title: text("title").notNull(),
    message: text("message"),
    topFrame: text("top_frame"),
    frames: jsonb("frames").$type<string[]>().notNull().default([]),
    lastSample: jsonb("last_sample").$type<ErrorIssueSample>().notNull(),
    status: text("status").$type<ErrorIssueStatus>().notNull().default("open"),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    // When a resolved issue last occurred again.
    regressedAt: timestamp("regressed_at", { withTimezone: true }),
    // Who is working on the issue. Resolving or silencing it ends the claim.
    claim: jsonb("claim").$type<ErrorIssueClaim>(),
    eventCount: bigint("event_count", { mode: "number" }).notNull().default(0),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("error_issues_fingerprint_idx").on(table.organizationId, table.fingerprint),
    index("error_issues_status_idx").on(table.organizationId, table.status, table.lastSeenAt),
  ],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

// Source maps for a workspace's built JavaScript. @superlog/sourcemaps writes
// one debug ID into each built file and its map, and the browser SDK sends
// the IDs of the files in an error's stack, so each frame finds the map of
// the exact file it ran. The map is stored gzipped.
export const sourceMaps = pgTable(
  "source_maps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    debugId: uuid("debug_id").notNull(),
    // The built file's path in the build output, as uploaded.
    file: text("file").notNull(),
    release: text("release"),
    content: bytea("content").notNull(),
    // The map's size before compression.
    size: integer("size").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("source_maps_debug_id_idx").on(table.organizationId, table.debugId),
    index("source_maps_created_at_idx").on(table.createdAt),
  ],
);

// Claims, progress updates, linked pull requests, and status changes on an
// error issue, oldest first.
export const errorIssueActivities = pgTable(
  "error_issue_activities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => errorIssues.id, { onDelete: "cascade" }),
    type: text("type").$type<ErrorIssueActivityType>().notNull(),
    actor: jsonb("actor").$type<ErrorIssueActor>().notNull(),
    message: text("message"),
    pullRequestUrl: text("pull_request_url"),
    status: text("status").$type<ErrorIssueStatus>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("error_issue_activities_issue_idx").on(table.issueId, table.createdAt)],
);

// Occurrences of an error issue per UTC day.
export const errorIssueDailyCounts = pgTable(
  "error_issue_daily_counts",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => errorIssues.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    eventCount: bigint("event_count", { mode: "number" }).notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.issueId, table.day] })],
);

// Occurrences of an error issue per UTC hour, for the last day's trend. The
// worker deletes an issue's hours once they are older than two days.
export const errorIssueHourlyCounts = pgTable(
  "error_issue_hourly_counts",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => errorIssues.id, { onDelete: "cascade" }),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    eventCount: bigint("event_count", { mode: "number" }).notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.issueId, table.hour] })],
);

// How far the worker has read the cell's exception projection, per kind.
export const errorIssueCursors = pgTable("error_issue_cursors", {
  kind: text("kind").$type<ErrorIssueKind>().primaryKey(),
  discoveredAt: timestamp("discovered_at", { precision: 3, withTimezone: true }).notNull(),
  candidateId: uuid("candidate_id").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// An HTTP request the worker makes on a schedule, with assertions on the
// response.
export const syntheticChecks = pgTable(
  "synthetic_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    method: text("method").$type<SyntheticMethod>().notNull().default("GET"),
    url: text("url").notNull(),
    // Secret header values are blank here and kept in encrypted_secrets.
    headers: jsonb("headers").$type<SyntheticHeader[]>().notNull().default([]),
    // The secret header values, by lowercased name, encrypted.
    encryptedSecrets: text("encrypted_secrets"),
    body: text("body"),
    timeoutMs: integer("timeout_ms").notNull().default(10_000),
    followRedirects: boolean("follow_redirects").notNull().default(true),
    assertions: jsonb("assertions").$type<SyntheticAssertion[]>().notNull().default([]),
    intervalSeconds: integer("interval_seconds").notNull().default(300),
    retries: integer("retries").notNull().default(1),
    // Consecutive failed runs before the check alerts.
    failuresToAlert: integer("failures_to_alert").notNull().default(1),
    slackIntegrationAccountId: uuid("slack_integration_account_id").references(() => integrationAccounts.id, {
      onDelete: "set null",
    }),
    slackChannelId: text("slack_channel_id"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    // When the check was last claimed to run.
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastStatus: text("last_status").$type<SyntheticRunStatus>(),
    // When the check last started or stopped failing.
    statusSince: timestamp("status_since", { withTimezone: true }),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("synthetic_checks_organization_idx").on(table.organizationId),
    index("synthetic_checks_due_idx").on(table.lastRunAt).where(sql`${table.enabled}`),
  ],
);

// One run of a check, kept for 30 days.
export const syntheticCheckRuns = pgTable(
  "synthetic_check_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    checkId: uuid("check_id")
      .notNull()
      .references(() => syntheticChecks.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    status: text("status").$type<SyntheticRunStatus>().notNull(),
    // Where the run was made from, such as the cell's region.
    location: text("location").notNull(),
    attempts: integer("attempts").notNull().default(1),
    durationMs: doublePrecision("duration_ms").notNull(),
    timings: jsonb("timings").$type<SyntheticTimings>().notNull(),
    statusCode: integer("status_code"),
    error: text("error"),
    assertions: jsonb("assertions").$type<SyntheticAssertionResult[]>().notNull().default([]),
    // The response's headers and the start of its body, kept for runs that
    // did not pass.
    response: jsonb("response").$type<SyntheticResponse>(),
  },
  (table) => [
    index("synthetic_check_runs_check_idx").on(table.checkId, table.startedAt),
    index("synthetic_check_runs_started_idx").on(table.startedAt),
  ],
);

// One stretch of failing runs of a check.
export const syntheticCheckEpisodes = pgTable(
  "synthetic_check_episodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    checkId: uuid("check_id")
      .notNull()
      .references(() => syntheticChecks.id, { onDelete: "cascade" }),
    state: text("state").$type<"failing" | "resolved">().notNull().default("failing"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // Why the run that opened the episode failed.
    reason: text("reason").notNull(),
    failedRuns: integer("failed_runs").notNull().default(1),
    // The channel and message that announced the episode; recovery replies
    // in its thread.
    slackIntegrationAccountId: uuid("slack_integration_account_id").references(() => integrationAccounts.id, {
      onDelete: "set null",
    }),
    slackChannelId: text("slack_channel_id"),
    slackMessageTs: text("slack_message_ts"),
    // Set once the recovery is posted, or when there is nothing to post.
    recoveryNotifiedAt: timestamp("recovery_notified_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("synthetic_check_episodes_check_idx").on(table.checkId, table.startedAt),
    uniqueIndex("synthetic_check_episodes_open_idx")
      .on(table.checkId)
      .where(sql`${table.state} = 'failing'`),
  ],
);

export const modelSubscriptionConnections = pgTable("model_subscription_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  encryptedState: text("encrypted_state").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  nextPollAt: timestamp("next_poll_at", { withTimezone: true }).notNull(),
  credentialId: uuid("credential_id").references(() => organizationModelCredentials.id, { onDelete: "cascade" }),
}, (table) => [uniqueIndex("model_subscription_connections_owner_idx").on(table.organizationId, table.userId)]);

export const organizationModelCredentials = pgTable(
  "organization_model_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").$type<AutomationModelProvider>().notNull(),
    subscriptionLeaseId: uuid("subscription_lease_id"),
    subscriptionLeaseExpiresAt: timestamp("subscription_lease_expires_at", { withTimezone: true }),
    authType: text("auth_type").$type<"api_key" | "chatgpt_subscription">().notNull().default("api_key"),
    label: text("label").notNull(),
    encryptedCredentials: text("encrypted_credentials").notNull(),
    credentialKeyVersion: integer("credential_key_version").notNull().default(1),
    status: text("status")
      .$type<"active" | "invalid">()
      .notNull()
      .default("active"),
    lastValidatedAt: timestamp("last_validated_at", { withTimezone: true }),
    lastFour: text("last_four").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("organization_model_credentials_organization_idx").on(
      table.organizationId,
    ),
    uniqueIndex("organization_model_credentials_label_idx").on(
      table.organizationId,
      table.label,
    ),
  ],
);

export const automations = pgTable(
  "automations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    enabled: boolean("enabled").notNull().default(true),
    activeVersionId: uuid("active_version_id"),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("automations_organization_updated_idx").on(
      table.organizationId,
      table.updatedAt,
    ),
    uniqueIndex("automations_organization_name_idx").on(
      table.organizationId,
      table.name,
    ),
  ],
);

export const automationVersions = pgTable(
  "automation_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    prompt: text("prompt").notNull(),
    harness: text("harness").$type<AutomationConfigurationHarness>().notNull(),
    modelProvider: text("model_provider")
      .$type<AutomationConfigurationModelProvider>()
      .notNull(),
    model: text("model").notNull(),
    // No longer read or written: each run picks its model access from the
    // organization's settings. Kept for services still writing them during a
    // rolling deploy; drop in a later release.
    inferenceSource: text("inference_source")
      .$type<AutomationInferenceSource>()
      .notNull()
      .default("responder"),
    modelCredentialId: uuid("model_credential_id").references(
      () => organizationModelCredentials.id,
      { onDelete: "restrict" },
    ),
    // Holds the first trigger for services still reading it during a rolling
    // deploy. Read `triggers`.
    trigger: jsonb("trigger").$type<AutomationTrigger>(),
    triggers: jsonb("triggers").$type<AutomationTrigger[]>().notNull(),
    notifications: jsonb("notifications")
      .$type<AutomationNotification[]>()
      .notNull()
      .default([]),
    connectionMode: text("connection_mode")
      .$type<"all_selected">()
      .notNull()
      .default("all_selected"),
    toolPolicy: text("tool_policy")
      .$type<"full">()
      .notNull()
      .default("full"),
    // Whether the agent may change dependency manifests and lockfiles in the
    // pull requests it publishes. CI configuration and agent instructions
    // are never published.
    allowDependencyChanges: boolean("allow_dependency_changes")
      .notNull()
      .default(false),
    maxRuntimeSeconds: integer("max_runtime_seconds").notNull(),
    maxModelRequests: integer("max_model_requests").notNull(),
    maxOutputTokensPerRequest: integer("max_output_tokens_per_request")
      .notNull(),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("automation_versions_automation_version_idx").on(
      table.automationId,
      table.version,
    ),
    index("automation_versions_automation_idx").on(table.automationId),
    check(
      "automation_versions_runtime_check",
      sql`${table.maxRuntimeSeconds} between 60 and 3600`,
    ),
    check(
      "automation_versions_model_request_check",
      sql`${table.maxModelRequests} between 1 and 1000`,
    ),
    check(
      "automation_versions_output_tokens_check",
      sql`${table.maxOutputTokensPerRequest} between 256 and 100000`,
    ),
    check(
      "automation_versions_inference_source_check",
      sql`(${table.inferenceSource} = 'responder' and ${table.modelCredentialId} is null)
        or (${table.inferenceSource} in ('byok', 'byos') and ${table.modelCredentialId} is not null)`,
    ),
  ],
);

export const automationVersionIntegrationAccounts = pgTable(
  "automation_version_integration_accounts",
  {
    automationVersionId: uuid("automation_version_id")
      .notNull()
      .references(() => automationVersions.id, { onDelete: "cascade" }),
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "restrict" }),
    role: text("role").$type<"context" | "trigger">().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.automationVersionId,
        table.integrationAccountId,
        table.role,
      ],
    }),
  ],
);

// Migration 0048 installs organization-scope triggers on every version link,
// on version credentials, on active versions, and on run references. These
// cross-table invariants cannot be expressed by the single-column Drizzle
// foreign keys below without duplicating organization IDs in every join row.

export const automationVersionRepositories = pgTable(
  "automation_version_repositories",
  {
    automationVersionId: uuid("automation_version_id")
      .notNull()
      .references(() => automationVersions.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "restrict" }),
    // The first repository is the agent's working directory.
    position: integer("position").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.automationVersionId, table.repositoryId] }),
  ],
);

export const automationVersionSecrets = pgTable(
  "automation_version_secrets",
  {
    automationVersionId: uuid("automation_version_id")
      .notNull()
      .references(() => automationVersions.id, { onDelete: "cascade" }),
    workspaceSecretId: uuid("workspace_secret_id")
      .notNull()
      .references(() => workspaceSecrets.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({
      columns: [table.automationVersionId, table.workspaceSecretId],
    }),
  ],
);

// Deleting a skill removes it from past versions. The skills API refuses to
// delete a skill that an automation's active version still uses.
export const automationVersionSkills = pgTable(
  "automation_version_skills",
  {
    automationVersionId: uuid("automation_version_id")
      .notNull()
      .references(() => automationVersions.id, { onDelete: "cascade" }),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => workspaceSkills.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.automationVersionId, table.skillId] }),
    index("automation_version_skills_skill_idx").on(table.skillId),
  ],
);

// A public snapshot of an automation that anyone with the slug can preview and
// copy into their own workspace. It holds only what the owner chose to share:
// triggers carry no connection, channel, or project, and connectors are
// provider names. Editing the automation does not change the snapshot.
export const sharedAutomationTemplates = pgTable(
  "shared_automation_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    prompt: text("prompt").notNull(),
    triggers: jsonb("triggers").$type<AutomationTrigger[]>().notNull(),
    connectors: jsonb("connectors").$type<string[]>().notNull(),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("shared_automation_templates_slug_idx").on(table.slug),
    uniqueIndex("shared_automation_templates_automation_idx").on(
      table.automationId,
    ),
  ],
);

// Automation templates written by a model for one organization each morning.
// One row per organization and UTC day. The worker claims the day by
// inserting the row as `generating`, then stores the templates as `ready`.
// Templates a member used or dismissed stay in `templates`, so the model does
// not suggest them again, and are listed in `removedTemplateIds`. Removing one
// sets `refillRequestedAt` until the worker writes a replacement.
export const automationTemplateSuggestions = pgTable(
  "automation_template_suggestions",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    generatedOn: text("generated_on").notNull(),
    status: text("status")
      .$type<"generating" | "ready" | "failed">()
      .notNull()
      .default("generating"),
    attempts: integer("attempts").notNull().default(1),
    templates: jsonb("templates")
      .$type<SuggestedAutomationTemplate[]>()
      .notNull()
      .default([]),
    removedTemplateIds: jsonb("removed_template_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    refillRequestedAt: timestamp("refill_requested_at", { withTimezone: true }),
    refills: integer("refills").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.generatedOn] }),
  ],
);

export type AutomationRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    automationVersionId: uuid("automation_version_id")
      .notNull()
      .references(() => automationVersions.id, { onDelete: "restrict" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    status: text("status")
      .$type<AutomationRunStatus>()
      .notNull()
      .default("pending"),
    triggerInput: jsonb("trigger_input")
      .$type<Record<string, unknown>>()
      .notNull(),
    redactedTrigger: jsonb("redacted_trigger")
      .$type<Record<string, unknown>>()
      .notNull(),
    sandboxId: text("sandbox_id"),
    // The paused sandbox a follow-up turn resumes, without the API key.
    sandboxSessionState: jsonb("sandbox_session_state").$type<
      Record<string, unknown>
    >(),
    harnessSessionId: text("harness_session_id"),
    resultSummary: text("result_summary"),
    usage: jsonb("usage").$type<Record<string, unknown>>(),
    failureCategory: text("failure_category"),
    failureMessage: text("failure_message"),
    leaseId: uuid("lease_id"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("automation_runs_organization_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("automation_runs_automation_created_idx").on(
      table.automationId,
      table.createdAt,
    ),
    index("automation_runs_status_lease_idx").on(
      table.status,
      table.leaseExpiresAt,
    ),
    uniqueIndex("automation_runs_id_organization_lease_idx").on(
      table.id,
      table.organizationId,
      table.leaseId,
    ),
  ],
);

export const automationTriggerReceipts = pgTable(
  "automation_trigger_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalEventId: text("external_event_id").notNull(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("automation_trigger_receipts_event_idx").on(
      table.automationId,
      table.provider,
      table.externalEventId,
    ),
  ],
);

export interface AutomationIssueLink {
  label?: string;
  url: string;
}

export interface AutomationIssueSlackMessage {
  channelId: string;
  timestamp: string;
}

// The issues an automation has reported, so its later runs can tell a repeat
// from a new problem. Each run files or attaches to at most one issue.
export const automationIssues = pgTable(
  "automation_issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    // The severity the agent gave the issue when it filed it. Issues filed
    // before agents chose one have none.
    severity: severity("severity"),
    occurrences: integer("occurrences").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    links: jsonb("links").$type<AutomationIssueLink[]>().notNull().default([]),
    slackMessages: jsonb("slack_messages")
      .$type<AutomationIssueSlackMessage[]>()
      .notNull()
      .default([]),
    embedding: jsonb("embedding").$type<number[]>(),
    embeddingModel: text("embedding_model"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("automation_issues_automation_seen_idx").on(
      table.automationId,
      table.lastSeenAt,
    ),
    check("automation_issues_occurrences_check", sql`${table.occurrences} >= 1`),
  ],
);

export const automationIssueRuns = pgTable(
  "automation_issue_runs",
  {
    runId: uuid("run_id")
      .primaryKey()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => automationIssues.id, { onDelete: "cascade" }),
    relationship: text("relationship").$type<"attached" | "filed">().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("automation_issue_runs_issue_idx").on(table.issueId)],
);

export const automationRunEvents = pgTable(
  "automation_run_events",
  {
    id: serial("id").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("automation_run_events_run_idx").on(table.runId, table.id)],
);

// One row per brokered model request. Rows outlive their run so that
// Responder-funded usage is still reported to billing after a run is deleted.
// A Responder-funded request first holds a pending row with its estimated
// maximum cost (`completed_at` is null); the actual cost replaces it at the end.
export const automationModelUsage = pgTable(
  "automation_model_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    inferenceSource: text("inference_source")
      .$type<AutomationInferenceSource>()
      .notNull(),
    provider: text("provider").$type<AutomationModelProvider>().notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costMicros: bigint("cost_micros", { mode: "number" }),
    billedAt: timestamp("billed_at", { withTimezone: true }),
    billingAttemptedAt: timestamp("billing_attempted_at", { withTimezone: true }),
    // Set when the run turn that used it failed through Responder's fault.
    // Waived usage is still settled as usual, and the credit pass then
    // returns the charge and sets `creditedAt`.
    waivedAt: timestamp("waived_at", { withTimezone: true }),
    creditedAt: timestamp("credited_at", { withTimezone: true }),
    creditAttemptedAt: timestamp("credit_attempted_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("automation_model_usage_run_idx").on(table.runId),
    index("automation_model_usage_organization_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("automation_model_usage_billed_idx").on(table.billedAt),
    index("automation_model_usage_unbilled_idx")
      .on(table.organizationId, table.createdAt)
      .where(sql`${table.billedAt} is null`),
    index("automation_model_usage_uncredited_idx")
      .on(table.waivedAt)
      .where(sql`${table.waivedAt} is not null and ${table.creditedAt} is null`),
    check(
      "automation_model_usage_source_check",
      sql`${table.inferenceSource} in ('responder', 'byok', 'byos')`,
    ),
    check(
      "automation_model_usage_tokens_check",
      sql`${table.inputTokens} >= 0 and ${table.cachedInputTokens} >= 0 and ${table.cacheWriteTokens} >= 0 and ${table.outputTokens} >= 0`,
    ),
    check(
      "automation_model_usage_cost_check",
      sql`${table.costMicros} is null or ${table.costMicros} >= 0`,
    ),
  ],
);

export const sandboxUsageWorkloadValues = [
  "automation",
  "investigation",
  "pull_request_review",
  "remediation",
  // A build of the workspace's sandbox image, which runs its setup script.
  "sandbox_image",
] as const;

export type SandboxUsageWorkload = (typeof sandboxUsageWorkloadValues)[number];

export type SandboxUsageBalance = "machine_hours" | "usage_credit";

// One row per period a sandbox runs, from start or resume until it is paused
// or deleted. The worker renews `heartbeat_at` while the sandbox runs, so a
// period left open by a worker exit is closed at its last heartbeat. Rows
// that are not `billable` are recorded for cost visibility only.
export const sandboxUsage = pgTable(
  "sandbox_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workload: text("workload").$type<SandboxUsageWorkload>().notNull(),
    workloadId: uuid("workload_id").notNull(),
    billable: boolean("billable").notNull(),
    cpu: integer("cpu").notNull(),
    memoryGiB: integer("memory_gib").notNull(),
    diskGiB: integer("disk_gib").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    chargeMicros: bigint("charge_micros", { mode: "number" }),
    billedAt: timestamp("billed_at", { withTimezone: true }),
    billingAttemptedAt: timestamp("billing_attempted_at", { withTimezone: true }),
    // The balance the period was reported to, so a credit returns it there.
    billedBalance: text("billed_balance").$type<SandboxUsageBalance>(),
    // Waived and credited as for automation model usage.
    waivedAt: timestamp("waived_at", { withTimezone: true }),
    creditedAt: timestamp("credited_at", { withTimezone: true }),
    creditAttemptedAt: timestamp("credit_attempted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("sandbox_usage_workload_idx").on(table.workload, table.workloadId),
    index("sandbox_usage_organization_started_idx").on(
      table.organizationId,
      table.startedAt,
    ),
    index("sandbox_usage_open_idx")
      .on(table.heartbeatAt)
      .where(sql`${table.stoppedAt} is null`),
    index("sandbox_usage_billed_idx").on(table.billedAt),
    index("sandbox_usage_unbilled_idx")
      .on(table.stoppedAt)
      .where(sql`${table.billedAt} is null`),
    index("sandbox_usage_uncredited_idx")
      .on(table.waivedAt)
      .where(sql`${table.waivedAt} is not null and ${table.creditedAt} is null`),
    check(
      "sandbox_usage_workload_check",
      sql`${table.workload} in ('automation', 'investigation', 'pull_request_review', 'remediation', 'sandbox_image')`,
    ),
    check(
      "sandbox_usage_billed_balance_check",
      sql`${table.billedBalance} is null or ${table.billedBalance} in ('machine_hours', 'usage_credit')`,
    ),
    check(
      "sandbox_usage_resources_check",
      sql`${table.cpu} > 0 and ${table.memoryGiB} > 0 and ${table.diskGiB} > 0`,
    ),
    check(
      "sandbox_usage_charge_check",
      sql`${table.chargeMicros} is null or ${table.chargeMicros} >= 0`,
    ),
  ],
);

export const agentModelUsageWorkloadValues = [
  "investigation",
  "pull_request_review",
] as const;

export type AgentModelUsageWorkload = (typeof agentModelUsageWorkloadValues)[number];

// Token counts of one model request. `inputTokens` excludes cached reads.
export interface AgentRequestUsage {
  cachedInputTokens: number;
  inputTokens: number;
  outputTokens: number;
}

// Model usage of one investigation or pull request review run, which always
// uses Responder's model key. Rows that are not `billable` are recorded for
// cost visibility only.
export const agentModelUsage = pgTable(
  "agent_model_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workload: text("workload").$type<AgentModelUsageWorkload>().notNull(),
    workloadId: uuid("workload_id").notNull(),
    billable: boolean("billable").notNull(),
    model: text("model").notNull(),
    requests: integer("requests").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    // Each request's tokens, so a retried price matches the first attempt.
    requestUsage: jsonb("request_usage").$type<AgentRequestUsage[]>(),
    chargeMicros: bigint("charge_micros", { mode: "number" }),
    billedAt: timestamp("billed_at", { withTimezone: true }),
    billingAttemptedAt: timestamp("billing_attempted_at", { withTimezone: true }),
    // Waived and credited as for automation model usage.
    waivedAt: timestamp("waived_at", { withTimezone: true }),
    creditedAt: timestamp("credited_at", { withTimezone: true }),
    creditAttemptedAt: timestamp("credit_attempted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("agent_model_usage_workload_idx").on(table.workload, table.workloadId),
    index("agent_model_usage_organization_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("agent_model_usage_billed_idx").on(table.billedAt),
    index("agent_model_usage_unbilled_idx")
      .on(table.createdAt)
      .where(sql`${table.billedAt} is null`),
    index("agent_model_usage_uncredited_idx")
      .on(table.waivedAt)
      .where(sql`${table.waivedAt} is not null and ${table.creditedAt} is null`),
    check(
      "agent_model_usage_workload_check",
      sql`${table.workload} in ('investigation', 'pull_request_review')`,
    ),
    check(
      "agent_model_usage_tokens_check",
      sql`${table.requests} >= 0 and ${table.inputTokens} >= 0 and ${table.cachedInputTokens} >= 0 and ${table.outputTokens} >= 0`,
    ),
    check(
      "agent_model_usage_charge_check",
      sql`${table.chargeMicros} is null or ${table.chargeMicros} >= 0`,
    ),
  ],
);

export type AutomationActionKind =
  | "add_slack_reaction"
  | "create_linear_issue"
  | "open_github_pull_request"
  | "remove_slack_reaction"
  | "reply_github_pull_request_comment"
  | "review_github_pull_request"
  | "send_slack_message"
  | "update_github_pull_request";

export const automationActionAttempts = pgTable(
  "automation_action_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    toolCallId: text("tool_call_id").notNull(),
    kind: text("kind").$type<AutomationActionKind>().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    redactedInput: jsonb("redacted_input")
      .$type<Record<string, unknown>>()
      .notNull(),
    status: text("status")
      .$type<"pending" | "running" | "succeeded" | "failed">()
      .notNull()
      .default("pending"),
    externalReference: text("external_reference"),
    failureMessage: text("failure_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("automation_action_attempts_idempotency_idx").on(
      table.idempotencyKey,
    ),
    index("automation_action_attempts_run_idx").on(table.runId),
  ],
);

export interface InvestigationInput {
  provider: "sentry" | "datadog" | "dash0" | "slack" | "linear" | "scan";
  externalEventId: string;
  title: string;
  body: string;
  sourceUrl?: string;
  attributes?: Record<string, string | number | boolean | null>;
}

export interface InvestigationFinding {
  summary: string;
  impact: string;
  remediation: string;
  evidence: string[];
  pullRequestUrl?: string;
}

export interface InvestigationTraceEvent {
  type: string;
  data?: unknown;
  meta?: {
    at?: string;
  };
}

export interface IssuePullRequestActivityEvent {
  type:
    | "review.comment.received"
    | "review.job.queued"
    | "review.session.started"
    | "review.trace"
    | "review.commit.pushed"
    | "review.threads.addressed"
    | "review.session.completed"
    | "review.session.failed";
  data?: Record<string, unknown>;
  meta: {
    at: string;
  };
}

export interface InvestigationSlackTraceItem {
  detail?: string;
  id: string;
  output?: string;
  status: "pending" | "in_progress" | "complete" | "error";
  title: string;
}

export interface InvestigationSlackMessageSnapshot {
  attachments: unknown[];
  authorName: string;
  blocks: unknown[];
  slackTimestamp: string;
  text: string;
}

export interface InvestigationSlackReplySnapshot
  extends InvestigationSlackMessageSnapshot {
  key: string;
}

export interface InvestigationSlackThreadSnapshot {
  reactions: string[];
  replies: InvestigationSlackReplySnapshot[];
  source: InvestigationSlackMessageSnapshot | null;
  version: 1;
}

export const slackInvestigationSessions = pgTable(
  "slack_investigation_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "restrict" }),
    runtimeProfileId: uuid("runtime_profile_id")
      .notNull()
      .references(() => runtimeProfiles.id, { onDelete: "restrict" }),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTimestamp: text("thread_timestamp").notNull(),
    sandboxSessionState: jsonb("sandbox_session_state").$type<
      Record<string, unknown>
    >(),
    previousResponseId: text("previous_response_id"),
    // The newest thread message a finished turn read; later turns read the
    // thread from here.
    threadContextTimestamp: text("thread_context_timestamp"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("slack_investigation_sessions_thread_idx").on(
      table.organizationId,
      table.agentId,
      table.teamId,
      table.channelId,
      table.threadTimestamp,
    ),
  ],
);

// A pull request that a tag mode thread or an automation run opened. A review
// on it continues that thread or run.
export const pullRequestOrigins = pgTable(
  "pull_request_origins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    repositoryFullName: text("repository_full_name").notNull(),
    pullRequestNumber: integer("pull_request_number").notNull(),
    slackInvestigationSessionId: uuid("slack_investigation_session_id")
      .references(() => slackInvestigationSessions.id, { onDelete: "cascade" }),
    automationRunId: uuid("automation_run_id")
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    // Turns started by reviews from bots, which stop at a limit so two
    // agents cannot review each other's commits forever.
    botReviewTurns: integer("bot_review_turns").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // Set when GitHub reports the pull request merged.
    mergedAt: timestamp("merged_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("pull_request_origins_pull_request_idx").on(
      table.repositoryFullName,
      table.pullRequestNumber,
    ),
    index("pull_request_origins_session_idx").on(table.slackInvestigationSessionId),
    index("pull_request_origins_run_idx").on(table.automationRunId),
    check(
      "pull_request_origins_single_origin_check",
      sql`num_nonnulls(${table.slackInvestigationSessionId}, ${table.automationRunId}) = 1`,
    ),
  ],
);

// The member whose GitHub account opens the workspace's pull requests, so a
// review bot that bills per pull request author counts a seat the workspace
// already pays for. Without a row, or when the member's token cannot push to
// the repository, the GitHub App opens them. The row stops applying when the
// member leaves the workspace.
export const githubPullRequestAuthors = pgTable("github_pull_request_authors", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  githubUserId: bigint("github_user_id", { mode: "number" }).notNull(),
  githubLogin: text("github_login").notNull(),
  // The GitHub App user access token and, when tokens expire, its refresh
  // token and both expiry times.
  encryptedCredentials: text("encrypted_credentials").notNull(),
  // "connected", or "error" once GitHub rejected the token. A member
  // connects again to fix it.
  status: text("status").notNull().default("connected"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Branches Responder created for pull requests a member's account opens.
// GitHub reports those pull requests as the member's, so the branch is how
// the pull_request webhook tells them apart from the member's own.
export const githubMemberPullRequestBranches = pgTable(
  "github_member_pull_request_branches",
  {
    // Lowercase owner/name.
    repositoryFullName: text("repository_full_name").notNull(),
    branch: text("branch").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.repositoryFullName, table.branch] }),
    index("github_member_pull_request_branches_organization_idx").on(table.organizationId),
  ],
);

/**
 * Durable bindings between Slack issue cards and their originating
 * investigation. These cover both Slack-sourced alert threads and issue
 * cards posted directly to an output channel.
 */
export const slackInvestigationThreadLinks = pgTable(
  "slack_investigation_thread_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .references(() => issues.id, { onDelete: "cascade" }),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    threadTimestamp: text("thread_timestamp").notNull(),
    messageTimestamp: text("message_timestamp").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("slack_investigation_thread_links_message_idx").on(
      table.integrationAccountId,
      table.channelId,
      table.messageTimestamp,
    ),
    index("slack_investigation_thread_links_thread_idx").on(
      table.integrationAccountId,
      table.channelId,
      table.threadTimestamp,
    ),
    index("slack_investigation_thread_links_investigation_idx").on(
      table.investigationId,
    ),
  ],
);

export const investigations = pgTable(
  "investigations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "restrict" }),
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "restrict" }),
    runtimeProfileId: uuid("runtime_profile_id").references(
      () => runtimeProfiles.id,
      { onDelete: "restrict" },
    ),
    executionMode: text("execution_mode")
      .$type<InvestigationExecutionMode>()
      .notNull()
      .default("standard"),
    slackInvestigationSessionId: uuid("slack_investigation_session_id")
      .references(() => slackInvestigationSessions.id, { onDelete: "set null" }),
    status: investigationStatus("status").notNull().default("pending"),
    title: text("title").notNull(),
    input: jsonb("input").$type<InvestigationInput>().notNull(),
    finding: jsonb("finding").$type<InvestigationFinding>(),
    structuredReport: jsonb("structured_report").$type<StructuredInvestigationReport>(),
    replayReport: jsonb("replay_report").$type<InvestigationReportSubmission>(),
    reportMarkdown: text("report_markdown"),
    isReplay: boolean("is_replay").notNull().default(false),
    replayOfInvestigationId: uuid("replay_of_investigation_id"),
    eveSessionId: text("eve_session_id"),
    slackMessageTimestamp: text("slack_message_timestamp"),
    slackTraceItems: jsonb("slack_trace_items")
      .$type<InvestigationSlackTraceItem[]>()
      .notNull()
      .default([]),
    slackThreadSnapshot: jsonb("slack_thread_snapshot")
      .$type<InvestigationSlackThreadSnapshot>(),
    failureReason: text("failure_reason"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("investigations_organization_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("investigations_agent_created_idx").on(table.agentId, table.createdAt),
    index("investigations_replay_source_idx").on(table.replayOfInvestigationId),
    foreignKey({
      columns: [table.replayOfInvestigationId],
      foreignColumns: [table.id],
      name: "investigations_replay_source_fk",
    }).onDelete("set null"),
  ],
);

export const investigationReplayRequests = pgTable(
  "investigation_replay_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceInvestigationId: uuid("source_investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    replayInvestigationId: uuid("replay_investigation_id").notNull(),
    requestedBy: text("requested_by").notNull(),
    status: investigationReplayRequestStatus("status")
      .notNull()
      .default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    processingStartedAt: timestamp("processing_started_at", {
      withTimezone: true,
    }),
    queuedAt: timestamp("queued_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("investigation_replay_requests_replay_idx").on(
      table.replayInvestigationId,
    ),
    index("investigation_replay_requests_claim_idx").on(
      table.status,
      table.createdAt,
    ),
    index("investigation_replay_requests_source_idx").on(
      table.sourceInvestigationId,
      table.createdAt,
    ),
  ],
);

export const investigationTraceEvents = pgTable(
  "investigation_trace_events",
  {
    id: serial("id").primaryKey(),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    event: jsonb("event").$type<InvestigationTraceEvent>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("investigation_trace_events_investigation_id_idx").on(
      table.investigationId,
      table.id,
    ),
  ],
);

export const issues = pgTable(
  "issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull(),
    rootCause: text("root_cause").notNull().default(""),
    timeline: jsonb("timeline").$type<IssueTimelineEntry[]>().notNull().default([]),
    severity: severity("severity").notNull(),
    remediation: text("remediation").notNull(),
    remediations: jsonb("remediations")
      .$type<IssueRemediation[]>()
      .notNull()
      .default([]),
    evidence: jsonb("evidence").$type<IssueEvidence[]>().notNull().default([]),
    embedding: jsonb("embedding").$type<number[]>(),
    embeddingModel: text("embedding_model"),
    sourceInvestigationId: uuid("source_investigation_id").references(
      () => investigations.id,
      { onDelete: "set null" },
    ),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("issues_organization_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("issues_source_investigation_idx").on(table.sourceInvestigationId),
  ],
);

export const suggestions = pgTable(
  "suggestions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "restrict" }),
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    subtitle: text("subtitle").notNull(),
    detail: text("detail").notNull(),
    codeChange: jsonb("code_change").$type<SuggestionCodeChange>(),
    fingerprint: text("fingerprint").notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    embedding: jsonb("embedding").$type<number[]>(),
    embeddingModel: text("embedding_model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("suggestions_organization_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    uniqueIndex("suggestions_organization_fingerprint_idx").on(
      table.organizationId,
      table.fingerprint,
    ),
  ],
);

export const suggestionSettings = pgTable("suggestion_settings", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  autoOpenPullRequests: boolean("auto_open_pull_requests")
    .notNull()
    .default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const activePullRequestIndexPredicate = sql.raw(
  `"status" in ('queued', 'creating', 'created') and "repository_full_name" is null`,
);

export const activePullRequestRepositoryIndexPredicate = sql.raw(
  `"status" in ('queued', 'creating', 'created') and "repository_full_name" is not null`,
);

export const suggestionPullRequests = pgTable(
  "suggestion_pull_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    suggestionId: uuid("suggestion_id")
      .notNull()
      .references(() => suggestions.id, { onDelete: "cascade" }),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "restrict" }),
    repositoryFullName: text("repository_full_name"),
    status: text("status")
      .$type<"queued" | "creating" | "created" | "merged" | "failed">()
      .notNull()
      .default("queued"),
    branch: text("branch"),
    pullRequestNumber: integer("pull_request_number"),
    pullRequestUrl: text("pull_request_url"),
    eveSessionId: text("eve_session_id"),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("suggestion_pull_requests_active_suggestion_idx")
      .on(table.suggestionId)
      .where(activePullRequestIndexPredicate),
    uniqueIndex("suggestion_pull_requests_active_repository_idx")
      .on(table.suggestionId, table.repositoryFullName)
      .where(activePullRequestRepositoryIndexPredicate),
    index("suggestion_pull_requests_suggestion_created_idx").on(
      table.suggestionId,
      table.createdAt,
    ),
    index("suggestion_pull_requests_investigation_idx").on(table.investigationId),
  ],
);

export const activeIssuePullRequestIndexPredicate = activePullRequestIndexPredicate;
export const activeIssuePullRequestRepositoryIndexPredicate =
  activePullRequestRepositoryIndexPredicate;

export const issuePullRequests = pgTable(
  "issue_pull_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "restrict" }),
    remediationId: uuid("remediation_id"),
    repositoryFullName: text("repository_full_name"),
    status: text("status")
      .$type<"queued" | "creating" | "created" | "merged" | "failed">()
      .notNull()
      .default("queued"),
    branch: text("branch"),
    pullRequestNumber: integer("pull_request_number"),
    pullRequestUrl: text("pull_request_url"),
    eveSessionId: text("eve_session_id"),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("issue_pull_requests_active_issue_idx")
      .on(table.issueId)
      .where(activeIssuePullRequestIndexPredicate),
    uniqueIndex("issue_pull_requests_active_issue_repository_idx")
      .on(table.issueId, table.repositoryFullName)
      .where(activeIssuePullRequestRepositoryIndexPredicate),
    index("issue_pull_requests_issue_created_idx").on(
      table.issueId,
      table.createdAt,
    ),
    index("issue_pull_requests_investigation_idx").on(table.investigationId),
  ],
);

export const issuePullRequestActivities = pgTable(
  "issue_pull_request_activities",
  {
    id: serial("id").primaryKey(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => issuePullRequests.id, { onDelete: "cascade" }),
    externalKey: text("external_key"),
    event: jsonb("event").$type<IssuePullRequestActivityEvent>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("issue_pull_request_activities_request_idx").on(
      table.requestId,
      table.id,
    ),
    uniqueIndex("issue_pull_request_activities_external_key_idx")
      .on(table.requestId, table.externalKey)
      .where(sql`${table.externalKey} is not null`),
  ],
);

export const issuePullRequestSlackMessages = pgTable(
  "issue_pull_request_slack_messages",
  {
    id: serial("id").primaryKey(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => issuePullRequests.id, { onDelete: "cascade" }),
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    channelId: text("channel_id").notNull(),
    messageTimestamp: text("message_timestamp").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("issue_pull_request_slack_messages_message_idx").on(
      table.requestId,
      table.integrationAccountId,
      table.channelId,
      table.messageTimestamp,
    ),
    index("issue_pull_request_slack_messages_request_idx").on(table.requestId),
  ],
);

export const issueLinearTickets = pgTable(
  "issue_linear_tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    agentConfigVersionId: uuid("agent_config_version_id")
      .notNull()
      .references(() => agentConfigVersions.id, { onDelete: "restrict" }),
    integrationAccountId: uuid("integration_account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "restrict" }),
    status: text("status")
      .$type<"pending" | "creating" | "created" | "failed">()
      .notNull()
      .default("pending"),
    teamId: text("team_id"),
    projectId: text("project_id"),
    linearIssueId: text("linear_issue_id"),
    linearIdentifier: text("linear_identifier"),
    linearIssueUrl: text("linear_issue_url"),
    failureReason: text("failure_reason"),
    attemptCount: integer("attempt_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("issue_linear_tickets_issue_idx").on(table.issueId),
    index("issue_linear_tickets_investigation_idx").on(table.investigationId),
    // Removing an integration account checks for its ticket records.
    index("issue_linear_tickets_integration_account_idx").on(table.integrationAccountId),
    index("issue_linear_tickets_status_created_idx").on(
      table.status,
      table.createdAt,
    ),
  ],
);

export const investigationIssues = pgTable(
  "investigation_issues",
  {
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    relationship: issueRelationship("relationship").notNull(),
    evidence: jsonb("evidence").$type<IssueEvidence[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.investigationId, table.issueId] }),
    index("investigation_issues_issue_idx").on(table.issueId),
  ],
);

export const webhookReceipts = pgTable(
  "webhook_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalEventId: text("external_event_id").notNull(),
    investigationId: uuid("investigation_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("webhook_receipts_provider_event_idx").on(
      table.provider,
      table.externalEventId,
    ),
  ],
);

export const deliveryAttempts = pgTable(
  "delivery_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    destination: text("destination").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    externalId: text("external_id"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("delivery_attempts_idempotency_idx").on(table.idempotencyKey),
    index("delivery_attempts_investigation_idx").on(table.investigationId),
  ],
);

export const billingNotificationDeliveries = pgTable(
  "billing_notification_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Null for email, which is not sent through an integration.
    integrationAccountId: uuid("integration_account_id")
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    periodKey: text("period_key").notNull(),
    kind: text("kind").notNull(),
    destination: text("destination").notNull(),
    // Usage-billed notices are retried by the worker; investigation credit
    // notices by the next blocked investigation, since their wording differs.
    usageBased: boolean("usage_based").notNull().default(false),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("billing_notification_delivery_target_key")
      .on(
        table.organizationId,
        table.periodKey,
        table.integrationAccountId,
        table.kind,
        table.destination,
      )
      .nullsNotDistinct(),
    index("billing_notification_delivery_status_idx").on(
      table.organizationId,
      table.status,
    ),
    index("billing_notification_delivery_retry_idx").on(
      table.status,
      table.createdAt,
    ),
  ],
);

// Workspace API keys for the management API and MCP server. A key acts as the
// member who created it and stops working when they leave the workspace. Only
// the SHA-256 digest of the key is stored.
// Narrow permissions an API key can be limited to. A key with scopes can
// only reach the routes those scopes name; a key without scopes has full
// access to its workspace.
export const apiKeyScopes = ["source_maps:write"] as const;
export type ApiKeyScope = (typeof apiKeyScopes)[number];

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // The first characters of the key, shown so people can tell keys apart.
    prefix: text("prefix").notNull(),
    tokenHash: text("token_hash").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // After this time the key no longer authenticates. Null never expires.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    // What the key may do (see apiKeyScopes). Null is full access, as every
    // key had before scopes existed.
    scopes: text("scopes").array().$type<ApiKeyScope[]>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("api_keys_token_hash_idx").on(table.tokenHash),
    index("api_keys_organization_idx").on(table.organizationId),
  ],
);

// One row per SMS opt-in from the public consent form, kept as the record
// carriers ask for: who agreed, the number, the exact wording they agreed to,
// and where and when. Rows are only ever inserted.
export const smsConsents = pgTable(
  "sms_consents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phoneE164: text("phone_e164").notNull(),
    consentText: text("consent_text").notNull(),
    pageUrl: text("page_url"),
    // Masked as for cookie consent: the last IPv4 octet, or all but the first
    // 48 bits of an IPv6 address, are zeroed.
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("sms_consents_phone_idx").on(table.phoneE164)],
);

// Coding agents whose buttons workspace notifications show. A workspace
// without a row shows the default.
export const handoffSettings = pgTable("handoff_settings", {
  organizationId: uuid("organization_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  targets: text("targets").array().$type<import("../ide-handoff.js").HandoffTarget[]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
// Whether a pull request from a run that an outside event started, such as an
// alert, a webhook request, or a channel message, waits for a workspace member
// to approve it. A workspace without a row does not wait.
export const pullRequestApprovalSettings = pgTable("pull_request_approval_settings", {
  organizationId: uuid("organization_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  requireApproval: boolean("require_approval").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
// Notification preferences are opt-in. Deliveries are inserted with the error
// transition so advancing the ingestion cursor cannot lose an alert.
export const errorNotificationSettings = pgTable("error_notification_settings", {
  organizationId: uuid("organization_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  settings: jsonb("settings").$type<import("../telemetry/error-notifications.js").ErrorNotificationSettings>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
export const errorNotificationDeliveries = pgTable("error_notification_deliveries", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  issueId: uuid("issue_id").notNull().references(() => errorIssues.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(),
  targetKey: text("target_key").notNull(),
  target: jsonb("target").$type<import("../telemetry/error-notifications.js").ErrorNotificationTarget>().notNull(),
  snapshot: jsonb("snapshot").$type<import("../telemetry/error-notifications.js").ErrorNotificationSnapshot>().notNull(),
  status: text("status").$type<"pending" | "sending" | "sent" | "failed" | "cancelled">().default("pending").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  // The posted Slack message, whose thread gets the issue's follow-ups.
  messageTimestamp: text("message_timestamp"),
}, (table) => [
  unique("error_notification_event_target_key").on(table.issueId, table.eventKey, table.targetKey),
  index("error_notification_pending_idx").on(table.status, table.nextAttemptAt),
  index("error_notification_issue_idx").on(table.issueId),
]);
// Whether the workspace emails its members when an alert or synthetic check
// fires and recovers, and when an error issue is new or comes back. Off
// unless the workspace was made with it on or an administrator turned it on.
export const emailNotificationSettings = pgTable("email_notification_settings", {
  organizationId: uuid("organization_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  alerts: boolean("alerts").notNull().default(false),
  errorIssues: boolean("error_issues").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
// Members who stopped a workspace's notification emails for themselves.
export const emailNotificationOptOuts = pgTable("email_notification_opt_outs", {
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [primaryKey({ columns: [table.organizationId, table.userId] })]);
// One notification email to the workspace's members, queued with the event
// it reports. A recovery shares its opening email's thread key and is sent
// only after that email was.
export const notificationEmails = pgTable("notification_emails", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  category: text("category").$type<import("../notification-emails.js").NotificationEmailCategory>().notNull(),
  eventKey: text("event_key").notNull(),
  threadKey: text("thread_key").notNull(),
  // An alert firing, a check failing, or an error issue; not a recovery.
  opensThread: boolean("opens_thread").notNull(),
  content: jsonb("content").$type<import("../notification-emails.js").NotificationEmailContent>().notNull(),
  status: text("status").$type<"pending" | "sending" | "sent" | "failed" | "cancelled" | "skipped">().default("pending").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  recipients: integer("recipients"),
}, (table) => [
  unique("notification_emails_event_key").on(table.organizationId, table.eventKey),
  index("notification_emails_pending_idx").on(table.status, table.nextAttemptAt),
  index("notification_emails_thread_idx").on(table.organizationId, table.threadKey),
  index("notification_emails_sent_idx").on(table.organizationId, table.sentAt),
]);
// An issue's activity to post in the thread of a notification already sent,
// queued with the activity. Posting it also updates the notification to the
// issue's current status and claim.
export const errorNotificationFollowups = pgTable("error_notification_followups", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  deliveryId: uuid("delivery_id").notNull().references(() => errorNotificationDeliveries.id, { onDelete: "cascade" }),
  activityId: uuid("activity_id").notNull().references(() => errorIssueActivities.id, { onDelete: "cascade" }),
  status: text("status").$type<"pending" | "sending" | "sent" | "failed" | "cancelled">().default("pending").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
}, (table) => [
  unique("error_notification_followup_key").on(table.deliveryId, table.activityId),
  index("error_notification_followup_pending_idx").on(table.status, table.nextAttemptAt),
]);
