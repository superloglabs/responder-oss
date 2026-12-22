import { and, eq, lt } from "drizzle-orm";
import { member } from "./auth-schema.js";
import { getDatabase } from "./client.js";
import { freebuffAssertionIds, freebuffInstantSetups } from "./schema.js";

// Records an assertion id until the assertion expires. False when the id was
// already used, so the assertion is a replay. Ids of expired assertions are
// removed on the way, since an expired assertion is refused anyway.
export async function claimFreebuffAssertionId(
  jti: string,
  expiresAt: Date,
  now = new Date(),
): Promise<boolean> {
  const database = getDatabase();
  await database.delete(freebuffAssertionIds).where(lt(freebuffAssertionIds.expiresAt, now));
  const rows = await database
    .insert(freebuffAssertionIds)
    .values({ expiresAt, jti })
    .onConflictDoNothing({ target: freebuffAssertionIds.jti })
    .returning({ jti: freebuffAssertionIds.jti });
  return rows.length > 0;
}

// The workspace an earlier instant setup made for this Freebuff developer,
// while its person is still a member of it.
export async function findFreebuffInstantSetup(
  subject: string,
): Promise<{ organizationId: string; userId: string } | null> {
  const [row] = await getDatabase()
    .select({ organizationId: freebuffInstantSetups.organizationId, userId: freebuffInstantSetups.userId })
    .from(freebuffInstantSetups)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, freebuffInstantSetups.organizationId),
        eq(member.userId, freebuffInstantSetups.userId),
      ),
    )
    .where(eq(freebuffInstantSetups.subject, subject))
    .limit(1);
  return row ?? null;
}

// Points the Freebuff developer at the workspace just made for them, unless
// another setup got there first: two setups for one developer can run at
// once on different control-plane tasks, and the database decides which
// workspace is theirs. A mapping whose person has left its workspace, or
// whose workspace is gone, is replaced. Returns the developer's workspace,
// which the caller uses instead of its own when they differ.
export async function claimFreebuffInstantSetup(input: {
  organizationId: string;
  subject: string;
  userId: string;
}): Promise<{ organizationId: string; userId: string }> {
  const database = getDatabase();
  const [inserted] = await database
    .insert(freebuffInstantSetups)
    .values(input)
    .onConflictDoNothing({ target: freebuffInstantSetups.subject })
    .returning({ organizationId: freebuffInstantSetups.organizationId });
  if (inserted) return { organizationId: input.organizationId, userId: input.userId };
  const current = await findFreebuffInstantSetup(input.subject);
  if (current) return current;
  await database
    .update(freebuffInstantSetups)
    .set({ organizationId: input.organizationId, updatedAt: new Date(), userId: input.userId })
    .where(eq(freebuffInstantSetups.subject, input.subject));
  return { organizationId: input.organizationId, userId: input.userId };
}
