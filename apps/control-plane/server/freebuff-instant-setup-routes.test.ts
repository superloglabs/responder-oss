import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFreebuffKeyStore } from "@responder/core/freebuff-instant-setup";
import {
  createFreebuffInstantSetupRoutes,
  freebuffIngestKeyName,
  nameFromEmail,
  workspaceSlug,
  type FreebuffInstantSetupDependencies,
} from "./freebuff-instant-setup-routes.js";
import { mcpSignupCapabilities } from "./mcp-signup-routes.js";

vi.mock("./auth.js", () => ({
  createSignInLink: vi.fn(),
  getAuth: vi.fn(),
  recordServerSignup: vi.fn(),
}));

const audience = "https://superlog.example/api/freebuff/instant-setup";
const now = Date.parse("2026-12-08T12:00:00.000Z");
const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ ...signing.publicKey.export({ format: "jwk" }), alg: "RS256", kid: "key-1", use: "sig" }] };

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function assertion(claims: Record<string, unknown> = {}): string {
  const header = encode({ alg: "RS256", kid: "key-1", typ: "freebuff-instant-setup+jwt" });
  const payload = encode({
    aud: audience,
    email: "dev@example.com",
    email_verified: true,
    exp: now / 1000 + 300,
    freebuff_purpose: "instant_setup",
    iat: now / 1000,
    iss: "https://freebuff.com/oidc",
    jti: "jti-1",
    sub: "subject-1",
    ...claims,
  });
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), signing.privateKey);
  return `${header}.${payload}.${signature.toString("base64url")}`;
}

const existingUser = {
  banned: false,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  email: "dev@example.com",
  emailVerified: true,
  id: "user-1",
  name: "dev",
};

function dependencies(overrides: Partial<FreebuffInstantSetupDependencies> = {}): FreebuffInstantSetupDependencies {
  return {
    audience: () => audience,
    billingStatus: vi.fn(async () => ({ active: true, cardlessEndsAt: null, required: true, trialEndsAt: null })),
    claimAssertionId: vi.fn(async () => true),
    claimSetup: vi.fn(async (input) => ({ organizationId: input.organizationId, userId: input.userId })),
    createAccount: vi.fn(async ({ email, name }) => ({ ...existingUser, createdAt: new Date(now), email, id: "user-new", name })),
    createIngestKey: vi.fn(async () => ({ key: {} as never, token: "sl_ingest_test" })),
    createOrganization: vi.fn(async () => ({ id: "org-new" })),
    deleteOrganization: vi.fn(async () => undefined),
    enableEmailNotifications: vi.fn(async () => undefined),
    findAccount: vi.fn(async () => null),
    findSetup: vi.fn(async () => null),
    grantCapability: vi.fn(async () => undefined),
    keys: createFreebuffKeyStore({
      fetch: (async () => new Response(JSON.stringify(jwks))) as unknown as typeof fetch,
      now: () => now,
    }),
    now: () => now,
    recordSignup: vi.fn(async () => undefined),
    rememberOrganization: vi.fn(async () => undefined),
    sendWelcome: vi.fn(async () => undefined),
    startCardlessTrial: vi.fn(async () => undefined),
    testKey: () => null,
    ...overrides,
  } as FreebuffInstantSetupDependencies;
}

function post(deps: FreebuffInstantSetupDependencies, body: unknown) {
  return createFreebuffInstantSetupRoutes(deps).request("/", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

describe("Freebuff instant setup", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates an account and workspace for a new email and answers with an ingest key", async () => {
    const deps = dependencies();
    const response = await post(deps, { assertion: assertion(), bfcid: "bfc_test" });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      account: "created",
      api_key: "sl_ingest_test",
      scope: expect.stringContaining("ingest key"),
    });
    expect(body).not.toHaveProperty("expires_in");
    expect(deps.createAccount).toHaveBeenCalledWith({ email: "dev@example.com", name: "dev" });
    expect(deps.createOrganization).toHaveBeenCalledWith(expect.objectContaining({ name: "dev's workspace", userId: "user-new" }));
    expect((deps.grantCapability as ReturnType<typeof vi.fn>).mock.calls.map(([input]) => input.capability))
      .toEqual([...mcpSignupCapabilities, "onboarding"]);
    expect(deps.startCardlessTrial).toHaveBeenCalledWith("org-new", new Date(now + 7 * 24 * 60 * 60 * 1000));
    expect(deps.enableEmailNotifications).toHaveBeenCalledWith("org-new");
    expect(deps.claimSetup).toHaveBeenCalledWith({ organizationId: "org-new", subject: "subject-1", userId: "user-new" });
    expect(deps.rememberOrganization).toHaveBeenCalledWith("user-new", "org-new");
    expect(deps.createIngestKey).toHaveBeenCalledWith({
      createdBy: "user-new",
      name: freebuffIngestKeyName,
      organizationId: "org-new",
    });
    expect(deps.sendWelcome).toHaveBeenCalledWith({ email: "dev@example.com", newAccount: true, workspaceName: "dev's workspace" });
    expect(deps.recordSignup).toHaveBeenCalledWith(expect.objectContaining({
      freebuffClickId: "bfc_test",
      source: expect.objectContaining({ entry: "freebuff", utmSource: "freebuff" }),
    }));
  });

  it("adds a new workspace to an existing verified account without touching its other workspaces", async () => {
    const deps = dependencies({ findAccount: vi.fn(async () => existingUser) });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(200);
    expect((await response.json() as { account: string }).account).toBe("existing");
    expect(deps.createAccount).not.toHaveBeenCalled();
    expect(deps.createOrganization).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1" }));
    expect(deps.rememberOrganization).not.toHaveBeenCalled();
    expect(deps.recordSignup).not.toHaveBeenCalled();
    expect(deps.sendWelcome).toHaveBeenCalledWith(expect.objectContaining({ newAccount: false }));
  });

  it("reuses the workspace an earlier setup made for the same Freebuff developer", async () => {
    const deps = dependencies({
      findAccount: vi.fn(async () => existingUser),
      findSetup: vi.fn(async () => ({ organizationId: "org-earlier", userId: "user-1" })),
    });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(200);
    expect(deps.createOrganization).not.toHaveBeenCalled();
    expect(deps.sendWelcome).not.toHaveBeenCalled();
    expect(deps.billingStatus).toHaveBeenCalledWith("org-earlier", now);
    expect(deps.createIngestKey).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "org-earlier" }));
  });

  it("refuses an existing Freebuff workspace whose trial ended without a card", async () => {
    const deps = dependencies({
      billingStatus: vi.fn(async () => ({
        active: false,
        cardlessEndsAt: "2026-12-01T12:00:00.000Z",
        required: true,
        trialEndsAt: null,
      })),
      findAccount: vi.fn(async () => existingUser),
      findSetup: vi.fn(async () => ({ organizationId: "org-earlier", userId: "user-1" })),
    });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "telemetry_trial_required" });
    expect(deps.createIngestKey).not.toHaveBeenCalled();
  });

  it("answers 503 when billing cannot be checked for an existing Freebuff workspace", async () => {
    const deps = dependencies({
      billingStatus: vi.fn(async () => { throw new Error("Autumn down"); }),
      findAccount: vi.fn(async () => existingUser),
      findSetup: vi.fn(async () => ({ organizationId: "org-earlier", userId: "user-1" })),
    });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "billing_unavailable" });
    expect(deps.createIngestKey).not.toHaveBeenCalled();
  });

  it("refuses an account whose email Superlog has not verified", async () => {
    const deps = dependencies({ findAccount: vi.fn(async () => ({ ...existingUser, emailVerified: false })) });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(409);
    expect(deps.createOrganization).not.toHaveBeenCalled();
    expect(deps.createIngestKey).not.toHaveBeenCalled();
  });

  it("refuses a banned account", async () => {
    const deps = dependencies({ findAccount: vi.fn(async () => ({ ...existingUser, banned: true })) });
    expect((await post(deps, { assertion: assertion() })).status).toBe(403);
    expect(deps.createIngestKey).not.toHaveBeenCalled();
  });

  it("refuses an assertion for another endpoint before touching accounts", async () => {
    const deps = dependencies();
    const response = await post(deps, { assertion: assertion({ aud: "https://other.example/setup" }) });

    expect(response.status).toBe(401);
    expect(deps.claimAssertionId).not.toHaveBeenCalled();
    expect(deps.findAccount).not.toHaveBeenCalled();
  });

  it("refuses a replayed assertion", async () => {
    const deps = dependencies({ claimAssertionId: vi.fn(async () => false) });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(409);
    expect(deps.findAccount).not.toHaveBeenCalled();
  });

  it("refuses a request without an assertion", async () => {
    expect((await post(dependencies(), { bfcid: "bfc_test" })).status).toBe(400);
  });

  it("deletes the workspace when its setup fails, so a retry starts clean", async () => {
    const deps = dependencies({ grantCapability: vi.fn(async () => { throw new Error("database down"); }) });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(500);
    expect(deps.deleteOrganization).toHaveBeenCalledWith("org-new");
    expect(deps.claimSetup).not.toHaveBeenCalled();
    expect(deps.createIngestKey).not.toHaveBeenCalled();
  });

  it("uses the workspace another task made for the same developer, and deletes its own", async () => {
    const deps = dependencies({
      findAccount: vi.fn(async () => existingUser),
      claimSetup: vi.fn(async () => ({ organizationId: "org-winner", userId: "user-1" })),
    });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(200);
    expect(deps.deleteOrganization).toHaveBeenCalledWith("org-new");
    expect(deps.createIngestKey).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "org-winner" }));
    expect(deps.sendWelcome).not.toHaveBeenCalled();
  });

  it("refuses a developer whose workspace belongs to another account", async () => {
    const deps = dependencies({
      findAccount: vi.fn(async () => existingUser),
      findSetup: vi.fn(async () => ({ organizationId: "org-other", userId: "user-other" })),
    });
    expect((await post(deps, { assertion: assertion() })).status).toBe(409);
    expect(deps.createOrganization).not.toHaveBeenCalled();
    expect(deps.createIngestKey).not.toHaveBeenCalled();
  });

  it("sends the welcome email when the workspace is made, even if the key then fails", async () => {
    const deps = dependencies({ createIngestKey: vi.fn(async () => { throw new Error("database down"); }) });
    expect((await post(deps, { assertion: assertion() })).status).toBe(500);
    expect(deps.sendWelcome).toHaveBeenCalledWith(expect.objectContaining({ newAccount: true }));

    // A retry with a new assertion reuses the account and workspace, and
    // doesn't send the email again.
    const retry = dependencies({
      findAccount: vi.fn(async () => ({ ...existingUser, id: "user-new" })),
      findSetup: vi.fn(async () => ({ organizationId: "org-new", userId: "user-new" })),
    });
    const response = await post(retry, { assertion: assertion({ jti: "jti-2" }) });
    expect(response.status).toBe(200);
    expect(retry.createOrganization).not.toHaveBeenCalled();
    expect(retry.sendWelcome).not.toHaveBeenCalled();
    expect(retry.createIngestKey).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "org-new" }));
  });

  it("uses the account another setup for the same address just made", async () => {
    const findAccount = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...existingUser, id: "user-other-task" });
    const deps = dependencies({
      createAccount: vi.fn(async () => { throw new Error("duplicate key value violates unique constraint"); }),
      findAccount,
    });
    const response = await post(deps, { assertion: assertion() });

    expect(response.status).toBe(200);
    // The account is new, though the other setup made it: its workspace
    // opens on first sign-in and the welcome says the account was made.
    expect((await response.json() as { account: string }).account).toBe("created");
    expect(deps.createOrganization).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-other-task" }));
    expect(deps.rememberOrganization).toHaveBeenCalledWith("user-other-task", "org-new");
    expect(deps.sendWelcome).toHaveBeenCalledWith(expect.objectContaining({ newAccount: true }));
    // The other setup records the sign-up.
    expect(deps.recordSignup).not.toHaveBeenCalled();
  });

  it("sets up a test assertion like a real one, without reporting the sign-up", async () => {
    const testSigning = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const header = encode({ alg: "RS256", kid: "superlog-test-1", typ: "freebuff-instant-setup+jwt" });
    const payload = encode({
      aud: audience,
      email: "ops+fb1@superlog.example",
      email_verified: true,
      exp: now / 1000 + 300,
      freebuff_purpose: "instant_setup",
      iss: "https://superlog.sh/freebuff-instant-setup-test",
      jti: "jti-test",
      sub: "superlog-test:run-1",
    });
    const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), testSigning.privateKey).toString("base64url");
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const deps = dependencies({
      testKey: () => ({ emailDomains: ["superlog.example"], key: testSigning.publicKey, kid: "superlog-test-1" }),
    });

    const response = await post(deps, { assertion: `${header}.${payload}.${signature}`, bfcid: "bfc_test" });

    expect(response.status).toBe(200);
    expect((await response.json() as { account: string }).account).toBe("created");
    expect(deps.claimSetup).toHaveBeenCalledWith(expect.objectContaining({ subject: "superlog-test:run-1" }));
    expect(deps.startCardlessTrial).toHaveBeenCalled();
    expect(deps.sendWelcome).toHaveBeenCalledWith(expect.objectContaining({ email: "ops+fb1@superlog.example" }));
    expect(deps.recordSignup).not.toHaveBeenCalled();
    expect(info.mock.calls.map(([line]) => JSON.parse(String(line))))
      .toContainEqual(expect.objectContaining({ event: "freebuff_instant_setup_completed", test: true }));
  });

  it("answers even when the welcome email fails", async () => {
    const deps = dependencies({ sendWelcome: vi.fn(async () => { throw new Error("Resend down"); }) });
    expect((await post(deps, { assertion: assertion() })).status).toBe(200);
  });
});

describe("names", () => {
  it("names the person from their email and makes a unique slug", () => {
    expect(nameFromEmail("ada.lovelace@example.com")).toBe("ada.lovelace");
    expect(nameFromEmail("a@example.com")).toBe("Superlog user");
    expect(workspaceSlug("ada.lovelace's workspace")).toMatch(/^ada-lovelace-s-workspace-[0-9a-f-]{36}$/u);
  });
});
