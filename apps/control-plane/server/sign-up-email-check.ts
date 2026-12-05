import { APIError } from "better-auth/api";
import { createRateLimiter } from "./rate-limit.js";

// UserCheck's domain lookup. Only the domain leaves our servers, never the
// full address. https://www.usercheck.com/docs/api/domain-endpoint
const userCheckDomainUrl = "https://api.usercheck.com/domain/";
const defaultTimeoutMs = 3_000;
const cacheTtlMs = 24 * 60 * 60 * 1_000;
const cacheLimit = 5_000;

// Each uncached domain costs one UserCheck credit. A client that keeps
// signing up with new domains is refused before it can drain the quota,
// which would turn the check off for everyone.
const lookupsPerClientLimit = 10;
const lookupsPerClientWindowMs = 60 * 60 * 1_000;

export const disposableEmailErrorCode = "DISPOSABLE_EMAIL";
export const signUpLookupLimitErrorCode = "SIGN_UP_LOOKUP_LIMIT";

type CachedVerdict = { disposable: boolean; expiresAt: number };

const verdicts = new Map<string, CachedVerdict>();
const pendingLookups = new Map<string, Promise<boolean | null>>();
let lookupsPerClient = createRateLimiter({
  limit: lookupsPerClientLimit,
  windowMs: lookupsPerClientWindowMs,
});

export interface DisposableDomainCheckOptions {
  apiKey?: string | undefined;
  // Identifies the client for the per-client lookup limit, such as its IP.
  clientKey?: string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return domain.length > 0 ? domain : null;
}

function remember(domain: string, disposable: boolean, now: number) {
  verdicts.delete(domain);
  if (verdicts.size >= cacheLimit) {
    const oldest = verdicts.keys().next().value;
    if (oldest !== undefined) verdicts.delete(oldest);
  }
  verdicts.set(domain, { disposable, expiresAt: now + cacheTtlMs });
}

// The verdict, or null when UserCheck could not answer.
async function lookUpDomain(
  domain: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<boolean | null> {
  try {
    const response = await fetchImpl(
      `${userCheckDomainUrl}${encodeURIComponent(domain)}?include_mx=false`,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) {
      throw new Error(`UserCheck responded with status ${response.status}`);
    }
    const body = (await response.json()) as { disposable?: unknown };
    return body.disposable === true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.warn(`Unable to check sign-up email domain with UserCheck: ${message}`);
    return null;
  }
}

/**
 * Reports whether UserCheck confirms the email's domain as a disposable
 * (throwaway) mailbox service. Without USERCHECK_API_KEY, or when UserCheck
 * fails, times out, or is over quota, the answer is false: sign-up never
 * depends on UserCheck being up. Verdicts are kept for a day per domain, and
 * concurrent sign-ups for one domain share a single lookup. A client past its
 * lookup limit is refused.
 */
export async function isDisposableEmailDomain(
  email: string,
  {
    apiKey = process.env.USERCHECK_API_KEY?.trim(),
    clientKey,
    fetchImpl = fetch,
    now = Date.now,
    timeoutMs = defaultTimeoutMs,
  }: DisposableDomainCheckOptions = {},
): Promise<boolean> {
  if (!apiKey) return false;
  const domain = emailDomain(email);
  if (!domain) return false;

  const cached = verdicts.get(domain);
  if (cached && cached.expiresAt > now()) return cached.disposable;

  let pending = pendingLookups.get(domain);
  if (!pending) {
    if (!lookupsPerClient.take(clientKey || "unknown").allowed) {
      throw new APIError("TOO_MANY_REQUESTS", {
        code: signUpLookupLimitErrorCode,
        message: "Too many sign-up attempts. Try again in an hour.",
      });
    }
    pending = lookUpDomain(domain, apiKey, fetchImpl, timeoutMs).finally(() => {
      pendingLookups.delete(domain);
    });
    pendingLookups.set(domain, pending);
    const verdict = await pending;
    if (verdict !== null) remember(domain, verdict, now());
    return verdict ?? false;
  }
  return (await pending) ?? false;
}

/** Throws the error the sign-up form shows when the domain is disposable. */
export async function rejectDisposableSignUpEmail(
  email: string,
  options?: DisposableDomainCheckOptions,
): Promise<void> {
  if (!(await isDisposableEmailDomain(email, options))) return;
  throw new APIError("BAD_REQUEST", {
    code: disposableEmailErrorCode,
    message:
      "Sign up with a permanent email address. Temporary email services are not accepted.",
  });
}

export function resetSignUpEmailCheckForTests(now?: () => number) {
  verdicts.clear();
  pendingLookups.clear();
  lookupsPerClient = createRateLimiter({
    limit: lookupsPerClientLimit,
    now,
    windowMs: lookupsPerClientWindowMs,
  });
}
