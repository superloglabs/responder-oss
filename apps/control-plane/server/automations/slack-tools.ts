import { randomUUID } from "node:crypto";
import { z } from "zod";
import { automationTriggerIsAlert } from "../../../../packages/core/src/automations/alert-trigger.js";
import type { AutomationContextBrokerClaim } from "../../../../packages/core/src/db/automation-model-broker.js";
import {
  appendAutomationRunEvent,
  beginAutomationActionAttempt,
  completeAutomationActionAttempt,
  failAutomationActionAttempt,
} from "../../../../packages/core/src/db/automations.js";
import { decryptCredentials } from "../../../../packages/core/src/credentials/encryption.js";
import {
  automationButtonsBlock,
  automationButtonsInputSchema,
  automationButtonsSchema,
} from "../../../../packages/core/src/automations/slack-buttons.js";
import {
  addSlackReaction,
  finishSlackFileUpload,
  postSlackMessage,
  removeSlackReaction,
  SlackApiError,
  startSlackFileUpload,
} from "../../../../packages/core/src/integrations/slack.js";
import {
  readSlackChannelHistory,
  readSlackThread,
  slackTimestampPattern,
} from "../../../../packages/core/src/integrations/slack-history.js";
import {
  maxSlackSearchChannels,
  normalizeSlackSearchQuery,
  searchSlackChannels,
  slackSearchSorts,
} from "../../../../packages/core/src/integrations/slack-search.js";
import { recordedWrite } from "./recorded-write.js";

// Slack tools for automation runs. A context link grants every tool on the
// connection's available channels. A trigger link, or any link when Slack
// started the run, grants reading, replying, and adding or removing reactions
// in that thread.

export interface SlackToolDependencies {
  addReaction: typeof addSlackReaction;
  appendEvent: typeof appendAutomationRunEvent;
  beginAttempt: typeof beginAutomationActionAttempt;
  completeAttempt: typeof completeAutomationActionAttempt;
  failAttempt: typeof failAutomationActionAttempt;
  finishFileUpload: typeof finishSlackFileUpload;
  postMessage: typeof postSlackMessage;
  readChannel: typeof readSlackChannelHistory;
  readThread: typeof readSlackThread;
  removeReaction: typeof removeSlackReaction;
  search: typeof searchSlackChannels;
  startFileUpload: typeof startSlackFileUpload;
}

export const defaultSlackToolDependencies: SlackToolDependencies = {
  addReaction: addSlackReaction,
  appendEvent: appendAutomationRunEvent,
  beginAttempt: beginAutomationActionAttempt,
  completeAttempt: completeAutomationActionAttempt,
  failAttempt: failAutomationActionAttempt,
  finishFileUpload: finishSlackFileUpload,
  postMessage: postSlackMessage,
  readChannel: readSlackChannelHistory,
  readThread: readSlackThread,
  removeReaction: removeSlackReaction,
  search: searchSlackChannels,
  startFileUpload: startSlackFileUpload,
};

interface SlackTriggerThread {
  channelId: string;
  threadTimestamp: string;
  timestamp: string;
}

interface SlackToolScope {
  // Context channels, by ID.
  channels: Map<string, string>;
  // Whether the run may post and react in its context channels. A run an
  // alert started only reads them and writes in its own thread.
  channelWrites: boolean;
  thread: SlackTriggerThread | null;
}

const timestampSchema = z.string().regex(slackTimestampPattern);
const cursorSchema = z.string().min(1).max(500);
const slackTriggerSchema = z.object({
  attributes: z.object({
    channelId: z.string().min(1),
    teamId: z.string().min(1),
    threadTimestamp: timestampSchema,
    timestamp: timestampSchema,
  }),
  provider: z.literal("slack"),
});

export function slackToolScope(claim: AutomationContextBrokerClaim): SlackToolScope {
  const channels = new Map(
    claim.roles.includes("context")
      ? claim.resources
          .filter((resource) => resource.kind === "slack_channel")
          .map((resource) => [resource.externalId, resource.displayName])
      : [],
  );
  const trigger = slackTriggerSchema.safeParse(claim.trigger);
  const thread = trigger.success &&
      trigger.data.attributes.teamId === claim.account.externalAccountId
    ? {
        channelId: trigger.data.attributes.channelId,
        threadTimestamp: trigger.data.attributes.threadTimestamp,
        timestamp: trigger.data.attributes.timestamp,
      }
    : null;
  return { channelWrites: !automationTriggerIsAlert(claim.trigger), channels, thread };
}

function canWriteChannel(scope: SlackToolScope, channelId: string): boolean {
  return scope.channelWrites && scope.channels.has(channelId);
}

// Whether the run has a channel or thread it may post to.
function canWriteAnywhere(scope: SlackToolScope): boolean {
  return scope.thread !== null || (scope.channelWrites && scope.channels.size > 0);
}

function inTriggerThread(
  scope: SlackToolScope,
  channelId: string,
  threadTimestamp: string | undefined,
): boolean {
  return scope.thread !== null &&
    scope.thread.channelId === channelId &&
    scope.thread.threadTimestamp === threadTimestamp;
}

function threadNote(scope: SlackToolScope): string {
  if (!scope.thread) return "";
  return ` The thread that started this run is channel_id ${scope.thread.channelId}, thread_ts ${scope.thread.threadTimestamp}.`;
}

const searchInput = z.object({
  channel_ids: z.array(z.string().min(1)).min(1).max(maxSlackSearchChannels).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  page: z.number().int().min(1).max(100).default(1),
  query: z.string().min(1).max(500),
  sort: z.enum(slackSearchSorts).default("timestamp"),
}).strict();
const readChannelInput = z.object({
  channel_id: z.string().min(1),
  cursor: cursorSchema.optional(),
  latest: timestampSchema.optional(),
  limit: z.number().int().min(1).max(100).default(20),
  oldest: timestampSchema.optional(),
});
const readThreadInput = z.object({
  channel_id: z.string().min(1),
  cursor: cursorSchema.optional(),
  limit: z.number().int().min(1).max(200).default(50),
  thread_ts: timestampSchema,
});
// A message with buttons is a section block, which holds less text.
const maxSectionTextLength = 3_000;
const postMessageInput = z.object({
  buttons: automationButtonsSchema.default([]),
  channel_id: z.string().min(1),
  text: z.string().trim().min(1).max(40_000),
  thread_ts: timestampSchema.optional(),
});
// Screenshots and screen recordings, not archives or builds.
const maxSlackUploadBytes = 200 * 1024 * 1024;
const maxSlackUploadFiles = 10;
const startFileUploadInput = z.object({
  filename: z.string().trim().min(1).max(255).regex(/^[^/\\]+$/u),
  length: z.number().int().min(1).max(maxSlackUploadBytes),
});
const finishFileUploadInput = z.object({
  channel_id: z.string().min(1),
  files: z.array(z.object({
    file_id: z.string().regex(/^F[A-Z0-9]{2,40}$/u),
    title: z.string().trim().min(1).max(250).optional(),
  })).min(1).max(maxSlackUploadFiles),
  initial_comment: z.string().trim().min(1).max(4_000).optional(),
  thread_ts: timestampSchema.optional(),
});
const reactionInput = z.object({
  channel_id: z.string().min(1),
  name: z.string().trim().transform((value) => value.replace(/^:+|:+$/gu, ""))
    .pipe(z.string().regex(/^[a-z0-9_+'\-:]{1,100}$/u)),
  timestamp: timestampSchema,
});

export function slackToolDefinitions(scope: SlackToolScope) {
  const fullChannels = [...scope.channels.keys()];
  const allChannels = [
    ...new Set([...fullChannels, ...(scope.thread ? [scope.thread.channelId] : [])]),
  ];
  if (allChannels.length === 0) return [];
  const timestamp = { pattern: slackTimestampPattern.source, type: "string" };
  const channelTools = fullChannels.length === 0 ? [] : [
    {
      annotations: { readOnlyHint: true },
      description: `Search messages, including thread replies, in this connected workspace's Slack channels. Omit channel_ids to search every available channel at once${fullChannels.length > maxSlackSearchChannels ? `; this workspace has ${fullChannels.length} channels, so pass up to ${maxSlackSearchChannels} channel_ids instead` : ""}. The query accepts Slack search syntax except in:, for example "checkout timeout", an exact "quoted phrase", from:@name, after:2026-01-31, before:, on:, during:month, has:link, and is:thread. Each match has its channel, permalink, and threadTimestamp when it is a reply; pass the thread's timestamp to slack_read_thread for the whole conversation. When page is less than pageCount, request the next page for more matches.`,
      inputSchema: {
        additionalProperties: false,
        properties: {
          channel_ids: {
            description: "Search only these channels. Omit to search every available channel.",
            items: { enum: fullChannels, type: "string" },
            maxItems: maxSlackSearchChannels,
            minItems: 1,
            type: "array",
            uniqueItems: true,
          },
          limit: { default: 20, description: "Matches per page.", maximum: 100, minimum: 1, type: "integer" },
          page: { default: 1, maximum: 100, minimum: 1, type: "integer" },
          query: { maxLength: 500, minLength: 1, type: "string" },
          sort: {
            default: "timestamp",
            description: "timestamp for newest first, score for best match first.",
            enum: [...slackSearchSorts],
            type: "string",
          },
        },
        required: ["query"],
        type: "object",
      },
      name: "slack_search_channel",
    },
    {
      annotations: { readOnlyHint: true },
      description: "Read the latest messages in a Slack channel, newest first. Thread replies are not included; use slack_read_thread for a message with replies. Pass nextCursor back as cursor to read older messages.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          channel_id: { enum: fullChannels, type: "string" },
          cursor: { maxLength: 500, minLength: 1, type: "string" },
          latest: { ...timestamp, description: "Only messages before this timestamp." },
          limit: { default: 20, maximum: 100, minimum: 1, type: "integer" },
          oldest: { ...timestamp, description: "Only messages after this timestamp." },
        },
        required: ["channel_id"],
        type: "object",
      },
      name: "slack_read_channel",
    },
  ];
  const onlyThread = fullChannels.length === 0;
  const readTools = [
    ...channelTools,
    {
      annotations: { readOnlyHint: true },
      description: `Read a Slack thread: its first message, then replies, oldest first.${onlyThread ? " Only the thread that started this run is available." : ""}${threadNote(scope)}`,
      inputSchema: {
        additionalProperties: false,
        properties: {
          channel_id: { enum: allChannels, type: "string" },
          cursor: { maxLength: 500, minLength: 1, type: "string" },
          limit: { default: 50, maximum: 200, minimum: 1, type: "integer" },
          thread_ts: timestamp,
        },
        required: ["channel_id", "thread_ts"],
        type: "object",
      },
      name: "slack_read_thread",
    },
  ];
  // A run an alert started writes only in the thread that started it.
  const writeChannels = scope.channelWrites
    ? allChannels
    : scope.thread ? [scope.thread.channelId] : [];
  if (writeChannels.length === 0) return readTools;
  const writesOnlyThread = fullChannels.length === 0 || !scope.channelWrites;
  return [
    ...readTools,
    {
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description: `Post a message to a Slack channel as the Responder app. Set thread_ts to reply in a thread. Uses Slack mrkdwn formatting. A message with buttons holds at most ${maxSectionTextLength.toLocaleString("en-US")} characters of text.${writesOnlyThread ? " Only replies in the thread that started this run are allowed." : ""}${threadNote(scope)}`,
      inputSchema: {
        additionalProperties: false,
        properties: {
          buttons: automationButtonsInputSchema,
          channel_id: { enum: writeChannels, type: "string" },
          text: { maxLength: 40_000, minLength: 1, type: "string" },
          thread_ts: timestamp,
        },
        required: writesOnlyThread ? ["channel_id", "text", "thread_ts"] : ["channel_id", "text"],
        type: "object",
      },
      name: "slack_post_message",
    },
    {
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description: `Start uploading a file from the sandbox to Slack, such as a screenshot or a screen recording. Pass the file's name and its size in bytes (stat -c %s <path>). Then upload it from the sandbox with curl -sS -F file=@<path> '<upload_url>', which must answer 200, and post it with slack_finish_file_upload. Files up to ${maxSlackUploadBytes / 1024 / 1024} MB. Images and mp4, mov, or webm videos play in Slack. A sandbox limited to listed domains needs files.slack.com on the list; if the upload cannot connect, say so instead of retrying.`,
      inputSchema: {
        additionalProperties: false,
        properties: {
          filename: { maxLength: 255, minLength: 1, type: "string" },
          length: { maximum: maxSlackUploadBytes, minimum: 1, type: "integer" },
        },
        required: ["filename", "length"],
        type: "object",
      },
      name: "slack_start_file_upload",
    },
    {
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description: `Post files uploaded with slack_start_file_upload to a Slack channel, or a thread with thread_ts, as one message with an optional comment. Up to ${maxSlackUploadFiles} files at once.${writesOnlyThread ? " Only replies in the thread that started this run are allowed." : ""}${threadNote(scope)}`,
      inputSchema: {
        additionalProperties: false,
        properties: {
          channel_id: { enum: writeChannels, type: "string" },
          files: {
            items: {
              additionalProperties: false,
              properties: {
                file_id: { type: "string" },
                title: { maxLength: 250, minLength: 1, type: "string" },
              },
              required: ["file_id"],
              type: "object",
            },
            maxItems: maxSlackUploadFiles,
            minItems: 1,
            type: "array",
          },
          initial_comment: { description: "Text posted with the files. Uses Slack mrkdwn formatting.", maxLength: 4_000, minLength: 1, type: "string" },
          thread_ts: timestamp,
        },
        required: writesOnlyThread ? ["channel_id", "files", "thread_ts"] : ["channel_id", "files"],
        type: "object",
      },
      name: "slack_finish_file_upload",
    },
    {
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description: `Add an emoji reaction to a Slack message, for example "eyes" or "white_check_mark".${writesOnlyThread ? " Only the message that started this run and its thread's first message are allowed." : ""}${scope.thread ? ` The message that started this run is channel_id ${scope.thread.channelId}, timestamp ${scope.thread.timestamp}.` : ""}`,
      inputSchema: {
        additionalProperties: false,
        properties: {
          channel_id: { enum: writeChannels, type: "string" },
          name: { maxLength: 100, minLength: 1, type: "string" },
          timestamp,
        },
        required: ["channel_id", "timestamp", "name"],
        type: "object",
      },
      name: "slack_add_reaction",
    },
    {
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description: `Remove an emoji reaction that the Responder app added to a Slack message, for example "eyes" once the work is done.${writesOnlyThread ? " Only the message that started this run and its thread's first message are allowed." : ""}${scope.thread ? ` The message that started this run is channel_id ${scope.thread.channelId}, timestamp ${scope.thread.timestamp}.` : ""}`,
      inputSchema: {
        additionalProperties: false,
        properties: {
          channel_id: { enum: writeChannels, type: "string" },
          name: { maxLength: 100, minLength: 1, type: "string" },
          timestamp,
        },
        required: ["channel_id", "timestamp", "name"],
        type: "object",
      },
      name: "slack_remove_reaction",
    },
  ];
}

export type SlackToolResult = {
  content: Array<{ text: string; type: "text" }>;
  isError?: true;
};

function success(value: unknown): SlackToolResult {
  return { content: [{ text: JSON.stringify(value), type: "text" }] };
}

function failure(message: string): SlackToolResult {
  return { content: [{ text: message, type: "text" }], isError: true };
}

function credentials(claim: AutomationContextBrokerClaim) {
  if (!claim.account.encryptedCredentials) return null;
  return decryptCredentials<Record<string, unknown>>(
    claim.account.encryptedCredentials,
  );
}

function tokenFrom(
  values: Record<string, unknown> | null,
  key: "accessToken" | "userAccessToken",
): string | null {
  const value = values?.[key];
  return typeof value === "string" && value ? value : null;
}

const notAllowed = failure("This Slack channel or thread is not available to this automation.");

async function runTool(
  claim: AutomationContextBrokerClaim,
  scope: SlackToolScope,
  name: string,
  args: unknown,
  signal: AbortSignal,
  dependencies: SlackToolDependencies,
): Promise<SlackToolResult> {
  const values = credentials(claim);
  const botToken = tokenFrom(values, "accessToken");
  if (name === "slack_search_channel") {
    const parsed = searchInput.safeParse(args);
    if (!parsed.success) return failure("Invalid tool arguments");
    const { channel_ids: channelIds, ...search } = parsed.data;
    if (!channelIds && scope.channels.size > maxSlackSearchChannels) {
      return failure(`This workspace has ${scope.channels.size} channels. Pass up to ${maxSlackSearchChannels} of them as channel_ids.`);
    }
    const ids = channelIds ? [...new Set(channelIds)] : [...scope.channels.keys()];
    if (ids.length === 0 || ids.some((id) => !scope.channels.has(id))) return notAllowed;
    const channels = ids.map((id) => ({ id, name: scope.channels.get(id)! }));
    try {
      normalizeSlackSearchQuery(search.query);
    } catch (error) {
      return failure(error instanceof Error ? error.message : "Invalid Slack search query");
    }
    const userToken = tokenFrom(values, "userAccessToken");
    if (!userToken) return failure("Slack search is unavailable for this connection. Reconnect Slack to enable it.");
    return success(await dependencies.search({
      ...search,
      accessToken: userToken,
      channels,
      signal,
    }));
  }
  if (!botToken) return failure("Slack connection credentials are unavailable");
  if (name === "slack_read_channel") {
    const parsed = readChannelInput.safeParse(args);
    if (!parsed.success) return failure("Invalid tool arguments");
    if (!scope.channels.has(parsed.data.channel_id)) return notAllowed;
    return success(await dependencies.readChannel({
      accessToken: botToken,
      channelId: parsed.data.channel_id,
      cursor: parsed.data.cursor,
      latest: parsed.data.latest,
      limit: parsed.data.limit,
      oldest: parsed.data.oldest,
      signal,
    }));
  }
  if (name === "slack_read_thread") {
    const parsed = readThreadInput.safeParse(args);
    if (!parsed.success) return failure("Invalid tool arguments");
    if (
      !scope.channels.has(parsed.data.channel_id) &&
      !inTriggerThread(scope, parsed.data.channel_id, parsed.data.thread_ts)
    ) {
      return notAllowed;
    }
    return success(await dependencies.readThread({
      accessToken: botToken,
      channelId: parsed.data.channel_id,
      cursor: parsed.data.cursor,
      limit: parsed.data.limit,
      signal,
      threadTimestamp: parsed.data.thread_ts,
    }));
  }
  if (name === "slack_post_message") {
    const parsed = postMessageInput.safeParse(args);
    if (!parsed.success) return failure("Invalid tool arguments");
    const { buttons, channel_id: channelId, text, thread_ts: threadTimestamp } = parsed.data;
    if (
      !canWriteChannel(scope, channelId) &&
      !inTriggerThread(scope, channelId, threadTimestamp)
    ) {
      return notAllowed;
    }
    if (buttons.length > 0 && text.length > maxSectionTextLength) {
      return failure(`A message with buttons holds at most ${maxSectionTextLength.toLocaleString("en-US")} characters of text. Shorten it, or post the details in the thread.`);
    }
    const result = await recordedWrite({
      claim,
      dependencies,
      identity: [channelId, threadTimestamp ?? null, text, ...(buttons.length > 0 ? [buttons] : [])],
      kind: "send_slack_message",
      // A press of a button finds the message's run, labels, and connection
      // here.
      redactedInput: {
        channelId,
        ...(threadTimestamp ? { threadTimestamp } : {}),
        ...(buttons.length > 0
          ? { buttons: buttons.map((button) => button.label), integrationAccountId: claim.account.id }
          : {}),
      },
      toolName: name,
      write: async (attemptId) => {
        const timestamp = await dependencies.postMessage({
          accessToken: botToken,
          ...(buttons.length > 0
            ? {
                blocks: [
                  { text: { text, type: "mrkdwn" }, type: "section" },
                  automationButtonsBlock(claim.runId, buttons),
                ],
              }
            : {}),
          channelId,
          clientMessageId: attemptId,
          text,
          ...(threadTimestamp ? { threadTimestamp } : {}),
        });
        return `${channelId}:${timestamp ?? "sent"}`;
      },
    });
    const timestamp = result.externalReference?.split(":")[1];
    return success({
      channelId,
      ...(timestamp && timestamp !== "sent" ? { timestamp } : {}),
      ...(threadTimestamp ? { threadTimestamp } : {}),
      ...(result.repeated ? { note: "This message was already posted in this run." } : {}),
    });
  }
  if (name === "slack_start_file_upload") {
    // An uploaded file is shown only once slack_finish_file_upload posts it,
    // so a run with nowhere to post gets no upload either.
    if (!canWriteAnywhere(scope)) return notAllowed;
    const parsed = startFileUploadInput.safeParse(args);
    if (!parsed.success) return failure("Invalid tool arguments");
    const upload = await dependencies.startFileUpload({
      accessToken: botToken,
      filename: parsed.data.filename,
      length: parsed.data.length,
      signal,
    });
    return success({ file_id: upload.fileId, upload_url: upload.uploadUrl });
  }
  if (name === "slack_finish_file_upload") {
    const parsed = finishFileUploadInput.safeParse(args);
    if (!parsed.success) return failure("Invalid tool arguments");
    const {
      channel_id: channelId,
      files,
      initial_comment: initialComment,
      thread_ts: threadTimestamp,
    } = parsed.data;
    if (
      !canWriteChannel(scope, channelId) &&
      !inTriggerThread(scope, channelId, threadTimestamp)
    ) {
      return notAllowed;
    }
    const result = await recordedWrite({
      claim,
      dependencies,
      identity: [channelId, threadTimestamp ?? null, files.map((file) => file.file_id)],
      kind: "send_slack_message",
      redactedInput: {
        channelId,
        files: files.length,
        ...(threadTimestamp ? { threadTimestamp } : {}),
      },
      toolName: name,
      write: async () => {
        await dependencies.finishFileUpload({
          accessToken: botToken,
          channelId,
          files: files.map((file) => ({ id: file.file_id, ...(file.title ? { title: file.title } : {}) })),
          ...(initialComment ? { initialComment } : {}),
          signal,
          ...(threadTimestamp ? { threadTimestamp } : {}),
        });
        return `${channelId}:files:${files.map((file) => file.file_id).join(",")}`;
      },
    });
    return success({
      channelId,
      files: files.length,
      ...(threadTimestamp ? { threadTimestamp } : {}),
      ...(result.repeated ? { note: "These files were already posted in this run." } : {}),
    });
  }
  if (name === "slack_add_reaction" || name === "slack_remove_reaction") {
    const parsed = reactionInput.safeParse(args);
    if (!parsed.success) return failure("Invalid tool arguments");
    const { channel_id: channelId, name: reaction, timestamp } = parsed.data;
    const triggerMessage = scope.thread?.channelId === channelId &&
      (scope.thread.timestamp === timestamp || scope.thread.threadTimestamp === timestamp);
    if (!canWriteChannel(scope, channelId) && !triggerMessage) return notAllowed;
    const adding = name === "slack_add_reaction";
    await recordedWrite({
      claim,
      dependencies,
      // Adding and removing can alternate, and Slack already ignores a
      // repeat, so each call is its own write rather than an earlier result.
      identity: [channelId, timestamp, reaction, randomUUID()],
      kind: adding ? "add_slack_reaction" : "remove_slack_reaction",
      redactedInput: { channelId, name: reaction, timestamp },
      toolName: name,
      write: async () => {
        await (adding ? dependencies.addReaction : dependencies.removeReaction)({
          accessToken: botToken,
          channelId,
          name: reaction,
          timestamp,
        });
        return `${channelId}:${timestamp}:${reaction}`;
      },
    });
    return success({ channelId, name: reaction, timestamp });
  }
  throw new UnknownSlackToolError();
}

const slackToolNames = new Set([
  "slack_add_reaction",
  "slack_finish_file_upload",
  "slack_post_message",
  "slack_read_channel",
  "slack_read_thread",
  "slack_remove_reaction",
  "slack_search_channel",
  "slack_start_file_upload",
]);

export class UnknownSlackToolError extends Error {
  constructor() {
    super("Unknown Slack tool");
    this.name = "UnknownSlackToolError";
  }
}

// Slack API errors go back to the agent as tool errors so it can adjust.
export async function callSlackTool(input: {
  args: unknown;
  claim: AutomationContextBrokerClaim;
  dependencies: SlackToolDependencies;
  name: string;
  signal: AbortSignal;
}): Promise<SlackToolResult> {
  if (!slackToolNames.has(input.name)) throw new UnknownSlackToolError();
  const scope = slackToolScope(input.claim);
  try {
    return await runTool(
      input.claim,
      scope,
      input.name,
      input.args,
      input.signal,
      input.dependencies,
    );
  } catch (error) {
    if (error instanceof SlackApiError && error.code === "missing_scope" && error.method.startsWith("files.")) {
      return failure("This Slack connection cannot upload files. A workspace admin needs to reconnect Slack in Superlog to allow it.");
    }
    if (error instanceof SlackApiError) {
      return failure(`Slack ${error.method} failed: ${error.code}`);
    }
    if (error instanceof AggregateError && error.errors.some((item) => item instanceof SlackApiError)) {
      return failure("Slack did not accept the message. Try again later.");
    }
    if (error instanceof Error && error.message === "Automation action has an unresolved prior attempt") {
      return failure("The same Slack call is still in progress.");
    }
    throw error;
  }
}
