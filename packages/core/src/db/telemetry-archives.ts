import { and, eq, sql } from "drizzle-orm";
import { decryptCredentials, encryptCredentials } from "../credentials/encryption.js";
import {
  createTelemetryArchiveExternalId,
  telemetryArchiveHourPlanSchema,
  telemetryArchiveRoleName,
  type TelemetryArchiveHourPlan,
  type TelemetryArchiveStatus,
} from "../telemetry/archive/archive.js";
import { getDatabase } from "./client.js";
import { telemetryDataCapabilities } from "./organization-capabilities.js";
import { organizationCapabilities, telemetryArchives } from "./schema.js";

export interface TelemetryArchive {
  accountId: string | null;
  bucket: string;
  createBucket: boolean;
  createdAt: string;
  exportedThrough: string | null;
  externalId: string;
  lastError: string | null;
  lastErrorAt: string | null;
  lastExportedAt: string | null;
  lastGap: string | null;
  lastGapAt: string | null;
  organizationId: string;
  prefix: string;
  region: string;
  roleName: string;
  status: TelemetryArchiveStatus;
  updatedAt: string;
}

type Row = typeof telemetryArchives.$inferSelect;

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toArchive(row: Row): TelemetryArchive {
  return {
    accountId: row.accountId,
    bucket: row.bucket,
    createBucket: row.createBucket,
    createdAt: iso(row.createdAt)!,
    exportedThrough: iso(row.exportedThrough),
    externalId: decryptCredentials<{ externalId: string }>(row.encryptedExternalId).externalId,
    lastError: row.lastError,
    lastErrorAt: iso(row.lastErrorAt),
    lastExportedAt: iso(row.lastExportedAt),
    lastGap: row.lastGap,
    lastGapAt: iso(row.lastGapAt),
    organizationId: row.organizationId,
    prefix: row.prefix,
    region: row.region,
    roleName: row.roleName,
    status: row.status,
    updatedAt: iso(row.updatedAt)!,
  };
}

export async function getTelemetryArchive(organizationId: string): Promise<TelemetryArchive | null> {
  const [row] = await getDatabase()
    .select()
    .from(telemetryArchives)
    .where(eq(telemetryArchives.organizationId, organizationId))
    .limit(1);
  return row ? toArchive(row) : null;
}

// Another workspace already archives to this bucket and prefix.
export class TelemetryArchiveDestinationTakenError extends Error {}

function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown; cause?: { code?: unknown } } | null);
  return code?.code === "23505" || code?.cause?.code === "23505";
}

// Saves where the archive goes. The role name and external ID stay the same
// across changes, so the customer updates the same stack. A changed
// destination, including whether the stack creates the bucket, waits for the
// stack update and a new check; exports continue from where they stopped.
export async function saveTelemetryArchiveDestination(input: {
  bucket: string;
  createBucket: boolean;
  organizationId: string;
  prefix: string;
  region: string;
  userId: string;
}): Promise<TelemetryArchive> {
  const now = new Date();
  const table = telemetryArchives;
  const unchanged = sql`${table.bucket} = ${input.bucket} AND ${table.prefix} = ${input.prefix} AND ${table.region} = ${input.region} AND ${table.createBucket} = ${input.createBucket}`;
  try {
    const [row] = await getDatabase()
      .insert(table)
      .values({
        bucket: input.bucket,
        createBucket: input.createBucket,
        createdBy: input.userId,
        encryptedExternalId: encryptCredentials({ externalId: createTelemetryArchiveExternalId() }),
        organizationId: input.organizationId,
        prefix: input.prefix,
        region: input.region,
        roleName: telemetryArchiveRoleName(input.organizationId),
        updatedBy: input.userId,
      })
      .onConflictDoUpdate({
        set: {
          bucket: input.bucket,
          createBucket: input.createBucket,
          hourPlan: sql`CASE WHEN ${unchanged} THEN ${table.hourPlan} ELSE NULL END`,
          leaseToken: sql`CASE WHEN ${unchanged} THEN ${table.leaseToken} ELSE NULL END`,
          prefix: input.prefix,
          region: input.region,
          status: sql`CASE WHEN ${unchanged} THEN ${table.status} ELSE 'awaiting_stack' END`,
          updatedAt: now,
          updatedBy: input.userId,
        },
        target: table.organizationId,
      })
      .returning();
    return toArchive(row!);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new TelemetryArchiveDestinationTakenError("Another workspace already archives to this bucket and prefix", {
        cause: error,
      });
    }
    throw error;
  }
}

// Asks the worker to test access, after the stack is deployed or fixed.
export async function requestTelemetryArchiveCheck(input: {
  accountId?: string;
  organizationId: string;
  userId: string;
}): Promise<TelemetryArchive | null> {
  const [row] = await getDatabase()
    .update(telemetryArchives)
    .set({
      ...(input.accountId ? { accountId: input.accountId } : {}),
      failureCount: 0,
      leaseToken: null,
      leaseUntil: null,
      status: "checking",
      updatedAt: new Date(),
      updatedBy: input.userId,
    })
    .where(
      and(
        eq(telemetryArchives.organizationId, input.organizationId),
        input.accountId ? sql`true` : sql`${telemetryArchives.accountId} IS NOT NULL`,
      ),
    )
    .returning();
  return row ? toArchive(row) : null;
}

export async function deleteTelemetryArchive(organizationId: string): Promise<boolean> {
  const rows = await getDatabase()
    .delete(telemetryArchives)
    .where(eq(telemetryArchives.organizationId, organizationId))
    .returning({ organizationId: telemetryArchives.organizationId });
  return rows.length > 0;
}

export interface ClaimedTelemetryArchive extends TelemetryArchive {
  accountId: string;
  hourPlan: TelemetryArchiveHourPlan | null;
  leaseToken: string;
}

// Identifies one claim of an archive. Writes from an older claim do nothing.
export interface TelemetryArchiveLease {
  leaseToken: string;
  organizationId: string;
}

function leased(lease: TelemetryArchiveLease) {
  return and(
    eq(telemetryArchives.organizationId, lease.organizationId),
    eq(telemetryArchives.leaseToken, lease.leaseToken),
  );
}

function toClaimed(row: Record<string, unknown>): ClaimedTelemetryArchive | null {
  const archive = toArchive({
    accountId: row.account_id as string | null,
    bucket: row.bucket as string,
    createBucket: row.create_bucket as boolean,
    createdAt: row.created_at as Date,
    createdBy: row.created_by as string | null,
    encryptedExternalId: row.encrypted_external_id as string,
    exportedThrough: row.exported_through as Date | null,
    failureCount: row.failure_count as number,
    hourPlan: null,
    lastError: row.last_error as string | null,
    lastErrorAt: row.last_error_at as Date | null,
    lastExportedAt: row.last_exported_at as Date | null,
    lastGap: row.last_gap as string | null,
    lastGapAt: row.last_gap_at as Date | null,
    leaseToken: row.lease_token as string | null,
    leaseUntil: row.lease_until as Date | null,
    organizationId: row.organization_id as string,
    prefix: row.prefix as string,
    region: row.region as string,
    roleName: row.role_name as string,
    status: row.status as TelemetryArchiveStatus,
    updatedAt: row.updated_at as Date,
    updatedBy: row.updated_by as string | null,
  });
  if (!archive.accountId || typeof row.lease_token !== "string") return null;
  const plan = telemetryArchiveHourPlanSchema.safeParse(row.hour_plan);
  return {
    ...archive,
    accountId: archive.accountId,
    hourPlan: plan.success ? plan.data : null,
    leaseToken: row.lease_token,
  };
}

const receivesTelemetry = sql`exists (
  select 1 from ${organizationCapabilities} capability
  where capability.organization_id = archive.organization_id
    and capability.enabled
    and capability.capability in (${sql.join(
      telemetryDataCapabilities.map((capability) => sql`${capability}`),
      sql`, `,
    )})
)`;

// Archives waiting for an access check, leased to this worker.
export async function claimTelemetryArchivesToCheck(input: { leaseMs: number; limit: number }): Promise<ClaimedTelemetryArchive[]> {
  const result = await getDatabase().execute(sql`
    update ${telemetryArchives}
    set lease_until = now() + make_interval(secs => ${input.leaseMs / 1000}), lease_token = gen_random_uuid()
    where ${telemetryArchives.organizationId} in (
      select archive.organization_id from ${telemetryArchives} archive
      where archive.status = 'checking'
        and archive.account_id is not null
        and (archive.lease_until is null or archive.lease_until < now())
      order by archive.updated_at asc
      limit ${input.limit}
      for update of archive skip locked
    )
    returning *
  `);
  return (result.rows as Record<string, unknown>[]).map(toClaimed).filter((archive) => archive !== null);
}

// Active archives with a settled hour to export, leased to this worker.
export async function claimDueTelemetryArchives(input: {
  leaseMs: number;
  limit: number;
  settleMs: number;
}): Promise<ClaimedTelemetryArchive[]> {
  const result = await getDatabase().execute(sql`
    update ${telemetryArchives}
    set lease_until = now() + make_interval(secs => ${input.leaseMs / 1000}), lease_token = gen_random_uuid()
    where ${telemetryArchives.organizationId} in (
      select archive.organization_id from ${telemetryArchives} archive
      where archive.status = 'active'
        and archive.account_id is not null
        and archive.exported_through is not null
        and archive.exported_through + interval '1 hour' + make_interval(secs => ${input.settleMs / 1000}) <= now()
        and (archive.lease_until is null or archive.lease_until < now())
        and ${receivesTelemetry}
      order by archive.exported_through asc
      limit ${input.limit}
      for update of archive skip locked
    )
    returning *
  `);
  return (result.rows as Record<string, unknown>[]).map(toClaimed).filter((archive) => archive !== null);
}

// Access works: exports start with the current hour, or resume where they
// stopped.
export async function markTelemetryArchiveChecked(input: TelemetryArchiveLease & { startHour: Date }): Promise<void> {
  await getDatabase()
    .update(telemetryArchives)
    .set({
      exportedThrough: sql`coalesce(${telemetryArchives.exportedThrough}, ${input.startHour.toISOString()}::timestamptz)`,
      failureCount: 0,
      lastError: null,
      lastErrorAt: null,
      leaseToken: null,
      leaseUntil: null,
      status: "active",
    })
    .where(and(leased(input), eq(telemetryArchives.status, "checking")));
}

// Access was refused. Exports wait until someone fixes the stack and checks
// again.
export async function markTelemetryArchiveFailed(input: TelemetryArchiveLease & { message: string }): Promise<void> {
  await getDatabase()
    .update(telemetryArchives)
    .set({ lastError: input.message, lastErrorAt: new Date(), leaseToken: null, leaseUntil: null, status: "failed" })
    .where(and(leased(input), sql`${telemetryArchives.status} IN ('checking', 'active')`));
}

// A retryable failure. The archive keeps its status and is tried again after
// a delay that doubles with each failure in a row, from one minute up to an
// hour, so failing archives do not take every pass's slots.
export async function recordTelemetryArchiveError(input: TelemetryArchiveLease & { message: string }): Promise<void> {
  const table = telemetryArchives;
  await getDatabase()
    .update(table)
    .set({
      failureCount: sql`${table.failureCount} + 1`,
      lastError: input.message,
      lastErrorAt: new Date(),
      leaseToken: null,
      leaseUntil: sql`now() + make_interval(secs => least(3600, 60 * power(2, least(${table.failureCount}, 6))))`,
    })
    .where(and(leased(input), sql`${table.status} IN ('checking', 'active')`));
}

export async function saveTelemetryArchiveHourPlan(
  input: TelemetryArchiveLease & { plan: TelemetryArchiveHourPlan },
): Promise<void> {
  await getDatabase()
    .update(telemetryArchives)
    .set({ hourPlan: input.plan })
    .where(and(leased(input), eq(telemetryArchives.status, "active")));
}

// Moves the cursor past an exported hour, or past hours that are no longer
// stored. Returns false when the archive changed meanwhile.
export async function advanceTelemetryArchive(
  input: TelemetryArchiveLease & { exportedThrough: Date; gapMessage?: string; previous: Date },
): Promise<boolean> {
  const now = new Date();
  const rows = await getDatabase()
    .update(telemetryArchives)
    .set({
      exportedThrough: input.exportedThrough,
      hourPlan: null,
      // Either way the archive made progress, so earlier errors are cleared.
      failureCount: 0,
      lastError: null,
      lastErrorAt: null,
      ...(input.gapMessage ? { lastGap: input.gapMessage, lastGapAt: now } : { lastExportedAt: now }),
    })
    .where(
      and(
        leased(input),
        eq(telemetryArchives.status, "active"),
        eq(telemetryArchives.exportedThrough, input.previous),
      ),
    )
    .returning({ organizationId: telemetryArchives.organizationId });
  return rows.length > 0;
}

export async function releaseTelemetryArchive(lease: TelemetryArchiveLease): Promise<void> {
  await getDatabase()
    .update(telemetryArchives)
    .set({ leaseToken: null, leaseUntil: null })
    .where(leased(lease));
}
