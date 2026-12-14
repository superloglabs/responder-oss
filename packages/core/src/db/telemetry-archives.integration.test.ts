import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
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

  it("checks access once an account is entered, then starts at the given hour", async () => {
    expect(await requestTelemetryArchiveCheck({ organizationId, userId })).toBeNull();
    expect(await requestTelemetryArchiveCheck({ accountId: "111122223333", organizationId, userId })).toMatchObject({
      accountId: "111122223333",
      status: "checking",
    });
    const [claimed] = await claimTelemetryArchivesToCheck({ leaseMs: 60_000, limit: 10 });
    expect(claimed?.organizationId).toBe(organizationId);
    expect(await claimTelemetryArchivesToCheck({ leaseMs: 60_000, limit: 10 })).toEqual([]);

    const startHour = new Date(Date.now() - 3 * 3_600_000);
    startHour.setUTCMinutes(0, 0, 0);
    await markTelemetryArchiveChecked({ organizationId, startHour });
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
    await saveTelemetryArchiveHourPlan({ organizationId, plan });
    await releaseTelemetryArchive(organizationId);
    expect((await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 }))[0]?.hourPlan).toEqual(plan);

    const next = new Date(previous.getTime() + 3_600_000);
    expect(await advanceTelemetryArchive({ exportedThrough: next, organizationId, previous })).toBe(true);
    // A stale worker cannot move the cursor again.
    expect(await advanceTelemetryArchive({ exportedThrough: next, organizationId, previous })).toBe(false);
    const advanced = await getTelemetryArchive(organizationId);
    expect(advanced?.exportedThrough).toBe(next.toISOString());
    expect(advanced?.lastExportedAt).not.toBeNull();
    const [row] = await getDatabase().select().from(telemetryArchives).where(eq(telemetryArchives.organizationId, organizationId));
    expect(row?.hourPlan).toBeNull();
  });

  it("skips archives of workspaces without telemetry", async () => {
    await releaseTelemetryArchive(organizationId);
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
    await markTelemetryArchiveFailed({ message: "denied", organizationId });
    expect(await getTelemetryArchive(organizationId)).toMatchObject({ lastError: "denied", status: "failed" });
    expect(await claimDueTelemetryArchives({ leaseMs: 60_000, limit: 10, settleMs: 0 })).toEqual([]);

    const moved = await saveTelemetryArchiveDestination({
      bucket: "archive-test-bucket",
      createBucket: false,
      organizationId,
      prefix: "other/",
      region: "eu-west-1",
      userId,
    });
    expect(moved).toMatchObject({ accountId: "111122223333", status: "awaiting_stack" });
    expect(await deleteTelemetryArchive(organizationId)).toBe(true);
    expect(await getTelemetryArchive(organizationId)).toBeNull();
  });
});
