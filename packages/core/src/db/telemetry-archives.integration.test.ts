import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { organization } from "./auth-schema.js";
import { closeDatabase, getDatabase } from "./client.js";
import { organizationCapabilities, telemetryArchives } from "./schema.js";
import {
  advanceTelemetryArchive,
  claimDueTelemetryArchives,
  claimTelemetryArchivesToCheck,
  deleteTelemetryArchive,
  getTelemetryArchive,
  markTelemetryArchiveChecked,
  markTelemetryArchiveFailed,
  recordTelemetryArchiveError,
  releaseTelemetryArchive,
  requestTelemetryArchiveCheck,
  saveTelemetryArchiveDestination,
  saveTelemetryArchiveHourPlan,
  TelemetryArchiveDestinationTakenError,
} from "./telemetry-archives.js";

// Run against a disposable, migrated PostgreSQL database only.
const testUrl = process.env.TEST_TELEMETRY_ARCHIVES_DATABASE_URL;
describe.skipIf(!testUrl)("telemetry archives (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const userId = null as unknown as string;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "4");
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    await getDatabase().insert(organization).values([
      { createdAt: new Date(), id: organizationId, name: "Archive test", slug: organizationId },
      { createdAt: new Date(), id: otherOrganizationId, name: "Archive test 2", slug: otherOrganizationId },
    ]);
    await getDatabase().insert(organizationCapabilities).values({ capability: "telemetry", enabled: true, organizationId });
  });
  afterAll(async () => {
    await getDatabase().delete(organization).where(inArray(organization.id, [organizationId, otherOrganizationId]));
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  it("saves a destination with a stable role and external ID", async () => {
    const saved = await saveTelemetryArchiveDestination({
      bucket: "archive-test-bucket",
      createBucket: true,
      organizationId,
      prefix: "superlog/",
      region: "eu-west-1",
      userId,
    });
    expect(saved).toMatchObject({ accountId: null, prefix: "superlog/", status: "awaiting_stack" });
    expect(saved.externalId).toMatch(/^[a-f0-9]{48}$/u);
    const again = await saveTelemetryArchiveDestination({
      bucket: "archive-test-bucket",
      createBucket: false,
      organizationId,
      prefix: "superlog/",
      region: "eu-west-1",
      userId,
    });
    expect(again.externalId).toBe(saved.externalId);
    expect(again.roleName).toBe(saved.roleName);

    await expect(
      saveTelemetryArchiveDestination({
        bucket: "archive-test-bucket",
        createBucket: false,
        organizationId: otherOrganizationId,
        prefix: "superlog/",
        region: "eu-west-1",
        userId,
      }),
    ).rejects.toBeInstanceOf(TelemetryArchiveDestinationTakenError);
  });

  async function row() {
    const [found] = await getDatabase().select().from(telemetryArchives).where(eq(telemetryArchives.organizationId, organizationId));
    return found!;
  }

  // Ends any lease or retry wait and puts the cursor a few hours back.
  async function expireLease() {
    const behind = new Date(Date.now() - 5 * 3_600_000);
    behind.setUTCMinutes(0, 0, 0);
    await getDatabase()
      .update(telemetryArchives)
      .set({ exportedThrough: behind, leaseUntil: null })
      .where(eq(telemetryArchives.organizationId, organizationId));
  }

  it("checks access once an account is entered, then starts at the given hour", async () => {
    expect(await requestTelemetryArchiveCheck({ organizationId, userId })).toBeNull();
    expect(await requestTelemetryArchiveCheck({ accountId: "111122223333", organizationId, userId })).toMatchObject({
      accountId: "111122223333",
      status: "checking",
    });
    const [claimed] = await claimTelemetryArchivesToCheck({ leaseMs: 60_000, limit: 10 });
    expect(claimed?.organizationId).toBe(organizationId);
    expect(claimed?.leaseToken).toMatch(/^[0-9a-f-]{36}$/u);
    expect(await claimTelemetryArchivesToCheck({ leaseMs: 60_000, limit: 10 })).toEqual([]);

    const startHour = new Date(Date.now() - 3 * 3_600_000);
    startHour.setUTCMinutes(0, 0, 0);
    // Another claim's token changes nothing.
    await markTelemetryArchiveChecked({ leaseToken: randomUUID(), organizationId, startHour });
    expect(await getTelemetryArchive(organizationId)).toMatchObject({ status: "checking" });
    await markTelemetryArchiveChecked({ leaseToken: claimed!.leaseToken, organizationId, startHour });
    expect(await getTelemetryArchive(organizationId)).toMatchObject({
      exportedThrough: startHour.toISOString(),
      status: "active",
    });
  });

  it("claims a due archive once, keeps its plan, and advances its cursor", async () => {
    const archive = (await getTelemetryArchive(organizationId))!;
    const [due] = await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 });
    expect(due?.organizationId).toBe(organizationId);
    expect(await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 })).toEqual([]);

    const previous = new Date(archive.exportedThrough!);
    const plan = { files: [], hour: previous.toISOString() };
    await saveTelemetryArchiveHourPlan({ leaseToken: due!.leaseToken, organizationId, plan });
    await releaseTelemetryArchive({ leaseToken: due!.leaseToken, organizationId });
    const [again] = await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 });
    expect(again?.hourPlan).toEqual(plan);
    expect(again?.leaseToken).not.toBe(due!.leaseToken);

    // The first claim's late release leaves the second claim's lease alone.
    await releaseTelemetryArchive({ leaseToken: due!.leaseToken, organizationId });
    expect(await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 })).toEqual([]);

    const lease = { leaseToken: again!.leaseToken, organizationId };
    const next = new Date(previous.getTime() + 3_600_000);
    expect(await advanceTelemetryArchive({ ...lease, exportedThrough: next, previous })).toBe(true);
    // A stale worker cannot move the cursor again.
    expect(await advanceTelemetryArchive({ ...lease, exportedThrough: next, previous })).toBe(false);
    const advanced = await getTelemetryArchive(organizationId);
    expect(advanced?.exportedThrough).toBe(next.toISOString());
    expect(advanced?.lastExportedAt).not.toBeNull();
    expect((await row()).hourPlan).toBeNull();

    // A gap clears an earlier error and stays on record after the next hour
    // is exported.
    await getDatabase()
      .update(telemetryArchives)
      .set({ failureCount: 3, lastError: "Timeout exceeded" })
      .where(eq(telemetryArchives.organizationId, organizationId));
    const later = new Date(next.getTime() + 3_600_000);
    expect(await advanceTelemetryArchive({ ...lease, exportedThrough: later, gapMessage: "Hours were skipped", previous: next })).toBe(true);
    expect(await row()).toMatchObject({ failureCount: 0, lastError: null, lastGap: "Hours were skipped" });
    expect(await advanceTelemetryArchive({ ...lease, exportedThrough: new Date(later.getTime() + 3_600_000), previous: later })).toBe(true);
    expect(await getTelemetryArchive(organizationId)).toMatchObject({ lastError: null, lastGap: "Hours were skipped" });
    await releaseTelemetryArchive(lease);
  });

  it("waits longer after each retryable failure in a row", async () => {
    await expireLease();
    const [first] = await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 });
    await recordTelemetryArchiveError({ leaseToken: first!.leaseToken, message: "Timeout exceeded", organizationId });
    expect(await getTelemetryArchive(organizationId)).toMatchObject({ lastError: "Timeout exceeded", status: "active" });
    expect(await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 })).toEqual([]);
    const delay = async () => {
      const [result] = (await getDatabase().execute(
        sql`select extract(epoch from lease_until - now())::int as seconds, failure_count from telemetry_archives where organization_id = ${organizationId}`,
      )).rows as Array<{ failure_count: number; seconds: number }>;
      return result!;
    };
    expect(await delay()).toMatchObject({ failure_count: 1 });
    expect((await delay()).seconds).toBeGreaterThan(50);
    expect((await delay()).seconds).toBeLessThanOrEqual(60);

    await expireLease();
    const [second] = await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 });
    await recordTelemetryArchiveError({ leaseToken: second!.leaseToken, message: "Timeout exceeded", organizationId });
    expect(await delay()).toMatchObject({ failure_count: 2 });
    expect((await delay()).seconds).toBeGreaterThan(110);
    // A stale claim's error changes nothing.
    await recordTelemetryArchiveError({ leaseToken: first!.leaseToken, message: "late", organizationId });
    expect(await delay()).toMatchObject({ failure_count: 2 });
    await expireLease();
  });

  it("skips archives of workspaces without telemetry", async () => {
    await getDatabase()
      .update(organizationCapabilities)
      .set({ enabled: false })
      .where(eq(organizationCapabilities.organizationId, organizationId));
    expect(await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 })).toEqual([]);
    await getDatabase()
      .update(organizationCapabilities)
      .set({ enabled: true })
      .where(eq(organizationCapabilities.organizationId, organizationId));
  });

  it("stops a failed archive until it is checked again, and waits for a changed stack", async () => {
    await expireLease();
    const [due] = await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 });
    await markTelemetryArchiveFailed({ leaseToken: due!.leaseToken, message: "denied", organizationId });
    expect(await getTelemetryArchive(organizationId)).toMatchObject({ lastError: "denied", status: "failed" });
    expect(await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 })).toEqual([]);
    // A late retryable error does not replace the refusal.
    await recordTelemetryArchiveError({ leaseToken: due!.leaseToken, message: "late", organizationId });
    expect(await getTelemetryArchive(organizationId)).toMatchObject({ lastError: "denied" });

    await requestTelemetryArchiveCheck({ organizationId, userId });
    const [checking] = await claimTelemetryArchivesToCheck({ leaseMs: 60_000, limit: 10 });
    await markTelemetryArchiveChecked({ leaseToken: checking!.leaseToken, organizationId, startHour: new Date() });
    expect(await getTelemetryArchive(organizationId)).toMatchObject({ status: "active" });

    // Changing whether the stack creates the bucket needs a stack update.
    const toggled = await saveTelemetryArchiveDestination({
      bucket: "archive-test-bucket",
      createBucket: true,
      organizationId,
      prefix: "superlog/",
      region: "eu-west-1",
      userId,
    });
    expect(toggled).toMatchObject({ status: "awaiting_stack" });

    const moved = await saveTelemetryArchiveDestination({
      bucket: "archive-test-bucket",
      createBucket: false,
      organizationId,
      prefix: "other/",
      region: "eu-west-1",
      userId,
    });
    expect(moved).toMatchObject({ accountId: "111122223333", status: "awaiting_stack" });
  });

  it("refuses a prefix that would not join keys cleanly", async () => {
    await expect(
      getDatabase().update(telemetryArchives).set({ prefix: "no-slash" }).where(eq(telemetryArchives.organizationId, organizationId)),
    ).rejects.toThrow();
    await expect(
      getDatabase().update(telemetryArchives).set({ prefix: "/lead/" }).where(eq(telemetryArchives.organizationId, organizationId)),
    ).rejects.toThrow();
    expect(await deleteTelemetryArchive(organizationId)).toBe(true);
    expect(await getTelemetryArchive(organizationId)).toBeNull();
  });
});
