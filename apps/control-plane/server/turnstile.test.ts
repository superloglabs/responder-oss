import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passesHumanCheck, turnstileSiteKey } from "./turnstile.js";

const environment = { TURNSTILE_SECRET_KEY: "secret", TURNSTILE_SITE_KEY: "site" } as NodeJS.ProcessEnv;
const answers = (body: unknown) => vi.fn<typeof fetch>(async () => Response.json(body));

describe("Turnstile check", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));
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
    const fetchImpl = answers({ success: true });
    expect(await passesHumanCheck("token", { environment, fetchImpl, remoteIp: "203.0.113.7" })).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(JSON.parse(init!.body as string)).toEqual({ remoteip: "203.0.113.7", response: "token", secret: "secret" });
  });

  it("refuses a missing token without asking Cloudflare", async () => {
    const fetchImpl = answers({ success: true });
    for (const token of [undefined, null, "", 7, "x".repeat(2049)]) {
      expect(await passesHumanCheck(token, { environment, fetchImpl })).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a bad or used token", async () => {
    for (const code of ["invalid-input-response", "timeout-or-duplicate"]) {
      expect(await passesHumanCheck("token", { environment, fetchImpl: answers({ "error-codes": [code], success: false }) })).toBe(false);
    }
  });

  it("lets sign-ups through, and logs it, when Cloudflare cannot answer", async () => {
    const down = vi.fn<typeof fetch>(async () => { throw new Error("down"); });
    for (const fetchImpl of [down, answers({ "error-codes": ["internal-error"], success: false }), answers({ "error-codes": ["invalid-input-secret"], success: false })]) {
      expect(await passesHumanCheck("token", { environment, fetchImpl })).toBe(true);
    }
    expect(console.error).toHaveBeenCalledTimes(3);
  });
});
