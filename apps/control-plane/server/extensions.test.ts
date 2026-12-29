import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  extensionConfig,
  extensionProxy,
  extensionSeats,
  releaseExtensionFirewall,
  forwardExtensionSlackAction,
  isExtensionSlackAction,
  shieldExtensionConfig,
  type ExtensionConfig,
} from "./extensions.js";

vi.mock("./tenant.js", () => ({ getActiveTenant: vi.fn() }));

const config: ExtensionConfig = {
  origin: "http://extension.internal:3100",
  token: "extension-token",
  pathPrefix: "/api/example",
  slackActionPrefix: "example:",
};
const member = {
  ok: true as const,
  organizationId: "22222222-2222-4222-8222-222222222222",
  role: "admin",
  user: { email: "a@example.com", id: "11111111-1111-4111-8111-111111111111", name: "A" },
};

function proxied(tenant: unknown = member) {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
    status: 201,
    headers: { "content-type": "application/json", "set-cookie": "leak=1" },
  }));
  const app = new Hono();
  app.get("/api/other", (context) => context.text("application"));
  app.get("/api/example/owned-by-application", (context) => context.text("application"));
  app.all("/api/*", extensionProxy({ config: () => config, tenant: vi.fn().mockResolvedValue(tenant), fetch }));
  return { app, fetch };
}

describe("extension configuration", () => {
  it("is off unless the URL, token, and prefix are set", () => {
    expect(extensionConfig({})).toBeNull();
    expect(extensionConfig({ RESPONDER_EXTENSION_URL: "http://x", RESPONDER_EXTENSION_TOKEN: "t" })).toBeNull();
    expect(extensionConfig({
      RESPONDER_EXTENSION_URL: "http://x:1/", RESPONDER_EXTENSION_TOKEN: "t", RESPONDER_EXTENSION_PATH_PREFIX: "/api/example/",
    })).toEqual({ origin: "http://x:1", token: "t", pathPrefix: "/api/example", slackActionPrefix: null });
  });

  it("turns off for a prefix outside /api or a URL that is not HTTP", () => {
    const base = { RESPONDER_EXTENSION_URL: "http://x", RESPONDER_EXTENSION_TOKEN: "t" };
    expect(extensionConfig({ ...base, RESPONDER_EXTENSION_PATH_PREFIX: "/app" })).toBeNull();
    expect(extensionConfig({ ...base, RESPONDER_EXTENSION_PATH_PREFIX: "/api/auth/../x" })).toBeNull();
    expect(extensionConfig({ ...base, RESPONDER_EXTENSION_URL: "file:///etc", RESPONDER_EXTENSION_PATH_PREFIX: "/api/example" })).toBeNull();
  });

  it("turns off for a URL with a path, query, fragment, or credentials", () => {
    const base = { RESPONDER_EXTENSION_TOKEN: "t", RESPONDER_EXTENSION_PATH_PREFIX: "/api/example" };
    for (const url of ["http://x/base", "http://x/?a=1", "http://x/#a", "http://user:pass@x", "not a url"]) {
      expect(extensionConfig({ ...base, RESPONDER_EXTENSION_URL: url })).toBeNull();
    }
  });

  it("configures the Shield extension with its own token or the shared extension token", () => {
    expect(shieldExtensionConfig({})).toBeNull();
    expect(shieldExtensionConfig({ RESPONDER_SHIELD_URL: "http://shield.internal:3200" })).toBeNull();
    expect(shieldExtensionConfig({
      RESPONDER_SHIELD_URL: "http://shield.internal:3200/base",
      RESPONDER_EXTENSION_TOKEN: "shared-token",
    })).toBeNull();
    expect(shieldExtensionConfig({
      RESPONDER_SHIELD_URL: "http://shield.internal:3200/",
      RESPONDER_EXTENSION_TOKEN: "shared-token",
    })).toEqual({
      origin: "http://shield.internal:3200",
      token: "shared-token",
      pathPrefix: "/api/shield",
      slackActionPrefix: null,
    });
    expect(shieldExtensionConfig({
      RESPONDER_SHIELD_URL: "http://shield.internal:3200",
      RESPONDER_EXTENSION_TOKEN: "shared-token",
      RESPONDER_SHIELD_TOKEN: "shield-token",
    })?.token).toBe("shield-token");
  });
});

describe("extension proxy", () => {
  it("leaves other paths and the application's own routes to the application", async () => {
    const { app, fetch } = proxied();
    expect(await (await app.request("/api/other")).text()).toBe("application");
    expect(await (await app.request("/api/example/owned-by-application")).text()).toBe("application");
    expect(await (await app.request("/api/examples")).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("forwards a member's request with their identity and the token, and no cookies", async () => {
    const { app, fetch } = proxied();
    const response = await app.request("/api/example/findings?days=7", {
      method: "POST",
      body: JSON.stringify({ a: 1 }),
      headers: {
        cookie: "session=secret",
        "content-type": "application/json",
        "x-responder-user-id": "forged",
        authorization: "Bearer forged",
      },
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBeNull();
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("http://extension.internal:3100/api/example/findings?days=7");
    const headers = init.headers as Headers;
    expect(headers.get("authorization")).toBe("Bearer extension-token");
    expect(headers.get("x-responder-user-id")).toBe(member.user.id);
    expect(headers.get("x-responder-organization-id")).toBe(member.organizationId);
    expect(headers.get("x-responder-member-role")).toBe("admin");
    expect(headers.get("cookie")).toBeNull();
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe('{"a":1}');
  });

  it("forwards without identity when nobody is signed in", async () => {
    const { app, fetch } = proxied({ ok: false, error: "Unauthorized", status: 401 });
    await app.request("/api/example/health", { headers: { "x-responder-user-id": "forged" } });
    const headers = fetch.mock.calls[0]![1].headers as Headers;
    expect(headers.get("x-responder-user-id")).toBeNull();
    expect(headers.get("authorization")).toBe("Bearer extension-token");
  });

  it("keeps the extension's internal routes private however the path is written", async () => {
    const { app, fetch } = proxied();
    for (const path of [
      "/api/example/internal/slack-interactions",
      "/api/example//internal/slack-interactions",
      "/api/example/x/../internal/slack-interactions",
      "/api/example/%2e%2e/example/internal/slack-interactions",
      "/api/example/%2Finternal/slack-interactions",
      "/api/example/a%5c..%5cinternal",
      "/api/example/%69nternal/slack-interactions",
      "/api/example/Internal/slack-interactions",
      "/api/example/findings%3Fx",
    ]) {
      expect((await app.request(`http://localhost${path}`, { method: "POST" })).status, path).toBe(404);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers 502 when the extension cannot be reached", async () => {
    const { app, fetch } = proxied();
    fetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await app.request("/api/example/findings")).status).toBe(502);
  });

  it("routes Shield requests alongside the primary extension and forwards x-shield-key", async () => {
    const shieldConfig: ExtensionConfig = {
      origin: "http://shield.internal:3200",
      token: "shield-internal-token",
      pathPrefix: "/api/shield",
      slackActionPrefix: null,
    };
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const app = new Hono();
    app.all("/api/*", extensionProxy({
      config: () => config,
      extraConfigs: () => [shieldConfig],
      tenant: vi.fn().mockResolvedValue({ ok: false, error: "Unauthorized", status: 401 }),
      fetch,
    }));

    const eventsRes = await app.request("/api/shield/v2/events", {
      method: "POST",
      body: JSON.stringify({ events: [] }),
      headers: {
        "content-type": "application/json",
        "x-shield-key": "shld_live_test123",
      },
    });
    expect(eventsRes.status).toBe(200);
    const [eventsUrl, eventsInit] = fetch.mock.calls[0]!;
    expect(String(eventsUrl)).toBe("http://shield.internal:3200/api/shield/v2/events");
    const forwardedHeaders = eventsInit.headers as Headers;
    expect(forwardedHeaders.get("authorization")).toBe("Bearer shield-internal-token");
    expect(forwardedHeaders.get("x-shield-key")).toBe("shld_live_test123");
    expect(eventsInit.signal).toBeDefined();

    vi.useFakeTimers();
    try {
      await app.request("/api/shield/v2/bans/stream?cursor=0");
      const [streamUrl, streamInit] = fetch.mock.calls[1]!;
      expect(String(streamUrl)).toBe("http://shield.internal:3200/api/shield/v2/bans/stream?cursor=0");
      expect(streamInit.signal).toBeDefined();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(streamInit.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }

    // Encoded actor IDs travel in query parameters so forwardablePath stays strict.
    await app.request("/api/shield/actor?id=alex%40acme.dev");
    const [actorUrl] = fetch.mock.calls[2]!;
    expect(String(actorUrl)).toBe("http://shield.internal:3200/api/shield/actor?id=alex%40acme.dev");

    // Non-Shield extensions do not receive x-shield-key.
    await app.request("/api/example/findings", {
      headers: { "x-shield-key": "shld_live_should_not_leak" },
    });
    const [, exampleInit] = fetch.mock.calls[3]!;
    expect((exampleInit.headers as Headers).get("x-shield-key")).toBeNull();
  });
});

describe("extension Slack actions", () => {
  it("matches only the configured action prefix", () => {
    expect(isExtensionSlackAction([{ action_id: "example:helpful" }], config)).toBe(true);
    expect(isExtensionSlackAction([{ action_id: "feedback" }], config)).toBe(false);
    expect(isExtensionSlackAction([{ action_id: "example:helpful" }], { ...config, slackActionPrefix: null })).toBe(false);
    expect(isExtensionSlackAction([{ action_id: "example:helpful" }], null)).toBe(false);
  });

  it("posts the payload to the extension's internal route with the token", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await forwardExtensionSlackAction({ type: "block_actions" }, config, fetch);
    expect(fetch).toHaveBeenCalledWith(
      "http://extension.internal:3100/api/example/internal/slack-interactions",
      expect.objectContaining({
        method: "POST",
        body: '{"type":"block_actions"}',
        headers: { authorization: "Bearer extension-token", "content-type": "application/json" },
      }),
    );
  });

  it("releases the extension's response body", async () => {
    for (const status of [200, 500]) {
      const cancel = vi.fn().mockResolvedValue(undefined);
      const body = new ReadableStream({ cancel });
      const fetch = vi.fn().mockResolvedValue(new Response(body, { status }));
      const forwarded = forwardExtensionSlackAction({}, config, fetch);
      if (status === 500) await expect(forwarded).rejects.toThrow("500");
      else await forwarded;
      expect(cancel).toHaveBeenCalled();
    }
  });
});

describe("extension seats", () => {
  const offer = { planId: "team", name: "Team", price: 200, included: 100 };
  const answer = (body: unknown, status = 200) =>
    vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it("asks the extension's internal route for the workspace with the token", async () => {
    const fetch = answer({ includesTeammates: false, offer });
    expect(await extensionSeats(member.organizationId, config, fetch)).toEqual({ includesTeammates: false, offer });
    expect(fetch).toHaveBeenCalledWith(
      `http://extension.internal:3100/api/example/internal/seats?organizationId=${member.organizationId}`,
      expect.objectContaining({ headers: { authorization: "Bearer extension-token" } }),
    );
  });

  it("has no answer without an extension, or from one without the route", async () => {
    const none = { includesTeammates: null, offer: null };
    expect(await extensionSeats(member.organizationId, null, vi.fn())).toEqual(none);
    expect(await extensionSeats(member.organizationId, config, answer({ error: "Not found" }, 404))).toEqual(none);
  });

  it("throws when the extension fails or answers something else", async () => {
    await expect(extensionSeats(member.organizationId, config, answer({}, 500))).rejects.toThrow("500");
    await expect(extensionSeats(member.organizationId, config, answer({ includesTeammates: "yes" }))).rejects.toThrow("invalid");
    await expect(extensionSeats(member.organizationId, config, answer({ includesTeammates: false, offer: { planId: 1 } })))
      .rejects.toThrow("invalid");
  });
});

describe("releasing Firewall before an AWS connection is removed", () => {
  const input = { integrationAccountId: "30000000-0000-4000-8000-000000000000", organizationId: member.organizationId };
  const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("asks the extension's internal route", async () => {
    const fetch = answer({ ok: true });
    expect(await releaseExtensionFirewall(input, config, fetch)).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${config.origin}${config.pathPrefix}/internal/firewall/release`);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${config.token}`);
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it("has nothing to release without an extension or its route", async () => {
    expect(await releaseExtensionFirewall(input, null, vi.fn())).toEqual({ ok: true });
    expect(await releaseExtensionFirewall(input, config, answer({ error: "Not found" }, 404))).toEqual({ ok: true });
  });

  it("keeps the connection when the rule could not be removed", async () => {
    expect(await releaseExtensionFirewall(input, config, answer({ error: "AWS denied the change" }, 409)))
      .toEqual({ error: "AWS denied the change", ok: false });
    await expect(releaseExtensionFirewall(input, config, answer({}, 500))).rejects.toThrow("500");
  });
});
