import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passesHumanCheck, turnstileSiteKey } from "./turnstile.js";

const environment = {
  BETTER_AUTH_URL: "https://superlog.example",
  TURNSTILE_SECRET_KEY: "secret",
  TURNSTILE_SITE_KEY: "site",
} as NodeJS.ProcessEnv;
const accepted = { action: "sign_up", hostname: "superlog.example", success: true };
const answers = (body: unknown) => vi.fn<typeof fetch>(async () => Response.json(body));

describe("Turnstile check", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("is off unless both keys are set", async () => {
    const fetchImpl = answers({ success: false });
    expect(turnstileSiteKey(environment)).toBe("site");
    for (const partial of [{}, { TURNSTILE_SITE_KEY: "site" }, { TURNSTILE_SECRET_KEY: "secret" }]) {
      expect(turnstileSiteKey(partial as NodeJS.ProcessEnv)).toBeNull();
      expect(await passesHumanCheck(undefined, { environment: partial as NodeJS.ProcessEnv, fetchImpl })).toBe(true);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("accepts a token Cloudflare accepts", async () => {
    const fetchImpl = answers(accepted);
    expect(await passesHumanCheck("token", { environment, fetchImpl, remoteIp: "203.0.113.7" })).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(JSON.parse(init!.body as string)).toEqual({ remoteip: "203.0.113.7", response: "token", secret: "secret" });
  });

  it("refuses a missing token without asking Cloudflare", async () => {
    const fetchImpl = answers(accepted);
    for (const token of [undefined, null, "", 7, "x".repeat(2049)]) {
      expect(await passesHumanCheck(token, { environment, fetchImpl })).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenLastCalledWith(expect.stringContaining("turnstile_check_refused"));
  });

  it("refuses a bad or used token", async () => {
    for (const code of ["invalid-input-response", "timeout-or-duplicate"]) {
      expect(await passesHumanCheck("token", { environment, fetchImpl: answers({ "error-codes": [code], success: false }) })).toBe(false);
    }
  });

  it("refuses a token made for another action or site", async () => {
    for (const other of [{ action: "login" }, { action: undefined }, { hostname: "evil.example" }, { hostname: "localhost" }, { hostname: undefined }]) {
      expect(await passesHumanCheck("token", { environment, fetchImpl: answers({ ...accepted, ...other }) })).toBe(false);
    }
    expect(console.warn).toHaveBeenLastCalledWith(expect.stringContaining("turnstile_check_refused"));
    const publicOnly = { ...environment, BETTER_AUTH_URL: undefined, RESPONDER_PUBLIC_URL: "https://superlog.example" };
    expect(await passesHumanCheck("token", { environment: publicOnly, fetchImpl: answers(accepted) })).toBe(true);
    const nowhere = { ...environment, BETTER_AUTH_URL: undefined };
    expect(await passesHumanCheck("token", { environment: nowhere, fetchImpl: answers(accepted) })).toBe(false);
  });

  it("refuses sign-ups, and logs it, when Cloudflare cannot answer", async () => {
    const down = vi.fn<typeof fetch>(async () => { throw new Error("down"); });
    expect(await passesHumanCheck("token", { environment, fetchImpl: down })).toBe(false);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("turnstile_check_unavailable"));
    const failing = vi.fn<typeof fetch>(async () => Response.json(accepted, { status: 500 }));
    expect(await passesHumanCheck("token", { environment, fetchImpl: failing })).toBe(false);
  });
});
