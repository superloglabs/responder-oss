import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { member, organization, session, user } from "./auth-schema.js";
import { closeDatabase, getDatabase } from "./client.js";
import {
  approveAgentSetupSession,
  createAgentSetupSession,
  denyAgentSetupSession,
  getAgentSetupSession,
  pollAgentSetupSession,
} from "./agent-setup-sessions.js";
import { agentSetupSessions, apiKeys } from "./schema.js";
import { authenticateApiKey, createScopedApiKey, hashApiKeyToken } from "./api-keys.js";
import { findTelemetryIngestKey } from "./telemetry-ingest-keys.js";

// Run against a disposable, migrated PostgreSQL database only.
const testUrl = process.env.TEST_AGENT_SETUP_DATABASE_URL;
describe.skipIf(!testUrl)("agent setup sessions (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const userId = randomUUID();
  const deliver = async () => true;
  // A sign-in of the approver, as the browser has when it approves.
  const signIn = async () => {
    const id = randomUUID();
    await getDatabase().insert(session).values({
      expiresAt: new Date(Date.now() + 86_400_000), id, token: randomUUID(), updatedAt: new Date(), userId,
    });
    return id;
  };

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "4");
    await getDatabase().insert(organization).values({ createdAt: new Date(), id: organizationId, name: "Setup test", slug: organizationId });
    await getDatabase().insert(user).values({
      createdAt: new Date(), email: `${userId}@example.com`, emailVerified: true, id: userId, name: "Setup tester", updatedAt: new Date(),
    });
    await getDatabase().insert(member).values({ createdAt: new Date(), id: randomUUID(), organizationId, role: "owner", userId });
  });
  afterAll(async () => {
    await getDatabase().delete(organization).where(eq(organization.id, organizationId));
    await getDatabase().delete(user).where(eq(user.id, userId));
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  it("delivers a working ingest key and an API key once after approval", async () => {
    const sessionId = await signIn();
    const created = (await createAgentSetupSession({ clientName: "Claude Code", maximumPending: 1_000 }))!;
    expect(await pollAgentSetupSession({ deliver, id: created.id, pollToken: created.pollToken })).toEqual({ status: "pending" });
    expect(await pollAgentSetupSession({ deliver, id: created.id, pollToken: "sl_setup_wrong" })).toEqual({ status: "not_found" });

    expect(await approveAgentSetupSession({ code: "WRONG000", id: created.id, organizationId, sessionId, userId })).toBe("code_mismatch");
    expect(await approveAgentSetupSession({ code: created.code.toLowerCase(), id: created.id, organizationId, sessionId, userId })).toBe("approved");
    expect(await approveAgentSetupSession({ code: created.code, id: created.id, organizationId, sessionId, userId })).toBe("not_pending");

    const waiting = await pollAgentSetupSession({ deliver: async () => false, id: created.id, pollToken: created.pollToken });
    expect(waiting).toEqual({ organizationId, status: "approved" });

    const delivered = await pollAgentSetupSession({ deliver, id: created.id, pollToken: created.pollToken });
    expect(delivered.status).toBe("delivered");
    const token = delivered.status === "delivered" ? delivered.token : "";
    expect(await findTelemetryIngestKey(token)).toMatchObject({ organizationId });
    const apiToken = delivered.status === "delivered" ? delivered.apiToken : null;
    expect(apiToken).toMatch(/^slk_/u);
    const [apiKey] = await getDatabase().select().from(apiKeys).where(eq(apiKeys.tokenHash, hashApiKeyToken(apiToken!)));
    expect(apiKey).toMatchObject({ createdBy: userId, organizationId, scopes: null });
    // The setup key manages the workspace for 24 hours, then stops working.
    const expiresIn = apiKey!.expiresAt!.getTime() - Date.now();
    expect(expiresIn).toBeGreaterThan(23.9 * 3_600_000);
    expect(expiresIn).toBeLessThanOrEqual(24 * 3_600_000);
    expect(delivered.status === "delivered" ? delivered.apiKeyExpiresAt : null).toEqual(apiKey!.expiresAt);
    expect(await authenticateApiKey(apiToken!)).toMatchObject({ organizationId, scopes: null });
    expect(await authenticateApiKey(apiToken!, new Date(Date.now() + 24 * 3_600_000 + 1_000))).toBeNull();
    expect(await pollAgentSetupSession({ deliver, id: created.id, pollToken: created.pollToken })).toEqual({ status: "gone" });
  });

  it("creates keys limited to source map uploads", async () => {
    const created = await createScopedApiKey({
      name: "CI source maps",
      organizationId,
      scopes: ["source_maps:write"],
      user: { email: `${userId}@example.com`, id: userId, name: "Setup tester" },
    });
    expect(created.key).toMatchObject({ expiresAt: null, scopes: ["source_maps:write"] });
    expect(await authenticateApiKey(created.token)).toMatchObject({ organizationId, scopes: ["source_maps:write"] });
    await expect(createScopedApiKey({
      name: "none", organizationId, scopes: [], user: { email: "x@example.com", id: userId, name: "x" },
    })).rejects.toThrow("A scoped key needs at least one scope");
  });

  it("delivers only the ingest key when the approver signed out", async () => {
    const sessionId = await signIn();
    const created = (await createAgentSetupSession({ clientName: null, maximumPending: 1_000 }))!;
    expect(await approveAgentSetupSession({ code: created.code, id: created.id, organizationId, sessionId, userId })).toBe("approved");
    await getDatabase().delete(session).where(eq(session.id, sessionId));

    const delivered = await pollAgentSetupSession({ deliver, id: created.id, pollToken: created.pollToken });
    expect(delivered).toMatchObject({ apiToken: null, organizationId, status: "delivered" });
  });

  it("expires and cancels sessions", async () => {
    const sessionId = await signIn();
    const old = (await createAgentSetupSession({ clientName: null, now: new Date(Date.now() - 31 * 60_000), maximumPending: 1_000 }))!;
    expect((await getAgentSetupSession(old.id))?.status).toBe("expired");
    expect(await approveAgentSetupSession({ code: old.code, id: old.id, organizationId, sessionId, userId })).toBe("not_pending");

    const cancelled = (await createAgentSetupSession({ clientName: null, maximumPending: 1_000 }))!;
    expect(await denyAgentSetupSession({ id: cancelled.id })).toBe(true);
    expect(await pollAgentSetupSession({ deliver, id: cancelled.id, pollToken: cancelled.pollToken })).toEqual({ status: "denied" });
  });

  it("refuses a new session once the pending cap is reached, even concurrently", async () => {
    await getDatabase().delete(agentSetupSessions);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => createAgentSetupSession({ clientName: null, maximumPending: 2 })),
    );
    expect(results.filter(Boolean)).toHaveLength(2);
  });

  it("refuses a status outside the known ones", async () => {
    const created = (await createAgentSetupSession({ clientName: null, maximumPending: 1_000 }))!;
    await expect(
      getDatabase().execute(sql`UPDATE agent_setup_sessions SET status = 'lost' WHERE id = ${created.id}`),
    ).rejects.toThrow();
  });
});
