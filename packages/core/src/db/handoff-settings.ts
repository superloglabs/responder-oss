import { eq } from "drizzle-orm";
import { defaultHandoffTargets, handoffTargets, signalDefaultHandoffTargets, type HandoffTarget } from "../ide-handoff.js";
import { getDatabase } from "./client.js";
import { organizationHasCapability } from "./organization-capabilities.js";
import { handoffSettings } from "./schema.js";

// The coding agents whose buttons the workspace's notifications show.
export async function getHandoffTargets(organizationId: string): Promise<HandoffTarget[]> {
  const [row] = await getDatabase()
    .select({ targets: handoffSettings.targets })
    .from(handoffSettings)
    .where(eq(handoffSettings.organizationId, organizationId))
    .limit(1);
  // Ignores targets that a later version no longer offers.
  if (row) return handoffTargets.filter((target) => row.targets.includes(target));
  return await organizationHasCapability(organizationId, "signal") ? signalDefaultHandoffTargets : defaultHandoffTargets;
}

export async function saveHandoffTargets(organizationId: string, targets: HandoffTarget[]): Promise<void> {
  const updatedAt = new Date();
  await getDatabase()
    .insert(handoffSettings)
    .values({ organizationId, targets, updatedAt })
    .onConflictDoUpdate({ target: handoffSettings.organizationId, set: { targets, updatedAt } });
}
