import { Hono } from "hono";
import { z } from "zod";
import { verifyBearerToken } from "../../../packages/core/src/auth/internal.js";
import { decryptCredentials } from "../../../packages/core/src/credentials/encryption.js";
import { getSlackChannelConnection } from "../../../packages/core/src/db/integrations.js";
import { postSlackMessage } from "../../../packages/core/src/integrations/slack.js";

const messageSchema = z
  .object({
    organizationId: z.string().uuid(),
    integrationAccountId: z.string().uuid(),
    channelId: z.string().min(1).max(40),
    text: z.string().min(1).max(3000),
    blocks: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
    threadTs: z.string().regex(/^\d+\.\d+$/u).optional(),
    clientMessageId: z.string().uuid().optional(),
  })
  .strict();

const credentialsSchema = z.object({ accessToken: z.string().min(1) });

// Slack errors a retry cannot fix: the workspace has to change something.
const permanentSlackErrors = new Set([
  "not_in_channel",
  "channel_not_found",
  "is_archived",
  "invalid_blocks",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "invalid_auth",
  "not_authed",
  "missing_scope",
  "team_access_not_granted",
  "ekm_access_denied",
  "msg_too_long",
  "thread_not_found",
  "invalid_thread_ts",
]);

function slackErrorCode(error: unknown): string | null {
  // A retried post that failed twice reports the last attempt's error.
  const last = error instanceof AggregateError ? error.errors.at(-1) : error;
  const code = typeof last === "object" && last !== null && "code" in last ? last.code : null;
  return typeof code === "string" ? code : null;
}

function extensionTokens(environment: NodeJS.ProcessEnv): string[] {
  return [environment.RESPONDER_SHIELD_TOKEN, environment.RESPONDER_EXTENSION_TOKEN]
    .map((token) => token?.trim() ?? "")
    .filter((token) => token.length > 0);
}

const defaults = {
  environment: process.env as NodeJS.ProcessEnv,
  channel: getSlackChannelConnection,
  decrypt: (encrypted: string) => decryptCredentials<Record<string, unknown>>(encrypted),
  post: postSlackMessage,
};

// Extensions (private services next to the application) post to a
// workspace's own Slack channels through this route, since only the
// application holds the key that decrypts the workspace's Slack credentials.
// The channel must belong to a connected Slack account of that workspace.
export function createExtensionSlackRoutes(deps: Partial<typeof defaults> = {}) {
  const { environment, channel, decrypt, post } = { ...defaults, ...deps };
  return new Hono().post("/slack-messages", async (context) => {
    const authorization = context.req.header("authorization") ?? null;
    if (!extensionTokens(environment).some((token) => verifyBearerToken(authorization, token))) {
      return context.json({ error: "Unauthorized" }, 401);
    }
    const parsed = messageSchema.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) return context.json({ error: "invalid_message" }, 400);
    const message = parsed.data;

    const connection = await channel({
      organizationId: message.organizationId,
      integrationAccountId: message.integrationAccountId,
      channelId: message.channelId,
    });
    let credentials: ReturnType<typeof credentialsSchema.safeParse> | null = null;
    try {
      credentials = connection?.encryptedCredentials
        ? credentialsSchema.safeParse(decrypt(connection.encryptedCredentials))
        : null;
    } catch {
      // Credentials that no longer decrypt are as good as a missing connection.
      credentials = null;
    }
    if (!credentials?.success) return context.json({ error: "channel_unavailable" }, 404);

    try {
      const ts = await post({
        accessToken: credentials.data.accessToken,
        channelId: message.channelId,
        text: message.text,
        unfurlLinks: false,
        ...(message.blocks ? { blocks: message.blocks } : {}),
        ...(message.threadTs ? { threadTimestamp: message.threadTs } : {}),
        ...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}),
      });
      if (!ts) throw new Error("Slack returned no message timestamp");
      return context.json({ ts });
    } catch (error) {
      const code = slackErrorCode(error);
      const retryable = !code || !permanentSlackErrors.has(code);
      console.error(
        JSON.stringify({
          event: "extension_slack_message_failed",
          organizationId: message.organizationId,
          error: code ?? (error instanceof Error ? error.name : "unknown"),
          retryable,
        }),
      );
      return context.json({ error: code ?? "slack_error", retryable }, 502);
    }
  });
}
