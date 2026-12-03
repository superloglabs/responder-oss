import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyLegacyMcpAssertion } from "./legacy-mcp-forward.js";
import { managementMcpRoutes } from "./mcp.js";

const organizationId = "15151515-1515-4515-8515-151515151515";
const userId = "21212121-2121-4121-8121-212121212121";

const mocks = vi.hoisted(() => ({
  authenticateApiKey: vi.fn(),
  authenticateOAuth: vi.fn(),
  claimAssertion: vi.fn(),
  findForwardedMember: vi.fn(),
  getOrganizationSummary: vi.fn(),
  listCapabilities: vi.fn(),
}));

vi.mock("../../../../packages/core/src/db/legacy-mcp-forwarding.js", () => ({
  findForwardedWorkspaceMember: mocks.findForwardedMember,
  claimLegacyMcpForwardAssertion: mocks.claimAssertion,
}));
vi.mock("../../../../packages/core/src/db/api-keys.js", () => ({
  authenticateApiKey: mocks.authenticateApiKey,
}));
vi.mock("../../../../packages/core/src/db/oauth-access-tokens.js", () => ({
  authenticateOAuthAccessToken: mocks.authenticateOAuth,
}));
vi.mock("../../../../packages/core/src/db/organizations.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getOrganizationSummary: mocks.getOrganizationSummary,
}));
vi.mock("../../../../packages/core/src/db/organization-capabilities.js", () => ({
  listEnabledOrganizationCapabilities: mocks.listCapabilities,
  organizationHasCapability: vi.fn().mockResolvedValue(true),
}));

function forwarded(body: unknown, headers: Record<string, string> = {}) {
  return managementMcpRoutes.request("/", {
    body: JSON.stringify(body),
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "x-legacy-mcp-access": "read-write",
      "x-legacy-mcp-forward-token": "forward-secret",
      "x-legacy-mcp-project-id": organizationId,
      "x-legacy-mcp-user-email": "Ash@Example.com",
      ...headers,
    },
    method: "POST",
  });
}

const listTools = { id: 1, jsonrpc: "2.0", method: "tools/list" };

async function toolNames(response: Response): Promise<string[]> {
  const body = await response.json() as { result: { tools: Array<{ name: string }> } };
  return body.result.tools.map((tool) => tool.name);
}

describe("MCP requests with the retired shared credential", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("are not accepted as forwarded requests, even with the credential configured", async () => {
    vi.stubEnv("LEGACY_MCP_FORWARD_TOKEN", "forward-secret");

    const response = await forwarded(listTools);

    expect(response.status).toBe(401);
    expect(mocks.findForwardedMember).not.toHaveBeenCalled();
  });
});

const cellOrigin = "https://cell.example.com";
const legacyProjectId = "16161616-1616-4616-8616-161616161616";

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

// The base64url raw public key: "pub" of an ML-DSA JWK, "x" of an Ed25519 one.
function publicKeyText(key: KeyObject): string {
  const jwk = key.export({ format: "jwk" }) as { pub?: string; x?: string };
  return (jwk.pub ?? jwk.x)!;
}

type Claims = Record<string, unknown>;

function assertion(
  privateKey: KeyObject,
  claims: Claims,
  header: Claims = { alg: privateKey.asymmetricKeyType === "ed25519" ? "EdDSA" : "ML-DSA-87", typ: "JWT" },
): string {
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  return `${signingInput}.${base64url(sign(null, Buffer.from(signingInput), privateKey))}`;
}

describe("MCP requests forwarded by the old product with a signed assertion", () => {
  const signer = generateKeyPairSync("ml-dsa-87");
  const otherSigner = generateKeyPairSync("ml-dsa-87");
  const ed25519Signer = generateKeyPairSync("ed25519");
  const now = Math.floor(Date.now() / 1000);

  function claimsFor(body: string, overrides: Claims = {}): Claims {
    return {
      access: "read-write",
      aud: cellOrigin,
      body: base64url(createHash("sha256").update(body).digest()),
      email: "Ash@Example.com",
      exp: now + 60,
      iat: now,
      iss: "superlog-legacy-mcp",
      jti: randomUUID(),
      project: legacyProjectId,
      ...overrides,
    };
  }

  function signedForward(
    message: unknown,
    { claims = {}, header, headers = {}, key = signer.privateKey, rawBody }: {
      claims?: Claims;
      header?: Claims;
      headers?: Record<string, string>;
      key?: KeyObject;
      rawBody?: string;
    } = {},
  ) {
    const body = JSON.stringify(message);
    return managementMcpRoutes.request("/", {
      body: rawBody ?? body,
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "x-legacy-mcp-assertion": assertion(key, claimsFor(body, claims), header),
        ...headers,
      },
      method: "POST",
    });
  }

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", cellOrigin);
    vi.stubEnv(
      "LEGACY_MCP_FORWARD_PUBLIC_KEYS",
      `${publicKeyText(otherSigner.publicKey)}, ${publicKeyText(signer.publicKey)},${publicKeyText(ed25519Signer.publicKey)}`,
    );
    mocks.listCapabilities.mockResolvedValue([]);
    mocks.claimAssertion.mockResolvedValue(true);
    mocks.findForwardedMember.mockResolvedValue({
      organizationId,
      role: "member",
      user: { email: "ash@example.com", id: userId, name: "Ash" },
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("acts as the member of the workspace the old project moved to", async () => {
    mocks.getOrganizationSummary.mockResolvedValue({
      createdAt: new Date("2026-10-01T10:00:00.000Z"),
      id: organizationId,
      name: "Acme",
      slug: "acme",
    });

    const response = await signedForward(
      { id: 1, jsonrpc: "2.0", method: "tools/call", params: { arguments: {}, name: "get_workspace" } },
    );
    const body = await response.json() as { result: { content: Array<{ text: string }> } };

    expect(response.status).toBe(200);
    expect(mocks.findForwardedMember).toHaveBeenCalledWith(legacyProjectId, "Ash@Example.com");
    expect(JSON.parse(body.result.content[0]?.text ?? "{}")).toMatchObject({
      workspace: { id: organizationId, member: { email: "ash@example.com", userId } },
    });
  });

  it("offers only read-only tools when the assertion grants read access", async () => {
    const names = await toolNames(await signedForward(listTools, { claims: { access: "read" } }));

    expect(names).toContain("query_logs");
    expect(names).not.toContain("create_alert");
  });

  it("accepts a valid assertion sent with the retired shared-credential headers", async () => {
    vi.stubEnv("LEGACY_MCP_FORWARD_TOKEN", "forward-secret");

    const response = await signedForward(listTools, {
      headers: {
        "x-legacy-mcp-access": "read-write",
        "x-legacy-mcp-forward-token": "wrong-secret",
        "x-legacy-mcp-project-id": "17171717-1717-4717-8717-171717171717",
        "x-legacy-mcp-user-email": "someone-else@example.com",
      },
    });

    expect(response.status).toBe(200);
    expect(mocks.findForwardedMember).toHaveBeenCalledWith(legacyProjectId, "Ash@Example.com");
  });

  it("accepts ML-DSA-87 assertions and refuses Ed25519 ones, even with an Ed25519 key configured", async () => {
    expect((await signedForward(listTools)).status).toBe(200);
    expect((await signedForward(listTools, { key: ed25519Signer.privateKey })).status).toBe(403);
  });

  it("refuses an assertion whose alg does not match its key", async () => {
    const mlDsaAsEdDsa = await signedForward(listTools, { header: { alg: "EdDSA", typ: "JWT" } });
    expect(mlDsaAsEdDsa.status).toBe(403);
    const ed25519AsMlDsa = await signedForward(listTools, {
      header: { alg: "ML-DSA-87", typ: "JWT" },
      key: ed25519Signer.privateKey,
    });
    expect(ed25519AsMlDsa.status).toBe(403);
    expect(mocks.findForwardedMember).not.toHaveBeenCalled();
  });

  it("refuses an assertion signed by another key, or when no key is configured", async () => {
    for (const key of [generateKeyPairSync("ml-dsa-87").privateKey, generateKeyPairSync("ed25519").privateKey]) {
      const unknownKey = await signedForward(listTools, { key });
      expect(unknownKey.status).toBe(403);
      expect(await unknownKey.json()).toMatchObject({ code: "forward_refused" });
    }

    vi.stubEnv("LEGACY_MCP_FORWARD_PUBLIC_KEYS", "");
    expect((await signedForward(listTools)).status).toBe(403);
    expect(mocks.findForwardedMember).not.toHaveBeenCalled();
  });

  it("refuses an expired, future, long-lived, or other-cell assertion", async () => {
    const refused: Claims[] = [
      { exp: now - 60, iat: now - 120 },
      { exp: now + 600, iat: now + 540 },
      { exp: now + 3600 },
      { aud: "https://other-cell.example.com" },
      { iss: "someone-else" },
    ];
    for (const claims of refused) {
      expect((await signedForward(listTools, { claims })).status).toBe(403);
    }
    expect(mocks.findForwardedMember).not.toHaveBeenCalled();
  });

  it("refuses an assertion whose body hash does not match the request", async () => {
    const response = await signedForward(listTools, {
      rawBody: JSON.stringify({ id: 9, jsonrpc: "2.0", method: "tools/call", params: { name: "revoke_api_key" } }),
    });

    expect(response.status).toBe(403);
    expect(mocks.findForwardedMember).not.toHaveBeenCalled();
  });

  it("refuses a malformed assertion, project ID, email, or access", async () => {
    const malformedClaims: Claims[] = [
      { project: "not-a-uuid" },
      { email: "not an email" },
      { access: "admin" },
    ];
    for (const claims of malformedClaims) {
      expect((await signedForward(listTools, { claims })).status).toBe(403);
    }
    for (const value of ["", "a.b", "a.b.c", "not-an-assertion"]) {
      const response = await managementMcpRoutes.request("/", {
        body: JSON.stringify(listTools),
        headers: { "content-type": "application/json", "x-legacy-mcp-assertion": value },
        method: "POST",
      });
      expect(response.status).toBe(403);
    }
    const noneAlgorithm = await signedForward(listTools, {
      headers: {
        "x-legacy-mcp-assertion": `${base64url(JSON.stringify({ alg: "none" }))}.${base64url(JSON.stringify(claimsFor(JSON.stringify(listTools))))}.`,
      },
    });
    expect(noneAlgorithm.status).toBe(403);
    // A correctly signed assertion longer than 8192 characters.
    const oversized = await signedForward(listTools, { claims: { padding: "x".repeat(3000) } });
    expect(oversized.status).toBe(403);
    expect(mocks.findForwardedMember).not.toHaveBeenCalled();
  });

  it("accepts each assertion once", async () => {
    const response = await signedForward(listTools, { claims: { exp: now + 60, jti: "assertion-0000000001" } });

    expect(response.status).toBe(200);
    expect(mocks.claimAssertion).toHaveBeenCalledWith("assertion-0000000001", new Date((now + 90) * 1000));

    mocks.claimAssertion.mockResolvedValue(false);
    const replayed = await signedForward(listTools, { claims: { jti: "assertion-0000000001" } });

    expect(replayed.status).toBe(403);
    expect(mocks.claimAssertion).toHaveBeenCalledTimes(2);
    expect(mocks.claimAssertion).toHaveBeenLastCalledWith("assertion-0000000001", expect.any(Date));
    expect(mocks.findForwardedMember).toHaveBeenCalledTimes(1);
  });

  it("does not use up an assertion whose body does not match", async () => {
    await signedForward(listTools, { rawBody: "{}" });

    expect(mocks.claimAssertion).not.toHaveBeenCalled();
  });

  it("refuses a project that did not move here or a person who is not a member", async () => {
    mocks.findForwardedMember.mockResolvedValue(null);

    const response = await signedForward(listTools);

    expect(response.status).toBe(403);
    expect(mocks.findForwardedMember).toHaveBeenCalledWith(legacyProjectId, "Ash@Example.com");
  });
});

describe("verifyLegacyMcpAssertion", () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    access: "read",
    aud: cellOrigin,
    body: base64url(createHash("sha256").update("{}").digest()),
    email: "ash@example.com",
    exp: now + 60,
    iat: now,
    iss: "superlog-legacy-mcp",
    jti: randomUUID(),
    project: legacyProjectId,
  };
  const header = { alg: "ML-DSA-87", typ: "JWT" };

  it("verifies only with ML-DSA-87 keys, whatever keys it is given", () => {
    const mlDsa = generateKeyPairSync("ml-dsa-87");
    const ed25519 = generateKeyPairSync("ed25519");
    expect(
      verifyLegacyMcpAssertion(assertion(mlDsa.privateKey, claims, header), {
        audience: cellOrigin,
        keys: [mlDsa.publicKey],
      }),
    ).not.toBeNull();
    expect(
      verifyLegacyMcpAssertion(assertion(ed25519.privateKey, claims, header), {
        audience: cellOrigin,
        keys: [ed25519.publicKey],
      }),
    ).toBeNull();
  });
});
