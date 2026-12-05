import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDatabase, getDatabase } from "./client.js";
import { organization, user } from "./auth-schema.js";
import {
  getTelemetryWorkspaceSettings,
  recordTelemetrySpendNotice,
  setTelemetrySpendLimit,
} from "./telemetry-workspace-settings.js";

// Run against a disposable, migrated PostgreSQL database only.
const testUrl = process.env.TEST_TELEMETRY_SETTINGS_DATABASE_URL;
describe.skipIf(!testUrl)("telemetry workspace settings (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const userId = randomUUID();

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "4");
    await getDatabase().insert(organization).values({ createdAt: new Date(), id: organizationId, name: "Settings test", slug: organizationId });
    await getDatabase().insert(user).values({ email: `settings-${userId}@example.com`, emailVerified: true, id: userId, name: "Ada" });
  });
  afterAll(async () => {
    await getDatabase().delete(organization).where(eq(organization.id, organizationId));
    await getDatabase().delete(user).where(eq(user.id, userId));
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  it("keeps the month's notices when the same limit is saved again and resets them when it changes", async () => {
    await setTelemetrySpendLimit({ organizationId, spendLimitCents: 1_000, updatedBy: userId });
    expect(await recordTelemetrySpendNotice({ month: "2026-12", organizationId, spendLimitCents: 1_000, threshold: 80 })).toBe(true);

    await setTelemetrySpendLimit({ organizationId, spendLimitCents: 1_000, updatedBy: userId });
    expect(await getTelemetryWorkspaceSettings(organizationId)).toMatchObject({
      spendLimitCents: 1_000,
      spendNoticeMonth: "2026-12",
      spendNoticeThresholds: [80],
    });

    await setTelemetrySpendLimit({ organizationId, spendLimitCents: 2_000, updatedBy: userId });
    expect(await getTelemetryWorkspaceSettings(organizationId)).toMatchObject({
      spendLimitCents: 2_000,
      spendNoticeMonth: null,
      spendNoticeThresholds: [],
    });
  });

  it("records a threshold once a month and starts over in a new month", async () => {
    await setTelemetrySpendLimit({ organizationId, spendLimitCents: 3_000, updatedBy: userId });
    const record = (month: string, threshold: number) =>
      recordTelemetrySpendNotice({ month, organizationId, spendLimitCents: 3_000, threshold });

    expect(await record("2026-12", 80)).toBe(true);
    expect(await record("2026-12", 80)).toBe(false);
    expect(await record("2026-12", 100)).toBe(true);
    expect(await getTelemetryWorkspaceSettings(organizationId)).toMatchObject({ spendNoticeMonth: "2026-12", spendNoticeThresholds: [80, 100] });

    expect(await record("2027-01", 80)).toBe(true);
    expect(await getTelemetryWorkspaceSettings(organizationId)).toMatchObject({ spendNoticeMonth: "2027-01", spendNoticeThresholds: [80] });
  });

  it("doesn't record a threshold for a limit that changed since it was read", async () => {
    await setTelemetrySpendLimit({ organizationId, spendLimitCents: 4_000, updatedBy: userId });
    expect(await recordTelemetrySpendNotice({ month: "2027-01", organizationId, spendLimitCents: 3_000, threshold: 80 })).toBe(false);
  });
});
