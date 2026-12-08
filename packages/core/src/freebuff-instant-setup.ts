import { createPublicKey, verify, type JsonWebKeyInput, type KeyObject } from "node:crypto";

// Freebuff instant setup. When a Freebuff run reaches the Superlog step and
// the developer agrees, Freebuff posts a signed assertion of the developer's
// verified email, and Superlog answers with a key for the run. This module
// checks the assertion; the route that answers lives in the control plane.

export const FREEBUFF_ISSUER = "https://freebuff.com/oidc";
export const FREEBUFF_JWKS_URL = "https://freebuff.com/oidc/jwks";
export const FREEBUFF_ASSERTION_TYPE = "freebuff-instant-setup+jwt";
export const FREEBUFF_INSTANT_SETUP_PATH = "/api/freebuff/instant-setup";

// Superlog's own test assertions. Only Freebuff can sign a real one, so to
// try instant setup in production Superlog signs with a key of its own. The
// key is accepted only when FREEBUFF_TEST_PUBLIC_KEY and
// FREEBUFF_TEST_EMAIL_DOMAINS are set, and only for emails at those domains.
// Test assertions carry their own issuer and a subject with this prefix, and
// a Freebuff assertion with this prefix is refused, so a test workspace and a
// Freebuff developer's workspace never share a subject.
export const FREEBUFF_TEST_ISSUER = "https://superlog.sh/freebuff-instant-setup-test";
export const FREEBUFF_TEST_SUBJECT_PREFIX = "superlog-test:";

// Clock difference allowed between Freebuff and Superlog.
const clockSkewSeconds = 60;
// Freebuff's assertions live 5 minutes. One that claims to live longer, past
// the clock difference, is refused, so the record of used ids stays small.
const maximumLifetimeSeconds = 5 * 60 + clockSkewSeconds;
const maximumClaimLength = 320;
const keysTtlMs = 10 * 60_000;
// An unknown key id refetches the keys at most this often.
const refetchIntervalMs = 60_000;
const fetchTimeoutMs = 5_000;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export interface FreebuffAssertion {
  campaignId: string | null;
  email: string;
  expiresAt: Date;
  jti: string;
  proposalId: string | null;
  // Stable per developer for Superlog, different for every other advertiser.
  subject: string;
  // Signed with Superlog's test key, not by Freebuff.
  test: boolean;
}

export interface FreebuffTestKey {
  // Email domains test assertions may name, lowercased.
  emailDomains: string[];
  key: KeyObject;
  kid: string;
}

/**
 * The test key from FREEBUFF_TEST_PUBLIC_KEY (a public RSA JWK with a `kid`)
 * and FREEBUFF_TEST_EMAIL_DOMAINS (comma-separated). Null, so test assertions
 * are refused, unless both are set and the key parses.
 */
export function freebuffTestKeyFromEnvironment(environment: NodeJS.ProcessEnv = process.env): FreebuffTestKey | null {
  const jwk = environment.FREEBUFF_TEST_PUBLIC_KEY?.trim();
  const emailDomains = (environment.FREEBUFF_TEST_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
  if (!jwk || emailDomains.length === 0) return null;
  try {
    const parsed = JSON.parse(jwk) as Record<string, unknown>;
    if (typeof parsed.kid !== "string" || !parsed.kid || parsed.kty !== "RSA" || "d" in parsed) {
      throw new Error("FREEBUFF_TEST_PUBLIC_KEY must be a public RSA JWK with a kid");
    }
    return { emailDomains, key: createPublicKey({ format: "jwk", key: parsed } as JsonWebKeyInput), kid: parsed.kid };
  } catch (error) {
    console.error(JSON.stringify({
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "freebuff_test_key_invalid",
    }));
    return null;
  }
}

export class FreebuffAssertionError extends Error {
  constructor(readonly code: string) {
    super(`Freebuff assertion refused: ${code}`);
    this.name = "FreebuffAssertionError";
  }
}

type KeySet = { fetchedAt: number; keys: Map<string, KeyObject> };

// Freebuff's signing keys by key id, fetched from its JWKS and cached.
export function createFreebuffKeyStore(options: {
  fetch?: typeof fetch;
  now?: () => number;
  url?: string;
} = {}) {
  const fetchKeys = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const url = options.url ?? FREEBUFF_JWKS_URL;
  let current: KeySet | null = null;
  let loading: Promise<KeySet> | null = null;

  async function load(): Promise<KeySet> {
    const response = await fetchKeys(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(fetchTimeoutMs),
    });
    if (!response.ok) throw new Error(`Freebuff keys responded with status ${response.status}`);
    const body = (await response.json()) as { keys?: unknown };
    const keys = new Map<string, KeyObject>();
    for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
      if (!jwk || typeof jwk !== "object") continue;
      const { alg, kid, kty, use } = jwk as Record<string, unknown>;
      if (typeof kid !== "string" || kty !== "RSA") continue;
      if (use !== undefined && use !== "sig") continue;
      if (alg !== undefined && alg !== "RS256") continue;
      try {
        keys.set(kid, createPublicKey({ format: "jwk", key: jwk } as JsonWebKeyInput));
      } catch {
        // A key that does not parse can't verify anything.
      }
    }
    return { fetchedAt: now(), keys };
  }

  function refresh(): Promise<KeySet> {
    loading ??= load()
      .then((set) => {
        current = set;
        return set;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  return {
    async key(kid: string): Promise<KeyObject | null> {
      let set = current;
      if (!set || now() - set.fetchedAt >= keysTtlMs) set = await refresh();
      const found = set.keys.get(kid);
      if (found) return found;
      // A new key id may mean Freebuff rotated its keys.
      if (now() - set.fetchedAt < refetchIntervalMs) return null;
      return (await refresh()).keys.get(kid) ?? null;
    },
  };
}

export type FreebuffKeyStore = ReturnType<typeof createFreebuffKeyStore>;

function decodeJson(segment: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new FreebuffAssertionError("malformed");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FreebuffAssertionError("malformed");
  return value as Record<string, unknown>;
}

function claimText(value: unknown, code: string): string {
  if (typeof value !== "string" || !value || value.length > maximumClaimLength) {
    throw new FreebuffAssertionError(code);
  }
  return value;
}

function optionalClaim(value: unknown): string | null {
  return typeof value === "string" && value && value.length <= maximumClaimLength ? value : null;
}

/**
 * Checks a Freebuff instant setup assertion: its RS256 signature against
 * Freebuff's published keys, then its type, issuer, audience, lifetime,
 * purpose, and verified email. `audience` is this endpoint's exact URL.
 * With `testKey`, an assertion under its key id is checked against it instead
 * and must also use the test issuer, the test subject prefix, and an allowed
 * email domain.
 * Replays are not checked here; the caller records `jti` until `expiresAt`.
 */
export async function verifyFreebuffAssertion(
  token: string,
  options: { audience: string; keys: FreebuffKeyStore; now?: number; testKey?: FreebuffTestKey | null },
): Promise<FreebuffAssertion> {
  const now = Math.floor((options.now ?? Date.now()) / 1000);
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/u.test(part))) {
    throw new FreebuffAssertionError("malformed");
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const header = decodeJson(encodedHeader);
  if (header.alg !== "RS256") throw new FreebuffAssertionError("unsupported_algorithm");
  if (header.typ !== FREEBUFF_ASSERTION_TYPE) throw new FreebuffAssertionError("wrong_type");
  const kid = claimText(header.kid, "missing_key_id");
  const testKey = options.testKey && kid === options.testKey.kid ? options.testKey : null;
  const key = testKey ? testKey.key : await options.keys.key(kid);
  if (!key) throw new FreebuffAssertionError("unknown_key");
  const signed = verify(
    "RSA-SHA256",
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    key,
    Buffer.from(encodedSignature, "base64url"),
  );
  if (!signed) throw new FreebuffAssertionError("bad_signature");

  const claims = decodeJson(encodedPayload);
  if (claims.iss !== (testKey ? FREEBUFF_TEST_ISSUER : FREEBUFF_ISSUER)) throw new FreebuffAssertionError("wrong_issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(options.audience)) throw new FreebuffAssertionError("wrong_audience");
  const { exp, iat } = claims;
  if (typeof exp !== "number" || !Number.isFinite(exp)) throw new FreebuffAssertionError("missing_expiry");
  if (exp <= now) throw new FreebuffAssertionError("expired");
  if (exp - now > maximumLifetimeSeconds) throw new FreebuffAssertionError("lifetime_too_long");
  if (typeof iat === "number" && iat > now + clockSkewSeconds) throw new FreebuffAssertionError("issued_in_future");
  if (claims.freebuff_purpose !== "instant_setup") throw new FreebuffAssertionError("wrong_purpose");
  if (claims.email_verified !== true) throw new FreebuffAssertionError("email_not_verified");
  const email = claimText(claims.email, "missing_email").trim().toLowerCase();
  if (!emailPattern.test(email)) throw new FreebuffAssertionError("invalid_email");
  const subject = claimText(claims.sub, "missing_subject");
  if (testKey) {
    if (!testKey.emailDomains.includes(email.slice(email.lastIndexOf("@") + 1))) {
      throw new FreebuffAssertionError("test_email_not_allowed");
    }
    if (!subject.startsWith(FREEBUFF_TEST_SUBJECT_PREFIX)) throw new FreebuffAssertionError("test_subject_invalid");
  } else if (subject.startsWith(FREEBUFF_TEST_SUBJECT_PREFIX)) {
    throw new FreebuffAssertionError("reserved_subject");
  }

  return {
    campaignId: optionalClaim(claims.freebuff_campaign_id),
    email,
    expiresAt: new Date(exp * 1000),
    jti: claimText(claims.jti, "missing_jti"),
    proposalId: optionalClaim(claims.freebuff_proposal_id),
    subject,
    test: testKey !== null,
  };
}
