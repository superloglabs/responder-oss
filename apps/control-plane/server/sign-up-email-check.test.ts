import { APIError } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  disposableEmailErrorCode,
  emailDomain,
  isDisposableEmailDomain,
  rejectDisposableSignUpEmail,
  resetSignUpEmailCheckForTests,
  signUpLookupLimitErrorCode,
} from "./sign-up-email-check.js";

function userCheckReply(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => Response.json(body, { status }));
}

describe("sign-up email check", () => {
  beforeEach(() => {
    resetSignUpEmailCheckForTests();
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
      isDisposableEmailDomain("a@throwaway.example", { apiKey: "", fetchImpl }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("allows the sign-up when UserCheck fails or is over quota", async () => {
    for (const fetchImpl of [
      userCheckReply({ error: "Too many requests", status: 429 }, 429),
      userCheckReply({ error: "boom" }, 500),
      vi.fn<typeof fetch>(async () => {
        throw new Error("connection reset");
      }),
    ]) {
      await expect(
        isDisposableEmailDomain("a@throwaway.example", { apiKey: "key", fetchImpl }),
      ).resolves.toBe(false);
    }
  });

  it("gives up on a UserCheck request that hangs past the deadline", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );

    const started = Date.now();
    await expect(
      isDisposableEmailDomain("a@throwaway.example", { apiKey: "key", fetchImpl, timeoutMs: 20 }),
    ).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(fetchImpl.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  });

  it("does not cache failures, and caches verdicts for a day", async () => {
    let now = 0;
    resetSignUpEmailCheckForTests(() => now);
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

  it("shares one lookup between concurrent sign-ups for a domain", async () => {
    let answer!: (response: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    const checks = [1, 2, 3].map((n) =>
      isDisposableEmailDomain(`user${n}@throwaway.example`, { apiKey: "key", fetchImpl }),
    );
    answer(Response.json({ disposable: true }));

    await expect(Promise.all(checks)).resolves.toEqual([true, true, true]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("evicts only the oldest verdict when the cache is full", async () => {
    const fetchImpl = userCheckReply({ disposable: false });
    const lookUp = (domain: string, client: number) =>
      isDisposableEmailDomain(`a@${domain}`, {
        apiKey: "key",
        clientKey: `client-${client}`,
        fetchImpl,
      });
    for (let n = 0; n < 5_000; n += 1) await lookUp(`d${n}.example`, Math.floor(n / 10));
    await lookUp("one-more.example", 1_000);
    expect(fetchImpl).toHaveBeenCalledTimes(5_001);

    await lookUp("d1.example", 1_001);
    expect(fetchImpl).toHaveBeenCalledTimes(5_001);
    await lookUp("d0.example", 1_001);
    expect(fetchImpl).toHaveBeenCalledTimes(5_002);
  });

  it("refuses a client that keeps looking up new domains", async () => {
    const fetchImpl = userCheckReply({ disposable: false });
    const lookUp = (n: number, clientKey: string) =>
      isDisposableEmailDomain(`a@d${n}.example`, { apiKey: "key", clientKey, fetchImpl });
    for (let n = 0; n < 10; n += 1) await lookUp(n, "203.0.113.7");

    const error = await lookUp(10, "203.0.113.7").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(APIError);
    expect((error as APIError).body).toMatchObject({ code: signUpLookupLimitErrorCode });
    expect(fetchImpl).toHaveBeenCalledTimes(10);

    await expect(lookUp(10, "198.51.100.4")).resolves.toBe(false);
    await expect(lookUp(3, "203.0.113.7")).resolves.toBe(false);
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
