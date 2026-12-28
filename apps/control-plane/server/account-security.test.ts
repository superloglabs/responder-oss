import { BetterAuthClientErrorProcessor } from "@responder/core/observability/opentelemetry";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it, vi } from "vitest";
import {
  accountSecurityBeforeHook,
  bannedSessionUserId,
  emailConfirmationTokenUserId,
  isPasswordResetPage,
  sameSitePath,
} from "./account-security.js";

function token(claims: unknown): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256" })}.${encode(claims)}.signature`;
}

describe("emailConfirmationTokenUserId", () => {
  it("reads the user the token was issued for", () => {
    expect(emailConfirmationTokenUserId(token({ email: "ada@example.com", userId: "user-1" }))).toBe("user-1");
  });

  it("returns null for a token without a user or that is not a token", () => {
    expect(emailConfirmationTokenUserId(token({ email: "ada@example.com" }))).toBeNull();
    expect(emailConfirmationTokenUserId(token({ userId: 7 }))).toBeNull();
    expect(emailConfirmationTokenUserId("not-a-token")).toBeNull();
    expect(emailConfirmationTokenUserId("a.%%%.c")).toBeNull();
    expect(emailConfirmationTokenUserId(undefined)).toBeNull();
  });
});

describe("sameSitePath", () => {
  it("accepts a path on this site", () => {
    expect(sameSitePath("/invite/abc?x=1")).toBe("/invite/abc?x=1");
  });

  it("refuses other sites and anything that is not a path", () => {
    expect(sameSitePath("https://example.com/")).toBeNull();
    expect(sameSitePath("//example.com/")).toBeNull();
    expect(sameSitePath("/\\example.com")).toBeNull();
    expect(sameSitePath("invite")).toBeNull();
    expect(sameSitePath(undefined)).toBeNull();
  });
});

describe("isPasswordResetPage", () => {
  it("accepts the reset page, with or without a query", () => {
    expect(isPasswordResetPage("/reset-password")).toBe(true);
    expect(isPasswordResetPage("/reset-password?from=email")).toBe(true);
  });

  it("refuses every other address", () => {
    for (const value of [
      "https://app.example.com/reset-password",
      "//other.example/reset-password",
      "/\\other.example/reset-password",
      "/\t/other.example/reset-password",
      "/reset-password/../settings",
      "/reset-password/extra",
      "/reset-passwordx",
      "/settings",
      "",
      undefined,
    ]) {
      expect(isPasswordResetPage(value), String(value)).toBe(false);
    }
  });
});

describe("bannedSessionUserId", () => {
  const now = new Date("2026-11-25T12:00:00Z");

  it("names the person behind a session with an active ban", () => {
    expect(bannedSessionUserId({ user: { banned: true, banExpires: null, id: "user-1" } }, now)).toBe("user-1");
    expect(
      bannedSessionUserId({ user: { banned: true, banExpires: "2026-11-26T00:00:00Z", id: "user-1" } }, now),
    ).toBe("user-1");
  });

  it("ignores sessions without a ban or whose ban has expired", () => {
    expect(bannedSessionUserId({ user: { banned: false, id: "user-1" } }, now)).toBeNull();
    expect(
      bannedSessionUserId({ user: { banned: true, banExpires: new Date("2026-11-25T11:00:00Z"), id: "user-1" } }, now),
    ).toBeNull();
    expect(bannedSessionUserId(null, now)).toBeNull();
  });
});

describe("password reset links", () => {
  const origin = "https://app.example.com";

  // Better Auth with the hook under test and no database server.
  function resetAuth() {
    const sent: string[] = [];
    const auth = betterAuth({
      baseURL: origin,
      database: memoryAdapter({ account: [], session: [], user: [], verification: [] }),
      emailAndPassword: {
        enabled: true,
        sendResetPassword: async ({ url }) => {
          sent.push(url);
        },
      },
      hooks: { before: accountSecurityBeforeHook },
      rateLimit: { enabled: false },
      secret: "test-secret-test-secret-test-secret",
    });
    const request = (path: string, body?: unknown) =>
      auth.handler(
        new Request(`${origin}/api/auth${path}`, {
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: { "content-type": "application/json", origin },
          method: body === undefined ? "GET" : "POST",
        }),
      );
    return { request, sent };
  }

  async function withAccount() {
    const auth = resetAuth();
    const signedUp = await auth.request("/sign-up/email", {
      email: "ada@example.com",
      name: "Ada",
      password: "correct horse battery",
    });
    expect(signedUp.status).toBe(200);
    return auth;
  }

  it("refuses a password sign-up without a Turnstile token where the check is on", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "site");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
    try {
      const signUp = { email: "ada@example.com", name: "Ada", password: "correct horse battery" };
      const response = await resetAuth().request("/sign-up/email", signUp);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "HUMAN_CHECK_FAILED" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a refused sign-up out of the spans' exceptions", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "site");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
    const exporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({
        spanProcessors: [new BetterAuthClientErrorProcessor(), new SimpleSpanProcessor(exporter)],
      }),
    );
    try {
      const { request } = resetAuth();
      // Better Auth loads the OpenTelemetry API during its first request.
      await request("/ok");
      exporter.reset();
      const signUp = { email: "ada@example.com", name: "Ada", password: "correct horse battery" };
      expect((await request("/sign-up/email", signUp)).status).toBe(403);
      const spans = exporter.getFinishedSpans();
      const hook = spans.find((span) => span.name === "hook before /sign-up/email user");
      expect(hook?.attributes["http.response.status_code"]).toBe(403);
      expect(spans.flatMap((span) => span.events)).toEqual([]);
      expect(spans.filter((span) => span.status.code === SpanStatusCode.ERROR)).toEqual([]);
    } finally {
      trace.disable();
      vi.unstubAllEnvs();
    }
  });

  it("sends a link that returns to the reset page", async () => {
    const { request, sent } = await withAccount();
    const response = await request("/request-password-reset", {
      email: "ada@example.com",
      redirectTo: "/reset-password",
    });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(1);
    const link = new URL(sent[0]!);
    expect(link.searchParams.get("callbackURL")).toBe("/reset-password");

    const opened = await request(`${link.pathname.replace("/api/auth", "")}${link.search}`);
    expect(opened.status).toBe(302);
    const location = new URL(opened.headers.get("location")!, origin);
    expect(location.origin).toBe(origin);
    expect(location.pathname).toBe("/reset-password");
    expect(location.searchParams.get("token")).toBeTruthy();
  });

  it("refuses a request whose link would return anywhere else", async () => {
    const { request, sent } = await withAccount();
    for (const redirectTo of [
      `${origin}//other.example/`,
      `${origin}/reset-password`,
      `${origin}/somewhere`,
      "/somewhere",
      "/reset-password/../somewhere",
      "/\t/other.example/reset-password",
    ]) {
      const response = await request("/request-password-reset", { email: "ada@example.com", redirectTo });
      expect(response.status, redirectTo).toBe(400);
    }
    expect(sent).toHaveLength(0);
  });

  it("refuses to open a link that would return anywhere else", async () => {
    const { request, sent } = await withAccount();
    await request("/request-password-reset", { email: "ada@example.com", redirectTo: "/reset-password" });
    const link = new URL(sent[0]!);
    for (const callbackURL of [`${origin}//other.example/`, "/somewhere"]) {
      link.searchParams.set("callbackURL", callbackURL);
      const opened = await request(`${link.pathname.replace("/api/auth", "")}${link.search}`);
      expect(opened.status, callbackURL).toBe(400);
      expect(opened.headers.get("location")).toBeNull();
    }
  });
});
