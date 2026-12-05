import { APIError } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDisposableDomainCacheForTests,
  disposableEmailErrorCode,
  emailDomain,
  isDisposableEmailDomain,
  rejectDisposableSignUpEmail,
} from "./sign-up-email-check.js";

function userCheckReply(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => Response.json(body, { status }));
}

describe("sign-up email check", () => {
  beforeEach(() => {
    clearDisposableDomainCacheForTests();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("sends only the lowercased domain to UserCheck", async () => {
    const fetchImpl = userCheckReply({ disposable: true, domain: "throwaway.example" });

    await expect(
      isDisposableEmailDomain("Someone@Throwaway.Example", { apiKey: "key", fetchImpl }),
    ).resolves.toBe(true);

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.usercheck.com/domain/throwaway.example?include_mx=false");
    expect(String(url)).not.toContain("someone");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer key");
  });

  it("allows domains UserCheck does not confirm as disposable", async () => {
    const fetchImpl = userCheckReply({ disposable: false, public_domain: true, spam: true });

    await expect(
      isDisposableEmailDomain("a@mail.example", { apiKey: "key", fetchImpl }),
    ).resolves.toBe(false);
  });

  it("skips the check without an API key", async () => {
    const fetchImpl = userCheckReply({ disposable: true });

    await expect(
      isDisposableEmailDomain("a@throwaway.example", { apiKey: undefined, fetchImpl }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("allows the sign-up when UserCheck fails or is over quota", async () => {
    for (const fetchImpl of [
      userCheckReply({ error: "Too many requests", status: 429 }, 429),
      userCheckReply({ error: "boom" }, 500),
      vi.fn<typeof fetch>(async () => {
        throw new Error("timeout");
      }),
    ]) {
      await expect(
        isDisposableEmailDomain("a@throwaway.example", { apiKey: "key", fetchImpl }),
      ).resolves.toBe(false);
    }
  });

  it("does not cache failures, and caches verdicts for a day", async () => {
    let now = 0;
    const failing = userCheckReply({}, 500);
    await isDisposableEmailDomain("a@throwaway.example", {
      apiKey: "key",
      fetchImpl: failing,
      now: () => now,
    });

    const fetchImpl = userCheckReply({ disposable: true });
    const check = () =>
      isDisposableEmailDomain("b@throwaway.example", { apiKey: "key", fetchImpl, now: () => now });
    await expect(check()).resolves.toBe(true);
    now += 23 * 60 * 60 * 1_000;
    await expect(check()).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 2 * 60 * 60 * 1_000;
    await check();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects a disposable sign-up with a message the form can show", async () => {
    const error = await rejectDisposableSignUpEmail("a@throwaway.example", {
      apiKey: "key",
      fetchImpl: userCheckReply({ disposable: true }),
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(APIError);
    expect((error as APIError).body).toMatchObject({
      code: disposableEmailErrorCode,
      message: expect.stringContaining("permanent email address"),
    });
  });

  it("extracts the domain after the last @", () => {
    expect(emailDomain("a@b@Example.COM ")).toBe("example.com");
    expect(emailDomain("no-at-sign")).toBeNull();
    expect(emailDomain("trailing@")).toBeNull();
  });
});
