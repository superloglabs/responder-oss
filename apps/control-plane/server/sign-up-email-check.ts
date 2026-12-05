import { APIError } from "better-auth/api";

// UserCheck's domain lookup. Only the domain leaves our servers, never the
// full address. https://www.usercheck.com/docs/api/domain-endpoint
const userCheckDomainUrl = "https://api.usercheck.com/domain/";
const requestTimeoutMs = 3_000;
const cacheTtlMs = 24 * 60 * 60 * 1_000;
const cacheLimit = 5_000;

export const disposableEmailErrorCode = "DISPOSABLE_EMAIL";

type CachedVerdict = { disposable: boolean; expiresAt: number };

const verdicts = new Map<string, CachedVerdict>();

export interface DisposableDomainCheckOptions {
  apiKey?: string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return domain.length > 0 ? domain : null;
}

/**
 * Reports whether UserCheck confirms the email's domain as a disposable
 * (throwaway) mailbox service. Without USERCHECK_API_KEY, or when UserCheck
 * fails, times out, or is over quota, the answer is false: sign-up never
 * depends on UserCheck being up. Verdicts are kept for a day per domain.
 */
export async function isDisposableEmailDomain(
  email: string,
  {
    apiKey = process.env.USERCHECK_API_KEY?.trim(),
    fetchImpl = fetch,
    now = Date.now,
  }: DisposableDomainCheckOptions = {},
): Promise<boolean> {
  if (!apiKey) return false;
  const domain = emailDomain(email);
  if (!domain) return false;

  const cached = verdicts.get(domain);
  if (cached && cached.expiresAt > now()) return cached.disposable;

  let disposable: boolean;
  try {
    const response = await fetchImpl(
      `${userCheckDomainUrl}${encodeURIComponent(domain)}?include_mx=false`,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(requestTimeoutMs),
      },
    );
    if (!response.ok) {
      throw new Error(`UserCheck responded with status ${response.status}`);
    }
    const body = (await response.json()) as { disposable?: unknown };
    disposable = body.disposable === true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.warn(`Unable to check sign-up email domain with UserCheck: ${message}`);
    return false;
  }

  if (verdicts.size >= cacheLimit) verdicts.clear();
  verdicts.set(domain, { disposable, expiresAt: now() + cacheTtlMs });
  return disposable;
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

export function clearDisposableDomainCacheForTests() {
  verdicts.clear();
}
