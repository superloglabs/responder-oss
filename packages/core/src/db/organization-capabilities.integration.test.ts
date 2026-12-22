import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { organization, user } from "./auth-schema.js";
import { closeDatabase, getDatabase } from "./client.js";
import { withErrorIssueStore } from "./error-issues.js";
import { saveErrorNotificationSettings } from "./error-notifications.js";
import {
  changeOrganizationCapabilities,
  listEnabledOrganizationCapabilities,
  listTelemetryOrganizations,
  organizationReceivesTelemetry,
} from "./organization-capabilities.js";
import { errorNotificationDeliveries, organizationCapabilities, type OrganizationCapability } from "./schema.js";
import { groupErrorCandidates } from "../telemetry/error-issues.js";
import { defaultErrorNotificationSettings } from "../telemetry/error-notifications.js";

// Run against a disposable, migrated PostgreSQL database only.
const testUrl = process.env.TEST_ORGANIZATION_CAPABILITIES_DATABASE_URL;
describe.skipIf(!testUrl)("organization capabilities (PostgreSQL)", () => {
  const workspaces = {
    automationsOnly: randomUUID(),
    choosing: randomUUID(),
    signal: randomUUID(),
    signalOff: randomUUID(),
    telemetry: randomUUID(),
    warningsOnly: randomUUID(),
  };
  const adminId = randomUUID();
  const grants: Array<[string, OrganizationCapability, boolean]> = [
    [workspaces.automationsOnly, "automations", true],
    [workspaces.choosing, "onboarding", true],
    [workspaces.signal, "signal", true],
    [workspaces.signalOff, "signal", false],
    [workspaces.telemetry, "telemetry", true],
    [workspaces.signal, "warning_issues", true],
    [workspaces.telemetry, "warning_issues", false],
    [workspaces.warningsOnly, "warning_issues", true],
  ];

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "2");
    const createdAt = new Date("2026-11-09T12:00:00.000Z");
    await getDatabase().insert(organization).values(
      Object.entries(workspaces).map(([name, id]) => ({ createdAt, id, name, slug: id })),
    );
    await getDatabase().insert(user).values({ email: `${adminId}@example.com`, id: adminId, name: "Admin" });
    await getDatabase().insert(organizationCapabilities).values(
      grants.map(([organizationId, capability, enabled]) => ({ capability, enabled, organizationId })),
    );
  });
  afterAll(async () => {
    await getDatabase().delete(organization).where(inArray(organization.id, Object.values(workspaces)));
    await getDatabase().delete(user).where(eq(user.id, adminId));
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  it("lets Signal workspaces receive telemetry without the telemetry product", async () => {
    expect(await organizationReceivesTelemetry(workspaces.telemetry)).toBe(true);
    expect(await organizationReceivesTelemetry(workspaces.signal)).toBe(true);
    expect(await organizationReceivesTelemetry(workspaces.signalOff)).toBe(false);
    expect(await organizationReceivesTelemetry(workspaces.automationsOnly)).toBe(false);

    const receiving = await listTelemetryOrganizations();
    expect(receiving.organizationIds).toEqual(expect.arrayContaining([workspaces.telemetry, workspaces.signal]));
    expect(receiving.organizationIds).not.toContain(workspaces.signalOff);
    expect(receiving.organizationIds).not.toContain(workspaces.automationsOnly);
    expect(receiving.signalOnly.has(workspaces.signal)).toBe(true);
    expect(receiving.signalOnly.has(workspaces.telemetry)).toBe(false);
    // Warnings become issues only where the capability is on and telemetry
    // is received at all.
    expect(receiving.warningIssues.has(workspaces.signal)).toBe(true);
    expect(receiving.warningIssues.has(workspaces.telemetry)).toBe(false);
    expect(receiving.warningIssues.has(workspaces.warningsOnly)).toBe(false);
    expect(receiving.organizationIds).not.toContain(workspaces.warningsOnly);
  });

  it("makes one of two concurrent changes decided from the same capabilities", async () => {
    const change = (capability: OrganizationCapability) => changeOrganizationCapabilities({
      changes: [{ capability, enabled: true }],
      expected: ["onboarding"],
      organizationId: workspaces.choosing,
      updatedBy: adminId,
    });

    const made = await Promise.all([change("signal"), change("telemetry")]);

    expect([...made].sort()).toEqual([false, true]);
    expect((await listEnabledOrganizationCapabilities(workspaces.choosing)).sort())
      .toEqual(["onboarding", made[0] ? "signal" : "telemetry"].sort());
  });

  it("groups a Signal workspace's errors without waking anything for them", async () => {
    const store = await withErrorIssueStore(async (store) => ({
      grouped: await store.organizationIds(),
      paused: await store.pausedOrganizationIds(),
    }));

    expect(store?.grouped).toEqual(expect.arrayContaining([workspaces.telemetry, workspaces.signal]));
    expect(store?.paused.has(workspaces.signal)).toBe(true);
    expect(store?.paused.has(workspaces.telemetry)).toBe(false);
  });

  it("queues no error notifications for a Signal workspace", async () => {
    // Settings kept from when the workspace had the telemetry product.
    await saveErrorNotificationSettings(workspaces.signal, {
      ...defaultErrorNotificationSettings,
      enabled: true,
      targets: [{ channelId: "C123", integrationAccountId: randomUUID(), kind: "slack" }],
    });
    const [occurrences] = groupErrorCandidates([{
      attrs: {}, body: "", candidate_id: randomUUID(), discovered_ms: String(Date.now()), exception_message: "boom",
      exception_stacktrace: "", exception_type: "SignalError", kind: "log", project_id: workspaces.signal,
      resource_attrs: {}, seen_ms: String(Date.now()), service: "api", severity: "ERROR", span_id: "", span_name: "", trace_id: "",
    }]);

    const recorded = await withErrorIssueStore((store) => store.record(occurrences!));

    expect(recorded?.transition).toBe("new");
    expect(await getDatabase().select().from(errorNotificationDeliveries)
      .where(eq(errorNotificationDeliveries.organizationId, workspaces.signal))).toEqual([]);
  });
});
