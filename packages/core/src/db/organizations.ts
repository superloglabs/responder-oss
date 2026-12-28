import { and, asc, eq, gt, sql } from "drizzle-orm";
import { invitation, member, organization, user } from "./auth-schema.js";
import { getDatabase } from "./client.js";

export async function getOrganizationMembership(userId: string, organizationId: string) {
  const rows = await getDatabase()
    .select({ userId: member.userId, organizationId: member.organizationId, role: member.role })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function getOrganizationName(
  organizationId: string,
): Promise<string | null> {
  const rows = await getDatabase()
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  return rows[0]?.name ?? null;
}

export async function getOrganizationSummary(organizationId: string) {
  const rows = await getDatabase()
    .select({
      createdAt: organization.createdAt,
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  return rows[0] ?? null;
}

// Members, oldest first, and invitations that can still be accepted.
export async function listOrganizationMembers(
  organizationId: string,
  now = new Date(),
) {
  const db = getDatabase();
  const [members, invitations] = await Promise.all([
    db
      .select({
        email: user.email,
        id: member.id,
        joinedAt: member.createdAt,
        name: user.name,
        role: member.role,
        userId: user.id,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, organizationId))
      .orderBy(asc(member.createdAt)),
    db
      .select({
        createdAt: invitation.createdAt,
        email: invitation.email,
        expiresAt: invitation.expiresAt,
        id: invitation.id,
        role: invitation.role,
      })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, now),
        ),
      )
      .orderBy(asc(invitation.createdAt)),
  ]);
  return {
    invitations: invitations.map((pending) => ({
      ...pending,
      role: pending.role ?? "member",
    })),
    members,
  };
}

// The member who joined first among the organization's owners.
export async function getOldestOrganizationOwner(
  organizationId: string,
): Promise<string | null> {
  const owners = await getDatabase()
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(eq(member.organizationId, organizationId), eq(member.role, "owner")),
    )
    .orderBy(member.createdAt)
    .limit(1);
  return owners[0]?.userId ?? null;
}

// Whether the invitation is pending, unexpired, and for this address.
export async function isPendingInvitationFor(
  invitationId: string,
  email: string,
  now = new Date(),
): Promise<boolean> {
  const rows = await getDatabase()
    .select({ id: invitation.id })
    .from(invitation)
    .where(
      and(
        eq(invitation.id, invitationId),
        eq(sql`lower(${invitation.email})`, email.trim().toLowerCase()),
        eq(invitation.status, "pending"),
        gt(invitation.expiresAt, now),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

// Members plus invitations that can still be accepted, read in one
// statement so an invitation being accepted is not counted twice or missed.
// Plans are offered for this many people.
export async function countWorkspacePeople(
  organizationId: string,
  now = new Date(),
): Promise<number> {
  const rows = await getDatabase()
    .select({
      count: sql<number>`(
        (select count(*) from ${member} where ${eq(member.organizationId, organizationId)}) +
        (select count(*) from ${invitation} where ${and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, now),
        )})
      )::int`,
    })
    .from(organization)
    .where(eq(organization.id, organizationId));
  return rows[0]?.count ?? 0;
}
