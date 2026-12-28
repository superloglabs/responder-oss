import { and, count, eq, gt, like, sql } from "drizzle-orm";
import { verification } from "./auth-schema.js";
import { getDatabase } from "./client.js";

// Better Auth stores a reset token in `verification` under this prefix, with
// the user ID as the value, before it asks us to send the email.
const identifierPrefix = "reset-password:";

// Whether the user has at most `limit` live reset tokens, this one included.
// If there are more, this token is deleted, so it does not count against later
// requests. The lock makes requests for one user take turns, so tokens created
// together cannot all be kept. Tokens are counted in the database, so all API
// tasks share the limit, and it covers the period a token lives for.
export async function keepPasswordResetToken(
  args: { limit: number; token: string; userId: string },
  now = new Date(),
): Promise<boolean> {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`password-reset:${args.userId}`}, 0))`,
    );
    const [live] = await tx
      .select({ tokens: count() })
      .from(verification)
      .where(
        and(
          eq(verification.value, args.userId),
          like(verification.identifier, `${identifierPrefix}%`),
          gt(verification.expiresAt, now),
        ),
      );
    if ((live?.tokens ?? 0) <= args.limit) return true;
    await tx
      .delete(verification)
      .where(eq(verification.identifier, `${identifierPrefix}${args.token}`));
    return false;
  });
}
