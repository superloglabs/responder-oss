import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, lte, or } from "drizzle-orm";
import { member, session, user } from "./auth-schema.js";
import { getDatabase } from "./client.js";
import { apiKeys, apiKeyScopes, type ApiKeyScope } from "./schema.js";

export { apiKeyScopes, type ApiKeyScope };

const apiKeyTokenPrefix = "slk_";
const apiKeyTokenPattern = /^slk_[A-Za-z0-9_-]{43}$/u;
// Characters of the key shown in lists: the prefix and eight more.
const displayedPrefixLength = apiKeyTokenPrefix.length + 8;
// Last-used times are recorded at most this often per key.
const lastUsedResolutionMs = 60_000;

export interface ApiKeySummary {
  createdAt: Date;
  createdBy: { email: string; id: string; name: string };
  id: string;
  // When the key stops working. Null never expires.
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  name: string;
  prefix: string;
  // What the key is limited to. Null is full access.
  scopes: ApiKeyScope[] | null;
}

export interface ApiKeyPrincipal {
  apiKeyId: string;
  apiKeyName: string;
  organizationId: string;
  role: string;
  // Null is full access.
  scopes: ApiKeyScope[] | null;
  user: { email: string; id: string; name: string };
}

export function generateApiKeyToken(): string {
  return `${apiKeyTokenPrefix}${randomBytes(32).toString("base64url")}`;
}

export function isApiKeyToken(value: string): boolean {
  return apiKeyTokenPattern.test(value);
}

export function hashApiKeyToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function apiKeyDisplayPrefix(token: string): string {
  return token.slice(0, displayedPrefixLength);
}

export class EndedSessionError extends Error {
  constructor() {
    super("The session has ended");
    this.name = "EndedSessionError";
  }
}

// Returns the key once. Only its digest is stored. The key is created while
// the session that asked for it is locked and still exists, so it cannot
// slip in after a password reset or ban ends that session: revocation
// deletes sessions first, waits for this lock, then revokes keys.
//
// Pass `transaction` to create the key inside a caller's transaction, which
// then holds the session lock until it commits.
const keyColumns = {
  createdAt: apiKeys.createdAt,
  expiresAt: apiKeys.expiresAt,
  id: apiKeys.id,
  lastUsedAt: apiKeys.lastUsedAt,
  name: apiKeys.name,
  prefix: apiKeys.prefix,
  scopes: apiKeys.scopes,
};

type ApiKeyTransaction = Parameters<Parameters<ReturnType<typeof getDatabase>["transaction"]>[0]>[0];

export async function createApiKey(
  input: {
    // After this time the key stops working. Leave it out for a key that
    // never expires.
    expiresAt?: Date;
    name: string;
    organizationId: string;
    // Limits the key to these scopes. Leave it out for full access.
    scopes?: readonly ApiKeyScope[];
    sessionId: string;
    user: { email: string; id: string; name: string };
  },
  transaction?: ApiKeyTransaction,
): Promise<{ key: ApiKeySummary; token: string }> {
  if (input.scopes?.length === 0) throw new Error("A scoped key needs at least one scope");
  const token = generateApiKeyToken();
  const create = async (tx: ApiKeyTransaction) => {
    const sessions = await tx
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.id, input.sessionId), eq(session.userId, input.user.id)))
      .for("share");
    if (sessions.length === 0) throw new EndedSessionError();
    const rows = await tx
      .insert(apiKeys)
      .values({
        createdBy: input.user.id,
        expiresAt: input.expiresAt ?? null,
        name: input.name,
        organizationId: input.organizationId,
        prefix: apiKeyDisplayPrefix(token),
        ...(input.scopes ? { scopes: [...input.scopes] } : {}),
        tokenHash: hashApiKeyToken(token),
      })
      .returning(keyColumns);
    return rows[0];
  };
  const row = transaction ? await create(transaction) : await getDatabase().transaction(create);
  if (!row) throw new Error("Unable to create API key");
  return { key: { ...row, createdBy: input.user }, token };
}

// A key limited to narrow scopes, such as uploading source maps from CI,
// for callers of the management API or MCP. They have no browser session to
// lock. The key they create is independent of the API key or OAuth grant
// that asked for it: revoking that credential, or ending the session it came
// from, leaves this key working. Like every key, it stops working when its
// creator is banned or leaves the workspace, or when it is revoked in
// Settings. It can only do what its scopes allow. Keys created from Settings
// use createApiKey with `scopes`, under the session lock.
export async function createScopedApiKey(input: {
  expiresAt?: Date;
  name: string;
  organizationId: string;
  scopes: readonly ApiKeyScope[];
  user: { email: string; id: string; name: string };
}): Promise<{ key: ApiKeySummary; token: string }> {
  if (input.scopes.length === 0) throw new Error("A scoped key needs at least one scope");
  const token = generateApiKeyToken();
  const rows = await getDatabase()
    .insert(apiKeys)
    .values({
      createdBy: input.user.id,
      expiresAt: input.expiresAt ?? null,
      name: input.name,
      organizationId: input.organizationId,
      prefix: apiKeyDisplayPrefix(token),
      scopes: [...input.scopes],
      tokenHash: hashApiKeyToken(token),
    })
    .returning(keyColumns);
  const row = rows[0];
  if (!row) throw new Error("Unable to create API key");
  return { key: { ...row, createdBy: input.user }, token };
}

// A full-access key the server issues for a person without a browser
// session, as Freebuff instant setup does after checking Freebuff's signed
// assertion of their email. It must expire. Like every key, it stops working
// when its creator is banned or leaves the workspace, or when it is revoked
// in Settings.
export async function createIssuedApiKey(input: {
  expiresAt: Date;
  name: string;
  organizationId: string;
  user: { email: string; id: string; name: string };
}): Promise<{ key: ApiKeySummary; token: string }> {
  const token = generateApiKeyToken();
  const rows = await getDatabase()
    .insert(apiKeys)
    .values({
      createdBy: input.user.id,
      expiresAt: input.expiresAt,
      name: input.name,
      organizationId: input.organizationId,
      prefix: apiKeyDisplayPrefix(token),
      tokenHash: hashApiKeyToken(token),
    })
    .returning(keyColumns);
  const row = rows[0];
  if (!row) throw new Error("Unable to create API key");
  return { key: { ...row, createdBy: input.user }, token };
}

export async function listApiKeys(
  organizationId: string,
): Promise<ApiKeySummary[]> {
  const rows = await getDatabase()
    .select({
      createdAt: apiKeys.createdAt,
      creatorEmail: user.email,
      creatorId: user.id,
      creatorName: user.name,
      expiresAt: apiKeys.expiresAt,
      id: apiKeys.id,
      lastUsedAt: apiKeys.lastUsedAt,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
    })
    .from(apiKeys)
    .innerJoin(user, eq(user.id, apiKeys.createdBy))
    .where(
      and(eq(apiKeys.organizationId, organizationId), isNull(apiKeys.revokedAt)),
    )
    .orderBy(desc(apiKeys.createdAt));
  return rows.map(({ creatorEmail, creatorId, creatorName, ...row }) => ({
    ...row,
    createdBy: { email: creatorEmail, id: creatorId, name: creatorName },
  }));
}

// Admins and owners can revoke any key in the workspace; other members only
// their own.
export async function revokeApiKey(input: {
  apiKeyId: string;
  organizationId: string;
  role: string;
  userId: string;
}): Promise<boolean> {
  const canRevokeAny = input.role
    .split(",")
    .some((role) => role === "admin" || role === "owner");
  const rows = await getDatabase()
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, input.apiKeyId),
        eq(apiKeys.organizationId, input.organizationId),
        isNull(apiKeys.revokedAt),
        ...(canRevokeAny ? [] : [eq(apiKeys.createdBy, input.userId)]),
      ),
    )
    .returning({ id: apiKeys.id });
  return rows.length > 0;
}

// Resolves an active, unexpired key whose creator is still a member of its
// workspace and is not banned.
export async function authenticateApiKey(
  token: string,
  now = new Date(),
): Promise<ApiKeyPrincipal | null> {
  if (!isApiKeyToken(token)) return null;
  const db = getDatabase();
  const rows = await db
    .select({
      apiKeyId: apiKeys.id,
      apiKeyName: apiKeys.name,
      email: user.email,
      lastUsedAt: apiKeys.lastUsedAt,
      name: user.name,
      organizationId: apiKeys.organizationId,
      role: member.role,
      scopes: apiKeys.scopes,
      userId: user.id,
    })
    .from(apiKeys)
    .innerJoin(user, eq(user.id, apiKeys.createdBy))
    .innerJoin(
      member,
      and(
        eq(member.organizationId, apiKeys.organizationId),
        eq(member.userId, apiKeys.createdBy),
      ),
    )
    .where(
      and(
        eq(apiKeys.tokenHash, hashApiKeyToken(token)),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
        or(
          isNull(user.banned),
          eq(user.banned, false),
          lte(user.banExpires, now),
        ),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (
    !row.lastUsedAt ||
    now.getTime() - row.lastUsedAt.getTime() >= lastUsedResolutionMs
  ) {
    await db
      .update(apiKeys)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(apiKeys.id, row.apiKeyId),
          or(
            isNull(apiKeys.lastUsedAt),
            lt(
              apiKeys.lastUsedAt,
              new Date(now.getTime() - lastUsedResolutionMs),
            ),
          ),
        ),
      );
  }
  return {
    apiKeyId: row.apiKeyId,
    apiKeyName: row.apiKeyName,
    organizationId: row.organizationId,
    role: row.role,
    scopes: row.scopes ?? null,
    user: { email: row.email, id: row.userId, name: row.name },
  };
}
