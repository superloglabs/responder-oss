import { createHash, randomBytes, randomInt } from "node:crypto";
import { and, count, eq, gt, sql } from "drizzle-orm";
import { createApiKey, EndedSessionError } from "./api-keys.js";
import { user } from "./auth-schema.js";
import { getDatabase } from "./client.js";
import { agentSetupSessions } from "./schema.js";
import { createTelemetryIngestKey } from "./telemetry-ingest-keys.js";

// A coding agent's request for keys, approved by a person in the browser
// (see the table in schema.ts). The agent holds the poll token; the person
// sees the user code in both places and approves it. On delivery the agent
// gets an ingest key and a workspace API key that acts as the approver.

export const agentSetupSessionLifetimeMs = 30 * 60_000;
export const agentSetupPollIntervalSeconds = 5;
export const agentSetupKeyName = "Coding agent setup";

const pollTokenPrefix = "sl_setup_";
// No 0/O, 1/I/L, or 5/S, so the code reads the same on any screen.
const codeAlphabet = "ABCDEFGHJKMNPQRTUVWXYZ2346789";
const codeLength = 8;

export type AgentSetupSessionStatus = "approved" | "delivered" | "denied" | "expired" | "pending";

export type AgentSetupSession = {
  approvedBy: string | null;
  clientName: string | null;
  code: string;
  expiresAt: Date;
  id: string;
  organizationId: string | null;
  status: AgentSetupSessionStatus;
};

export function hashAgentSetupPollToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateAgentSetupCode(random: (max: number) => number = randomInt): string {
  let code = "";
  for (let index = 0; index < codeLength; index += 1) code += codeAlphabet[random(codeAlphabet.length)];
  return code;
}

// XXXX-XXXX, as people see it.
export function formatAgentSetupCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

// What a person typed or pasted, without the dash, spaces, or case.
export function normalizeAgentSetupCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/gu, "");
}

// A session past its expiry reads as expired, whatever its stored status,
// unless the key was already delivered.
export function effectiveStatus(
  row: { expiresAt: Date; status: AgentSetupSessionStatus },
  now: Date,
): AgentSetupSessionStatus {
  if (row.status === "delivered" || row.status === "denied") return row.status;
  return row.expiresAt.getTime() <= now.getTime() ? "expired" : row.status;
}

function session(row: typeof agentSetupSessions.$inferSelect, now: Date): AgentSetupSession {
  return {
    approvedBy: row.approvedBy,
    clientName: row.clientName,
    code: row.userCode,
    expiresAt: row.expiresAt,
    id: row.id,
    organizationId: row.organizationId,
    status: effectiveStatus(row, now),
  };
}

// Creates a session unless `maximumPending` unexpired sessions are already
// pending. The count and the insert run under one transaction-scoped
// advisory lock, so concurrent requests can't all pass the check and exceed
// the cap. Returns null when the cap is reached.
export async function createAgentSetupSession(input: {
  clientName: string | null;
  maximumPending: number;
  now?: Date;
}): Promise<{
  code: string;
  expiresAt: Date;
  id: string;
  pollToken: string;
} | null> {
  const now = input.now ?? new Date();
  const pollToken = `${pollTokenPrefix}${randomBytes(32).toString("base64url")}`;
  const code = generateAgentSetupCode();
  const expiresAt = new Date(now.getTime() + agentSetupSessionLifetimeMs);
  const id = await getDatabase().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('agent_setup_sessions_pending_cap'))`);
    const [pending] = await tx
      .select({ total: count() })
      .from(agentSetupSessions)
      .where(and(eq(agentSetupSessions.status, "pending"), gt(agentSetupSessions.expiresAt, now)));
    if ((pending?.total ?? 0) >= input.maximumPending) return null;
    const [row] = await tx
      .insert(agentSetupSessions)
      .values({
        clientName: input.clientName,
        createdAt: now,
        expiresAt,
        pollTokenHash: hashAgentSetupPollToken(pollToken),
        userCode: code,
      })
      .returning({ id: agentSetupSessions.id });
    return row!.id;
  });
  return id ? { code, expiresAt, id, pollToken } : null;
}

export async function getAgentSetupSession(id: string, now = new Date()): Promise<AgentSetupSession | null> {
  const [row] = await getDatabase().select().from(agentSetupSessions).where(eq(agentSetupSessions.id, id)).limit(1);
  return row ? session(row, now) : null;
}

// Approves a pending session for a workspace when the code matches.
export async function approveAgentSetupSession(input: {
  code: string;
  id: string;
  now?: Date;
  organizationId: string;
  sessionId: string;
  userId: string;
}): Promise<"approved" | "code_mismatch" | "not_pending"> {
  const now = input.now ?? new Date();
  const current = await getAgentSetupSession(input.id, now);
  if (!current || current.status !== "pending") return "not_pending";
  if (normalizeAgentSetupCode(input.code) !== current.code) return "code_mismatch";
  const rows = await getDatabase()
    .update(agentSetupSessions)
    .set({
      approvedAt: now,
      approvedBy: input.userId,
      approvedSessionId: input.sessionId,
      organizationId: input.organizationId,
      status: "approved",
    })
    .where(and(
      eq(agentSetupSessions.id, input.id),
      eq(agentSetupSessions.status, "pending"),
      gt(agentSetupSessions.expiresAt, now),
    ))
    .returning({ id: agentSetupSessions.id });
  return rows.length > 0 ? "approved" : "not_pending";
}

export async function denyAgentSetupSession(input: { id: string; now?: Date }): Promise<boolean> {
  const now = input.now ?? new Date();
  const rows = await getDatabase()
    .update(agentSetupSessions)
    .set({ status: "denied" })
    .where(and(
      eq(agentSetupSessions.id, input.id),
      sql`${agentSetupSessions.status} in ('pending', 'approved')`,
      gt(agentSetupSessions.expiresAt, now),
    ))
    .returning({ id: agentSetupSessions.id });
  return rows.length > 0;
}

export type AgentSetupPoll =
  | { status: "not_found" }
  | { status: "denied" | "expired" | "gone" }
  | { status: "pending" }
  | { organizationId: string; status: "approved" }
  | {
      apiKeyExpiresAt: Date | null;
      apiToken: string | null;
      organizationId: string;
      status: "delivered";
      token: string;
    };

// The API key a setup session delivers works this long: enough to install,
// deploy, and check production, after which it stops working by itself.
// The ingest key does not expire, since the deployed app keeps using it.
export const agentSetupApiKeyLifetimeMs = 24 * 60 * 60 * 1000;

// Reads the session for the agent holding the poll token. With `deliver`,
// an approved session creates its keys and is marked delivered in the same
// transaction, so they are returned at most once. The API key needs the
// approver's sign-in to still exist; when it has ended, only the ingest key
// is delivered and `apiToken` is null.
export async function pollAgentSetupSession(input: {
  deliver: (organizationId: string) => Promise<boolean>;
  id: string;
  now?: Date;
  pollToken: string;
}): Promise<AgentSetupPoll> {
  const now = input.now ?? new Date();
  return getDatabase().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(agentSetupSessions)
      .where(and(
        eq(agentSetupSessions.id, input.id),
        eq(agentSetupSessions.pollTokenHash, hashAgentSetupPollToken(input.pollToken)),
      ))
      .limit(1)
      .for("update");
    if (!row) return { status: "not_found" };
    const status = effectiveStatus(row, now);
    if (status === "delivered") return { status: "gone" };
    if (status === "denied" || status === "expired") return { status };
    if (status === "pending" || !row.organizationId || !row.approvedBy) return { status: "pending" };
    // The caller decides whether the workspace may receive the key yet, such
    // as a trial that has not started.
    if (!(await input.deliver(row.organizationId))) return { organizationId: row.organizationId, status: "approved" };
    const created = await createTelemetryIngestKey(
      { createdBy: row.approvedBy, name: agentSetupKeyName, organizationId: row.organizationId },
      tx,
    );
    let apiToken: string | null = null;
    let apiKeyExpiresAt: Date | null = null;
    const [approver] = await tx
      .select({ email: user.email, id: user.id, name: user.name })
      .from(user)
      .where(eq(user.id, row.approvedBy))
      .limit(1);
    if (row.approvedSessionId && approver) {
      try {
        const apiKey = await createApiKey(
          {
            expiresAt: new Date(now.getTime() + agentSetupApiKeyLifetimeMs),
            name: agentSetupKeyName,
            organizationId: row.organizationId,
            sessionId: row.approvedSessionId,
            user: approver,
          },
          tx,
        );
        apiToken = apiKey.token;
        apiKeyExpiresAt = apiKey.key.expiresAt;
      } catch (error) {
        if (!(error instanceof EndedSessionError)) throw error;
      }
    }
    await tx
      .update(agentSetupSessions)
      .set({ approvedSessionId: null, deliveredAt: now, ingestKeyId: created.key.id, status: "delivered" })
      .where(eq(agentSetupSessions.id, row.id));
    return { apiKeyExpiresAt, apiToken, organizationId: row.organizationId, status: "delivered", token: created.token };
  });
}
