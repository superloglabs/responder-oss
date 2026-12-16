import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { organization } from "./auth-schema.js";
import { closeDatabase, getDatabase } from "./client.js";
import { getHandoffTargets, saveHandoffTargets } from "./handoff-settings.js";
import { organizationCapabilities } from "./schema.js";

// Run against a disposable, migrated PostgreSQL database only.
const testUrl = process.env.TEST_HANDOFF_SETTINGS_DATABASE_URL;
describe.skipIf(!testUrl)("handoff settings (PostgreSQL)", () => {
  const workspaces = { automations: randomUUID(), signal: randomUUID(), signalOff: randomUUID() };

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "2");
    const createdAt = new Date("2026-12-16T12:00:00.000Z");
    await getDatabase().insert(organization).values(
      Object.entries(workspaces).map(([name, id]) => ({ createdAt, id, name, slug: id })),
    );
    await getDatabase().insert(organizationCapabilities).values([
      { capability: "signal", enabled: true, organizationId: workspaces.signal },
      { capability: "signal", enabled: false, organizationId: workspaces.signalOff },
    ]);
  });
  afterAll(async () => {
    await getDatabase().delete(organization).where(inArray(organization.id, Object.values(workspaces)));
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  it("shows Signal's default agents in Signal workspaces that never chose", async () => {
    expect(await getHandoffTargets(workspaces.automations)).toEqual(["conductor"]);
    expect(await getHandoffTargets(workspaces.signalOff)).toEqual(["conductor"]);
    expect(await getHandoffTargets(workspaces.signal)).toEqual(["claude", "codex"]);
  });

  it("shows a saved choice in any workspace", async () => {
    await saveHandoffTargets(workspaces.signal, ["conductor"]);
    await saveHandoffTargets(workspaces.automations, []);
    expect(await getHandoffTargets(workspaces.signal)).toEqual(["conductor"]);
    expect(await getHandoffTargets(workspaces.automations)).toEqual([]);
  });
});
