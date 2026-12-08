import { eq } from "drizzle-orm";
import { getDatabase } from "./client.js";
import { telemetryCardlessTrials } from "./schema.js";

// When the workspace's window for sending telemetry without a card ends.
// Null when it never had one.
export async function telemetryCardlessTrialEnd(organizationId: string): Promise<Date | null> {
  const [row] = await getDatabase()
    .select({ endsAt: telemetryCardlessTrials.endsAt })
    .from(telemetryCardlessTrials)
    .where(eq(telemetryCardlessTrials.organizationId, organizationId))
    .limit(1);
  return row?.endsAt ?? null;
}

// Opens the window. A workspace gets one; a second call keeps the first end.
export async function startTelemetryCardlessTrial(organizationId: string, endsAt: Date): Promise<void> {
  await getDatabase()
    .insert(telemetryCardlessTrials)
    .values({ endsAt, organizationId })
    .onConflictDoNothing({ target: telemetryCardlessTrials.organizationId });
}
