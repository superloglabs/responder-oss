import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lt, ne, or } from "drizzle-orm";
import { z } from "zod";
import {
  decryptCredentials,
  encryptCredentials,
} from "../credentials/encryption.js";
import {
  DATADOG_OAUTH_RESOURCE,
  getDatadogSite,
  type DatadogDatacenter,
  type DatadogSiteId,
} from "../integrations/datadog.js";
import {
  customMcpAllowedTools,
  McpOAuthRefreshError,
  oauthConnectionRefreshMessage,
  parseCustomMcpCredentials,
  refreshCustomMcpOAuth,
} from "../integrations/custom-mcp.js";
import { parseDash0Credentials } from "../integrations/dash0.js";
import { parsePostHogCredentials, POSTHOG_MCP_URL } from "../integrations/posthog.js";
import { parseGrafanaCredentials } from "../integrations/grafana.js";
import {
  assertCloudflareReadOnlyGrant,
  cloudflareAccountsSchema,
  parseCloudflareCredentials,
  withCloudflareGrantScope,
  type CloudflareAccount,
} from "../integrations/cloudflare.js";
import {
  assertRailwayGrant,
  parseRailwayCredentials,
  RAILWAY_API_ORIGIN,
  RAILWAY_RESOURCE_INDICATOR,
  railwayWorkspacesSchema,
  withRailwayGrantScope,
  type RailwayAccessLevel,
  type RailwayWorkspace,
} from "../integrations/railway.js";
import {
  CLICKSTACK_CLOUD_MCP_URL,
  CLICKSTACK_CLOUD_OAUTH_ISSUER,
  CLICKSTACK_CLOUD_OAUTH_RESOURCE,
  logClickStackTokenRefreshFailure,
  normalizeClickStackMcpUrl,
} from "../integrations/clickstack.js";
import { awsConnectionCredentialsSchema } from "../integrations/aws.js";
import { gcpConnectionCredentialsSchema } from "../integrations/gcp.js";
import {
  type LinearOAuthCredentials,
  linearAccessTokenNeedsRefresh,
  LINEAR_READONLY_MCP_URL,
  parseLinearOAuthCredentials,
  refreshLinearOAuthCredentials,
} from "../integrations/linear.js";
import { parseUpstashCredentials } from "../integrations/upstash.js";
import { parseHoneycombCredentials } from "../integrations/honeycomb.js";
import { parseBraintrustCredentials } from "../integrations/braintrust.js";
import { parseLangfuseCredentials } from "../integrations/langfuse.js";
import { requestSentryTokenRefresh } from "../integrations/sentry-authorization.js";
import { vercelCredentialsSchema } from "../integrations/vercel.js";
import {
  parseSupabaseCredentials,
  type SupabaseAccessMode,
} from "../integrations/supabase.js";
import type { InvestigationReportSubmission } from "../investigations/report.js";
import { stripNullBytes } from "../telemetry/fingerprint.js";
import { getDatabase } from "./client.js";
import {
  agentConfigVersions,
  agentVersionRepositories,
  agents,
  instanceConfiguration,
  integrationAccounts,
  integrationResources,
  investigationIssues,
  investigationReplayRequests,
  investigationTraceEvents,
  investigations,
  issues,
  repositories,
  runtimeProfiles,
  slackInvestigationSessions,
  slackInvestigationThreadLinks,
  webhookReceipts,
  type InvestigationInput,
  type InvestigationSlackMessageSnapshot,
  type InvestigationSlackReplySnapshot,
  type InvestigationSlackThreadSnapshot,
  type InvestigationSlackTraceItem,
  type InvestigationTraceEvent,
  type AgentPrMode,
} from "./schema.js";
import { getInvestigationIssueDetails } from "./issues.js";
import { withIntegrationAccountCredentialLease } from "./integrations.js";

export interface RuntimeAgentConfig {
  id: string;
  agentId: string;
  organizationId: string;
  model: string;
  prompt: string;
  prMode: AgentPrMode;
  createLinearTickets: boolean;
  linearIssueTemplate: string;
}

export interface RuntimeRepository {
  defaultBranch: string;
  fullName: string;
  installationId: number;
  private: boolean;
}

export interface RuntimeSlackConnection {
  accountId: string;
  channels: Array<{ id: string; name: string }>;
  userAccessToken: string;
}

export const INITIAL_TRIAGE_HISTORY_LIMIT = 8;
const initialTriageAlertBodyLimit = 12_000;
const initialTriageHistoryBodyLimit = 1_200;
const initialTriageHistorySummaryLimit = 800;
const initialTriageAttributeNames = [
  "slackAlertProvider",
  "awsAlarmName",
  "awsAlarmState",
  "awsAlarmRegion",
  "awsAlarmUrl",
] as const;

function initialTriageAttributes(
  attributes: InvestigationInput["attributes"],
): InvestigationInput["attributes"] {
  if (!attributes) return undefined;
  const selected = initialTriageAttributeNames.flatMap((name) =>
    attributes[name] === undefined
      ? []
      : [[
          name,
          typeof attributes[name] === "string"
            ? attributes[name].slice(0, 2_000)
            : attributes[name],
        ] as const],
  );
  return selected.length > 0 ? Object.fromEntries(selected) : undefined;
}

export interface InitialTriageContext {
  agentConfigVersionId: string;
  alert: {
    attributes: InvestigationInput["attributes"];
    body: string;
    provider: InvestigationInput["provider"];
    sourceUrl?: string;
    title: string;
  };
  existingReactions: string[];
  recentIncidents: Array<{
    body: string;
    createdAt: string;
    outcome: string;
    provider: InvestigationInput["provider"];
    status: "resolved" | "failed";
    title: string;
  }>;
}

export interface BeginInvestigationResult {
  created: boolean;
  investigationId: string;
  runtimeProfileId: string;
  config: RuntimeAgentConfig;
}

export interface BeginSlackThreadInvestigationResult
  extends BeginInvestigationResult {
  configurationChanged: boolean;
  slackInvestigationSessionId: string;
}

export class InstanceRuntimeProfileError extends Error {
  constructor() {
    super("The Responder instance does not have an active runtime profile");
    this.name = "InstanceRuntimeProfileError";
  }
}

export function investigationCanBeRetried(
  status: "pending" | "investigating" | "resolved" | "failed",
): boolean {
  return status === "resolved" || status === "failed";
}

export class InvestigationRetryError extends Error {
  constructor(
    public readonly code: "not_found" | "not_retryable",
    message: string,
  ) {
    super(message);
    this.name = "InvestigationRetryError";
  }
}

export async function getInvestigationForRetry(input: {
  organizationId: string;
  agentId: string;
  investigationId: string;
}) {
  const rows = await getDatabase()
    .select({
      id: investigations.id,
      status: investigations.status,
      input: investigations.input,
    })
    .from(investigations)
    .where(
      and(
        eq(investigations.id, input.investigationId),
        eq(investigations.agentId, input.agentId),
        eq(investigations.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  return rows[0] ?? null;
}

export async function getInvestigationForSlackAction(input: {
  investigationId: string;
  teamId: string;
}) {
  const rows = await getDatabase()
    .select({
      agentId: investigations.agentId,
      id: investigations.id,
      organizationId: investigations.organizationId,
    })
    .from(investigations)
    .innerJoin(
      integrationAccounts,
      and(
        eq(
          integrationAccounts.organizationId,
          investigations.organizationId,
        ),
        eq(integrationAccounts.provider, "slack"),
        eq(integrationAccounts.externalAccountId, input.teamId),
        eq(integrationAccounts.status, "connected"),
      ),
    )
    .where(eq(investigations.id, input.investigationId))
    .limit(1);

  return rows[0] ?? null;
}

export async function getInvestigationDetail(input: {
  organizationId: string;
  agentId: string;
  investigationId: string;
}) {
  const rows = await getDatabase()
    .select({
      id: investigations.id,
      agentId: investigations.agentId,
      runtimeProfileId: investigations.runtimeProfileId,
      status: investigations.status,
      title: investigations.title,
      input: investigations.input,
      finding: investigations.finding,
      structuredReport: investigations.structuredReport,
      replayReport: investigations.replayReport,
      reportMarkdown: investigations.reportMarkdown,
      isReplay: investigations.isReplay,
      replayOfInvestigationId: investigations.replayOfInvestigationId,
      eveSessionId: investigations.eveSessionId,
      failureReason: investigations.failureReason,
      startedAt: investigations.startedAt,
      completedAt: investigations.completedAt,
      createdAt: investigations.createdAt,
      updatedAt: investigations.updatedAt,
    })
    .from(investigations)
    .where(
      and(
        eq(investigations.id, input.investigationId),
        eq(investigations.agentId, input.agentId),
        eq(investigations.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  const investigation = rows[0];
  if (!investigation) return null;
  return {
    ...investigation,
    finding: investigation.finding
      ? {
          summary: investigation.finding.summary,
          remediation: investigation.finding.remediation,
          evidence: investigation.finding.evidence,
          ...(investigation.finding.pullRequestUrl
            ? { pullRequestUrl: investigation.finding.pullRequestUrl }
            : {}),
        }
      : null,
    structuredReport: investigation.structuredReport
      ? {
          schemaVersion: 1 as const,
          headline: investigation.structuredReport.headline,
          summary: investigation.structuredReport.summary,
          issues: investigation.structuredReport.issues,
        }
      : null,
    issues: await getInvestigationIssueDetails(investigation.id),
  };
}

export async function getInvestigationTraceSession(
  investigationId: string,
): Promise<string | null> {
  const rows = await getDatabase()
    .select({ eveSessionId: investigations.eveSessionId })
    .from(investigations)
    .where(eq(investigations.id, investigationId))
    .limit(1);

  return rows[0]?.eveSessionId ?? null;
}

export async function recordInvestigationSlackMessage(
  investigationId: string,
  messageTimestamp: string,
  message?: Omit<InvestigationSlackReplySnapshot, "slackTimestamp">,
): Promise<"pending" | "investigating" | "resolved" | "failed"> {
  return getDatabase().transaction(async (tx) => {
    const rows = await tx
      .select({
        slackThreadSnapshot: investigations.slackThreadSnapshot,
        status: investigations.status,
      })
      .from(investigations)
      .where(eq(investigations.id, investigationId))
      .limit(1)
      .for("update");
    const investigation = rows[0];
    if (!investigation) throw new Error("Investigation not found");
    const snapshot = message
      ? upsertSlackThreadReply(
          slackThreadSnapshot(investigation.slackThreadSnapshot),
          { ...message, slackTimestamp: messageTimestamp },
        )
      : investigation.slackThreadSnapshot;
    await tx
      .update(investigations)
      .set({
        slackMessageTimestamp: messageTimestamp,
        slackThreadSnapshot: snapshot,
        updatedAt: new Date(),
      })
      .where(eq(investigations.id, investigationId));
    return investigation.status;
  });
}

function slackThreadSnapshot(
  snapshot: InvestigationSlackThreadSnapshot | null,
): InvestigationSlackThreadSnapshot {
  return snapshot ?? {
    reactions: [],
    replies: [],
    source: null,
    version: 1,
  };
}

function upsertSlackThreadReply(
  snapshot: InvestigationSlackThreadSnapshot,
  reply: InvestigationSlackReplySnapshot,
): InvestigationSlackThreadSnapshot {
  const index = snapshot.replies.findIndex((candidate) => candidate.key === reply.key);
  const replies = [...snapshot.replies];
  if (index >= 0) replies[index] = reply;
  else replies.push(reply);
  return { ...snapshot, replies };
}

async function updateInvestigationSlackThread(
  investigationId: string,
  update: (
    snapshot: InvestigationSlackThreadSnapshot,
  ) => InvestigationSlackThreadSnapshot,
): Promise<void> {
  await getDatabase().transaction(async (tx) => {
    const rows = await tx
      .select({ snapshot: investigations.slackThreadSnapshot })
      .from(investigations)
      .where(eq(investigations.id, investigationId))
      .limit(1)
      .for("update");
    if (!rows[0]) throw new Error("Investigation not found");
    await tx
      .update(investigations)
      .set({
        slackThreadSnapshot: update(slackThreadSnapshot(rows[0].snapshot)),
        updatedAt: new Date(),
      })
      .where(eq(investigations.id, investigationId));
  });
}

export async function recordInvestigationSlackSource(
  investigationId: string,
  source: InvestigationSlackMessageSnapshot,
): Promise<void> {
  await updateInvestigationSlackThread(investigationId, (snapshot) => ({
    ...snapshot,
    source,
  }));
}

export async function recordSlackInvestigationThreadLink(input: {
  channelId: string;
  integrationAccountId: string;
  investigationId: string;
  issueId: string | null;
  messageTimestamp: string;
  organizationId: string;
  teamId: string;
  threadTimestamp: string;
}): Promise<void> {
  await getDatabase()
    .insert(slackInvestigationThreadLinks)
    .values(input)
    .onConflictDoNothing({
      target: [
        slackInvestigationThreadLinks.integrationAccountId,
        slackInvestigationThreadLinks.channelId,
        slackInvestigationThreadLinks.messageTimestamp,
      ],
    });
}

export async function findSlackIssueThread(input: {
  channelId: string;
  teamId: string;
  threadTimestamp: string;
}) {
  const rows = await getDatabase()
    .select({
      agentId: investigations.agentId,
      agentConfigVersionId: investigations.agentConfigVersionId,
      agentModel: agentConfigVersions.model,
      agentPrompt: agentConfigVersions.prompt,
      agentPrMode: agentConfigVersions.prMode,
      channelId: slackInvestigationThreadLinks.channelId,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
      id: investigations.id,
      investigationTitle: investigations.title,
      issueId: slackInvestigationThreadLinks.issueId,
      issueTitle: issues.title,
      issueDescription: issues.description,
      issueRootCause: issues.rootCause,
      issueRemediation: issues.remediation,
      issueRemediations: issues.remediations,
      investigationInput: investigations.input,
      organizationId: investigations.organizationId,
      reportMarkdown: investigations.reportMarkdown,
      teamId: slackInvestigationThreadLinks.teamId,
      threadTimestamp: slackInvestigationThreadLinks.threadTimestamp,
      integrationAccountId: slackInvestigationThreadLinks.integrationAccountId,
    })
    .from(slackInvestigationThreadLinks)
    .innerJoin(
      investigations,
      eq(investigations.id, slackInvestigationThreadLinks.investigationId),
    )
    .leftJoin(issues, eq(issues.id, slackInvestigationThreadLinks.issueId))
    .innerJoin(
      agentConfigVersions,
      eq(agentConfigVersions.id, investigations.agentConfigVersionId),
    )
    .innerJoin(
      integrationAccounts,
      and(
        eq(
          integrationAccounts.id,
          slackInvestigationThreadLinks.integrationAccountId,
        ),
        eq(integrationAccounts.organizationId, investigations.organizationId),
        eq(integrationAccounts.externalAccountId, input.teamId),
        eq(integrationAccounts.provider, "slack"),
        eq(integrationAccounts.status, "connected"),
      ),
    )
    .where(
      and(
        eq(slackInvestigationThreadLinks.teamId, input.teamId),
        eq(slackInvestigationThreadLinks.channelId, input.channelId),
        eq(
          slackInvestigationThreadLinks.threadTimestamp,
          input.threadTimestamp,
        ),
      ),
    )
    .orderBy(desc(investigations.createdAt));
  if (rows.length === 0) return null;
  const first = rows[0]!;
  const linkedIssues = rows.flatMap((row) =>
    row.issueId &&
      row.issueTitle &&
      row.issueDescription &&
      row.issueRemediation &&
      row.issueRemediations
      ? [{
          id: row.issueId,
          title: row.issueTitle,
          description: row.issueDescription,
          rootCause: row.issueRootCause,
          remediation: row.issueRemediation,
          remediations: row.issueRemediations,
        }]
      : []
  );
  return {
    ...first,
    issueTitle: linkedIssues[0]?.title ?? first.investigationTitle,
    issueIds: [...new Set(linkedIssues.map((issue) => issue.id))],
    issues: linkedIssues,
  };
}

export async function getSlackInvestigationThreadLinks(investigationId: string) {
  return getDatabase()
    .select({
      issueId: slackInvestigationThreadLinks.issueId,
      channelId: slackInvestigationThreadLinks.channelId,
      integrationAccountId: slackInvestigationThreadLinks.integrationAccountId,
      teamId: slackInvestigationThreadLinks.teamId,
      threadTimestamp: slackInvestigationThreadLinks.threadTimestamp,
      messageTimestamp: slackInvestigationThreadLinks.messageTimestamp,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(slackInvestigationThreadLinks)
    .innerJoin(
      integrationAccounts,
      eq(integrationAccounts.id, slackInvestigationThreadLinks.integrationAccountId),
    )
    .where(eq(slackInvestigationThreadLinks.investigationId, investigationId));
}

export async function recordInvestigationSlackReply(
  investigationId: string,
  reply: InvestigationSlackReplySnapshot,
): Promise<void> {
  await updateInvestigationSlackThread(investigationId, (snapshot) =>
    upsertSlackThreadReply(snapshot, reply),
  );
}

export async function refreshInvestigationSlackReply(
  investigationId: string,
  reply: InvestigationSlackReplySnapshot,
): Promise<void> {
  await updateInvestigationSlackThread(investigationId, (snapshot) => {
    const existing = snapshot.replies.find(
      (candidate) =>
        candidate.key === reply.key &&
        candidate.slackTimestamp === reply.slackTimestamp,
    );
    return existing ? upsertSlackThreadReply(snapshot, reply) : snapshot;
  });
}

export async function removeInvestigationSlackReply(
  investigationId: string,
  key: string,
  slackTimestamp: string,
): Promise<void> {
  await updateInvestigationSlackThread(investigationId, (snapshot) => ({
    ...snapshot,
    replies: snapshot.replies.filter(
      (candidate) =>
        candidate.key !== key ||
        candidate.slackTimestamp !== slackTimestamp,
    ),
  }));
}

export async function setInvestigationSlackReaction(
  investigationId: string,
  name: string,
  active: boolean,
): Promise<void> {
  await updateInvestigationSlackThread(investigationId, (snapshot) => {
    const reactions = new Set(snapshot.reactions);
    if (active) reactions.add(name);
    else reactions.delete(name);
    return { ...snapshot, reactions: [...reactions] };
  });
}

export async function recordInvestigationSlackTrace(
  investigationId: string,
  traceItems: InvestigationSlackTraceItem[],
): Promise<void> {
  await getDatabase()
    .update(investigations)
    .set({
      slackTraceItems: traceItems,
      updatedAt: new Date(),
    })
    .where(eq(investigations.id, investigationId));
}

const investigationTracePageSize = 500;

// Postgres `jsonb` rejects the NUL character, and tool results can carry one
// from customer data, such as a Sentry issue about a failed insert. Remove it
// from every string, including object keys, before the event is stored.
export function withoutNullBytes<T>(value: T): T {
  if (typeof value === "string") return stripNullBytes(value) as T;
  if (Array.isArray(value)) return value.map((item) => withoutNullBytes(item)) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        stripNullBytes(key),
        withoutNullBytes(item),
      ]),
    ) as T;
  }
  return value;
}

export async function appendInvestigationTraceEvent(
  investigationId: string,
  event: InvestigationTraceEvent,
): Promise<void> {
  await getDatabase().insert(investigationTraceEvents).values({
    investigationId,
    event: withoutNullBytes(event),
  });
}

export async function listInvestigationTraceEvents(
  investigationId: string,
): Promise<{
  events: InvestigationTraceEvent[];
  truncated: boolean;
}> {
  const rows = await getDatabase()
    .select({ event: investigationTraceEvents.event })
    .from(investigationTraceEvents)
    .where(eq(investigationTraceEvents.investigationId, investigationId))
    .orderBy(desc(investigationTraceEvents.id))
    .limit(investigationTracePageSize + 1);
  const truncated = rows.length > investigationTracePageSize;
  return {
    events: rows
      .slice(0, investigationTracePageSize)
      .reverse()
      .map((row) => row.event),
    truncated,
  };
}

export async function getInitialTriageContext(
  investigationId: string,
): Promise<InitialTriageContext | null> {
  const db = getDatabase();
  const currentRows = await db
    .select({
      agentId: investigations.agentId,
      agentConfigVersionId: investigations.agentConfigVersionId,
      createdAt: investigations.createdAt,
      input: investigations.input,
      initialTriageEnabled: agentConfigVersions.initialTriageEnabled,
      isReplay: investigations.isReplay,
      slackThreadSnapshot: investigations.slackThreadSnapshot,
    })
    .from(investigations)
    .innerJoin(
      agentConfigVersions,
      eq(agentConfigVersions.id, investigations.agentConfigVersionId),
    )
    .where(eq(investigations.id, investigationId))
    .limit(1);
  const current = currentRows[0];
  if (
    !current?.initialTriageEnabled ||
    current.isReplay ||
    current.input.provider !== "slack"
  ) {
    return null;
  }

  const history = await db
    .select({
      createdAt: investigations.createdAt,
      failureReason: investigations.failureReason,
      finding: investigations.finding,
      input: investigations.input,
      status: investigations.status,
      structuredReport: investigations.structuredReport,
      title: investigations.title,
    })
    .from(investigations)
    .where(
      and(
        eq(investigations.agentId, current.agentId),
        ne(investigations.id, investigationId),
        eq(investigations.isReplay, false),
        inArray(investigations.status, ["resolved", "failed"]),
        lt(investigations.createdAt, current.createdAt),
      ),
    )
    .orderBy(desc(investigations.createdAt))
    .limit(INITIAL_TRIAGE_HISTORY_LIMIT);

  return {
    agentConfigVersionId: current.agentConfigVersionId,
    alert: {
      attributes: initialTriageAttributes(current.input.attributes),
      body: current.input.body.slice(0, initialTriageAlertBodyLimit),
      provider: current.input.provider,
      ...(current.input.sourceUrl
        ? { sourceUrl: current.input.sourceUrl.slice(0, 2_000) }
        : {}),
      title: current.input.title.slice(0, 500),
    },
    existingReactions: current.slackThreadSnapshot?.reactions ?? [],
    recentIncidents: history.flatMap((incident) => {
      if (incident.status !== "resolved" && incident.status !== "failed") {
        return [];
      }
      const outcome =
        incident.finding?.summary ??
        incident.structuredReport?.summary ??
        incident.failureReason ??
        "No outcome was recorded.";
      return [{
        body: incident.input.body.slice(0, initialTriageHistoryBodyLimit),
        createdAt: incident.createdAt.toISOString(),
        outcome: outcome.slice(0, initialTriageHistorySummaryLimit),
        provider: incident.input.provider,
        status: incident.status,
        title: incident.title.slice(0, 500),
      }];
    }),
  };
}

export async function prepareInvestigationRetry(
  investigationId: string,
  options?: { expectedFailureReason?: string },
): Promise<{
  investigationId: string;
  input: InvestigationInput;
  runtimeProfileId: string;
  config: RuntimeAgentConfig;
}> {
  const db = getDatabase();
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: investigations.id,
        input: investigations.input,
        status: investigations.status,
        configId: agentConfigVersions.id,
        agentId: agentConfigVersions.agentId,
        organizationId: agents.organizationId,
        model: agentConfigVersions.model,
        prMode: agentConfigVersions.prMode,
        prompt: agentConfigVersions.prompt,
        createLinearTickets: agentConfigVersions.createLinearTickets,
        linearIssueTemplate: agentConfigVersions.linearIssueTemplate,
        failureReason: investigations.failureReason,
      })
      .from(investigations)
      .innerJoin(
        agents,
        eq(agents.id, investigations.agentId),
      )
      .innerJoin(
        agentConfigVersions,
        eq(agentConfigVersions.id, agents.activeVersionId),
      )
      .where(eq(investigations.id, investigationId))
      .limit(1);
    const investigation = rows[0];

    if (!investigation) {
      throw new InvestigationRetryError(
        "not_found",
        "Investigation not found",
      );
    }
    if (
      options?.expectedFailureReason &&
      (investigation.status !== "failed" ||
        !investigation.failureReason?.includes(options.expectedFailureReason))
    ) {
      throw new InvestigationRetryError(
        "not_retryable",
        "Investigation does not match the expected backfill failure",
      );
    }
    if (!investigationCanBeRetried(investigation.status)) {
      throw new InvestigationRetryError(
        "not_retryable",
        "Only finished investigations can be retried",
      );
    }

    const activeProfiles = await tx
      .select({ id: runtimeProfiles.id })
      .from(instanceConfiguration)
      .innerJoin(
        runtimeProfiles,
        eq(runtimeProfiles.id, instanceConfiguration.activeRuntimeProfileId),
      )
      .where(eq(instanceConfiguration.id, "default"))
      .limit(1);
    const activeProfile = activeProfiles[0];
    if (!activeProfile) throw new InstanceRuntimeProfileError();

    await tx
      .delete(investigationIssues)
      .where(eq(investigationIssues.investigationId, investigationId));

    await tx
      .delete(investigationTraceEvents)
      .where(eq(investigationTraceEvents.investigationId, investigationId));

    const reset = await tx
      .update(investigations)
      .set({
        agentConfigVersionId: investigation.configId,
        status: "pending",
        finding: null,
        structuredReport: null,
        reportMarkdown: null,
        eveSessionId: null,
        failureReason: null,
        slackTraceItems: [],
        startedAt: null,
        completedAt: null,
        runtimeProfileId: activeProfile.id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(investigations.id, investigationId),
          inArray(investigations.status, ["failed", "resolved"]),
        ),
      )
      .returning({ id: investigations.id });

    if (!reset[0]) {
      throw new InvestigationRetryError(
        "not_retryable",
        "Only finished investigations can be retried",
      );
    }

    return {
      investigationId,
      input: investigation.input,
      runtimeProfileId: activeProfile.id,
      config: {
        id: investigation.configId,
        agentId: investigation.agentId,
        organizationId: investigation.organizationId,
        model: investigation.model,
        prompt: investigation.prompt,
        prMode: investigation.prMode,
        createLinearTickets: investigation.createLinearTickets,
        linearIssueTemplate: investigation.linearIssueTemplate,
      },
    };
  });
}

export async function prepareInvestigationReplay(input: {
  investigationId: string;
  organizationId: string;
  agentId: string;
  replayInvestigationId?: string;
}): Promise<{
  created: boolean;
  investigationId: string;
  input: InvestigationInput;
  replayStatus: "pending" | "investigating" | "resolved" | "failed";
  runtimeProfileId: string;
  config: RuntimeAgentConfig;
}> {
  const db = getDatabase();
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        input: investigations.input,
        status: investigations.status,
        configId: agentConfigVersions.id,
        agentId: agentConfigVersions.agentId,
        organizationId: agents.organizationId,
        model: agentConfigVersions.model,
        prMode: agentConfigVersions.prMode,
        prompt: agentConfigVersions.prompt,
        createLinearTickets: agentConfigVersions.createLinearTickets,
        linearIssueTemplate: agentConfigVersions.linearIssueTemplate,
        title: investigations.title,
      })
      .from(investigations)
      .innerJoin(
        agents,
        eq(agents.id, investigations.agentId),
      )
      .innerJoin(
        agentConfigVersions,
        eq(agentConfigVersions.id, agents.activeVersionId),
      )
      .where(
        and(
          eq(investigations.id, input.investigationId),
          eq(investigations.agentId, input.agentId),
          eq(investigations.organizationId, input.organizationId),
        ),
      )
      .limit(1);
    const source = rows[0];
    if (!source) {
      throw new InvestigationRetryError("not_found", "Investigation not found");
    }
    if (!investigationCanBeRetried(source.status)) {
      throw new InvestigationRetryError(
        "not_retryable",
        "Only finished investigations can be replayed",
      );
    }

    const activeProfiles = await tx
      .select({ id: runtimeProfiles.id })
      .from(instanceConfiguration)
      .innerJoin(
        runtimeProfiles,
        eq(runtimeProfiles.id, instanceConfiguration.activeRuntimeProfileId),
      )
      .where(eq(instanceConfiguration.id, "default"))
      .limit(1);
    const activeProfile = activeProfiles[0];
    if (!activeProfile) throw new InstanceRuntimeProfileError();

    const replayId = input.replayInvestigationId ?? randomUUID();
    const existingRows = await tx
      .select({
        id: investigations.id,
        isReplay: investigations.isReplay,
        replayOfInvestigationId: investigations.replayOfInvestigationId,
        runtimeProfileId: investigations.runtimeProfileId,
        status: investigations.status,
      })
      .from(investigations)
      .where(eq(investigations.id, replayId))
      .limit(1);
    const existing = existingRows[0];
    if (
      existing &&
      (!existing.isReplay ||
        existing.replayOfInvestigationId !== input.investigationId)
    ) {
      throw new Error("Replay investigation ID is already in use");
    }
    if (!existing) {
      await tx.insert(investigations).values({
        id: replayId,
        organizationId: source.organizationId,
        agentId: source.agentId,
        agentConfigVersionId: source.configId,
        runtimeProfileId: activeProfile.id,
        title: source.title,
        input: source.input,
        isReplay: true,
        replayOfInvestigationId: input.investigationId,
      });
    }

    return {
      created: !existing,
      investigationId: replayId,
      replayStatus: existing?.status ?? "pending",
      input: source.input,
      runtimeProfileId: existing?.runtimeProfileId ?? activeProfile.id,
      config: {
        id: source.configId,
        agentId: source.agentId,
        organizationId: source.organizationId,
        model: source.model,
        prompt: source.prompt,
        prMode: source.prMode,
        createLinearTickets: source.createLinearTickets,
        linearIssueTemplate: source.linearIssueTemplate,
      },
    };
  });
}

export interface ClaimedInvestigationReplayRequest {
  attemptCount: number;
  id: string;
  replayInvestigationId: string;
  requestedBy: string;
  sourceInvestigationId: string;
}

const replayRequestLeaseMs = 5 * 60 * 1_000;
const replayRequestMaxAttempts = 5;

export async function claimInvestigationReplayRequest(): Promise<
  ClaimedInvestigationReplayRequest | { exhausted: true } | null
> {
  return getDatabase().transaction(async (tx) => {
    const staleBefore = new Date(Date.now() - replayRequestLeaseMs);
    const exhaustedRows = await tx
      .select({
        id: investigationReplayRequests.id,
        replayInvestigationId:
          investigationReplayRequests.replayInvestigationId,
      })
      .from(investigationReplayRequests)
      .where(
        and(
          eq(investigationReplayRequests.status, "processing"),
          gte(
            investigationReplayRequests.attemptCount,
            replayRequestMaxAttempts,
          ),
          lt(investigationReplayRequests.processingStartedAt, staleBefore),
        ),
      )
      .orderBy(investigationReplayRequests.createdAt)
      .limit(1)
      .for("update", { skipLocked: true });
    const exhausted = exhaustedRows[0];
    if (exhausted) {
      const completedAt = new Date();
      const failureReason =
        "Replay request stopped responding after its final attempt";
      await tx
        .update(investigationReplayRequests)
        .set({
          completedAt,
          failureReason,
          processingStartedAt: null,
          status: "failed",
          updatedAt: completedAt,
        })
        .where(eq(investigationReplayRequests.id, exhausted.id));
      await tx
        .update(investigations)
        .set({
          completedAt,
          failureReason,
          status: "failed",
          updatedAt: completedAt,
        })
        .where(
          and(
            eq(investigations.id, exhausted.replayInvestigationId),
            eq(investigations.status, "pending"),
          ),
        );
      return { exhausted: true as const };
    }

    const rows = await tx
      .select({
        attemptCount: investigationReplayRequests.attemptCount,
        id: investigationReplayRequests.id,
        replayInvestigationId:
          investigationReplayRequests.replayInvestigationId,
        requestedBy: investigationReplayRequests.requestedBy,
        sourceInvestigationId:
          investigationReplayRequests.sourceInvestigationId,
      })
      .from(investigationReplayRequests)
      .where(
        and(
          lt(
            investigationReplayRequests.attemptCount,
            replayRequestMaxAttempts,
          ),
          or(
            eq(investigationReplayRequests.status, "pending"),
            and(
              eq(investigationReplayRequests.status, "processing"),
              lt(
                investigationReplayRequests.processingStartedAt,
                staleBefore,
              ),
            ),
          ),
        ),
      )
      .orderBy(investigationReplayRequests.createdAt)
      .limit(1)
      .for("update", { skipLocked: true });
    const request = rows[0];
    if (!request) return null;

    const attemptCount = request.attemptCount + 1;
    await tx
      .update(investigationReplayRequests)
      .set({
        attemptCount,
        failureReason: null,
        processingStartedAt: new Date(),
        status: "processing",
        updatedAt: new Date(),
      })
      .where(eq(investigationReplayRequests.id, request.id));
    return { ...request, attemptCount };
  });
}

export async function prepareInvestigationReplayRequest(
  request: ClaimedInvestigationReplayRequest,
) {
  const sourceRows = await getDatabase()
    .select({
      agentId: investigations.agentId,
      organizationId: investigations.organizationId,
    })
    .from(investigations)
    .where(eq(investigations.id, request.sourceInvestigationId))
    .limit(1);
  const source = sourceRows[0];
  if (!source) {
    throw new InvestigationRetryError("not_found", "Investigation not found");
  }
  return prepareInvestigationReplay({
    agentId: source.agentId,
    investigationId: request.sourceInvestigationId,
    organizationId: source.organizationId,
    replayInvestigationId: request.replayInvestigationId,
  });
}

export async function markInvestigationReplayRequestQueued(
  requestId: string,
): Promise<void> {
  await getDatabase()
    .update(investigationReplayRequests)
    .set({
      processingStartedAt: null,
      queuedAt: new Date(),
      status: "queued",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(investigationReplayRequests.id, requestId),
        eq(investigationReplayRequests.status, "processing"),
      ),
    );
}

export async function releaseInvestigationReplayRequest(
  request: ClaimedInvestigationReplayRequest,
  reason: string,
): Promise<{ failed: boolean }> {
  const failed = request.attemptCount >= replayRequestMaxAttempts;
  await getDatabase()
    .update(investigationReplayRequests)
    .set({
      failureReason: failed ? reason.slice(0, 2_000) : null,
      processingStartedAt: null,
      status: failed ? "failed" : "pending",
      updatedAt: new Date(),
      ...(failed ? { completedAt: new Date() } : {}),
    })
    .where(
      and(
        eq(investigationReplayRequests.id, request.id),
        eq(investigationReplayRequests.status, "processing"),
      ),
    );
  return { failed };
}

export async function completeInvestigationReplayRequest(
  replayInvestigationId: string,
): Promise<void> {
  await getDatabase()
    .update(investigationReplayRequests)
    .set({
      completedAt: new Date(),
      failureReason: null,
      status: "completed",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(
          investigationReplayRequests.replayInvestigationId,
          replayInvestigationId,
        ),
        inArray(investigationReplayRequests.status, [
          "pending",
          "processing",
          "queued",
          "failed",
        ]),
      ),
    );
}

export async function failInvestigationReplayRequest(
  replayInvestigationId: string,
  reason: string,
): Promise<void> {
  await getDatabase()
    .update(investigationReplayRequests)
    .set({
      completedAt: new Date(),
      failureReason: reason.slice(0, 2_000),
      processingStartedAt: null,
      status: "failed",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(
          investigationReplayRequests.replayInvestigationId,
          replayInvestigationId,
        ),
        inArray(investigationReplayRequests.status, [
          "pending",
          "processing",
          "queued",
        ]),
      ),
    );
}

export async function saveInvestigationReplayReport(input: {
  investigationId: string;
  organizationId: string;
  report: InvestigationReportSubmission;
}): Promise<void> {
  const updated = await getDatabase()
    .update(investigations)
    .set({ replayReport: input.report, updatedAt: new Date() })
    .where(
      and(
        eq(investigations.id, input.investigationId),
        eq(investigations.organizationId, input.organizationId),
        eq(investigations.isReplay, true),
        inArray(investigations.status, ["pending", "investigating"]),
      ),
    )
    .returning({ id: investigations.id });
  if (!updated[0]) throw new Error("Replay investigation is unavailable");
}

export async function getRuntimeAgentConfig(
  versionId: string,
): Promise<RuntimeAgentConfig | null> {
  const db = getDatabase();
  const rows = await db
    .select({
      id: agentConfigVersions.id,
      agentId: agentConfigVersions.agentId,
      organizationId: agents.organizationId,
      model: agentConfigVersions.model,
      prompt: agentConfigVersions.prompt,
      prMode: agentConfigVersions.prMode,
      createLinearTickets: agentConfigVersions.createLinearTickets,
      linearIssueTemplate: agentConfigVersions.linearIssueTemplate,
    })
    .from(agentConfigVersions)
    .innerJoin(agents, eq(agents.id, agentConfigVersions.agentId))
    .where(eq(agentConfigVersions.id, versionId))
    .limit(1);

  return rows[0] ?? null;
}

export async function getRuntimeRepositories(
  versionId: string,
): Promise<RuntimeRepository[]> {
  const rows = await getDatabase()
    .select({
      defaultBranch: repositories.defaultBranch,
      fullName: repositories.fullName,
      installationId: integrationAccounts.externalAccountId,
      private: repositories.private,
    })
    .from(agentConfigVersions)
    .innerJoin(agents, eq(agents.id, agentConfigVersions.agentId))
    .innerJoin(
      agentVersionRepositories,
      eq(
        agentVersionRepositories.agentConfigVersionId,
        agentConfigVersions.id,
      ),
    )
    .innerJoin(
      repositories,
      eq(repositories.id, agentVersionRepositories.repositoryId),
    )
    .innerJoin(
      integrationAccounts,
      and(
        eq(integrationAccounts.id, repositories.integrationAccountId),
        eq(integrationAccounts.organizationId, agents.organizationId),
      ),
    )
    .where(
      and(
        eq(agentConfigVersions.id, versionId),
        eq(integrationAccounts.provider, "github"),
        eq(integrationAccounts.status, "connected"),
        eq(repositories.available, true),
      ),
    );

  return rows.map((repository) => {
    const installationId = Number(repository.installationId);
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new Error(
        `GitHub repository ${repository.fullName} has an invalid installation`,
      );
    }
    return {
      defaultBranch: repository.defaultBranch,
      fullName: repository.fullName,
      installationId,
      private: repository.private,
    };
  });
}

export type RuntimeDatadogConnection = {
  authType: "api_keys";
  apiKey: string;
  applicationKey: string;
  datacenter: DatadogDatacenter;
  mcpUrl: string;
  site: DatadogSiteId;
} | {
  authType: "oauth";
  accessToken: string;
  datacenter: DatadogDatacenter;
  mcpUrl: string;
  site: DatadogSiteId;
};

export interface RuntimeSentryConnection {
  accessToken: string;
  mcpUrl: string;
  organizationSlug: string;
  projectSlug?: string;
}

export interface RuntimeAxiomConnection {
  accessToken: string;
  mcpUrl: string;
}

export interface RuntimeDash0Connection {
  accessToken: string;
  accountId: string;
  displayName: string;
  mcpUrl: string;
}

export interface RuntimePostHogConnection {
  accessToken: string;
  accountId: string;
  displayName: string;
  mcpUrl: string;
}

export interface RuntimeCloudflareConnection {
  accessToken: string;
  accountId: string;
  /** The Cloudflare accounts the authorizing user could reach when connecting. */
  accounts: CloudflareAccount[];
  displayName: string;
  mcpUrl: string;
}

export interface RuntimeRailwayConnection {
  accessLevel: RailwayAccessLevel;
  accessToken: string;
  accountId: string;
  displayName: string;
  /** The workspaces the person shared when connecting. */
  workspaces: RailwayWorkspace[];
}

export type RuntimeGrafanaConnection =
  | {
      accessToken: string;
      accountId: string;
      authType: "oauth";
      displayName: string;
      mcpUrl: string;
    }
  | {
      accountId: string;
      authType: "service_account";
      displayName: string;
      grafanaUrl: string;
      serviceAccountToken: string;
    };

export interface RuntimeCustomMcpConnection {
  accessToken: string;
  accountId: string;
  /** The tools agents may use, or null for every tool the server offers. */
  allowedTools?: string[] | null;
  displayName: string;
  mcpUrl: string;
}

export interface RuntimeUpstashConnection {
  accountId: string;
  apiKey: string;
  displayName: string;
  email: string;
}

export interface RuntimeHoneycombConnection {
  accountId: string;
  displayName: string;
  keyId: string;
  keySecret: string;
  mcpUrl: string;
}

export interface RuntimeLangfuseConnection {
  accountId: string;
  baseUrl: string;
  displayName: string;
  projectId: string;
  publicKey: string;
  secretKey: string;
}

export interface RuntimeBraintrustConnection {
  accountId: string;
  apiKey: string;
  apiUrl: string;
  displayName: string;
  orgId: string;
  orgName: string;
}

export interface RuntimeSupabaseConnection {
  accessMode: SupabaseAccessMode;
  accessToken: string;
  accountId: string;
  displayName: string;
  mcpUrl: string;
  projectRef: string;
}

export interface RuntimeVercelConnection {
  accessToken: string;
  accountId: string;
  displayName: string;
  projectIds: string[];
  teamId: string | null;
}

export async function getRuntimeVercelConnections(
  scope: ContextScope,
): Promise<RuntimeVercelConnection[]> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length || !config.contextResourceIds.length) {
    return [];
  }

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "vercel"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  if (accountRows.length === 0) return [];

  const accountIds = accountRows.map(({ id }) => id);
  const resourceRows = await getDatabase()
    .select({
      id: integrationResources.id,
      integrationAccountId: integrationResources.integrationAccountId,
      externalId: integrationResources.externalId,
    })
    .from(integrationResources)
    .where(
      and(
        inArray(integrationResources.integrationAccountId, accountIds),
        inArray(integrationResources.id, config.contextResourceIds),
        eq(integrationResources.kind, "vercel_project"),
        eq(integrationResources.available, true),
      ),
    );
  const projectIdsByAccount = new Map<string, string[]>();
  for (const resource of resourceRows) {
    const projectIds = projectIdsByAccount.get(resource.integrationAccountId) ?? [];
    projectIds.push(resource.externalId);
    projectIdsByAccount.set(resource.integrationAccountId, projectIds);
  }
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));

  return config.contextAccountIds.flatMap((accountId) => {
    const account = accountsById.get(accountId);
    if (!account?.encryptedCredentials) return [];
    const projectIds = projectIdsByAccount.get(account.id) ?? [];
    if (projectIds.length === 0) return [];
    const credentials = vercelCredentialsSchema.parse(
      decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
    );
    return [{
      accessToken: credentials.accessToken,
      accountId: account.id,
      displayName: account.displayName,
      projectIds,
      teamId: credentials.teamId,
    }];
  });
}

export function customMcpTokenRefreshFailureEvent(account: {
  displayName: string;
  errorType: string;
  id: string;
  investigationVersionId: string;
}, timestamp = Date.now()) {
  return {
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Dimensions: [["errorType"]],
          Metrics: [
            { Name: "custom_mcp.token_refresh_failed", Unit: "Count" },
          ],
          Namespace: "Responder",
        },
      ],
    },
    accountId: account.id,
    "custom_mcp.token_refresh_failed": 1,
    displayName: account.displayName,
    errorType: account.errorType,
    event: "custom_mcp_token_refresh_failed",
    investigationVersionId: account.investigationVersionId,
  };
}

export function customMcpCredentialUpdateFailureEvent(input: {
  accountId: string;
  investigationVersionId: string;
}, timestamp = Date.now()) {
  return {
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Dimensions: [],
          Metrics: [
            { Name: "custom_mcp.credential_update_failed", Unit: "Count" },
          ],
          Namespace: "Responder",
        },
      ],
    },
    accountId: input.accountId,
    "custom_mcp.credential_update_failed": 1,
    event: "custom_mcp_credential_update_failed",
    investigationVersionId: input.investigationVersionId,
    note:
      "investigation continues with non-persisted token; account may need reconnection",
  };
}

export function customMcpTokenRefreshSuccessEvent(input: {
  accountId: string;
  investigationVersionId: string;
}, timestamp = Date.now()) {
  return {
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Dimensions: [],
          Metrics: [
            { Name: "custom_mcp.token_refresh_succeeded", Unit: "Count" },
          ],
          Namespace: "Responder",
        },
      ],
    },
    accountId: input.accountId,
    "custom_mcp.token_refresh_succeeded": 1,
    event: "custom_mcp_token_refreshed",
    investigationVersionId: input.investigationVersionId,
  };
}

export function customMcpRuntimeAccountSkippedEvent(input: {
  accountId: string;
  investigationVersionId: string;
  reason: "account_missing" | "credentials_missing";
}, timestamp = Date.now()) {
  return {
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Dimensions: [["reason"]],
          Metrics: [
            { Name: "custom_mcp.runtime_account_skipped", Unit: "Count" },
          ],
          Namespace: "Responder",
        },
      ],
    },
    accountId: input.accountId,
    "custom_mcp.runtime_account_skipped": 1,
    event: "custom_mcp_runtime_account_skipped",
    investigationVersionId: input.investigationVersionId,
    reason: input.reason,
  };
}

export function customMcpTokenReuseEvent(input: {
  accountId: string;
  investigationVersionId: string;
}) {
  return {
    accountId: input.accountId,
    event: "custom_mcp_token_reused",
    investigationVersionId: input.investigationVersionId,
  };
}

/**
 * A selected context connection whose access could not be loaded. The
 * investigation continues without it, and its message tells the person which
 * connection to fix.
 */
export class ContextConnectionUnavailableError extends Error {
  readonly accountId: string;
  readonly displayName: string;
  readonly provider: string;
  readonly reconnectRequired: boolean;

  constructor(
    account: { displayName: string; id: string; provider: string },
    cause?: unknown,
  ) {
    const refreshFailure = cause instanceof McpOAuthRefreshError
      ? cause
      : new McpOAuthRefreshError(true, cause);
    super(oauthConnectionRefreshMessage(account, refreshFailure), { cause });
    this.name = "ContextConnectionUnavailableError";
    this.accountId = account.id;
    this.displayName = account.displayName;
    this.provider = account.provider;
    this.reconnectRequired = refreshFailure.reconnectRequired;
  }
}


// Whose connections a loader reads: an automation's configured context, by
// its config version ID, or every connected account and available resource
// in a workspace, for a reader that is not an automation.
export type ContextScope = string | { organizationId: string };

type ContextConfig = {
  organizationId: string;
  contextAccountIds: string[];
  contextResourceIds: string[];
} & (
  | {
      trigger: (typeof agentConfigVersions.$inferSelect)["trigger"];
      triggerConfig: (typeof agentConfigVersions.$inferSelect)["triggerConfig"];
    }
  | { trigger: null; triggerConfig: null }
);

// Names the scope in logs and errors.
export function contextScopeId(scope: ContextScope): string {
  return typeof scope === "string" ? scope : `workspace:${scope.organizationId}`;
}

// A workspace's accounts and resources are read once per scope object, so
// loading every provider for one reader does not repeat the same queries.
const workspaceConfigs = new WeakMap<object, Promise<ContextConfig>>();

async function contextConfig(scope: ContextScope): Promise<ContextConfig | undefined> {
  if (typeof scope !== "string") {
    let config = workspaceConfigs.get(scope);
    if (!config) {
      config = workspaceConfig(scope.organizationId);
      workspaceConfigs.set(scope, config);
      // A failed read is not kept, so the next load tries again.
      config.catch(() => workspaceConfigs.delete(scope));
    }
    return config;
  }
  const [config] = await getDatabase()
    .select({
      contextAccountIds: agentConfigVersions.contextAccountIds,
      contextResourceIds: agentConfigVersions.contextResourceIds,
      organizationId: agents.organizationId,
      trigger: agentConfigVersions.trigger,
      triggerConfig: agentConfigVersions.triggerConfig,
    })
    .from(agentConfigVersions)
    .innerJoin(agents, eq(agents.id, agentConfigVersions.agentId))
    .where(eq(agentConfigVersions.id, scope))
    .limit(1);
  return config;
}

async function workspaceConfig(organizationId: string): Promise<ContextConfig> {
  const database = getDatabase();
  const [accounts, resources] = await Promise.all([
    database
      .select({ id: integrationAccounts.id })
      .from(integrationAccounts)
      .where(and(
        eq(integrationAccounts.organizationId, organizationId),
        eq(integrationAccounts.status, "connected"),
      )),
    database
      .select({ id: integrationResources.id })
      .from(integrationResources)
      .innerJoin(integrationAccounts, eq(integrationAccounts.id, integrationResources.integrationAccountId))
      .where(and(
        eq(integrationAccounts.organizationId, organizationId),
        eq(integrationAccounts.status, "connected"),
        eq(integrationResources.available, true),
      )),
  ]);
  return {
    organizationId,
    contextAccountIds: accounts.map((account) => account.id),
    contextResourceIds: resources.map((resource) => resource.id),
    trigger: null,
    triggerConfig: null,
  };
}

export interface ContextConnectionLoadOptions {
  onUnavailable?: (error: ContextConnectionUnavailableError) => void;
}

export function contextConnectionUnavailableEvent(
  error: ContextConnectionUnavailableError,
  investigationVersionId: string,
) {
  const refreshFailure =
    error.cause instanceof McpOAuthRefreshError ? error.cause : null;
  const failure = refreshFailure ? refreshFailure.cause : error.cause;
  return {
    accountId: error.accountId,
    errorType: failure instanceof Error ? failure.name : "GrantRejected",
    event: "context_connection_unavailable",
    investigationContinues: true,
    investigationVersionId,
    provider: error.provider,
    reconnectRequired: error.reconnectRequired,
  };
}

function skipUnavailableContextConnection(
  error: ContextConnectionUnavailableError,
  investigationVersionId: string,
  options: ContextConnectionLoadOptions,
): void {
  console.error(
    JSON.stringify(contextConnectionUnavailableEvent(error, investigationVersionId)),
  );
  options.onUnavailable?.(error);
}

/** Loads one context connection, or skips it when its OAuth access cannot be renewed. */
export async function loadContextConnection<T>(
  account: { displayName: string; id: string; provider: string },
  investigationVersionId: string,
  options: ContextConnectionLoadOptions,
  load: () => Promise<T | null>,
): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof McpOAuthRefreshError)) throw error;
    skipUnavailableContextConnection(
      new ContextConnectionUnavailableError(account, error),
      investigationVersionId,
      options,
    );
    return null;
  }
}

export function customMcpConnectionsLoadedEvent(input: {
  accountIds: string[];
  investigationVersionId: string;
}) {
  return {
    accountIds: input.accountIds,
    count: input.accountIds.length,
    event: "custom_mcp_connections_loaded",
    investigationVersionId: input.investigationVersionId,
  };
}

export interface RuntimeAwsConnection {
  accountId: string;
  displayName: string;
  externalId: string;
  roleArn: string;
}

export async function getRuntimeAwsConnections(
  scope: ContextScope,
): Promise<RuntimeAwsConnection[]> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "aws"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeAwsConnection[] = [];

  for (const accountId of config.contextAccountIds) {
    const account = accountsById.get(accountId);
    if (!account?.encryptedCredentials) continue;
    const credentials = awsConnectionCredentialsSchema.parse(
      decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
    );
    connections.push({
      accountId: account.id,
      displayName: account.displayName,
      externalId: credentials.externalId,
      roleArn: credentials.roleArn,
    });
  }
  return connections;
}

export interface RuntimeGcpConnection {
  accountId: string;
  displayName: string;
  projectId: string;
  projectNumber: string;
  sessionName: string;
}

export async function getRuntimeGcpConnections(
  scope: ContextScope,
): Promise<RuntimeGcpConnection[]> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "gcp"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeGcpConnection[] = [];

  for (const accountId of config.contextAccountIds) {
    const account = accountsById.get(accountId);
    if (!account?.encryptedCredentials) continue;
    const credentials = gcpConnectionCredentialsSchema.parse(
      decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
    );
    connections.push({
      accountId: account.id,
      displayName: account.displayName,
      ...credentials,
    });
  }
  return connections;
}

export function mcpOAuthRedirectUrl(
  provider:
    | "axiom"
    | "cloudflare"
    | "custom_mcp"
    | "dash0"
    | "grafana"
    | "linear"
    | "posthog"
    | "railway"
    | "supabase",
): string {
  const baseUrl =
    process.env.RESPONDER_PUBLIC_URL ??
    process.env.BETTER_AUTH_URL ??
    "http://localhost:3000";
  return new URL(
    `/api/integrations/${provider}/callback`,
    baseUrl,
  ).toString();
}

async function getRuntimeMcpConnections(
  scope: ContextScope,
  provider: "axiom" | "custom_mcp" | "linear",
  options: ContextConnectionLoadOptions & { selectedAccountId?: string } = {},
): Promise<RuntimeCustomMcpConnection[]> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
      metadata: integrationAccounts.metadata,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, provider),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeCustomMcpConnection[] = [];

  const providerAccountIds = options.selectedAccountId
    ? [options.selectedAccountId]
    : accountRows.map((account) => account.id);
  const skip = (account: { displayName: string; id: string }, cause?: unknown) =>
    skipUnavailableContextConnection(
      new ContextConnectionUnavailableError({ ...account, provider }, cause),
      versionId,
      options,
    );
  for (const accountId of providerAccountIds) {
    const account = accountsById.get(accountId);
    if (!account?.encryptedCredentials) {
      console.error(
        JSON.stringify(
          customMcpRuntimeAccountSkippedEvent({
            accountId,
            investigationVersionId: versionId,
            reason: account ? "credentials_missing" : "account_missing",
          }),
        ),
      );
      continue;
    }
    const decryptedCredentials = decryptCredentials<Record<string, unknown>>(
      account.encryptedCredentials,
    );

    if (provider === "linear") {
      let credentials: LinearOAuthCredentials;
      try {
        credentials = parseLinearOAuthCredentials(decryptedCredentials);
      } catch (error) {
        console.error(
          JSON.stringify(
            customMcpTokenRefreshFailureEvent({
              ...account,
              errorType: "LegacyLinearCredentials",
              investigationVersionId: versionId,
            }),
          ),
        );
        skip(account, error);
        continue;
      }

      if (linearAccessTokenNeedsRefresh(credentials)) {
        try {
          credentials = await refreshLinearOAuthCredentials({
            clientId: account.metadata.clientId,
            credentials,
          });
        } catch (error) {
          console.error(
            JSON.stringify(
              customMcpTokenRefreshFailureEvent({
                ...account,
                errorType: error instanceof Error ? error.name : "UnknownError",
                investigationVersionId: versionId,
              }),
            ),
          );
          skip(account, error);
          continue;
        }
        const updated = await getDatabase()
          .update(integrationAccounts)
          .set({
            encryptedCredentials: encryptCredentials(credentials),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(integrationAccounts.id, account.id),
              eq(integrationAccounts.organizationId, config.organizationId),
              eq(integrationAccounts.provider, "linear"),
            ),
          )
          .returning({ id: integrationAccounts.id });
        if (updated.length === 0) {
          console.error(
            JSON.stringify(
              customMcpCredentialUpdateFailureEvent({
                accountId: account.id,
                investigationVersionId: versionId,
              }),
            ),
          );
        }
      }
      connections.push({
        accessToken: credentials.accessToken,
        accountId: account.id,
        displayName: account.displayName,
        mcpUrl: LINEAR_READONLY_MCP_URL,
      });
      continue;
    }

    const credentials = parseCustomMcpCredentials(decryptedCredentials);

    // Both auth types carry the connection's tool list.
    const toolAccess = provider === "custom_mcp"
      ? { allowedTools: customMcpAllowedTools(account.metadata) }
      : {};

    if (credentials.authType === "api_token") {
      connections.push({
        accessToken: credentials.apiToken,
        accountId: account.id,
        ...toolAccess,
        displayName: account.displayName,
        mcpUrl: credentials.mcpUrl,
      });
      continue;
    }

    let oauth: Awaited<ReturnType<typeof refreshCustomMcpOAuth>>;
    try {
      oauth = await refreshCustomMcpOAuth({
        mcpUrl: credentials.mcpUrl,
        oauth: credentials.oauth,
        redirectUrl: mcpOAuthRedirectUrl(provider),
      });
    } catch (error) {
      const failure =
        error instanceof McpOAuthRefreshError ? error.cause ?? error : error;
      const code = (failure as { code?: unknown } | null)?.code;
      const errorType =
        failure instanceof Error
          ? typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)
            ? `${failure.name} (${code})`
            : failure.name
          : "UnknownError";
      console.error(
        JSON.stringify(
          customMcpTokenRefreshFailureEvent({
            ...account,
            errorType,
            investigationVersionId: versionId,
          }),
        ),
      );
      skip(account, error);
      continue;
    }
    const accessToken = oauth.tokens?.access_token;
    if (!accessToken) {
      console.error(
        JSON.stringify(
          customMcpTokenRefreshFailureEvent({
            ...account,
            errorType: "MissingAccessToken",
            investigationVersionId: versionId,
          }),
        ),
      );
      skip(account);
      continue;
    }
    if (oauth === credentials.oauth) {
      console.info(
        JSON.stringify(
          customMcpTokenReuseEvent({
            accountId: account.id,
            investigationVersionId: versionId,
          }),
        ),
      );
    } else {
      const updated = await getDatabase()
        .update(integrationAccounts)
        .set({
          encryptedCredentials: encryptCredentials({
            authType: "oauth",
            mcpUrl: credentials.mcpUrl,
            oauth,
          }),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(integrationAccounts.id, account.id),
            eq(integrationAccounts.organizationId, config.organizationId),
            eq(integrationAccounts.provider, provider),
          ),
        )
        .returning({ id: integrationAccounts.id });
      if (updated.length === 0) {
        console.error(
          JSON.stringify(
            customMcpCredentialUpdateFailureEvent({
              accountId: account.id,
              investigationVersionId: versionId,
            }),
          ),
        );
      } else {
        console.info(
          JSON.stringify(
            customMcpTokenRefreshSuccessEvent({
              accountId: account.id,
              investigationVersionId: versionId,
            }),
          ),
        );
      }
    }
    connections.push({
      accessToken,
      accountId: account.id,
      ...toolAccess,
      displayName: account.displayName,
      mcpUrl: credentials.mcpUrl,
    });
  }

  if (connections.length > 0) {
    console.info(
      JSON.stringify(
        customMcpConnectionsLoadedEvent({
          accountIds: connections.map((connection) => connection.accountId),
          investigationVersionId: versionId,
        }),
      ),
    );
  }
  return connections;
}

export function getRuntimeCustomMcpConnections(
  versionId: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeCustomMcpConnection[]> {
  return getRuntimeMcpConnections(versionId, "custom_mcp", options);
}

export async function getRuntimeDash0Connections(
  scope: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeDash0Connection[]> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config) return [];
  const triggerAccountId =
    config.trigger === "dash0_alert"
      ? config.triggerConfig.integrationAccountId
      : null;
  const accountIds = [
    ...new Set([
      ...config.contextAccountIds,
      ...(triggerAccountId ? [triggerAccountId] : []),
    ]),
  ];
  if (accountIds.length === 0) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "dash0"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, accountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeDash0Connection[] = [];

  for (const accountId of accountIds) {
    const account = accountsById.get(accountId);
    if (!account) continue;
    const connection = await loadContextConnection(
      { ...account, provider: "dash0" },
      versionId,
      options,
      () => withIntegrationAccountCredentialLease({
        allowedStatuses: ["connected"],
        integrationAccountId: account.id,
        operation: async (encryptedCredentials) => {
          const credentials = parseDash0Credentials(
            decryptCredentials<Record<string, unknown>>(encryptedCredentials),
          );
          const oauth = await refreshCustomMcpOAuth({
            mcpUrl: credentials.mcpUrl,
            oauth: credentials.oauth,
            redirectUrl: mcpOAuthRedirectUrl("dash0"),
          });
          const accessToken = oauth.tokens?.access_token;
          if (!accessToken) throw new McpOAuthRefreshError(true);
          return {
            ...(oauth === credentials.oauth
              ? {}
              : {
                  encryptedCredentials: encryptCredentials({
                    ...credentials,
                    oauth,
                  }),
                }),
            value: {
              accessToken,
              accountId: account.id,
              displayName: account.displayName,
              mcpUrl: credentials.mcpUrl,
            },
          };
        },
        organizationId: config.organizationId,
        provider: "dash0",
      }),
    );
    if (connection) connections.push(connection);
  }

  return connections;
}

export async function getRuntimePostHogConnections(
  scope: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimePostHogConnection[]> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config) return [];
  const accountIds = [...new Set(config.contextAccountIds)];
  if (accountIds.length === 0) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "posthog"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, accountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimePostHogConnection[] = [];

  for (const accountId of accountIds) {
    const account = accountsById.get(accountId);
    if (!account) continue;
    const connection = await loadContextConnection(
      { ...account, provider: "posthog" },
      versionId,
      options,
      () => withIntegrationAccountCredentialLease({
        allowedStatuses: ["connected"],
        integrationAccountId: account.id,
        operation: async (encryptedCredentials) => {
          const credentials = parsePostHogCredentials(
            decryptCredentials<Record<string, unknown>>(encryptedCredentials),
          );
          const tokenIssuedAt = Date.now();
          const oauth = await refreshCustomMcpOAuth({
            mcpUrl: credentials.mcpUrl,
            oauth: credentials.oauth,
            redirectUrl: mcpOAuthRedirectUrl("posthog"),
          });
          const accessToken = oauth.tokens?.access_token;
          if (!accessToken) throw new McpOAuthRefreshError(true);
          return {
            ...(oauth === credentials.oauth
              ? {}
              : {
                  encryptedCredentials: encryptCredentials({
                    ...credentials,
                    oauth,
                    tokenIssuedAt,
                  }),
                }),
            // Investigations only read, even on a read-write connection.
            value: {
              accessToken,
              accountId: account.id,
              displayName: account.displayName,
              mcpUrl: POSTHOG_MCP_URL,
            },
          };
        },
        organizationId: config.organizationId,
        provider: "posthog",
      }),
    );
    if (connection) connections.push(connection);
  }

  return connections;
}

export async function getRuntimeCloudflareConnections(
  scope: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeCloudflareConnection[]> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config) return [];
  const accountIds = [...new Set(config.contextAccountIds)];
  if (accountIds.length === 0) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      metadata: integrationAccounts.metadata,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "cloudflare"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, accountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeCloudflareConnection[] = [];

  for (const accountId of accountIds) {
    const account = accountsById.get(accountId);
    if (!account) continue;
    const cloudflareAccounts = cloudflareAccountsSchema.safeParse(
      (account.metadata as Record<string, unknown> | null)?.accounts,
    );
    const connection = await loadContextConnection(
      { ...account, provider: "cloudflare" },
      versionId,
      options,
      () => withIntegrationAccountCredentialLease({
        allowedStatuses: ["connected"],
        integrationAccountId: account.id,
        operation: async (encryptedCredentials) => {
          const credentials = parseCloudflareCredentials(
            decryptCredentials<Record<string, unknown>>(encryptedCredentials),
          );
          const oauth = withCloudflareGrantScope(
            credentials.oauth,
            await refreshCustomMcpOAuth({
              mcpUrl: credentials.mcpUrl,
              oauth: credentials.oauth,
              redirectUrl: mcpOAuthRedirectUrl("cloudflare"),
            }),
          );
          const accessToken = oauth.tokens?.access_token;
          if (!accessToken) throw new McpOAuthRefreshError(true);
          assertCloudflareReadOnlyGrant(oauth.tokens);
          return {
            ...(oauth === credentials.oauth
              ? {}
              : {
                  encryptedCredentials: encryptCredentials({
                    ...credentials,
                    oauth,
                  }),
                }),
            value: {
              accessToken,
              accountId: account.id,
              accounts: cloudflareAccounts.success ? cloudflareAccounts.data : [],
              displayName: account.displayName,
              mcpUrl: credentials.mcpUrl,
            },
          };
        },
        organizationId: config.organizationId,
        provider: "cloudflare",
      }),
    );
    if (connection) connections.push(connection);
  }

  return connections;
}

export async function getRuntimeRailwayConnections(
  scope: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeRailwayConnection[]> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config) return [];
  const accountIds = [...new Set(config.contextAccountIds)];
  if (accountIds.length === 0) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      metadata: integrationAccounts.metadata,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "railway"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, accountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeRailwayConnection[] = [];

  for (const accountId of accountIds) {
    const account = accountsById.get(accountId);
    if (!account) continue;
    const workspaces = railwayWorkspacesSchema.safeParse(
      (account.metadata as Record<string, unknown> | null)?.workspaces,
    );
    const connection = await loadContextConnection(
      { ...account, provider: "railway" },
      versionId,
      options,
      () => withIntegrationAccountCredentialLease({
        allowedStatuses: ["connected"],
        integrationAccountId: account.id,
        operation: async (encryptedCredentials) => {
          const credentials = parseRailwayCredentials(
            decryptCredentials<Record<string, unknown>>(encryptedCredentials),
          );
          const oauth = withRailwayGrantScope(
            credentials.oauth,
            await refreshCustomMcpOAuth({
              mcpUrl: RAILWAY_API_ORIGIN,
              resourceIndicator: RAILWAY_RESOURCE_INDICATOR,
              oauth: credentials.oauth,
              redirectUrl: mcpOAuthRedirectUrl("railway"),
            }),
          );
          const accessToken = oauth.tokens?.access_token;
          if (!accessToken) throw new McpOAuthRefreshError(true);
          assertRailwayGrant(oauth.tokens);
          return {
            ...(oauth === credentials.oauth
              ? {}
              : {
                  encryptedCredentials: encryptCredentials({
                    ...credentials,
                    oauth,
                    tokenIssuedAt: Date.now(),
                  }),
                }),
            value: {
              accessLevel: credentials.accessLevel,
              accessToken,
              accountId: account.id,
              displayName: account.displayName,
              workspaces: workspaces.success ? workspaces.data : [],
            },
          };
        },
        organizationId: config.organizationId,
        provider: "railway",
      }),
    );
    if (connection) connections.push(connection);
  }

  return connections;
}

export async function getRuntimeLinearConnection(
  versionId: ContextScope,
  accountId?: string,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeCustomMcpConnection | null> {
  return (
    await getRuntimeMcpConnections(versionId, "linear", {
      ...options,
      selectedAccountId: accountId,
    })
  )[0] ?? null;
}
export type RuntimeClickStackConnection = {
  authType: "access_key";
  accessKey: string;
  mcpUrl: string;
} | {
  authType: "oauth";
  accessToken: string;
  mcpUrl: string;
  serviceId: string;
};

const sentryCredentialsSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.string().nullable().optional(),
  installationId: z.uuid(),
});

const sentryAuthorizationSchema = z.object({
  token: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.string().nullable().optional(),
});

export class SentryRefreshHttpError extends Error {
  constructor(readonly httpStatus: number) {
    super("Unable to refresh Sentry access");
    this.name = "SentryRefreshHttpError";
  }
}

export type SentryConnectionFailureKind =
  | "http"
  | "invalid_response"
  | "network"
  | "timeout";

export interface SentryConnectionFailureDiagnostics {
  errorCode: string;
  failureKind: SentryConnectionFailureKind;
  httpStatus?: number;
  requestDurationMs: number;
  retryable: boolean;
}

export class SentryConnectionUnavailableError extends Error {
  readonly errorCode: string;
  readonly failureKind: SentryConnectionFailureKind;
  readonly httpStatus?: number;
  readonly requestDurationMs: number;
  readonly retryable: boolean;

  constructor(
    diagnostics: SentryConnectionFailureDiagnostics,
    cause: unknown,
  ) {
    super("Unable to refresh Sentry access", { cause });
    this.name = "SentryConnectionUnavailableError";
    this.errorCode = diagnostics.errorCode;
    this.failureKind = diagnostics.failureKind;
    this.httpStatus = diagnostics.httpStatus;
    this.requestDurationMs = diagnostics.requestDurationMs;
    this.retryable = diagnostics.retryable;
  }
}

function nestedErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("cause" in error)) return undefined;
  const cause = error.cause;
  if (!cause || typeof cause !== "object" || !("code" in cause)) return undefined;
  return typeof cause.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,99}$/u.test(cause.code)
    ? cause.code
    : undefined;
}

export function sentryConnectionFailureDiagnostics(
  error: unknown,
  requestDurationMs: number,
): SentryConnectionFailureDiagnostics {
  if (error instanceof SentryRefreshHttpError) {
    return {
      errorCode: error.name,
      failureKind: "http",
      httpStatus: error.httpStatus,
      requestDurationMs,
      retryable:
        error.httpStatus === 408 ||
        error.httpStatus === 429 ||
        error.httpStatus >= 500,
    };
  }

  const errorCode =
    nestedErrorCode(error) ??
    (error instanceof Error ? error.name : typeof error);
  if (
    errorCode === "TimeoutError" ||
    errorCode === "AbortError" ||
    errorCode === "ETIMEDOUT" ||
    errorCode === "UND_ERR_CONNECT_TIMEOUT"
  ) {
    return {
      errorCode,
      failureKind: "timeout",
      requestDurationMs,
      retryable: true,
    };
  }
  if (error instanceof SyntaxError || error instanceof z.ZodError) {
    return {
      errorCode,
      failureKind: "invalid_response",
      requestDurationMs,
      retryable: true,
    };
  }
  return {
    errorCode,
    failureKind: "network",
    requestDurationMs,
    retryable: true,
  };
}

const sentryTriggerConfigSchema = z.object({
  integrationAccountId: z.uuid(),
  projectIds: z.array(z.string().min(1)),
});

export type SentryCredentials = z.infer<typeof sentryCredentialsSchema>;

// Sentry App access tokens expire after a few hours. Returns the stored
// credentials, refreshed first when they are close to expiry, or null when
// the account stopped being connected.
export async function freshSentryCredentials(input: {
  encryptedCredentials: string;
  integrationAccountId: string;
  organizationId: string;
}): Promise<SentryCredentials | null> {
  const credentials = sentryCredentialsSchema.parse(
    decryptCredentials<Record<string, unknown>>(input.encryptedCredentials),
  );
  const expiresAt = credentials.expiresAt
    ? Date.parse(credentials.expiresAt)
    : Number.POSITIVE_INFINITY;
  if (Number.isFinite(expiresAt) && expiresAt > Date.now() + 60_000) {
    return credentials;
  }
  const clientId = process.env.SENTRY_CLIENT_ID;
  const clientSecret = process.env.SENTRY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Sentry App credentials are not configured");
  }
  try {
    return await withIntegrationAccountCredentialLease({
      allowedStatuses: ["connected"],
      integrationAccountId: input.integrationAccountId,
      operation: async (encryptedCredentials) => {
        const current = sentryCredentialsSchema.parse(
          decryptCredentials<Record<string, unknown>>(encryptedCredentials),
        );
        const currentExpiresAt = current.expiresAt
          ? Date.parse(current.expiresAt)
          : Number.POSITIVE_INFINITY;
        if (
          Number.isFinite(currentExpiresAt) &&
          currentExpiresAt > Date.now() + 60_000
        ) {
          return { value: current };
        }

        const requestStartedAt = Date.now();
        let refreshed: z.infer<typeof sentryAuthorizationSchema>;
        try {
          const response = await requestSentryTokenRefresh({
            clientId,
            clientSecret,
            installationId: current.installationId,
            refreshToken: current.refreshToken,
          });
          if (!response.ok) {
            throw new SentryRefreshHttpError(response.status);
          }
          refreshed = sentryAuthorizationSchema.parse(await response.json());
        } catch (error) {
          throw new SentryConnectionUnavailableError(
            sentryConnectionFailureDiagnostics(
              error,
              Date.now() - requestStartedAt,
            ),
            error,
          );
        }
        const nextCredentials = {
          accessToken: refreshed.token,
          refreshToken: refreshed.refreshToken,
          expiresAt: refreshed.expiresAt ?? null,
          installationId: current.installationId,
        };
        return {
          encryptedCredentials: encryptCredentials(nextCredentials),
          status: "connected" as const,
          value: nextCredentials,
        };
      },
      organizationId: input.organizationId,
      provider: "sentry",
      statusOnError: (error) =>
        error instanceof SentryConnectionUnavailableError &&
          error.httpStatus !== undefined &&
          [400, 401, 403].includes(error.httpStatus)
          ? "error"
          : undefined,
    });
  } catch (error) {
    const diagnostics =
      error instanceof SentryConnectionUnavailableError
        ? {
            errorCode: error.errorCode,
            failureKind: error.failureKind,
            ...(error.httpStatus === undefined
              ? {}
              : { httpStatus: error.httpStatus }),
            requestDurationMs: error.requestDurationMs,
            retryable: error.retryable,
          }
        : {
            errorCode: error instanceof Error ? error.name : typeof error,
            failureKind: "internal",
            retryable: false,
          };
    console.error(
      JSON.stringify({
        event: "sentry_token_refresh_failed",
        ...diagnostics,
        integrationAccountId: input.integrationAccountId,
      }),
    );
    if (error instanceof SentryConnectionUnavailableError) throw error;
    throw new Error("Unable to refresh Sentry access", { cause: error });
  }
}

export async function getRuntimeSentryConnection(
  scope: ContextScope,
  investigationInput?: InvestigationInput,
): Promise<RuntimeSentryConnection | null> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config) return null;

  const sentryTrigger =
    config.trigger === "sentry_issue"
      ? sentryTriggerConfigSchema.safeParse(config.triggerConfig)
      : null;
  const triggerAccountId = sentryTrigger?.success
    ? sentryTrigger.data.integrationAccountId
    : null;
  const candidateAccountIds = triggerAccountId
    ? [triggerAccountId]
    : config.contextAccountIds;
  if (candidateAccountIds.length === 0) return null;

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
      metadata: integrationAccounts.metadata,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "sentry"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, candidateAccountIds),
      ),
    )
    .limit(1);
  const account = accountRows[0];
  if (!account?.encryptedCredentials) return null;

  const organizationSlug = z
    .string()
    .min(1)
    .parse(account.metadata.organizationSlug);
  const credentials = await freshSentryCredentials({
    encryptedCredentials: account.encryptedCredentials,
    integrationAccountId: account.id,
    organizationId: config.organizationId,
  });
  if (!credentials) return null;

  let projectSlug: string | undefined;
  const projectId = investigationInput?.attributes?.projectId;
  if (investigationInput?.provider === "sentry") {
    if (
      typeof projectId !== "string" ||
      (sentryTrigger?.success &&
        !sentryTrigger.data.projectIds.includes(projectId))
    ) {
      return null;
    }
    const resourceRows = await getDatabase()
      .select({ metadata: integrationResources.metadata })
      .from(integrationResources)
      .where(
        and(
          eq(integrationResources.integrationAccountId, account.id),
          eq(integrationResources.kind, "sentry_project"),
          eq(integrationResources.externalId, projectId),
          eq(integrationResources.available, true),
        ),
      )
      .limit(1);
    const parsedSlug = z
      .string()
      .min(1)
      .safeParse(resourceRows[0]?.metadata.slug);
    if (!parsedSlug.success) {
      console.error(
        JSON.stringify({
          event: "sentry_project_slug_missing",
          integrationAccountId: account.id,
          projectId,
          versionId,
        }),
      );
      return null;
    }
    projectSlug = parsedSlug.data;
  }

  const path = projectSlug
    ? `/mcp/${encodeURIComponent(organizationSlug)}/${encodeURIComponent(projectSlug)}`
    : `/mcp/${encodeURIComponent(organizationSlug)}`;
  const mcpUrl = new URL(path, "https://mcp.sentry.dev");
  mcpUrl.searchParams.set("skills", "inspect");
  return {
    accessToken: credentials.accessToken,
    mcpUrl: mcpUrl.toString(),
    organizationSlug,
    ...(projectSlug ? { projectSlug } : {}),
  };
}

export async function getRuntimeDatadogConnection(
  scope: ContextScope,
): Promise<RuntimeDatadogConnection | null> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return null;

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "datadog"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    )
    .limit(1);
  const encrypted = accountRows[0]?.encryptedCredentials;
  if (!encrypted) return null;

  const decrypted = decryptCredentials<Record<string, unknown>>(encrypted);
  const apiKeyCredentials = z
    .object({
      authType: z.literal("api_keys"),
      apiKey: z.string().min(1),
      applicationKey: z.string().min(1),
      mcpUrl: z.string().url(),
      site: z.string().min(1),
    })
    .safeParse(decrypted);
  if (apiKeyCredentials.success) {
    const site = getDatadogSite(apiKeyCredentials.data.site);
    return {
      authType: "api_keys",
      apiKey: apiKeyCredentials.data.apiKey,
      applicationKey: apiKeyCredentials.data.applicationKey,
      datacenter: site.name,
      mcpUrl: site.mcpUrl,
      site: site.id,
    };
  }

  const credentials = z
    .object({
      accessToken: z.string().min(1),
      refreshToken: z.string().min(1),
      expiresAt: z.number().positive(),
      clientId: z.string().min(1),
      datacenter: z.string().min(1).optional(),
      mcpUrl: z.string().url(),
      oauthResource: z.string().url().optional(),
      tokenType: z.string().min(1),
      scope: z.string(),
      site: z.string().min(1).optional(),
      tokenUrl: z.string().url().optional(),
    })
    .parse(decrypted);
  const site = getDatadogSite(credentials.site);
  const connection = (accessToken: string): RuntimeDatadogConnection => ({
    authType: "oauth",
    accessToken,
    datacenter: site.name,
    mcpUrl: site.mcpUrl,
    site: site.id,
  });
  if (credentials.expiresAt > Date.now() + 60_000) {
    return connection(credentials.accessToken);
  }

  const response = await fetch(
    credentials.tokenUrl ??
      "https://app.datadoghq.com/api/v2/oauth2/token",
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        grant_type: "refresh_token",
        refresh_token: credentials.refreshToken,
        resource: credentials.oauthResource ?? DATADOG_OAUTH_RESOURCE,
      }),
    },
  );
  if (!response.ok) throw new Error("Unable to refresh Datadog access");
  const refreshed = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      token_type: z.string().min(1),
      expires_in: z.number().positive(),
      scope: z.string().optional(),
    })
    .parse(await response.json());
  const nextCredentials = {
    ...credentials,
    accessToken: refreshed.access_token,
    refreshToken: refreshed.refresh_token ?? credentials.refreshToken,
    tokenType: refreshed.token_type,
    expiresAt: Date.now() + refreshed.expires_in * 1_000,
    scope: refreshed.scope ?? credentials.scope,
    datacenter: site.name,
    mcpUrl: site.mcpUrl,
    oauthResource: credentials.oauthResource ?? DATADOG_OAUTH_RESOURCE,
    site: site.id,
  };
  await getDatabase()
    .update(integrationAccounts)
    .set({
      encryptedCredentials: encryptCredentials(nextCredentials),
      updatedAt: new Date(),
    })
    .where(eq(integrationAccounts.id, accountRows[0]!.id));
  return connection(nextCredentials.accessToken);
}

export async function getRuntimeAxiomConnection(
  versionId: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeAxiomConnection | null> {
  const [connection] = await getRuntimeMcpConnections(versionId, "axiom", options);
  return connection
    ? { accessToken: connection.accessToken, mcpUrl: connection.mcpUrl }
    : null;
}

export async function getRuntimeUpstashConnection(
  scope: ContextScope,
): Promise<RuntimeUpstashConnection | null> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return null;

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "upstash"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    )
    .limit(1);
  const account = accountRows[0];
  if (!account?.encryptedCredentials) return null;

  const credentials = parseUpstashCredentials(
    decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
  );
  return {
    accountId: account.id,
    apiKey: credentials.apiKey,
    displayName: account.displayName,
    email: credentials.email,
  };
}

export async function getRuntimeGrafanaConnections(
  scope: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeGrafanaConnection[]> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "grafana"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeGrafanaConnection[] = [];
  for (const accountId of new Set(config.contextAccountIds)) {
    const account = accountsById.get(accountId);
    if (!account) continue;
    const connection = await loadContextConnection(
      { ...account, provider: "grafana" },
      versionId,
      options,
      () => withIntegrationAccountCredentialLease<RuntimeGrafanaConnection>({
        allowedStatuses: ["connected"],
        integrationAccountId: account.id,
        operation: async (encryptedCredentials) => {
          const credentials = parseGrafanaCredentials(
            decryptCredentials<Record<string, unknown>>(encryptedCredentials),
          );
          if (credentials.authType === "service_account") {
            return {
              value: {
                accountId: account.id,
                authType: "service_account" as const,
                displayName: account.displayName,
                grafanaUrl: credentials.grafanaUrl,
                serviceAccountToken: credentials.serviceAccountToken,
              },
            };
          }
          const oauth = await refreshCustomMcpOAuth({
            mcpUrl: credentials.mcpUrl,
            oauth: credentials.oauth,
            redirectUrl: mcpOAuthRedirectUrl("grafana"),
          });
          const accessToken = oauth.tokens?.access_token;
          if (!accessToken) throw new McpOAuthRefreshError(true);
          return {
            ...(oauth === credentials.oauth
              ? {}
              : {
                  encryptedCredentials: encryptCredentials({
                    ...credentials,
                    oauth,
                  }),
                }),
            value: {
              accessToken,
              accountId: account.id,
              authType: "oauth" as const,
              displayName: account.displayName,
              mcpUrl: credentials.mcpUrl,
            },
          };
        },
        organizationId: config.organizationId,
        provider: "grafana",
      }),
    );
    if (connection) connections.push(connection);
  }
  return connections;
}

// Honeycomb teams in scope, read through each team's regional MCP server
// with its management API key.
export async function getRuntimeHoneycombConnections(
  scope: ContextScope,
): Promise<RuntimeHoneycombConnection[]> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "honeycomb"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const connections: RuntimeHoneycombConnection[] = [];
  for (const account of accountRows) {
    if (!account.encryptedCredentials) continue;
    const credentials = parseHoneycombCredentials(
      decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
    );
    connections.push({
      accountId: account.id,
      displayName: account.displayName,
      keyId: credentials.keyId,
      keySecret: credentials.keySecret,
      mcpUrl: credentials.mcpUrl,
    });
  }
  return connections;
}

export async function getRuntimeLangfuseConnections(
  scope: ContextScope,
): Promise<RuntimeLangfuseConnection[]> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "langfuse"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeLangfuseConnection[] = [];
  for (const accountId of config.contextAccountIds) {
    const account = accountsById.get(accountId);
    if (!account?.encryptedCredentials) continue;
    const credentials = parseLangfuseCredentials(
      decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
    );
    connections.push({
      accountId: account.id,
      baseUrl: credentials.baseUrl,
      displayName: account.displayName,
      projectId: credentials.projectId,
      publicKey: credentials.publicKey,
      secretKey: credentials.secretKey,
    });
  }
  return connections;
}

export async function getRuntimeBraintrustConnections(
  scope: ContextScope,
): Promise<RuntimeBraintrustConnection[]> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "braintrust"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeBraintrustConnection[] = [];
  for (const accountId of config.contextAccountIds) {
    const account = accountsById.get(accountId);
    if (!account?.encryptedCredentials) continue;
    const credentials = parseBraintrustCredentials(
      decryptCredentials<Record<string, unknown>>(account.encryptedCredentials),
    );
    connections.push({
      accountId: account.id,
      apiKey: credentials.apiKey,
      apiUrl: credentials.apiUrl,
      displayName: account.displayName,
      orgId: credentials.orgId,
      orgName: credentials.orgName,
    });
  }
  return connections;
}

export async function getRuntimeSupabaseConnections(
  scope: ContextScope,
  options: ContextConnectionLoadOptions = {},
): Promise<RuntimeSupabaseConnection[]> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return [];

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      displayName: integrationAccounts.displayName,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "supabase"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    );
  const accountsById = new Map(accountRows.map((account) => [account.id, account]));
  const connections: RuntimeSupabaseConnection[] = [];
  for (const accountId of config.contextAccountIds) {
    const account = accountsById.get(accountId);
    if (!account) continue;
    const connection = await loadContextConnection(
      { ...account, provider: "supabase" },
      versionId,
      options,
      () => withIntegrationAccountCredentialLease({
        allowedStatuses: ["connected"],
        integrationAccountId: account.id,
        operation: async (encryptedCredentials) => {
          const credentials = parseSupabaseCredentials(
            decryptCredentials<Record<string, unknown>>(encryptedCredentials),
          );
          const oauth = await refreshCustomMcpOAuth({
            mcpUrl: credentials.mcpUrl,
            oauth: credentials.oauth,
            redirectUrl: mcpOAuthRedirectUrl("supabase"),
          });
          const accessToken = oauth.tokens?.access_token;
          if (!accessToken) throw new McpOAuthRefreshError(true);
          return {
            ...(oauth === credentials.oauth
              ? {}
              : {
                  encryptedCredentials: encryptCredentials({
                    ...credentials,
                    oauth,
                  }),
                }),
            value: {
              accessMode: credentials.accessMode,
              accessToken,
              accountId: account.id,
              displayName: account.displayName,
              mcpUrl: credentials.mcpUrl,
              projectRef: credentials.projectRef,
            },
          };
        },
        organizationId: config.organizationId,
        provider: "supabase",
      }),
    );
    if (connection) connections.push(connection);
  }
  return connections;
}

export async function getRuntimeSlackConnection(
  scope: ContextScope,
): Promise<RuntimeSlackConnection | null> {
  const versionId = contextScopeId(scope);
  const config = await contextConfig(scope);
  if (!config?.contextResourceIds.length) return null;

  const resourceRows = await getDatabase()
    .select({
      id: integrationResources.id,
      accountId: integrationAccounts.id,
      accountStatus: integrationAccounts.status,
      available: integrationResources.available,
      displayName: integrationResources.displayName,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
      externalId: integrationResources.externalId,
      kind: integrationResources.kind,
      provider: integrationAccounts.provider,
    })
    .from(integrationResources)
    .innerJoin(
      integrationAccounts,
      eq(integrationAccounts.id, integrationResources.integrationAccountId),
    )
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        inArray(integrationResources.id, config.contextResourceIds),
      ),
    );
  if (resourceRows.length !== config.contextResourceIds.length) return null;

  const slackResourceRows = resourceRows.filter(
    (resource) =>
      resource.provider === "slack" && resource.kind === "slack_channel",
  );
  if (
    slackResourceRows.length === 0 ||
    slackResourceRows.some(
      (resource) =>
        resource.accountStatus !== "connected" || !resource.available,
    )
  ) {
    return null;
  }

  const accountIds = new Set(
    slackResourceRows.map((resource) => resource.accountId),
  );
  if (accountIds.size !== 1) {
    throw new Error("Slack context channels must belong to one workspace");
  }
  const firstResource = slackResourceRows[0];
  if (!firstResource?.encryptedCredentials) return null;
  const credentials = z
    .object({ userAccessToken: z.string().min(1) })
    .safeParse(
      decryptCredentials<Record<string, unknown>>(
        firstResource.encryptedCredentials,
      ),
    );
  if (!credentials.success) {
    console.error(
      JSON.stringify({
        event: "slack_context_credentials_invalid",
        versionId,
      }),
    );
    return null;
  }

  const resourcesById = new Map(
    slackResourceRows.map((resource) => [resource.id, resource]),
  );
  const selectedSlackResourceIds = config.contextResourceIds.filter((id) =>
    resourcesById.has(id),
  );
  return {
    accountId: firstResource.accountId,
    channels: selectedSlackResourceIds.map((resourceId) => {
      const resource = resourcesById.get(resourceId)!;
      return { id: resource.externalId, name: resource.displayName };
    }),
    userAccessToken: credentials.data.userAccessToken,
  };
}

export async function getRuntimeClickStackConnection(
  scope: ContextScope,
): Promise<RuntimeClickStackConnection | null> {
  const config = await contextConfig(scope);
  if (!config?.contextAccountIds.length) return null;

  const accountRows = await getDatabase()
    .select({
      id: integrationAccounts.id,
      encryptedCredentials: integrationAccounts.encryptedCredentials,
    })
    .from(integrationAccounts)
    .where(
      and(
        eq(integrationAccounts.organizationId, config.organizationId),
        eq(integrationAccounts.provider, "clickstack"),
        eq(integrationAccounts.status, "connected"),
        inArray(integrationAccounts.id, config.contextAccountIds),
      ),
    )
    .limit(1);
  const encrypted = accountRows[0]?.encryptedCredentials;
  if (!encrypted) return null;

  const credentials = z.discriminatedUnion("authType", [
    z.object({
      authType: z.literal("access_key"),
      accessKey: z.string().min(1),
      mcpUrl: z.string().url(),
    }),
    z.object({
      authType: z.literal("oauth"),
      accessToken: z.string().min(1),
      clientId: z.string().min(1),
      expiresAt: z.number().positive(),
      mcpUrl: z.literal(CLICKSTACK_CLOUD_MCP_URL),
      refreshToken: z.string().min(1).optional(),
      scope: z.string().optional(),
      serviceId: z.uuid(),
      tokenType: z.string().min(1),
    }),
  ]).parse(decryptCredentials<Record<string, unknown>>(encrypted));

  if (credentials.authType === "access_key") {
    return {
      authType: "access_key",
      accessKey: credentials.accessKey,
      mcpUrl: normalizeClickStackMcpUrl(credentials.mcpUrl),
    };
  }

  const connection = (accessToken: string): RuntimeClickStackConnection => ({
    authType: "oauth",
    accessToken,
    mcpUrl: CLICKSTACK_CLOUD_MCP_URL,
    serviceId: credentials.serviceId,
  });
  if (credentials.expiresAt > Date.now() + 60_000) {
    return connection(credentials.accessToken);
  }
  if (!credentials.refreshToken) {
    throw new Error("Reconnect ClickStack Cloud to renew access");
  }

  const response = await fetch(`${CLICKSTACK_CLOUD_OAUTH_ISSUER}/token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      grant_type: "refresh_token",
      refresh_token: credentials.refreshToken,
      resource: CLICKSTACK_CLOUD_OAUTH_RESOURCE,
    }),
  });
  if (!response.ok) {
    logClickStackTokenRefreshFailure(response.status);
    throw new Error("Unable to refresh ClickStack Cloud access");
  }
  const refreshed = z.object({
    access_token: z.string().min(1),
    expires_in: z.number().positive(),
    refresh_token: z.string().min(1).optional(),
    scope: z.string().optional(),
    token_type: z.string().min(1).default("Bearer"),
  }).parse(await response.json());
  const nextCredentials = {
    ...credentials,
    accessToken: refreshed.access_token,
    expiresAt: Date.now() + refreshed.expires_in * 1_000,
    refreshToken: refreshed.refresh_token ?? credentials.refreshToken,
    scope: refreshed.scope ?? credentials.scope,
    tokenType: refreshed.token_type,
  };
  await getDatabase()
    .update(integrationAccounts)
    .set({
      encryptedCredentials: encryptCredentials(nextCredentials),
      updatedAt: new Date(),
    })
    .where(eq(integrationAccounts.id, accountRows[0]!.id));
  return connection(nextCredentials.accessToken);
}

export async function beginInvestigation(
  agentId: string,
  input: InvestigationInput,
): Promise<BeginInvestigationResult> {
  const db = getDatabase();
  const payloadHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");

  return db.transaction(async (tx) => {
    const agentRows = await tx
      .select({
        id: agents.id,
        organizationId: agents.organizationId,
        activeVersionId: agents.activeVersionId,
      })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.enabled, true)))
      .limit(1);
    const agent = agentRows[0];

    if (!agent?.activeVersionId) {
      throw new Error("Agent is missing an active configuration");
    }

    const configRows = await tx
      .select({
        id: agentConfigVersions.id,
        agentId: agentConfigVersions.agentId,
        model: agentConfigVersions.model,
        prompt: agentConfigVersions.prompt,
        prMode: agentConfigVersions.prMode,
        createLinearTickets: agentConfigVersions.createLinearTickets,
        linearIssueTemplate: agentConfigVersions.linearIssueTemplate,
      })
      .from(agentConfigVersions)
      .where(eq(agentConfigVersions.id, agent.activeVersionId))
      .limit(1);
    const config = configRows[0];

    if (!config || config.agentId !== agent.id) {
      throw new Error("Agent configuration is invalid");
    }

    const activeProfiles = await tx
      .select({ id: runtimeProfiles.id })
      .from(instanceConfiguration)
      .innerJoin(
        runtimeProfiles,
        eq(runtimeProfiles.id, instanceConfiguration.activeRuntimeProfileId),
      )
      .where(eq(instanceConfiguration.id, "default"))
      .limit(1);
    const activeProfile = activeProfiles[0];
    if (!activeProfile) throw new InstanceRuntimeProfileError();

    const investigationId = randomUUID();
    const insertedReceipt = await tx
      .insert(webhookReceipts)
      .values({
        organizationId: agent.organizationId,
        provider: input.provider,
        externalEventId: input.externalEventId,
        investigationId,
        payloadHash,
      })
      .onConflictDoNothing({
        target: [webhookReceipts.provider, webhookReceipts.externalEventId],
      })
      .returning({ investigationId: webhookReceipts.investigationId });

    if (!insertedReceipt[0]) {
      const existing = await tx
        .select({ investigationId: webhookReceipts.investigationId })
        .from(webhookReceipts)
        .where(
          and(
            eq(webhookReceipts.provider, input.provider),
            eq(webhookReceipts.externalEventId, input.externalEventId),
          ),
        )
        .limit(1);

      if (!existing[0]) {
        throw new Error("Unable to resolve duplicate webhook receipt");
      }

      return {
        created: false,
        investigationId: existing[0].investigationId,
        runtimeProfileId: activeProfile.id,
        config: {
          ...config,
          organizationId: agent.organizationId,
        },
      };
    }

    await tx.insert(investigations).values({
      id: investigationId,
      organizationId: agent.organizationId,
      agentId: agent.id,
      agentConfigVersionId: config.id,
      runtimeProfileId: activeProfile.id,
      title: input.title,
      input,
    });

    return {
      created: true,
      investigationId,
      runtimeProfileId: activeProfile.id,
      config: {
        ...config,
        organizationId: agent.organizationId,
      },
    };
  });
}

// Linear agent sessions reuse tag mode's thread sessions: the team is the
// Linear workspace, the channel is the issue, and the thread is the agent
// session.
export async function beginSlackThreadInvestigation(input: {
  agentId: string;
  investigationInput: InvestigationInput;
  teamId: string;
  channelId: string;
  threadTimestamp: string;
}): Promise<BeginSlackThreadInvestigationResult> {
  const db = getDatabase();
  const payloadHash = createHash("sha256")
    .update(JSON.stringify(input.investigationInput))
    .digest("hex");

  return db.transaction(async (tx) => {
    const agentRows = await tx
      .select({
        id: agents.id,
        organizationId: agents.organizationId,
        activeVersionId: agents.activeVersionId,
      })
      .from(agents)
      .where(
        and(
          eq(agents.id, input.agentId),
          eq(agents.enabled, true),
          eq(agents.purpose, "slack_thread"),
        ),
      )
      .limit(1);
    const agent = agentRows[0];
    if (!agent?.activeVersionId) {
      throw new Error("Tag mode is missing an active configuration");
    }

    let sessionRows = await tx
      .select({
        id: slackInvestigationSessions.id,
        agentConfigVersionId: slackInvestigationSessions.agentConfigVersionId,
        runtimeProfileId: slackInvestigationSessions.runtimeProfileId,
      })
      .from(slackInvestigationSessions)
      .where(
        and(
          eq(slackInvestigationSessions.organizationId, agent.organizationId),
          eq(slackInvestigationSessions.agentId, agent.id),
          eq(slackInvestigationSessions.teamId, input.teamId),
          eq(slackInvestigationSessions.channelId, input.channelId),
          eq(slackInvestigationSessions.threadTimestamp, input.threadTimestamp),
        ),
      )
      .limit(1);

    if (!sessionRows[0]) {
      const activeProfiles = await tx
        .select({ id: runtimeProfiles.id })
        .from(instanceConfiguration)
        .innerJoin(
          runtimeProfiles,
          eq(runtimeProfiles.id, instanceConfiguration.activeRuntimeProfileId),
        )
        .where(eq(instanceConfiguration.id, "default"))
        .limit(1);
      const activeProfile = activeProfiles[0];
      if (!activeProfile) throw new InstanceRuntimeProfileError();
      const inserted = await tx
        .insert(slackInvestigationSessions)
        .values({
          organizationId: agent.organizationId,
          agentId: agent.id,
          agentConfigVersionId: agent.activeVersionId,
          runtimeProfileId: activeProfile.id,
          teamId: input.teamId,
          channelId: input.channelId,
          threadTimestamp: input.threadTimestamp,
        })
        .onConflictDoNothing()
        .returning({
          id: slackInvestigationSessions.id,
          agentConfigVersionId: slackInvestigationSessions.agentConfigVersionId,
          runtimeProfileId: slackInvestigationSessions.runtimeProfileId,
        });
      sessionRows = inserted.length > 0
        ? inserted
        : await tx
            .select({
              id: slackInvestigationSessions.id,
              agentConfigVersionId:
                slackInvestigationSessions.agentConfigVersionId,
              runtimeProfileId: slackInvestigationSessions.runtimeProfileId,
            })
            .from(slackInvestigationSessions)
            .where(
              and(
                eq(slackInvestigationSessions.organizationId, agent.organizationId),
                eq(slackInvestigationSessions.agentId, agent.id),
                eq(slackInvestigationSessions.teamId, input.teamId),
                eq(slackInvestigationSessions.channelId, input.channelId),
                eq(slackInvestigationSessions.threadTimestamp, input.threadTimestamp),
              ),
            )
            .limit(1);
    }
    let session = sessionRows[0];
    if (!session) throw new Error("Unable to create Slack investigation session");
    const configurationChanged =
      session.agentConfigVersionId !== agent.activeVersionId;
    if (configurationChanged) {
      await tx
        .update(slackInvestigationSessions)
        .set({
          agentConfigVersionId: agent.activeVersionId,
          updatedAt: new Date(),
        })
        .where(eq(slackInvestigationSessions.id, session.id));
      session = {
        ...session,
        agentConfigVersionId: agent.activeVersionId,
      };
    }

    const configRows = await tx
      .select({
        id: agentConfigVersions.id,
        agentId: agentConfigVersions.agentId,
        model: agentConfigVersions.model,
        prompt: agentConfigVersions.prompt,
        prMode: agentConfigVersions.prMode,
        createLinearTickets: agentConfigVersions.createLinearTickets,
        linearIssueTemplate: agentConfigVersions.linearIssueTemplate,
      })
      .from(agentConfigVersions)
      .where(eq(agentConfigVersions.id, session.agentConfigVersionId))
      .limit(1);
    const config = configRows[0];
    if (!config || config.agentId !== agent.id) {
      throw new Error("Tag mode configuration is invalid");
    }

    const investigationId = randomUUID();
    const insertedReceipt = await tx
      .insert(webhookReceipts)
      .values({
        organizationId: agent.organizationId,
        provider: input.investigationInput.provider,
        externalEventId: input.investigationInput.externalEventId,
        investigationId,
        payloadHash,
      })
      .onConflictDoNothing({
        target: [webhookReceipts.provider, webhookReceipts.externalEventId],
      })
      .returning({ investigationId: webhookReceipts.investigationId });

    if (!insertedReceipt[0]) {
      const existing = await tx
        .select({ investigationId: webhookReceipts.investigationId })
        .from(webhookReceipts)
        .where(
          and(
            eq(webhookReceipts.provider, input.investigationInput.provider),
            eq(
              webhookReceipts.externalEventId,
              input.investigationInput.externalEventId,
            ),
          ),
        )
        .limit(1);
      if (!existing[0]) throw new Error("Unable to resolve duplicate mention");
      return {
        created: false,
        configurationChanged,
        investigationId: existing[0].investigationId,
        slackInvestigationSessionId: session.id,
        runtimeProfileId: session.runtimeProfileId,
        config: { ...config, organizationId: agent.organizationId },
      };
    }

    await tx.insert(investigations).values({
      id: investigationId,
      organizationId: agent.organizationId,
      agentId: agent.id,
      agentConfigVersionId: config.id,
      runtimeProfileId: session.runtimeProfileId,
      executionMode: "slack_thread",
      slackInvestigationSessionId: session.id,
      title: input.investigationInput.title,
      input: input.investigationInput,
    });
    return {
      created: true,
      configurationChanged,
      investigationId,
      slackInvestigationSessionId: session.id,
      runtimeProfileId: session.runtimeProfileId,
      config: { ...config, organizationId: agent.organizationId },
    };
  });
}

export async function getSlackInvestigationSessionRuntime(sessionId: string) {
  const rows = await getDatabase()
    .select({
      sandboxSessionState: slackInvestigationSessions.sandboxSessionState,
      previousResponseId: slackInvestigationSessions.previousResponseId,
    })
    .from(slackInvestigationSessions)
    .where(eq(slackInvestigationSessions.id, sessionId))
    .limit(1);
  return rows[0] ?? null;
}

export interface SlackThreadSessionContext {
  // The trace cards and replies the session's other turns posted.
  postedTimestamps: string[];
  // The newest thread message a finished turn read, if any.
  readThrough: string | null;
}

// What a turn needs to tell which thread messages the session has not seen.
export async function getSlackThreadSessionContext(input: {
  investigationId: string;
  sessionId: string;
}): Promise<SlackThreadSessionContext> {
  const [sessions, turns] = await Promise.all([
    getDatabase()
      .select({ readThrough: slackInvestigationSessions.threadContextTimestamp })
      .from(slackInvestigationSessions)
      .where(eq(slackInvestigationSessions.id, input.sessionId))
      .limit(1),
    getDatabase()
      .select({
        slackMessageTimestamp: investigations.slackMessageTimestamp,
        slackThreadSnapshot: investigations.slackThreadSnapshot,
      })
      .from(investigations)
      .where(and(
        eq(investigations.slackInvestigationSessionId, input.sessionId),
        ne(investigations.id, input.investigationId),
      )),
  ]);
  return {
    postedTimestamps: turns.flatMap((turn) => [
      turn.slackMessageTimestamp,
      ...(turn.slackThreadSnapshot?.replies ?? []).map((reply) => reply.slackTimestamp),
    ]).filter((timestamp): timestamp is string => Boolean(timestamp)),
    readThrough: sessions[0]?.readThrough ?? null,
  };
}

export async function completeSlackThreadInvestigationTurn(input: {
  investigationId: string;
  sessionId: string;
  reportMarkdown: string;
  sandboxSessionState: Record<string, unknown>;
  previousResponseId?: string;
  // Set when the turn read the thread up to this message.
  threadContextTimestamp?: string;
}): Promise<void> {
  await getDatabase().transaction(async (tx) => {
    const sessions = await tx
      .update(slackInvestigationSessions)
      .set({
        sandboxSessionState: input.sandboxSessionState,
        previousResponseId: input.previousResponseId ?? null,
        ...(input.threadContextTimestamp
          ? { threadContextTimestamp: input.threadContextTimestamp }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(slackInvestigationSessions.id, input.sessionId))
      .returning({ id: slackInvestigationSessions.id });
    if (!sessions[0]) throw new Error("Slack investigation session not found");
    const completed = await tx
      .update(investigations)
      .set({
        status: "resolved",
        reportMarkdown: input.reportMarkdown,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(investigations.id, input.investigationId),
          eq(investigations.slackInvestigationSessionId, input.sessionId),
        ),
      )
      .returning({ id: investigations.id });
    if (!completed[0]) throw new Error("Slack investigation turn not found");
  });
}

export async function markInvestigationStarted(
  investigationId: string,
  eveSessionId: string,
): Promise<"completed" | "started"> {
  const database = getDatabase();
  const started = await database
    .update(investigations)
    .set({
      completedAt: null,
      failureReason: null,
      status: "investigating",
      eveSessionId,
      startedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(investigations.id, investigationId),
        inArray(investigations.status, ["pending", "investigating", "failed"]),
      ),
    )
    .returning({ id: investigations.id });
  if (started[0]) return "started";

  const existing = await database
    .select({ status: investigations.status })
    .from(investigations)
    .where(eq(investigations.id, investigationId))
    .limit(1);
  if (existing[0]?.status === "resolved") return "completed";
  throw new Error("Investigation is unavailable");
}

export async function discardPendingInvestigation(
  investigationId: string,
): Promise<void> {
  await getDatabase().transaction(async (tx) => {
    const deleted = await tx
      .delete(investigations)
      .where(
        and(
          eq(investigations.id, investigationId),
          eq(investigations.status, "pending"),
        ),
      )
      .returning({ id: investigations.id });

    if (deleted[0]) {
      await tx
        .delete(webhookReceipts)
        .where(eq(webhookReceipts.investigationId, investigationId));
    }
  });
}

export async function completeInvestigation(
  investigationId: string,
  reportMarkdown: string,
): Promise<void> {
  const existing = await getDatabase()
    .select({ structuredReport: investigations.structuredReport })
    .from(investigations)
    .where(eq(investigations.id, investigationId))
    .limit(1);
  if (existing[0]?.structuredReport) return;

  await getDatabase()
    .update(investigations)
    .set({
      status: "resolved",
      reportMarkdown,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(investigations.id, investigationId));
}

export async function getInvestigationReportMarkdown(
  investigationId: string,
): Promise<string | null> {
  const rows = await getDatabase()
    .select({ reportMarkdown: investigations.reportMarkdown })
    .from(investigations)
    .where(eq(investigations.id, investigationId))
    .limit(1);
  return rows[0]?.reportMarkdown ?? null;
}

export function replayReportMarkdownUpdate(
  existingReportMarkdown: string | null,
  reportMarkdown: string,
): { reportMarkdown?: string } {
  return existingReportMarkdown === null ? { reportMarkdown } : {};
}

export async function completeInvestigationReplay(
  investigationId: string,
  reportMarkdown: string,
): Promise<void> {
  await getDatabase().transaction(async (tx) => {
    const existing = await tx
      .select({ reportMarkdown: investigations.reportMarkdown })
      .from(investigations)
      .where(eq(investigations.id, investigationId))
      .limit(1);

    await tx
      .update(investigations)
      .set({
        status: "resolved",
        ...replayReportMarkdownUpdate(
          existing[0]?.reportMarkdown ?? null,
          reportMarkdown,
        ),
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(investigations.id, investigationId));
    await tx
      .update(investigationReplayRequests)
      .set({
        completedAt: new Date(),
        failureReason: null,
        status: "completed",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(
            investigationReplayRequests.replayInvestigationId,
            investigationId,
          ),
          inArray(investigationReplayRequests.status, [
            "pending",
            "processing",
            "queued",
            "failed",
          ]),
        ),
      );
  });
}

export async function failInvestigation(
  investigationId: string,
  reason: string,
): Promise<boolean> {
  const rows = await getDatabase()
    .update(investigations)
    .set({
      status: "failed",
      failureReason: reason,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(investigations.id, investigationId),
        inArray(investigations.status, ["pending", "investigating"]),
      ),
    )
    .returning({ id: investigations.id });
  return rows.length > 0;
}
