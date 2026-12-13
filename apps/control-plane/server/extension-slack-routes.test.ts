import { describe, expect, it, vi } from "vitest";
import { SlackApiError } from "../../../packages/core/src/integrations/slack.js";
import { createExtensionSlackRoutes } from "./extension-slack-routes.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const integrationAccountId = "00000000-0000-4000-8000-000000000002";
const message = { organizationId, integrationAccountId, channelId: "C0123", text: "Blocked a scanner" };

function setup(overrides: Partial<NonNullable<Parameters<typeof createExtensionSlackRoutes>[0]>> = {}) {
  const deps = {
    environment: { RESPONDER_SHIELD_TOKEN: "shield-token", RESPONDER_EXTENSION_TOKEN: "" } as NodeJS.ProcessEnv,
    channel: vi.fn(async () => ({ encryptedCredentials: "sealed", metadata: {} })),
    decrypt: vi.fn(() => ({ accessToken: "xoxb-test" })),
    post: vi.fn(async () => "1700000000.000100"),
    ...overrides,
  };
  const app = createExtensionSlackRoutes(deps as never);
  const send = (body: unknown, token: string | null = "shield-token") =>
    app.request("/slack-messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
  return { deps, send };
}

describe("extension Slack messages", () => {
  it("requires a configured extension token", async () => {
    const { send, deps } = setup();
    expect((await send(message, null)).status).toBe(401);
    expect((await send(message, "wrong")).status).toBe(401);
    // An empty token never matches an empty bearer.
    expect((await send(message, "")).status).toBe(401);
    expect(deps.post).not.toHaveBeenCalled();
  });

  it("accepts the general extension token too", async () => {
    const { send } = setup({
      environment: { RESPONDER_EXTENSION_TOKEN: "extension-token" } as NodeJS.ProcessEnv,
    });
    expect((await send(message, "extension-token")).status).toBe(200);
  });

  it("rejects a malformed message", async () => {
    const { send, deps } = setup();
    for (const body of [
      null,
      { ...message, organizationId: "org" },
      { ...message, text: "" },
      { ...message, threadTs: "yesterday" },
      { ...message, extra: true },
    ]) {
      const response = await send(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_message" });
    }
    expect(deps.channel).not.toHaveBeenCalled();
  });

  it("refuses a channel the workspace does not have", async () => {
    const { send, deps } = setup({ channel: vi.fn(async () => null) as never });
    const response = await send(message);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "channel_unavailable" });
    expect(deps.channel).toHaveBeenCalledWith({ organizationId, integrationAccountId, channelId: "C0123" });
    expect(deps.post).not.toHaveBeenCalled();
  });

  it("treats credentials that do not decrypt as an unavailable channel", async () => {
    const { send, deps } = setup({
      decrypt: vi.fn(() => {
        throw new Error("Unsupported state or unable to authenticate data");
      }) as never,
    });
    const response = await send(message);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "channel_unavailable" });
    expect(deps.post).not.toHaveBeenCalled();
  });

  it("posts with the workspace's token and returns the message timestamp", async () => {
    const { send, deps } = setup();
    const response = await send({
      ...message,
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "hi" } }],
      threadTs: "1700000000.000001",
      clientMessageId: "00000000-0000-4000-8000-000000000003",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ts: "1700000000.000100" });
    expect(deps.post).toHaveBeenCalledWith({
      accessToken: "xoxb-test",
      channelId: "C0123",
      text: "Blocked a scanner",
      unfurlLinks: false,
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "hi" } }],
      threadTimestamp: "1700000000.000001",
      clientMessageId: "00000000-0000-4000-8000-000000000003",
    });
  });

  it("reports whether a Slack error is worth retrying", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refused = setup({
      post: vi.fn(async () => {
        throw new SlackApiError("chat.postMessage", "not_in_channel");
      }),
    });
    const response = await refused.send(message);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "not_in_channel", retryable: false });

    const limited = setup({
      post: vi.fn(async () => {
        throw new SlackApiError("chat.postMessage", "ratelimited");
      }),
    });
    expect(await (await limited.send(message)).json()).toEqual({ error: "ratelimited", retryable: true });

    // A thread that no longer exists cannot be fixed by sending the same reply again.
    for (const code of ["thread_not_found", "invalid_thread_ts"]) {
      const threadGone = setup({
        post: vi.fn(async () => {
          throw new SlackApiError("chat.postMessage", code);
        }),
      });
      expect(await (await threadGone.send(message)).json()).toEqual({ error: code, retryable: false });
    }

    const down = setup({
      post: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    });
    expect(await (await down.send(message)).json()).toEqual({ error: "slack_error", retryable: true });
    expect(JSON.stringify(error.mock.calls)).not.toContain("Blocked a scanner");
    expect(JSON.stringify(error.mock.calls)).not.toContain("xoxb-test");
    error.mockRestore();
  });
});
