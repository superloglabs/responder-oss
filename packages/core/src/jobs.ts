import { PgBoss } from "pg-boss";
import { z } from "zod";
import { databaseConnectionString, databasePoolOptions } from "./db/client.js";
import { investigationRequestSchema } from "./investigations/input.js";
import { agentPrModeSchema } from "./agents/config.js";
import {
  codeChangeRemediationSchema,
  issueEvidenceSchema,
  issueRemediationSubmissionSchema,
  issueSeveritySchema,
  issueTimelineEntrySchema,
} from "./investigations/report.js";

export const workerHealthQueue = "responder-worker-health";
export const investigationQueue = "responder-investigations";
// One job per turn of a Slack thread. Turns of one thread share a sandbox
// session, so they run one at a time through groupConcurrency. Other threads
// are never held back by a running or failed turn.
export const slackThreadInvestigationQueue =
  "responder-slack-thread-investigations-v2";
// Per-thread strict FIFO queue. pg-boss fetches the oldest waiting job and
// returns nothing when its key is active or failed, so one thread's second
// turn stopped every Slack thread until the first turn finished, and a failed
// turn stopped them until pg-boss deleted it seven days later. Remove it and
// its drain seven days after the v2 queue ships.
export const legacySlackThreadInvestigationQueue =
  "responder-slack-thread-investigations-v1";
export const slackThreadInvestigationWorkOptions = {
  groupConcurrency: 1,
  localConcurrency: 1,
} as const;

// Groups a turn's job by its Slack thread for slackThreadInvestigationWorkOptions.
export function slackThreadInvestigationJobOptions(slackInvestigationSessionId: string) {
  return { group: { id: slackInvestigationSessionId } };
}
// Version queue names when introducing a policy: createQueue intentionally
// leaves an existing queue's policy unchanged.
export const linearTicketQueue = "responder-linear-tickets-v2";
export const remediationQueue = "responder-remediations-v2";
// Runs are independent. The run lease keeps two workers off the same run, so
// this queue has no per-automation ordering and one busy automation never
// holds back another run.
export const automationRunQueue = "responder-automation-runs-v2";
// A run waits on its sandbox for most of its life, so one worker holds
// several. A burst of alerts from one workspace queued behind two slots held
// every other workspace's runs for up to half an hour.
export const automationRunLocalConcurrency = 8;
// One workspace's runs take at most half the slots, so a burst from it leaves
// room for every other workspace.
export const automationRunGroupConcurrency = 4;

// Groups a run's job by workspace for automationRunGroupConcurrency.
export function automationRunJobOptions(organizationId: string) {
  return { group: { id: organizationId } };
}
// Per-automation strict FIFO queue. Remove it and its drain after 2026-10-03,
// when pg-boss's seven-day retention guarantees no job can remain.
export const legacyAutomationRunQueue = "responder-automation-runs-v1";
// Each job advances one Google Cloud project setup by one bounded round and
// queues the next round until setup finishes, fails, or passes its deadline.
export const gcpProjectSetupQueue = "responder-gcp-project-setup-v1";
// Writes replacements for suggested automation templates a member used or
// dismissed. Jobs are grouped by workspace and run one at a time per group, so
// two jobs never write the same day's suggestions at once.
export const automationSuggestionRefillQueue = "responder-automation-suggestion-refills-v1";
// Builds a workspace's sandbox snapshot. One build runs per workspace, and a
// change saved during a build queues one more, which builds the latest
// settings when it starts.
export const sandboxImageBuildQueue = "responder-sandbox-image-builds-v1";
// Shares a Slack Connect channel with a workspace that connected Slack. A job
// for a channel that waits on an admin's approval is retried for a few hours.
export const slackConnectQueue = "responder-slack-connect-v1";

export const investigationHeartbeatSeconds = 60;
export const investigationLocalConcurrency = 2;

export const workerHealthJobSchema = z.object({
  marker: z.string().min(1),
  requestedAt: z.iso.datetime(),
});

export type WorkerHealthJob = z.infer<typeof workerHealthJobSchema>;

const runtimeAgentJobConfigSchema = z.object({
    agentId: z.uuid(),
    id: z.uuid(),
    model: z.string().min(1),
    organizationId: z.uuid(),
    prMode: agentPrModeSchema,
    prompt: z.string(),
});

const remediationIssueSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1),
  description: z.string().min(1),
  rootCause: z.string().default(""),
  timeline: z.array(issueTimelineEntrySchema).default([]),
  severity: issueSeveritySchema,
  remediation: z.string().min(1),
  evidence: z.array(issueEvidenceSchema),
});

export const investigationJobSchema = z.object({
  kind: z.literal("investigation"),
  config: runtimeAgentJobConfigSchema,
  investigationId: z.uuid(),
  queuedAt: z.iso.datetime(),
  request: investigationRequestSchema,
  replay: z.boolean().default(false),
  runtimeProfileId: z.uuid(),
  slackIssueFollowup: z.object({
    originalInvestigationId: z.uuid(),
    issueIds: z.array(z.uuid()),
    channelId: z.string().min(1),
    threadTimestamp: z.string().min(1),
  }).optional(),
});

export type InvestigationJob = z.infer<typeof investigationJobSchema>;

export const slackThreadInvestigationJobSchema = investigationJobSchema
  .omit({ kind: true, replay: true })
  .extend({
    refreshWorkspace: z.boolean().default(false),
    kind: z.literal("slack_thread_investigation"),
    slackInvestigationSessionId: z.uuid(),
  });
export type SlackThreadInvestigationJob = z.infer<
  typeof slackThreadInvestigationJobSchema
>;

const remediationJobBaseSchema = z.object({
  kind: z.literal("remediation"),
  config: runtimeAgentJobConfigSchema,
  investigationId: z.uuid(),
  queuedAt: z.iso.datetime(),
  remediationRequestId: z.uuid(),
  targetRepository: z.string().trim().min(1).optional(),
  runtimeProfileId: z.uuid(),
});

export const remediationJobSchema = z.union([
  remediationJobBaseSchema.extend({
    issue: remediationIssueSchema,
    selectedRemediation: issueRemediationSubmissionSchema.optional(),
  }),
  remediationJobBaseSchema.extend({
    suggestion: z.object({
      id: z.uuid(),
      title: z.string().min(1),
      subtitle: z.string().min(1),
      detail: z.string().min(1),
    }),
    selectedRemediation: codeChangeRemediationSchema,
  }),
]);

export type RemediationJob = z.infer<typeof remediationJobSchema>;

export const linearTicketJobSchema = z.object({
  kind: z.literal("linear_ticket"),
  config: runtimeAgentJobConfigSchema,
  investigationId: z.uuid(),
  queuedAt: z.iso.datetime(),
  requestId: z.uuid(),
});
export type LinearTicketJob = z.infer<typeof linearTicketJobSchema>;
export const automationRunJobSchema = z.object({
  kind: z.literal("automation_run"),
  queuedAt: z.iso.datetime(),
  runId: z.uuid(),
});
export type AutomationRunJob = z.infer<typeof automationRunJobSchema>;
export const gcpProjectSetupJobSchema = z.object({
  kind: z.literal("gcp_project_setup"),
  deadline: z.iso.datetime(),
  // The customer's Google access token, encrypted with the credential key.
  encryptedAccessToken: z.string().min(1),
  failures: z.number().int().nonnegative().default(0),
  integrationAccountId: z.uuid(),
  organizationId: z.uuid(),
  queuedAt: z.iso.datetime(),
  // Only the job for the setup's current round may run, so a redelivered or
  // overlapping round cannot repeat work or overwrite a later result.
  round: z.number().int().nonnegative().default(0),
  runId: z.uuid(),
  userId: z.string().min(1),
});
export type GcpProjectSetupJob = z.infer<typeof gcpProjectSetupJobSchema>;

export const slackConnectJobSchema = z.object({
  kind: z.literal("slack_connect"),
  integrationAccountId: z.uuid(),
  organizationId: z.uuid(),
  queuedAt: z.iso.datetime(),
  slackUserId: z.string().min(1),
  userId: z.string().min(1),
});
export type SlackConnectJob = z.infer<typeof slackConnectJobSchema>;

export const automationSuggestionRefillJobSchema = z.object({
  generatedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  kind: z.literal("automation_suggestion_refill"),
  organizationId: z.uuid(),
  queuedAt: z.iso.datetime(),
});
// The job carries only the workspace. The build reads what to do, including
// a requested rebuild, from the database when it starts.
export const sandboxImageBuildJobSchema = z.object({
  organizationId: z.uuid(),
});

export type SandboxImageBuildJob = z.infer<typeof sandboxImageBuildJobSchema>;

export function sandboxImageBuildJobOptions(organizationId: string) {
  return { singletonKey: organizationId };
}

export type AutomationSuggestionRefillJob = z.infer<typeof automationSuggestionRefillJobSchema>;
export const responderJobSchema = z.union([
  investigationJobSchema,
  remediationJobSchema,
]);
export type ResponderJob = z.infer<typeof responderJobSchema>;

export function createJobBoss(
  environment: NodeJS.ProcessEnv = process.env,
): PgBoss {
  const connectionString = databaseConnectionString(environment);
  if (!connectionString) {
    throw new Error("Database configuration is required for background jobs");
  }

  // pg-boss passes these to its pg pool; its types list only some of them.
  const { connectionTimeoutMillis, keepAlive, keepAliveInitialDelayMillis, query_timeout } =
    databasePoolOptions(environment);
  const poolOptions = { keepAlive, keepAliveInitialDelayMillis, query_timeout };
  return new PgBoss({
    ...poolOptions,
    application_name: "responder-worker",
    connectionString,
    connectionTimeoutMillis,
    max: 4,
    useListenNotify: true,
  });
}

interface LegacyHeartbeatMigrationOptions {
  handoffWaitMs: number;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

// One-time queue migration for jobs created before heartbeat support.
// Remove this function and its worker startup call after 2026-09-02, when
// pg-boss's seven-day retention guarantees no pre-rollout job can remain.
export async function migrateLegacyInvestigationHeartbeats(
  boss: PgBoss,
  options: LegacyHeartbeatMigrationOptions,
): Promise<void> {
  const database = boss.getDb();
  const now = options.now ?? Date.now;
  const waitFor = options.wait ?? wait;
  const deadline = now() + options.handoffWaitMs;

  while (true) {
    await database.executeSql(
      `UPDATE pgboss.job
       SET heartbeat_seconds = $2
       WHERE name = $1
         AND state IN ('created', 'retry')
         AND heartbeat_seconds IS NULL`,
      [investigationQueue, investigationHeartbeatSeconds],
    );
    const active = await database.executeSql(
      `SELECT id
       FROM pgboss.job
       WHERE name = $1
         AND state = 'active'
         AND heartbeat_seconds IS NULL
       LIMIT 1`,
      [investigationQueue],
    );
    if (active.rows.length === 0 || now() >= deadline) return;
    await waitFor(1_000);
  }
}

// Moves waiting jobs off the strict FIFO queue. A failed job there blocks its
// automation forever, and pg-boss then fails every fetch on that queue. A moved
// job for a run that already finished is harmless because claiming it finds
// nothing to do.
export async function migrateLegacyAutomationRunJobs(boss: PgBoss): Promise<number> {
  const database = boss.getDb();
  const waiting = await database.executeSql(
    `SELECT id, data
     FROM pgboss.job
     WHERE name = $1
       AND state IN ('created', 'retry', 'failed')
     ORDER BY created_on`,
    [legacyAutomationRunQueue],
  );
  const jobs = waiting.rows as Array<{ data: unknown; id: string }>;
  if (jobs.length === 0) return 0;
  await boss.insert(
    automationRunQueue,
    jobs.map((job) => ({ data: job.data as object })),
  );
  await database.executeSql(
    `DELETE FROM pgboss.job
     WHERE name = $1
       AND id = ANY($2::uuid[])
       AND state IN ('created', 'retry', 'failed')`,
    [legacyAutomationRunQueue, jobs.map((job) => job.id)],
  );
  return jobs.length;
}

// Moves turns still waiting on the strict FIFO queue to the grouped queue.
// Failed turns stay behind: their investigation already reported the failure,
// and running them again would answer an old message out of order.
export async function migrateLegacySlackThreadInvestigationJobs(boss: PgBoss): Promise<number> {
  const database = boss.getDb();
  const waiting = await database.executeSql(
    `SELECT id, data, singleton_key
     FROM pgboss.job
     WHERE name = $1
       AND state IN ('created', 'retry')
     ORDER BY created_on`,
    [legacySlackThreadInvestigationQueue],
  );
  const jobs = waiting.rows as Array<{ data: unknown; id: string; singleton_key: string | null }>;
  if (jobs.length === 0) return 0;
  await boss.insert(
    slackThreadInvestigationQueue,
    jobs.map((job) => ({
      data: job.data as object,
      ...(job.singleton_key ? slackThreadInvestigationJobOptions(job.singleton_key) : {}),
    })),
  );
  await database.executeSql(
    `DELETE FROM pgboss.job
     WHERE name = $1
       AND id = ANY($2::uuid[])
       AND state IN ('created', 'retry')`,
    [legacySlackThreadInvestigationQueue, jobs.map((job) => job.id)],
  );
  return jobs.length;
}

export async function prepareWorkerQueues(boss: PgBoss): Promise<void> {
  await Promise.all([
    boss.createQueue(workerHealthQueue, {
      deleteAfterSeconds: 86_400,
      expireInSeconds: 60,
      notify: true,
      retryBackoff: true,
      retryDelay: 5,
      retryLimit: 3,
    }),
    boss.createQueue(investigationQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 3_600,
      heartbeatSeconds: investigationHeartbeatSeconds,
      notify: true,
      retryBackoff: true,
      retryDelay: 30,
      retryLimit: 2,
    }),
    boss.createQueue(slackThreadInvestigationQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 3_600,
      heartbeatSeconds: investigationHeartbeatSeconds,
      notify: true,
      retryBackoff: true,
      retryDelay: 30,
      retryLimit: 2,
    }),
    boss.createQueue(legacySlackThreadInvestigationQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 3_600,
      heartbeatSeconds: investigationHeartbeatSeconds,
      notify: true,
      policy: "key_strict_fifo",
      retryBackoff: true,
      retryDelay: 30,
      retryLimit: 2,
    }),
    boss.createQueue(remediationQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 3_600,
      notify: true,
      policy: "exclusive",
      // Retrying the agent could repeat PR side effects. Terminal writes are
      // independent of monitoring, and a worker sweep reconciles abandoned rows.
      retryLimit: 0,
    }),
    boss.createQueue(linearTicketQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 900,
      notify: true,
      // singletonKey is enforced only by pg-boss queue policies that opt into
      // singleton semantics. Exclusive keeps one queued or active job per
      // Linear request key while allowing unrelated requests to run together.
      policy: "exclusive",
      retryBackoff: true,
      retryDelay: 60,
      retryLimit: 5,
    }),
    boss.createQueue(automationRunQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 3_600,
      heartbeatSeconds: investigationHeartbeatSeconds,
      notify: true,
      retryBackoff: true,
      retryDelay: 30,
      retryLimit: 2,
    }),
    boss.createQueue(gcpProjectSetupQueue, {
      // Completed jobs keep only an encrypted token that setup has revoked.
      deleteAfterSeconds: 86_400,
      // A round makes up to ten Google requests with 15-second timeouts plus
      // federation verification.
      expireInSeconds: 600,
      notify: true,
      retryBackoff: true,
      retryDelay: 5,
      retryLimit: 3,
    }),
    boss.createQueue(automationSuggestionRefillQueue, {
      deleteAfterSeconds: 86_400,
      // One model call with a two-minute timeout.
      expireInSeconds: 300,
      notify: true,
      // A failed refill closes its request; the member can ask again.
      retryLimit: 0,
    }),
    boss.createQueue(sandboxImageBuildQueue, {
      deleteAfterSeconds: 604_800,
      // A build installs packages and runs the workspace's script, which may
      // download browsers or container images.
      expireInSeconds: 3_600,
      notify: true,
      policy: "stately",
      // A failed build is shown in settings, where an admin can retry it.
      retryLimit: 0,
    }),
    boss.createQueue(slackConnectQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 300,
      notify: true,
      // Doubling from one minute, the last attempt runs about four hours
      // after the first.
      retryBackoff: true,
      retryDelay: 60,
      retryLimit: 8,
    }),
    boss.createQueue(legacyAutomationRunQueue, {
      deleteAfterSeconds: 604_800,
      expireInSeconds: 3_600,
      heartbeatSeconds: investigationHeartbeatSeconds,
      notify: true,
      policy: "key_strict_fifo",
      retryBackoff: true,
      retryDelay: 30,
      retryLimit: 2,
    }),
  ]);
  // createQueue leaves an existing queue unchanged. Reconcile the heartbeat
  // separately so future jobs use it on the durable production queue. Active
  // jobs from the old task are failed back to the queue by pg-boss shutdown.
  await boss.updateQueue(investigationQueue, {
    heartbeatSeconds: investigationHeartbeatSeconds,
  });
}
