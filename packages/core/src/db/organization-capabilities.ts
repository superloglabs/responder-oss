import { and, eq, inArray } from "drizzle-orm";
import { member, organization } from "./auth-schema.js";
import { getDatabase } from "./client.js";
import {
  organizationCapabilities,
  organizationCapabilityValues,
  type OrganizationCapability,
} from "./schema.js";

// Operators choose the capabilities every new organization starts with, as a
// comma-separated list. Unknown names are ignored.
export function newOrganizationCapabilities(
  configured: string | undefined,
): OrganizationCapability[] {
  const known = new Set<string>(organizationCapabilityValues);
  const names = (configured ?? "").split(",").map((name) => name.trim());
  return [...new Set(names)].filter((name): name is OrganizationCapability =>
    known.has(name)
  );
}

// The products a new workspace chooses between, and the capabilities each one
// turns on. telemetry_payg comes first: a workspace must never hold telemetry
// without the billing that pays for it.
export const workspaceProductCapabilities = {
  signal: ["signal"],
  telemetry: ["telemetry_payg", "telemetry", "dashboards", "alerts"],
} as const satisfies Record<string, readonly OrganizationCapability[]>;

export type WorkspaceProduct = keyof typeof workspaceProductCapabilities;

export const workspaceProducts = ["signal", "telemetry"] as const satisfies readonly WorkspaceProduct[];

export function isWorkspaceProduct(value: unknown): value is WorkspaceProduct {
  return workspaceProducts.some((product) => product === value);
}

// The products this deployment offers, with the capabilities each turns on
// here. Null unless operators configured both: without a choice, new
// organizations start with the configured capabilities.
export function offeredWorkspaceProducts(
  configured = process.env.RESPONDER_NEW_ORGANIZATION_CAPABILITIES,
): Record<WorkspaceProduct, OrganizationCapability[]> | null {
  const granted = new Set(newOrganizationCapabilities(configured));
  if (!granted.has("signal") || !granted.has("telemetry")) return null;
  return {
    signal: workspaceProductCapabilities.signal.filter((capability) => granted.has(capability)),
    telemetry: workspaceProductCapabilities.telemetry.filter((capability) => granted.has(capability)),
  };
}

// What a new organization starts with. Where both products are offered it
// gets neither until it chooses one, so it starts in onboarding with only the
// capabilities that belong to no product.
export function startingOrganizationCapabilities(
  configured = process.env.RESPONDER_NEW_ORGANIZATION_CAPABILITIES,
): OrganizationCapability[] {
  const granted = newOrganizationCapabilities(configured);
  if (!offeredWorkspaceProducts(configured)) return granted;
  const chosenLater = new Set<OrganizationCapability>(Object.values(workspaceProductCapabilities).flat());
  return ["onboarding", ...granted.filter((capability) => !chosenLater.has(capability) && capability !== "onboarding")];
}

export async function organizationHasCapability(
  organizationId: string,
  capability: OrganizationCapability,
): Promise<boolean> {
  const rows = await getDatabase()
    .select({ enabled: organizationCapabilities.enabled })
    .from(organizationCapabilities)
    .where(
      and(
        eq(organizationCapabilities.organizationId, organizationId),
        eq(organizationCapabilities.capability, capability),
        eq(organizationCapabilities.enabled, true),
      ),
    )
    .limit(1);
  return rows[0]?.enabled === true;
}

// A workspace stores and reads telemetry in Superlog when it has the
// telemetry product or Signal, which reads the same data on its own. The
// telemetry product's screens, dashboards, alerts, and error notifications
// still need `telemetry` itself.
export const telemetryDataCapabilities = [
  "telemetry",
  "signal",
] as const satisfies readonly OrganizationCapability[];

export async function organizationReceivesTelemetry(
  organizationId: string,
): Promise<boolean> {
  const rows = await getDatabase()
    .select({ enabled: organizationCapabilities.enabled })
    .from(organizationCapabilities)
    .where(
      and(
        eq(organizationCapabilities.organizationId, organizationId),
        inArray(organizationCapabilities.capability, [...telemetryDataCapabilities]),
        eq(organizationCapabilities.enabled, true),
      ),
    )
    .limit(1);
  return rows[0]?.enabled === true;
}

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// Every workspace that receives telemetry, such as for grouping errors into
// issues, which of them have Signal without the telemetry product, and which
// of them make their warnings issues too.
export async function listTelemetryOrganizations(
  executor: Database | Transaction = getDatabase(),
): Promise<{ organizationIds: string[]; signalOnly: Set<string>; warningIssues: Set<string> }> {
  const rows = await executor
    .select({
      capability: organizationCapabilities.capability,
      organizationId: organizationCapabilities.organizationId,
    })
    .from(organizationCapabilities)
    .where(
      and(
        inArray(organizationCapabilities.capability, [...telemetryDataCapabilities, "warning_issues"]),
        eq(organizationCapabilities.enabled, true),
      ),
    );
  const withCapability = (capability: OrganizationCapability) =>
    new Set(rows.filter((row) => row.capability === capability).map((row) => row.organizationId));
  const product = withCapability("telemetry");
  const warnings = withCapability("warning_issues");
  const receiving = new Set<string>(telemetryDataCapabilities);
  const organizationIds = [
    ...new Set(rows.filter((row) => receiving.has(row.capability)).map((row) => row.organizationId)),
  ];
  return {
    organizationIds,
    signalOnly: new Set(organizationIds.filter((id) => !product.has(id))),
    warningIssues: new Set(organizationIds.filter((id) => warnings.has(id))),
  };
}

export async function setOrganizationCapability(input: {
  capability: OrganizationCapability;
  enabled: boolean;
  organizationId: string;
  updatedBy: string;
}, executor: Database | Transaction = getDatabase()): Promise<void> {
  // The hosted private control room owns the allowlist UI and writes this
  // shared table. The public application grants capabilities to new
  // organizations from operator configuration, and lets an owner or admin
  // turn on a product the deployment offers.
  await executor
    .insert(organizationCapabilities)
    .values({
      capability: input.capability,
      enabled: input.enabled,
      organizationId: input.organizationId,
      updatedBy: input.updatedBy,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      set: {
        enabled: input.enabled,
        updatedBy: input.updatedBy,
        updatedAt: new Date(),
      },
      target: [
        organizationCapabilities.organizationId,
        organizationCapabilities.capability,
      ],
    });
}

// Makes the changes together, if the organization still has exactly the
// capabilities they were decided from. Returns false, and changes nothing,
// when it has others by now.
export async function changeOrganizationCapabilities(input: {
  changes: Array<{ capability: OrganizationCapability; enabled: boolean }>;
  expected: readonly OrganizationCapability[];
  organizationId: string;
  updatedBy: string;
}): Promise<boolean> {
  const { changes, expected, organizationId, updatedBy } = input;
  return getDatabase().transaction(async (transaction) => {
    // Concurrent changes to one organization take turns.
    await transaction.select({ id: organization.id }).from(organization)
      .where(eq(organization.id, organizationId)).for("no key update");
    const current = await listEnabledOrganizationCapabilities(organizationId, transaction);
    if (current.length !== expected.length || current.some((capability) => !expected.includes(capability))) return false;
    for (const change of changes) {
      await setOrganizationCapability({ ...change, organizationId, updatedBy }, transaction);
    }
    return true;
  });
}

export async function listEnabledOrganizationCapabilities(
  organizationId: string,
  executor: Database | Transaction = getDatabase(),
): Promise<OrganizationCapability[]> {
  const rows = await executor
    .select({ capability: organizationCapabilities.capability })
    .from(organizationCapabilities)
    .where(
      and(
        eq(organizationCapabilities.organizationId, organizationId),
        eq(organizationCapabilities.enabled, true),
      ),
    );
  return rows.map((row) => row.capability);
}

// The organizations a person belongs to that have a capability turned on.
export async function listMemberOrganizationsWithCapability(
  userId: string,
  capability: OrganizationCapability,
): Promise<Array<{ id: string; name: string }>> {
  return getDatabase()
    .select({ id: organization.id, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(organizationCapabilities, and(
      eq(organizationCapabilities.organizationId, member.organizationId),
      eq(organizationCapabilities.capability, capability),
      eq(organizationCapabilities.enabled, true),
    ))
    .where(eq(member.userId, userId));
}

// Removes an organization created moments ago whose setup failed. It holds
// only its member and capability rows, which its foreign keys delete with it.
export async function deleteNewOrganization(organizationId: string): Promise<void> {
  await getDatabase().delete(organization).where(eq(organization.id, organizationId));
}

// Runs one person's sign-ups one at a time in this process, so their
// concurrent requests check for a workspace waiting for its trial and create
// a new one in turn. It holds no database connection: `run` calls Autumn and
// Better Auth, which need pool connections of their own, and a lock held in a
// transaction for that long could take the whole pool. Requests that land on
// different control-plane tasks can still both pass the check; each extra
// workspace still needs its own card to start a trial.
const signupChains = new Map<string, Promise<unknown>>();

export function withSignupLock<T>(userId: string, run: () => Promise<T>): Promise<T> {
  const previous = signupChains.get(userId) ?? Promise.resolve();
  const result = previous.then(run, run);
  const settled = result.then(() => undefined, () => undefined);
  signupChains.set(userId, settled);
  void settled.then(() => {
    if (signupChains.get(userId) === settled) signupChains.delete(userId);
  });
  return result;
}
