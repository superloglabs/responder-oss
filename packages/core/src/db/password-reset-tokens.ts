import { and, asc, eq, gt, like } from "drizzle-orm";
import { verification } from "./auth-schema.js";
import { getDatabase } from "./client.js";

// Better Auth stores a reset token in `verification` under this prefix, with
// the user ID as the value, before it asks us to send the email.
const identifierPrefix = "reset-password:";

// Whether a new reset token is one of the user's `limit` oldest live tokens.
// If it is not, the token is deleted, so it does not count against later
// requests. Tokens are counted in the database, so all API tasks share the
// limit, and it covers the period a token lives for.
export async function keepPasswordResetToken(
  args: { limit: number; token: string; userId: string },
  now = new Date(),
): Promise<boolean> {
  const identifier = `${identifierPrefix}${args.token}`;
  const live = await getDatabase()
    .select({ identifier: verification.identifier })
    .from(verification)
    .where(
      and(
        eq(verification.value, args.userId),
        like(verification.identifier, `${identifierPrefix}%`),
        gt(verification.expiresAt, now),
      ),
    )
    .orderBy(asc(verification.createdAt), asc(verification.id))
    .limit(args.limit);
  if (live.some((row) => row.identifier === identifier)) return true;
  await getDatabase().delete(verification).where(eq(verification.identifier, identifier));
  return false;
}
