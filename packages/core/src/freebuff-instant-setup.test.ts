import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createFreebuffKeyStore,
  FreebuffAssertionError,
  verifyFreebuffAssertion,
} from "./freebuff-instant-setup.js";

const audience = "https://superlog.example/api/freebuff/instant-setup";
const now = Date.parse("2026-12-08T12:00:00.000Z");
const nowSeconds = now / 1000;

function keyPair() {
  return generateKeyPairSync("rsa", { modulusLength: 2048 });
}

const signing = keyPair();
const other = keyPair();

function jwks(entries: Array<{ kid: string; key: KeyObject }>) {
  return {
    keys: entries.map(({ key, kid }) => ({ ...key.export({ format: "jwk" }), alg: "RS256", kid, use: "sig" })),
  };
}

function keyFetch(body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function token(
  claims: Record<string, unknown> = {},
  options: { header?: Record<string, unknown>; key?: KeyObject } = {},
): string {
  const header = encode({ alg: "RS256", kid: "key-1", typ: "freebuff-instant-setup+jwt", ...options.header });
  const payload = encode({
    aud: audience,
    email: "Dev@Example.com",
    email_verified: true,
    exp: nowSeconds + 300,
    freebuff_campaign_id: "campaign-1",
    freebuff_proposal_id: "proposal-1",
    freebuff_purpose: "instant_setup",
    iat: nowSeconds,
    iss: "https://freebuff.com/oidc",
    jti: "jti-1",
    sub: "subject-1",
    ...claims,
  });
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), options.key ?? signing.privateKey);
  return `${header}.${payload}.${signature.toString("base64url")}`;
}

function store(fetchKeys = keyFetch(jwks([{ key: signing.publicKey, kid: "key-1" }])), clock = () => now) {
  return createFreebuffKeyStore({ fetch: fetchKeys as unknown as typeof fetch, now: clock });
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FreebuffAssertionError) return error.code;
    throw error;
  }
  throw new Error("The assertion was accepted");
}

describe("verifyFreebuffAssertion", () => {
  it("accepts a valid assertion and normalizes the email", async () => {
    await expect(verifyFreebuffAssertion(token(), { audience, keys: store(), now })).resolves.toEqual({
      campaignId: "campaign-1",
      email: "dev@example.com",
      expiresAt: new Date((nowSeconds + 300) * 1000),
      jti: "jti-1",
      proposalId: "proposal-1",
      subject: "subject-1",
    });
  });

  it.each([
    ["wrong_audience", token({ aud: "https://superlog.example/other" })],
    ["wrong_issuer", token({ iss: "https://evil.example/oidc" })],
    ["expired", token({ exp: nowSeconds })],
    ["lifetime_too_long", token({ exp: nowSeconds + 7 * 60 })],
    ["wrong_purpose", token({ freebuff_purpose: "sign_in" })],
    ["email_not_verified", token({ email_verified: "true" })],
    ["invalid_email", token({ email: "not-an-email" })],
    ["missing_jti", token({ jti: undefined })],
    ["missing_subject", token({ sub: "" })],
    ["issued_in_future", token({ iat: nowSeconds + 600, exp: nowSeconds + 300 })],
    ["wrong_type", token({}, { header: { typ: "JWT" } })],
    ["unsupported_algorithm", token({}, { header: { alg: "none" } })],
    ["unknown_key", token({}, { header: { kid: "key-2" } })],
    ["bad_signature", token({}, { key: other.privateKey })],
  ])("refuses %s", async (code, assertion) => {
    expect(await refusal(verifyFreebuffAssertion(assertion, { audience, keys: store(), now }))).toBe(code);
  });

  it("refuses a token whose payload was changed after signing", async () => {
    const [header, , signature] = token().split(".");
    const forged = `${header}.${encode({ email: "victim@example.com" })}.${signature}`;
    expect(await refusal(verifyFreebuffAssertion(forged, { audience, keys: store(), now }))).toBe("bad_signature");
  });

  it("refuses malformed tokens", async () => {
    expect(await refusal(verifyFreebuffAssertion("a.b", { audience, keys: store(), now }))).toBe("malformed");
    expect(await refusal(verifyFreebuffAssertion("a.b.c d", { audience, keys: store(), now }))).toBe("malformed");
  });
});

describe("createFreebuffKeyStore", () => {
  it("caches keys and refetches for an unknown key id at most once a minute", async () => {
    let clock = now;
    const fetchKeys = keyFetch(jwks([{ key: signing.publicKey, kid: "key-1" }]));
    const keys = store(fetchKeys, () => clock);

    expect(await keys.key("key-1")).not.toBeNull();
    expect(await keys.key("key-1")).not.toBeNull();
    expect(await keys.key("key-2")).toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(1);

    clock += 61_000;
    fetchKeys.mockResolvedValueOnce(new Response(JSON.stringify(jwks([
      { key: signing.publicKey, kid: "key-1" },
      { key: other.publicKey, kid: "key-2" },
    ]))));
    expect(await keys.key("key-2")).not.toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });

  it("skips keys that are not RSA signing keys", async () => {
    const body = jwks([{ key: signing.publicKey, kid: "key-1" }]);
    body.keys[0] = { ...body.keys[0], use: "enc" } as (typeof body.keys)[number];
    expect(await store(keyFetch(body)).key("key-1")).toBeNull();
  });
});
