import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  app,
  authHandlerErrorMessage,
  logAuthCallback,
  MAX_REQUEST_BODY_BYTES,
  MAX_SHIELD_EVENTS_BODY_BYTES,
  sessionCookieFingerprint,
} from "./app.js";
import {
  isAxiomMonitorResolution,
  isHoneycombResolution,
  isResolvedSlackAlert,
  isPostHogInactiveMessage,
  isSentryIssueAlert,
  isSlackErrorRecap,
  isSlackIssueResolutionMessage,
  investigatingSlackMessage,
  isSupportedSlackMessageSubtype,
  logAcceptedSlackAppAlert,
  logSlackAcknowledgementFailure,
  slackCopyPromptResponse,
  slackAlertProvider,
  slackAwsAlarm,
  slackMessageBody,
  slackPullRequestQueuedResponse,
  shouldIgnoreResolvedSlackAlert,
} from "./webhooks/slack.js";
import {
  sentryIssueBody,
  verifySentrySignature,
} from "./webhooks/sentry.js";
import { queueAutomationRun } from "./automations/queue.js";
import { startSlackIssueRemediation } from "./issues/remediation.js";
import {
  queueInvestigation,
  queueSlackThreadInvestigation,
} from "./investigations/queue.js";

const slackWebhookMocks = vi.hoisted(() => ({
  findAutomationsForSlackEvent: vi.fn().mockResolvedValue([]),
  findAgentsForSlackEvent: vi.fn(),
  getSlackChannelConnection: vi.fn(),
  listConnectedSlackAccountsForTeam: vi.fn().mockResolvedValue([]),
  organizationHasCapability: vi.fn().mockResolvedValue(false),
  recordInvestigationSlackSource: vi.fn(),
  recordSlackMessageAuthor: vi.fn().mockResolvedValue(undefined),
}));

vi.mock(
  "../../../packages/core/src/db/organization-capabilities.js",
  async (importOriginal) => ({
    ...(await importOriginal()),
    organizationHasCapability: slackWebhookMocks.organizationHasCapability,
  }),
);

vi.mock("../../../packages/core/src/db/automations.js", async (importOriginal) => ({
  ...(await importOriginal()),
  findAutomationsForSlackEvent: slackWebhookMocks.findAutomationsForSlackEvent,
  recordSlackMessageAuthor: slackWebhookMocks.recordSlackMessageAuthor,
}));

vi.mock("./automations/queue.js", () => ({
  closeAutomationQueue: vi.fn(),
  queueAutomationRun: vi.fn(),
  queueAutomationRunReply: vi.fn(),
  queueSandboxImageBuild: vi.fn(),
}));

vi.mock("../../../packages/core/src/db/agents.js", async (importOriginal) => ({
  ...(await importOriginal()),
  findAgentsForSlackEvent: slackWebhookMocks.findAgentsForSlackEvent,
}));

vi.mock(
  "../../../packages/core/src/db/integrations.js",
  async (importOriginal) => ({
    ...(await importOriginal()),
    getSlackChannelConnection: slackWebhookMocks.getSlackChannelConnection,
    listConnectedSlackAccountsForTeam:
      slackWebhookMocks.listConnectedSlackAccountsForTeam,
  }),
);

vi.mock(
  "../../../packages/core/src/db/investigations.js",
  async (importOriginal) => ({
    ...(await importOriginal()),
    recordInvestigationSlackSource:
      slackWebhookMocks.recordInvestigationSlackSource,
  }),
);

vi.mock("./issues/remediation.js", () => ({
  startIssueRemediation: vi.fn(),
  startSlackIssueRemediation: vi.fn(),
}));

vi.mock("./tenant.js", () => ({
  getActiveTenant: vi.fn().mockResolvedValue({
    ok: false,
    error: "Unauthorized",
    status: 401,
  }),
}));

vi.mock("./investigations/queue.js", () => ({
  closeInvestigationQueue: vi.fn(),
  queueInvestigation: vi.fn(),
  queueSlackThreadInvestigation: vi.fn(),
}));

describe("control-plane API", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("logs successful OAuth redirects as info and failures as errors", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    logAuthCallback("github", 302, true);
    logAuthCallback("github", 400, false);

    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: "auth_callback",
        provider: "github",
        status: 302,
        setsSessionCookie: true,
      }),
    );
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({
        event: "auth_callback",
        provider: "github",
        status: 400,
        setsSessionCookie: false,
      }),
    );
  });

  it("creates a stable, non-reversible session cookie fingerprint", () => {
    const cookie = "__Secure-responder-auth.session_token=secret-token.signature";
    const fingerprint = sessionCookieFingerprint(cookie);

    expect(fingerprint).toHaveLength(12);
    expect(fingerprint).toBe(sessionCookieFingerprint(cookie));
    expect(fingerprint).not.toContain("secret-token");
    expect(sessionCookieFingerprint("unrelated=value")).toBe("unknown");
  });

  it("classifies auth handler errors without logging raw messages", () => {
    expect(authHandlerErrorMessage(new Error("DATABASE_URL is required"))).toBe(
      "database_error",
    );
    expect(authHandlerErrorMessage(new Error("connection timed out"))).toBe(
      "timeout_error",
    );
    expect(authHandlerErrorMessage(new Error("request failed"))).toBe(
      "internal_error",
    );
  });

  it("reports a healthy service", async () => {
    const response = await app.request("/api/health");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      service: "responder-control-plane",
      status: "ok",
    });
  });

  it("rejects oversized declared request bodies before auth parsing", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await app.request("/api/auth/admin/impersonate-user", {
      body: "{}",
      headers: {
        "content-length": String(MAX_REQUEST_BODY_BYTES + 1),
        "content-type": "application/json",
      },
      method: "POST",
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      error: "Request body too large",
    });
    expect(warning).toHaveBeenCalledWith(
      JSON.stringify({
        contentLength: String(MAX_REQUEST_BODY_BYTES + 1),
        event: "request_body_too_large",
        maxBytes: MAX_REQUEST_BODY_BYTES,
        pathname: "/api/auth/admin/impersonate-user",
      }),
    );
  });

  it("accepts signed webhook payloads larger than the API body limit", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "webhook-secret");
    const body = JSON.stringify({
      padding: "x".repeat(MAX_REQUEST_BODY_BYTES),
    });
    const signature = `sha256=${createHmac("sha256", "webhook-secret")
      .update(body, "utf8")
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/github", {
      body,
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-hub-signature-256": signature,
      },
      method: "POST",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, ignored: true });
  });

  it("keeps the 1 MiB streamed-body limit on non-GitHub webhooks", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_REQUEST_BODY_BYTES));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    const request = new Request("http://localhost/api/webhooks/slack", {
      body,
      headers: { "content-type": "application/json" },
      method: "POST",
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const response = await app.request(request);

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      error: "Request body too large",
    });
    expect(warning).toHaveBeenCalledWith(
      JSON.stringify({
        contentLength: null,
        event: "request_body_too_large",
        maxBytes: MAX_REQUEST_BODY_BYTES,
        pathname: "/api/webhooks/slack",
      }),
    );
  });

  it.each(["/api/shield/v2/events", "/api/shield/v2/events/"])(
    "accepts Shield event batches up to 5 MiB at %s",
    async (path) => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      // Streamed bodies carry no content-length, so the limit has to count bytes.
      const streamOf = (size: number) =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            const chunk = new Uint8Array(64 * 1024).fill(0x20);
            for (let sent = 0; sent < size; sent += chunk.length) {
              controller.enqueue(chunk.subarray(0, Math.min(chunk.length, size - sent)));
            }
            controller.close();
          },
        });
      const post = (size: number) =>
        app.request(path, {
          body: streamOf(size),
          duplex: "half",
          headers: { "content-type": "application/json" },
          method: "POST",
        } as RequestInit);

      const accepted = await post(MAX_REQUEST_BODY_BYTES * 2);
      expect(accepted.status).not.toBe(413);

      const rejected = await post(MAX_SHIELD_EVENTS_BODY_BYTES + 1);
      expect(rejected.status).toBe(413);
      expect(warning).toHaveBeenCalledWith(
        JSON.stringify({
          contentLength: null,
          event: "request_body_too_large",
          maxBytes: MAX_SHIELD_EVENTS_BODY_BYTES,
          pathname: path,
        }),
      );
    },
  );

  it("routes the GitHub App setup callback to the integration flow", async () => {
    const response = await app.request(
      "https://responder.example/api/auth/github/callback" +
        "?code=github-code" +
        "&installation_id=12345" +
        "&setup_action=install" +
        "&state=responder-v1.callback.nonce",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/api/integrations/github/callback" +
        "?code=github-code" +
        "&installation_id=12345" +
        "&setup_action=install" +
        "&state=responder-v1.callback.nonce",
    );
  });

  it("routes the legacy Sentry callback to the integration flow", async () => {
    const response = await app.request(
      "https://responder.example/sentry/oauth/callback" +
        "?code=sentry-code" +
        "&installationId=00000000-0000-4000-8000-000000000000" +
        "&orgSlug=customer" +
        "&state=responder-v1.callback.nonce",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://responder.example/api/integrations/sentry/callback" +
        "?code=sentry-code" +
        "&installationId=00000000-0000-4000-8000-000000000000" +
        "&orgSlug=customer" +
        "&state=responder-v1.callback.nonce",
    );
  });

  it("rejects unauthenticated investigation requests", async () => {
    const response = await app.request("/api/investigations", {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json" },
    });

    expect(response.status).toBe(401);
  });

  it("rejects unauthenticated agent reads", async () => {
    const [listResponse, optionsResponse, issuesResponse] = await Promise.all([
      app.request("/api/agents"),
      app.request("/api/agents/options"),
      app.request("/api/issues"),
    ]);

    expect(listResponse.status).toBe(401);
    expect(optionsResponse.status).toBe(401);
    expect(issuesResponse.status).toBe(401);
  });

  it("rejects unauthenticated agent writes", async () => {
    const [createResponse, slackRefreshResponse, githubRefreshResponse] =
      await Promise.all([
      app.request("/api/agents", {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      }),
      app.request("/api/agents/options/refresh/slack", { method: "POST" }),
      app.request("/api/agents/options/refresh/github", { method: "POST" }),
    ]);

    expect(createResponse.status).toBe(401);
    expect(slackRefreshResponse.status).toBe(401);
    expect(githubRefreshResponse.status).toBe(401);
  });

  it("rejects unauthenticated billing requests", async () => {
    const [summaryResponse, checkoutResponse] = await Promise.all([
      app.request("/api/billing"),
      app.request("/api/billing/checkout", { method: "POST" }),
    ]);

    expect(summaryResponse.status).toBe(401);
    expect(checkoutResponse.status).toBe(401);
  });

  it("answers signed Slack URL verification requests", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "url_verification",
      challenge: "slack-challenge",
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      challenge: "slack-challenge",
    });
  });

  it("rejects unsigned Slack webhook requests", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body: JSON.stringify({ type: "url_verification", challenge: "nope" }),
      headers: { "content-type": "application/json" },
    });

    expect(response.status).toBe(401);
  });

  it("verifies Sentry webhooks against the raw request body", () => {
    const rawBody = JSON.stringify({ action: "created", data: { issue: {} } });
    const signature = createHmac("sha256", "sentry-secret")
      .update(rawBody, "utf8")
      .digest("hex");

    expect(
      verifySentrySignature({
        rawBody,
        signature,
        clientSecret: "sentry-secret",
      }),
    ).toBe(true);
    expect(
      verifySentrySignature({
        rawBody: `${rawBody} `,
        signature,
        clientSecret: "sentry-secret",
      }),
    ).toBe(false);
  });

  it("rejects unsigned Sentry webhook requests", async () => {
    vi.stubEnv("SENTRY_CLIENT_SECRET", "sentry-secret");
    const response = await app.request("/api/webhooks/sentry", {
      method: "POST",
      body: JSON.stringify({ action: "created" }),
      headers: {
        "content-type": "application/json",
        "sentry-hook-resource": "issue",
      },
    });

    expect(response.status).toBe(401);
  });

  it("normalizes useful Sentry issue context for an investigation", () => {
    const body = sentryIssueBody({
      id: "123",
      shortId: "EXAMPLE-1",
      title: "Cannot read properties of null",
      level: "error",
      project: {
        id: "456",
        name: "Example",
        slug: "example",
        platform: "javascript-nextjs",
      },
      issueCategory: "error",
      firstSeen: "2026-07-31T12:00:00Z",
    });

    expect(JSON.parse(body)).toMatchObject({
      shortId: "EXAMPLE-1",
      title: "Cannot read properties of null",
      project: { id: "456", slug: "example" },
      platform: "javascript-nextjs",
      issueCategory: "error",
    });
  });

  it("classifies known providers and generic app alerts", () => {
    expect(
      slackAlertProvider({
        body: "Triggered: Error logs",
        botAppId: "A-DATADOG",
        botId: "B-DATADOG",
        botName: "Datadog",
      }),
    ).toBe("datadog");
    expect(
      slackAlertProvider({
        body: "A new issue occurred",
        botAppId: "A-SENTRY",
        botId: "B-SENTRY",
        botName: "Sentry",
      }),
    ).toBe("sentry");
    expect(
      slackAlertProvider({
        body: "🔴 Log alert 'Checkout errors' is firing",
        botAppId: "A-POSTHOG",
        botId: "B-POSTHOG",
        botName: "PostHog",
      }),
    ).toBe("posthog");
    expect(
      slackAlertProvider({
        body: "Look at https://app.datadoghq.eu/logs",
      }),
    ).toBeNull();
    expect(
      slackAlertProvider({
        body: "Look at https://sentry.io/organizations/example/issues/1",
        botAppId: "A-OTHER",
        botId: "B-OTHER",
        botName: "Release bot",
      }),
    ).toBeNull();
    expect(
      slackAlertProvider({
        body: "Triggered: <https://app.datadoghq.com/monitors/1|View>",
        botAppId: "A-NAMELESS",
        botId: "B-NAMELESS",
      }),
    ).toBe("datadog");
    expect(
      slackAlertProvider({
        body: "Alert: checkout latency is above the threshold",
        botAppId: "A-CLICKSTACK",
        botId: "B-CLICKSTACK",
        botName: "ClickStack",
      }),
    ).toBe("app");
    expect(
      slackAlertProvider({
        body: "Production alert needs another look",
        subtype: "thread_broadcast",
      }),
    ).toBe("app");
    expect(
      slackAlertProvider({
        body: "Alerting rules were updated",
        botAppId: "A-OTHER",
        botId: "B-OTHER",
        botName: "Release bot",
      }),
    ).toBeNull();
    expect(
      isResolvedSlackAlert(
        ':white_check_mark: Alert for "test" - 0 lines found',
      ),
    ).toBe(true);
    expect(isResolvedSlackAlert('✅ Alert for "test" - 0 lines found')).toBe(
      true,
    );
    expect(isResolvedSlackAlert('🚨 Alert for "test" - 1 line found')).toBe(
      false,
    );
  });

  it("recognizes Axiom monitor resolutions", () => {
    const resolved = [
      "Resolved: Checkout errors (&gt; 50/min)",
      "```Current value is below or equal to the threshold value of 50```",
      "notifications resolved icon",
      "<https://app.axiom.co/acme/monitors/view/mon_123|View Monitor>",
    ].join("\n");
    const triggered = resolved
      .replace("Resolved:", "Triggered:")
      .replace("is below or equal to", "of 212 is above");
    expect(isAxiomMonitorResolution({ body: resolved, isAppMessage: true, senderName: "Axiom" })).toBe(true);
    expect(isAxiomMonitorResolution({ body: resolved, isAppMessage: true })).toBe(true);
    expect(isAxiomMonitorResolution({ body: triggered, isAppMessage: true, senderName: "Axiom" })).toBe(false);
    expect(isAxiomMonitorResolution({ body: resolved, isAppMessage: false })).toBe(false);
    expect(isAxiomMonitorResolution({ body: "Resolved: checkout latency", isAppMessage: true, senderName: "Grafana" })).toBe(false);
    expect(isAxiomMonitorResolution({ body: "Resolved: flaky test", isAppMessage: true, senderName: "Nova Axiom" })).toBe(false);
  });

  it("recognizes Honeycomb resolutions", () => {
    const triggerResolved = [
      ":bee: Resolved: capacity-gate-pruned -- test environment:",
      "Current value no longer greater than threshold value (0) for any hb.provider -- We will send another alert when the trigger threshold is met. -- <https://ui.honeycomb.io/acme/environments/test/datasets/worker/triggers/abc123>",
    ].join("\n");
    const triggerFired = triggerResolved
      .replace("Resolved:", "Triggered:")
      .replace("Current value no longer greater than", "Currently greater than");
    const sloResolved = "Resolved -- The error budget for SLO job-time is no longer in danger of being exhausted. -- test -- <https://ui.honeycomb.io/acme/environments/test/datasets/gateway/slo/abc123>";
    expect(isHoneycombResolution({ body: triggerResolved, isAppMessage: true, senderName: "Honeycomb" })).toBe(true);
    expect(isHoneycombResolution({ body: triggerResolved, isAppMessage: true })).toBe(true);
    expect(isHoneycombResolution({ body: sloResolved, isAppMessage: true, senderName: "Honeycomb" })).toBe(true);
    expect(isHoneycombResolution({ body: triggerFired, isAppMessage: true, senderName: "Honeycomb" })).toBe(false);
    expect(isHoneycombResolution({ body: triggerResolved, isAppMessage: false })).toBe(false);
    expect(isHoneycombResolution({ body: "Resolved: checkout latency", isAppMessage: true, senderName: "Grafana" })).toBe(false);
    expect(isHoneycombResolution({ body: "Resolved the flaky test", isAppMessage: true, senderName: "Honeycomb" })).toBe(false);
  });

  it("accepts Sentry thread broadcasts as alert messages", () => {
    const event = {
      type: "message" as const,
      app_id: "A-SENTRY",
      bot_id: "B-SENTRY",
      channel: "C-INCIDENTS",
      ts: "1700000001.000001",
      thread_ts: "1700000000.000001",
      subtype: "thread_broadcast",
      text: "APP-44 ingest dropped event",
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "<https://sentry.io/organizations/example/issues/44|APP-44>",
          },
        },
      ],
    };
    const body = slackMessageBody(event);

    expect(isSupportedSlackMessageSubtype(event.subtype)).toBe(true);
    expect(body).toContain("https://sentry.io/");
    expect(
      slackAlertProvider({
        body,
        botAppId: event.app_id,
        botId: event.bot_id,
      }),
    ).toBe("sentry");
    expect(isSupportedSlackMessageSubtype("channel_join")).toBe(false);
  });

  it.each([
    {
      name: "Datadog trigger",
      body: [
        "Triggered: Error logs",
        "More than 1 log event matched.",
        "<https://app.datadoghq.eu/logs?query=status%3Aerror|View in Log Explorer>",
      ].join("\n"),
      botName: "Datadog",
      expectedProvider: "datadog",
      subtype: undefined,
    },
    {
      name: "Sentry issue card from the screenshot",
      body: [
        "[demo] SyntaxError: Expected property name or '}' in JSON at position 2 (line 1 column 3)",
        "POST /api/plants/marigold",
        "<https://demo.sentry.io/issues/140145603/|SyntaxError>",
        "Events: 3 First Seen: 2026-08-03",
      ].join("\n"),
      botName: "Sentry",
      expectedProvider: "sentry",
      subtype: undefined,
    },
    {
      name: "Sentry exception card",
      body: [
        "[example-tasks] NodeExecutionException: Image processing timed out. Please try again.",
        "<https://example.sentry.io/issues/140145604/|NodeExecutionException>",
      ].join("\n"),
      botName: "Sentry",
      expectedProvider: "sentry",
      subtype: undefined,
    },
    {
      name: "minimal Sentry test card",
      body: "[demo] Test Issue",
      botName: "Sentry",
      expectedProvider: "sentry",
      subtype: undefined,
    },
    {
      name: "Sentry issue thread broadcast",
      body: [
        "APP-44 ingest dropped event",
        "<https://sentry.io/organizations/example/issues/44|APP-44>",
      ].join("\n"),
      botName: undefined,
      expectedProvider: "sentry",
      subtype: "thread_broadcast",
    },
    {
      name: "PostHog firing logs alert",
      body: [
        "🔴 Log alert 'Checkout errors' is firing",
        "Threshold breached: 42 logs in 5m",
        "<https://us.posthog.com/project/1/logs|View logs>",
      ].join("\n"),
      botName: "PostHog",
      expectedProvider: "posthog",
      subtype: undefined,
    },
    {
      name: "generic self-hosted HyperDX alert",
      body: "Alert: checkout latency exceeded 2 seconds",
      botName: "HyperDX",
      expectedProvider: "app",
      subtype: undefined,
    },
    {
      name: "AWS CloudWatch alarm notification",
      body: [
        "The alarm productUpdateWebhook-DlqAlarm changed state to ALARM: Threshold Crossed.",
        "https://eu-west-1.console.aws.amazon.com/cloudwatch/home?region=eu-west-1#alarmsV2:alarm/productUpdateWebhook-DlqAlarm",
        "There are failed messages in the productUpdateWebhook dead letter queue.",
      ].join("\n"),
      botName: "AWS Alarm notification",
      expectedProvider: "aws",
      subtype: "bot_message",
    },
    {
      name: "rich AWS RDS alarm card",
      body: [
        "🚨 CRITICAL: Freeable Memory",
        "DB Instance: dialog-monolith-production-encrypteddatabasecluster",
        "Condition: Freeable Memory < 500 MiB for 3 consecutive periods",
        "Reason: Threshold Crossed: 3 datapoints were less than the threshold.",
        "Alarm Details",
        "https://eu-west-1.console.aws.amazon.com/cloudwatch/home?region=eu-west-1#alarmsV2:alarm/dialog-monolith-freeable-memory",
      ].join("\n"),
      botName: "AWS Alarm notification",
      expectedProvider: "aws",
      subtype: "bot_message",
    },
  ])("accepts the observed $name shape", (shape) => {
    const isThreadBroadcast = shape.subtype === "thread_broadcast";
    const provider = slackAlertProvider({
      body: shape.body,
      botAppId: isThreadBroadcast ? undefined : "A-APP",
      botId: isThreadBroadcast ? undefined : "B-BOT",
      botName: shape.botName,
      subtype: shape.subtype,
    });

    expect(provider).toBe(shape.expectedProvider);
    if (provider === "sentry") {
      expect(isSentryIssueAlert(shape.body, shape.subtype)).toBe(true);
    }
    if (provider) {
      expect(
        shouldIgnoreResolvedSlackAlert(provider, shape.body, shape.botName),
      ).toBe(false);
    }
  });

  it("normalizes the exact AWS alarm identity and region", () => {
    const body = [
      "The alarm productUpdateWebhook-DlqAlarm changed state to ALARM: Threshold Crossed.",
      "<https://eu-west-1.console.aws.amazon.com/cloudwatch/home?region=eu-west-1#alarmsV2:alarm/productUpdateWebhook-DlqAlarm|see the alarm>",
    ].join("\n");

    expect(
      slackAwsAlarm({ body, senderName: "AWS Alarm notification" }),
    ).toEqual({
      alarmName: "productUpdateWebhook-DlqAlarm",
      consoleUrl:
        "https://eu-west-1.console.aws.amazon.com/cloudwatch/home?region=eu-west-1#alarmsV2:alarm/productUpdateWebhook-DlqAlarm",
      region: "eu-west-1",
      state: "ALARM",
    });
  });

  it("queues an AWS alarm posted by an app in a watched Slack channel", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    slackWebhookMocks.findAgentsForSlackEvent.mockResolvedValueOnce([
      {
        agentId: "17171717-1717-4717-8717-171717171717",
        integrationAccountId: "04040404-0404-4404-8404-040404040404",
        organizationId: "03030303-0303-4303-8303-030303030303",
        trigger: "slack_channel",
      },
    ]);
    slackWebhookMocks.getSlackChannelConnection.mockResolvedValueOnce(null);
    vi.mocked(queueInvestigation).mockResolvedValueOnce({
      investigationId: "01010101-0101-4101-8101-010101010101",
      jobId: "21212121-2121-4121-8121-212121212121",
      kind: "queued",
    });
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvAwsAlarm",
      event: {
        type: "message",
        subtype: "bot_message",
        bot_id: "B-AWS",
        bot_profile: {
          app_id: "A-AWS",
          name: "AWS Alarm notification",
        },
        channel: "C123",
        ts: "1700000005.000001",
        text: [
          "The alarm responder-aws-alarm-e2e-lambda-errors changed state to ALARM: Threshold Crossed.",
          "https://eu-west-3.console.aws.amazon.com/cloudwatch/home?region=eu-west-3#alarmsV2:alarm/responder-aws-alarm-e2e-lambda-errors",
        ].join("\n"),
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      matchedAgents: 1,
      ok: true,
    });
    expect(queueInvestigation).toHaveBeenCalledWith({
      agentId: "17171717-1717-4717-8717-171717171717",
      attributes: {
        awsAlarmName: "responder-aws-alarm-e2e-lambda-errors",
        awsAlarmRegion: "eu-west-3",
        awsAlarmState: "ALARM",
        awsAlarmUrl:
          "https://eu-west-3.console.aws.amazon.com/cloudwatch/home?region=eu-west-3#alarmsV2:alarm/responder-aws-alarm-e2e-lambda-errors",
        channelId: "C123",
        slackAlertProvider: "aws",
        slackEventId: "EvAwsAlarm",
        teamId: "T123",
        threadTimestamp: "1700000005.000001",
        timestamp: "1700000005.000001",
      },
      body: expect.stringContaining("changed state to ALARM"),
      externalEventId:
        "EvAwsAlarm:17171717-1717-4717-8717-171717171717",
      provider: "slack",
      sourceUrl: "https://slack.com/archives/C123/p1700000005000001",
      title: expect.stringContaining("responder-aws-alarm-e2e-lambda-errors"),
    });
    expect(slackWebhookMocks.recordInvestigationSlackSource).toHaveBeenCalledWith(
      "01010101-0101-4101-8101-010101010101",
      {
        attachments: [],
        authorName: "AWS Alarm notification",
        blocks: [],
        slackTimestamp: "1700000005.000001",
        text: expect.stringContaining("changed state to ALARM"),
      },
    );
  });

  it("acknowledges a Slack alert when the investigation allowance is used up", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    slackWebhookMocks.findAgentsForSlackEvent.mockResolvedValueOnce([
      {
        agentId: "17171717-1717-4717-8717-171717171717",
        integrationAccountId: "04040404-0404-4404-8404-040404040404",
        organizationId: "03030303-0303-4303-8303-030303030303",
        trigger: "slack_channel",
      },
    ]);
    vi.mocked(queueInvestigation).mockResolvedValueOnce({ kind: "blocked" });
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvBlocked",
      event: {
        type: "message",
        subtype: "bot_message",
        bot_id: "B-AWS",
        bot_profile: {
          app_id: "A-AWS",
          name: "AWS Alarm notification",
        },
        channel: "C123",
        ts: "1700000006.000001",
        text: [
          "The alarm checkout-errors changed state to ALARM: Threshold Crossed.",
          "https://eu-west-3.console.aws.amazon.com/cloudwatch/home?region=eu-west-3#alarmsV2:alarm/checkout-errors",
        ].join("\n"),
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      matchedAgents: 1,
      ok: true,
    });
    expect(slackWebhookMocks.recordInvestigationSlackSource).not.toHaveBeenCalled();
    expect(slackWebhookMocks.getSlackChannelConnection).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('"event":"slack_investigation_blocked"'),
    );
  });

  it("ignores AWS alarm recovery and unrelated Amazon Q messages", () => {
    const recovery = [
      "The alarm checkout-errors changed state to OK: Threshold Crossed.",
      "https://eu-west-3.console.aws.amazon.com/cloudwatch/home?region=eu-west-3#alarmsV2:alarm/checkout-errors",
    ].join("\n");
    const provider = slackAlertProvider({
      body: recovery,
      botAppId: "A-AWS",
      botId: "B-AWS",
      botName: "AWS Alarm notification",
    });

    expect(provider).toBe("aws");
    expect(
      shouldIgnoreResolvedSlackAlert(
        provider!,
        recovery,
        "AWS Alarm notification",
      ),
    ).toBe(true);
    expect(
      slackAlertProvider({
        body: "AWS deployment completed successfully.",
        botAppId: "A-AWS",
        botId: "B-AWS",
        botName: "Amazon Q",
      }),
    ).toBeNull();
  });

  it("ignores the channel-message copy of a tagged thread reply", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvHuman",
      event: {
        type: "message",
        channel: "C123",
        ts: "1700000002.000001",
        thread_ts: "1700000001.000001",
        user: "U123",
        text: "<@U-RESPONDER> Can you take another look?",
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "unsupported_alert_sender",
    });
    expect(queueSlackThreadInvestigation).not.toHaveBeenCalled();
  });

  it("queues app mentions as durable Slack thread turns", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    slackWebhookMocks.findAgentsForSlackEvent.mockResolvedValueOnce([
      {
        agentId: "17171717-1717-4717-8717-171717171717",
        integrationAccountId: "04040404-0404-4404-8404-040404040404",
        organizationId: "03030303-0303-4303-8303-030303030303",
        trigger: "slack_thread",
      },
    ]);
    slackWebhookMocks.getSlackChannelConnection.mockResolvedValueOnce(null);
    vi.mocked(queueSlackThreadInvestigation).mockResolvedValueOnce({
      investigationId: "01010101-0101-4101-8101-010101010101",
      jobId: "21212121-2121-4121-8121-212121212121",
      kind: "queued",
    });
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvMention",
      event: {
        type: "app_mention",
        channel: "C123",
        ts: "1700000006.000002",
        thread_ts: "1700000006.000001",
        user: "U123",
        username: "Ada Lovelace",
        text: "<@U-RESPONDER> investigate checkout latency",
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      matchedAgents: 1,
      ok: true,
    });
    expect(queueSlackThreadInvestigation).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "17171717-1717-4717-8717-171717171717",
        attributes: expect.objectContaining({
          channelId: "C123",
          integrationAccountId: "04040404-0404-4404-8404-040404040404",
          slackUserId: "U123",
          slackUserName: "Ada Lovelace",
          teamId: "T123",
          threadTimestamp: "1700000006.000001",
        }),
        externalEventId:
          "EvMention:17171717-1717-4717-8717-171717171717",
        provider: "slack",
      }),
      {
        channelId: "C123",
        teamId: "T123",
        threadTimestamp: "1700000006.000001",
      },
    );
    expect(queueInvestigation).not.toHaveBeenCalled();
  });

  it("marks tag mode mentions as Slack assistant requests with simplified navigation", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    slackWebhookMocks.findAgentsForSlackEvent.mockResolvedValueOnce([
      {
        agentId: "17171717-1717-4717-8717-171717171717",
        integrationAccountId: "04040404-0404-4404-8404-040404040404",
        organizationId: "03030303-0303-4303-8303-030303030303",
        trigger: "slack_thread",
      },
    ]);
    slackWebhookMocks.organizationHasCapability.mockResolvedValueOnce(true);
    slackWebhookMocks.getSlackChannelConnection.mockResolvedValueOnce(null);
    vi.mocked(queueSlackThreadInvestigation).mockResolvedValueOnce({
      investigationId: "01010101-0101-4101-8101-010101010101",
      jobId: "21212121-2121-4121-8121-212121212121",
      kind: "queued",
    });
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvAssistant",
      event: {
        type: "app_mention",
        channel: "C123",
        ts: "1700000007.000001",
        user: "U123",
        text: "<@U-RESPONDER> add retries to the API client and open a PR",
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    expect(slackWebhookMocks.organizationHasCapability).toHaveBeenCalledWith(
      "03030303-0303-4303-8303-030303030303",
      "simplified_navigation",
    );
    expect(queueSlackThreadInvestigation).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({ slackAssistant: true }),
      }),
      expect.anything(),
    );
  });

  it("ignores resolved app alerts that start with a white check mark", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => {});
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvResolved",
      event: {
        type: "message",
        bot_id: "B-CLICKSTACK",
        bot_profile: {
          app_id: "A-CLICKSTACK",
          name: "ClickStack",
        },
        channel: "C123",
        ts: "1700000002.000001",
        text: ':white_check_mark: Alert for "test" - 0 lines found',
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "resolved_alert",
    });
    expect(queueInvestigation).not.toHaveBeenCalled();
    expect(infoLog).toHaveBeenCalledWith(
      JSON.stringify({
        botAppId: "A-CLICKSTACK",
        botId: "B-CLICKSTACK",
        channelId: "C123",
        event: "slack_app_alert_ignored",
        eventId: "EvResolved",
        reason: "resolved_alert",
        teamId: "T123",
      }),
    );
  });

  it("ignores Axiom monitor resolutions before automations see them", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    vi.spyOn(console, "info").mockImplementation(() => {});
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvAxiomResolved",
      event: {
        type: "message",
        subtype: "bot_message",
        bot_id: "B-AXIOM",
        bot_profile: { app_id: "A-AXIOM", name: "Axiom" },
        channel: "C123",
        ts: "1700000002.000001",
        text: "Resolved: Checkout errors (&gt; 50/min)\nnotifications resolved icon\n<https://app.axiom.co/acme/monitors/view/mon_123|View Monitor>",
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "resolved_alert",
    });
    expect(slackWebhookMocks.findAutomationsForSlackEvent).not.toHaveBeenCalled();
    expect(queueAutomationRun).not.toHaveBeenCalled();
  });

  it("ignores Honeycomb resolutions before automations see them", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    vi.spyOn(console, "info").mockImplementation(() => {});
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvHoneycombResolved",
      event: {
        type: "message",
        bot_id: "B-HONEYCOMB",
        app_id: "A-HONEYCOMB",
        bot_profile: { app_id: "A-HONEYCOMB", name: "Honeycomb" },
        channel: "C123",
        ts: "1700000002.000002",
        text: "",
        attachments: [{
          fallback: ":bee: Resolved: capacity-gate-pruned -- test environment:\nCurrent value no longer greater than threshold value (0) for any hb.provider -- <https://ui.honeycomb.io/acme/environments/test/datasets/worker/triggers/abc123>",
          fields: [{ title: ":bee: Resolved: capacity-gate-pruned", value: "" }],
        }],
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "resolved_alert",
    });
    expect(slackWebhookMocks.findAutomationsForSlackEvent).not.toHaveBeenCalled();
    expect(queueAutomationRun).not.toHaveBeenCalled();
  });

  it("ignores aggregate error recap app messages", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => {});
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvErrorRecap",
      event: {
        type: "message",
        bot_id: "B-CLICKSTACK",
        bot_profile: {
          app_id: "A-CLICKSTACK",
          name: "ClickStack",
        },
        channel: "C123",
        ts: "1700000003.000001",
        text: [
          "*:bar_chart: Error recap · last 24h*",
          "78 events · 17 distinct error(s) · 19 alert(s) posted",
          "×47 checkout.payment.prepare.failed",
        ].join("\n"),
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "error_recap",
    });
    expect(queueInvestigation).not.toHaveBeenCalled();
    expect(infoLog).toHaveBeenCalledWith(
      JSON.stringify({
        botAppId: "A-CLICKSTACK",
        botId: "B-CLICKSTACK",
        channelId: "C123",
        event: "slack_app_alert_ignored",
        eventId: "EvErrorRecap",
        reason: "error_recap",
        teamId: "T123",
      }),
    );
  });

  it("ignores issue resolution notifications authored by Slack", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvIssueResolved",
      event: {
        type: "message",
        bot_id: "B-SLACK",
        bot_profile: {
          app_id: "A-SLACK",
          name: "Slack",
        },
        channel: "C123",
        ts: "1700000002.000001",
        text: [
          "DEMO-7 was resolved by operator@example.com",
          "DEMO-7 had its status changed to resolved.",
          'DatabaseError — POST /api/plants/deadlock-dahlia',
          'Project: demo · Alert: Notify #responder-test via Slack',
        ].join("\n"),
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "resolved_alert",
    });
    expect(queueInvestigation).not.toHaveBeenCalled();
  });

  it("ignores Sentry issue activity notifications", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvSentryResolved",
      event: {
        type: "message",
        bot_id: "B-SENTRY",
        bot_profile: {
          app_id: "A-SENTRY",
          name: "Sentry",
        },
        channel: "C123",
        ts: "1700000002.000001",
        text: [
          "Example User marked <https://example.sentry.io/issues/140145603/|APP-FRONTEND-94> as resolved in an upcoming release",
          "Project: example-frontend",
        ].join("\n"),
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "unsupported_sentry_message",
    });
    expect(queueInvestigation).not.toHaveBeenCalled();
  });

  it("applies the generic resolved-alert heuristic only to app alerts", () => {
    const body = "✅ Alert: error rate is above its threshold";

    expect(shouldIgnoreResolvedSlackAlert("app", body)).toBe(true);
    expect(shouldIgnoreResolvedSlackAlert("aws", body, "AWS")).toBe(true);
    expect(shouldIgnoreResolvedSlackAlert("datadog", body)).toBe(false);
    expect(shouldIgnoreResolvedSlackAlert("sentry", body)).toBe(false);
  });

  it("ignores inactive PostHog alert lifecycle messages", () => {
    const resolved = "🟢 Log alert 'Checkout errors' has resolved";
    const disabled = "⚠️ Replay vision alert 'Rage clicks' was auto-disabled";
    const firing = "🔴 Log alert 'Checkout errors' is firing";

    expect(isPostHogInactiveMessage(resolved)).toBe(true);
    expect(isPostHogInactiveMessage(disabled)).toBe(true);
    expect(isPostHogInactiveMessage(firing)).toBe(false);
    expect(shouldIgnoreResolvedSlackAlert("posthog", resolved)).toBe(true);
    expect(shouldIgnoreResolvedSlackAlert("posthog", firing)).toBe(false);
  });

  it("recognizes error recap titles without hiding individual alerts", () => {
    expect(
      isSlackErrorRecap(
        "*:bar_chart: Error recap · last 24h*\n19 alert(s) posted",
      ),
    ).toBe(true);
    expect(isSlackErrorRecap("📊 Error recap - last 7 days")).toBe(true);
    expect(isSlackErrorRecap("Alert: error recap generation failed")).toBe(
      false,
    );
    expect(isSlackErrorRecap("Alert: checkout latency exceeded 2 seconds")).toBe(
      false,
    );
  });

  it("ignores Slack-authored issue resolution messages", () => {
    const body = [
      "DEMO-7 was resolved by operator@example.com",
      "DEMO-7 had its status changed to resolved.",
      'DatabaseError — POST /api/plants/deadlock-dahlia',
      'Project: demo · Alert: Notify #responder-test via Slack',
    ].join("\n");

    expect(isSlackIssueResolutionMessage(body)).toBe(true);
    expect(shouldIgnoreResolvedSlackAlert("app", body, "Slack")).toBe(true);
    expect(shouldIgnoreResolvedSlackAlert("app", body, "Other app")).toBe(
      false,
    );
    expect(shouldIgnoreResolvedSlackAlert("sentry", body, "Slack")).toBe(
      false,
    );
  });

  it.each([
    "Example User marked <https://example.sentry.io/issues/140145603/|APP-FRONTEND-94> as resolved",
    "Example User marked <https://example.sentry.io/issues/140145603/|APP-FRONTEND-94> as resolved in an upcoming release",
    "APP-FRONTEND-94 was resolved by user@example.com",
  ])("rejects the observed Sentry activity shape: %s", (body) => {
    expect(isSentryIssueAlert(body)).toBe(false);
  });

  it("logs accepted generic app alerts without message contents", () => {
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => {});

    logAcceptedSlackAppAlert({
      botAppId: "A-CLICKSTACK",
      botId: "B-CLICKSTACK",
      channelId: "C123",
      eventId: "EvAlert",
      subtype: "thread_broadcast",
      teamId: "T123",
      timestamp: "1700000002.000001",
    });

    expect(infoLog).toHaveBeenCalledWith(
      JSON.stringify({
        botAppId: "A-CLICKSTACK",
        botId: "B-CLICKSTACK",
        channelId: "C123",
        eventId: "EvAlert",
        subtype: "thread_broadcast",
        teamId: "T123",
        timestamp: "1700000002.000001",
        event: "slack_app_alert_accepted",
      }),
    );
  });

  it("links the investigating acknowledgement to the live investigation", () => {
    vi.stubEnv("RESPONDER_APP_URL", "https://responder.example/");

    const message = investigatingSlackMessage({
      agentId: "17171717-1717-4717-8717-171717171717",
      investigationId: "01010101-0101-4101-8101-010101010101",
      title: "Plant API error rate is elevated",
    });

    expect(message.text).toContain("Plant API error rate is elevated");
    expect(message.blocks).toContainEqual(
      expect.objectContaining({
        type: "plan",
        title: "Trace",
        tasks: [
          expect.objectContaining({
            status: "in_progress",
            sources: [
              {
                type: "url",
                text: "View investigation",
                url: "https://responder.example/agents/17171717-1717-4717-8717-171717171717/investigations/01010101-0101-4101-8101-010101010101",
              },
            ],
          }),
        ],
      }),
    );
  });

  it("omits the investigation link from tag mode acknowledgements", () => {
    const message = investigatingSlackMessage({
      agentId: "17171717-1717-4717-8717-171717171717",
      investigationId: "01010101-0101-4101-8101-010101010101",
      threadMode: true,
      title: "Investigate checkout latency",
    });

    expect(message.blocks).toEqual([
      expect.objectContaining({
        type: "plan",
        tasks: [
          expect.not.objectContaining({ sources: expect.anything() }),
        ],
      }),
    ]);
  });

  it("words Slack assistant acknowledgements as work on the request", () => {
    const message = investigatingSlackMessage({
      agentId: "17171717-1717-4717-8717-171717171717",
      assistant: true,
      investigationId: "01010101-0101-4101-8101-010101010101",
      threadMode: true,
    });

    expect(message.text).toBe("Request — Responder is working on this.");
    expect(message.blocks).toEqual([
      expect.objectContaining({
        tasks: [expect.objectContaining({ title: "Responder is working on this." })],
      }),
    ]);
  });

  it("logs Slack acknowledgement failures with alert context", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    logSlackAcknowledgementFailure({
      alertProvider: "app",
      error: new Error("Slack returned HTTP 503"),
      investigationId: "01010101-0101-4101-8101-010101010101",
    });

    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        alertProvider: "app",
        error: "Slack returned HTTP 503",
        event: "slack_alert_acknowledgement_failed",
        investigationId: "01010101-0101-4101-8101-010101010101",
      }),
    );
  });

  it("logs each failed Slack acknowledgement operation", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    logSlackAcknowledgementFailure({
      alertProvider: "app",
      error: new AggregateError(
        [new Error("reactions.add: not_allowed"), "chat.postMessage: timeout"],
        "Unable to fully acknowledge the Slack alert",
      ),
      investigationId: "01010101-0101-4101-8101-010101010101",
    });

    expect(errorLog).toHaveBeenCalledWith(
      JSON.stringify({
        alertProvider: "app",
        error: "Unable to fully acknowledge the Slack alert",
        errors: [
          "reactions.add: not_allowed",
          "chat.postMessage: timeout",
        ],
        event: "slack_alert_acknowledgement_failed",
        investigationId: "01010101-0101-4101-8101-010101010101",
      }),
    );
  });

  it("renders issue prompts in Slack's native markdown code block", () => {
    expect(slackCopyPromptResponse("Fix the checkout route.")).toEqual({
      response_type: "ephemeral",
      replace_original: false,
      text: "Here is the prompt containing the investigation context:",
      blocks: [
        {
          type: "markdown",
          text: "Here is the prompt containing the investigation context:\n\n```markdown\nFix the checkout route.\n```",
        },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: "dismiss_copy_prompt",
              text: { type: "plain_text", text: "Dismiss" },
            },
          ],
        },
      ],
    });
  });

  it("replaces the remediation picker with the selected remediation and PR cards", () => {
    const response = slackPullRequestQueuedResponse({
      agentId: "17171717-1717-4717-8717-171717171717",
      failureReason: null,
      issueDescription: "Requests fail when a plant has no configured color.",
      issueId: "07070707-0707-4707-8707-070707070707",
      issueSeverity: "SEV-2",
      issueTitle: "Plant API returns HTTP 500",
      investigationId: "16161616-1616-4616-8616-161616161616",
      organizationId: "15151515-1515-4515-8515-151515151515",
      pullRequestNumber: null,
      pullRequestUrl: null,
      repositoryFullName: null,
      requestId: "23232323-2323-4323-8323-232323232323",
      selectedRemediation: {
        id: "24242424-2424-4424-8424-242424242424",
        type: "code_change",
        title: "Restore the plant guard",
        description: "Handle plants without a configured color.",
        changes: [{ repository: null, diff: "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b" }],
      },
      status: "creating",
    });

    expect(response.replace_original).toBe(true);
    expect(response.text).toContain("Pull request: Creating");
    expect(response.text).toContain(
      "Requests fail when a plant has no configured color.",
    );
    expect(response.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "header",
          text: expect.objectContaining({ text: "Selected remediation" }),
        }),
        expect.objectContaining({
          type: "header",
          text: expect.objectContaining({ text: "Pull request" }),
        }),
      ]),
    );
  });

  it("starts pull request creation from a signed Slack action", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const remediationId = "24242424-2424-4424-8424-242424242424";
    vi.mocked(startSlackIssueRemediation).mockResolvedValue({
      ok: true,
      requestId: "23232323-2323-4323-8323-232323232323",
      sessionId: "session-1",
      integrationAccountId: "25252525-2525-4525-8525-252525252525",
      card: {
        agentId: "17171717-1717-4717-8717-171717171717",
        failureReason: null,
        issueDescription: "Requests fail when a plant has no configured color.",
        issueId: "07070707-0707-4707-8707-070707070707",
        issueSeverity: "SEV-2",
        issueTitle: "Plant API returns HTTP 500",
        investigationId: "16161616-1616-4616-8616-161616161616",
        organizationId: "15151515-1515-4515-8515-151515151515",
        pullRequestNumber: null,
        pullRequestUrl: null,
        repositoryFullName: null,
        requestId: "23232323-2323-4323-8323-232323232323",
        selectedRemediation: {
          id: remediationId,
          type: "code_change",
          title: "Restore the plant guard",
          description: "Handle plants without a configured color.",
          changes: [{ repository: null, diff: "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b" }],
        },
        status: "creating",
      },
    });
    const responseUrl =
      "https://hooks.slack.com/actions/T123/B123/response-token";
    const issueId = "07070707-0707-4707-8707-070707070707";
    const payload = JSON.stringify({
      type: "block_actions",
      team: { id: "T123" },
      channel: { id: "C123" },
      user: { id: "U123" },
      response_url: responseUrl,
      message: {
        text: "SEV-2 — Plant API returns HTTP 500",
        blocks: [
          {
            type: "actions",
            elements: [
              {
                type: "button",
                action_id: "create_issue_pull_request",
                value: JSON.stringify({ issueId, remediationId }),
              },
            ],
          },
        ],
      },
      actions: [
        {
          action_id: "create_issue_pull_request",
          value: JSON.stringify({ issueId, remediationId }),
        },
      ],
    });
    const body = new URLSearchParams({ payload }).toString();
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/webhooks/slack/actions", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    expect(startSlackIssueRemediation).toHaveBeenCalledWith({
      issueId,
      remediationId,
      teamId: "T123",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      responseUrl,
      expect.objectContaining({ method: "POST" }),
    );
    const actionResponse = JSON.parse(
      fetchMock.mock.calls[0]?.[1]?.body as string,
    ) as { text: string };
    expect(actionResponse.text).toContain(
      "Requests fail when a plant has no configured color.",
    );
  });

  it("dismisses an ephemeral Slack issue prompt", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const responseUrl =
      "https://hooks.slack.com/actions/T123/B123/response-token";
    const payload = JSON.stringify({
      type: "block_actions",
      team: { id: "T123" },
      channel: { id: "C123" },
      user: { id: "U123" },
      response_url: responseUrl,
      actions: [{ action_id: "dismiss_copy_prompt" }],
    });
    const body = new URLSearchParams({ payload }).toString();
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/webhooks/slack/actions", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(responseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ delete_original: true }),
    });
  });

  it("acknowledges Datadog recovery messages without starting an investigation", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvRecovery",
      event: {
        type: "message",
        bot_id: "B-DATADOG",
        bot_profile: {
          app_id: "A-DATADOG",
          name: "Datadog",
        },
        channel: "C123",
        ts: "1700000004.000001",
        text: "",
        attachments: [
          {
            title: "Recovered: Error logs",
            text: "Less than 1 log event matched. <https://app.datadoghq.eu/logs?query=status%3Aerror|View in Log Explorer>",
          },
        ],
      },
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;

    const response = await app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason: "datadog_recovery",
    });
  });

  async function postSignedSlackEvent(event: Record<string, unknown>) {
    vi.stubEnv("SLACK_SIGNING_SECRET", "slack-signing-secret");
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    const body = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvAutomation",
      event,
    });
    const signature = `v0=${createHmac("sha256", "slack-signing-secret")
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`;
    return app.request("/api/webhooks/slack", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
    });
  }

  it.each([
    {
      name: "Datadog recoveries",
      reason: "datadog_recovery",
      event: {
        type: "message",
        bot_id: "B-DATADOG",
        bot_profile: { app_id: "A-DATADOG", name: "Datadog" },
        channel: "C123",
        ts: "1700000004.000001",
        text: "",
        attachments: [{
          title: "Recovered: Error logs",
          text: "Less than 1 log event matched. <https://app.datadoghq.eu/logs?query=status%3Aerror|View in Log Explorer>",
        }],
      },
    },
    {
      name: "Sentry resolutions",
      reason: "unsupported_sentry_message",
      event: {
        type: "message",
        bot_id: "B-SENTRY",
        bot_profile: { app_id: "A-SENTRY", name: "Sentry" },
        channel: "C123",
        ts: "1700000002.000001",
        text: "Example User marked <https://example.sentry.io/issues/140145603/|APP-FRONTEND-94> as resolved in an upcoming release",
      },
    },
    {
      name: "resolved app alerts",
      reason: "resolved_alert",
      event: {
        type: "message",
        bot_id: "B-CLICKSTACK",
        bot_profile: { app_id: "A-CLICKSTACK", name: "ClickStack" },
        channel: "C123",
        ts: "1700000002.000001",
        text: ':white_check_mark: Alert for "test" - 0 lines found',
      },
    },
  ])("does not start automations for $name", async ({ event, reason }) => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    slackWebhookMocks.findAutomationsForSlackEvent.mockResolvedValueOnce([
      { automationId: "31313131-3131-4313-8313-313131313131", integrationAccountId: "41414141-4141-4141-8141-414141414141", mentioned: false, startsRun: true },
    ]);

    const response = await postSignedSlackEvent(event);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      ignored: true,
      reason,
    });
    expect(slackWebhookMocks.findAutomationsForSlackEvent).not.toHaveBeenCalled();
    expect(queueAutomationRun).not.toHaveBeenCalled();
    expect(queueInvestigation).not.toHaveBeenCalled();
  });

  it("starts automations for teammate messages that are not alerts", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    slackWebhookMocks.findAutomationsForSlackEvent.mockResolvedValueOnce([
      { automationId: "31313131-3131-4313-8313-313131313131", integrationAccountId: "41414141-4141-4141-8141-414141414141", mentioned: false, startsRun: true },
    ]);
    vi.mocked(queueAutomationRun).mockResolvedValueOnce({
      duplicate: false,
      jobId: "job-1",
      runId: "run-1",
    });

    const response = await postSignedSlackEvent({
      type: "message",
      user: "U123",
      channel: "C123",
      ts: "1700000005.000001",
      text: "Checkout looks resolved on my side",
    });

    expect(response.status).toBe(200);
    expect(queueAutomationRun).toHaveBeenCalledWith(
      expect.objectContaining({
        automationId: "31313131-3131-4313-8313-313131313131",
      }),
    );
  });

  it("adds valid investigations to the worker queue", async () => {
    vi.stubEnv("INTERNAL_INGEST_TOKEN", "test-secret");
    vi.mocked(queueInvestigation).mockResolvedValue({
      kind: "queued",
      investigationId: "01010101-0101-4101-8101-010101010101",
      jobId: "21212121-2121-4121-8121-212121212121",
    });

    const response = await app.request("/api/investigations", {
      method: "POST",
      body: JSON.stringify({
        agentId: "17171717-1717-4717-8717-171717171717",
        provider: "sentry",
        externalEventId: "event-1",
        title: "Production error",
        body: "The API is returning HTTP 500.",
      }),
      headers: {
        authorization: "Bearer test-secret",
        "content-type": "application/json",
      },
    });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      duplicate: false,
      investigationId: "01010101-0101-4101-8101-010101010101",
      jobId: "21212121-2121-4121-8121-212121212121",
    });
    expect(queueInvestigation).toHaveBeenCalledWith({
      agentId: "17171717-1717-4717-8717-171717171717",
      provider: "sentry",
      externalEventId: "event-1",
      title: "Production error",
      body: "The API is returning HTTP 500.",
    });
  });
});
