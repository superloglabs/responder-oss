import { and, count, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { member, organization, user } from "./auth-schema.js";
import { getDatabase } from "./client.js";
import {
  emailNotificationOptOuts,
  emailNotificationSettings,
  notificationEmails,
  telemetryNotificationPauses,
} from "./schema.js";
import type { NotificationEmailCategory, NotificationEmailContent } from "../notification-emails.js";

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Executor = Database | Transaction;

export type NotificationEmail = typeof notificationEmails.$inferSelect;

export interface EmailNotificationSettings {
  alerts: boolean;
  errorIssues: boolean;
}

export async function getEmailNotificationSettings(
  organizationId: string,
  executor: Pick<Executor, "select"> = getDatabase(),
): Promise<EmailNotificationSettings> {
  const [row] = await executor
    .select({ alerts: emailNotificationSettings.alerts, errorIssues: emailNotificationSettings.errorIssues })
    .from(emailNotificationSettings)
    .where(eq(emailNotificationSettings.organizationId, organizationId))
    .limit(1);
  return row ?? { alerts: false, errorIssues: false };
}

// Saves the given switches and keeps the others. Emails of a category that
// was turned off are not sent, even if they were queued before.
export async function saveEmailNotificationSettings(
  organizationId: string,
  update: Partial<EmailNotificationSettings>,
): Promise<EmailNotificationSettings> {
  return getDatabase().transaction(async (tx) => {
    const current = await getEmailNotificationSettings(organizationId, tx);
    const next = { ...current, ...update };
    const updatedAt = new Date();
    await tx.insert(emailNotificationSettings).values({ organizationId, ...next, updatedAt })
      .onConflictDoUpdate({ target: emailNotificationSettings.organizationId, set: { ...next, updatedAt } });
    const off = (Object.keys(next) as NotificationEmailCategory[]).filter((category) => !next[category]);
    if (off.length) {
      await tx.update(notificationEmails).set({ status: "cancelled" }).where(and(
        eq(notificationEmails.organizationId, organizationId),
        inArray(notificationEmails.category, off),
        inArray(notificationEmails.status, ["pending", "sending"]),
      ));
    }
    return next;
  });
}

export async function emailNotificationsOptedOut(organizationId: string, userId: string): Promise<boolean> {
  const [row] = await getDatabase().select({ userId: emailNotificationOptOuts.userId })
    .from(emailNotificationOptOuts)
    .where(and(eq(emailNotificationOptOuts.organizationId, organizationId), eq(emailNotificationOptOuts.userId, userId)))
    .limit(1);
  return Boolean(row);
}

export async function setEmailNotificationsOptedOut(
  organizationId: string,
  userId: string,
  optedOut: boolean,
): Promise<void> {
  if (optedOut) {
    await getDatabase().insert(emailNotificationOptOuts).values({ organizationId, userId }).onConflictDoNothing();
    return;
  }
  await getDatabase().delete(emailNotificationOptOuts).where(and(
    eq(emailNotificationOptOuts.organizationId, organizationId),
    eq(emailNotificationOptOuts.userId, userId),
  ));
}

// Queues an email unless the workspace has its kind off or its
// notifications are paused. A recovery is queued only when the email it
// follows was queued and has not been dropped. Returns whether a new email
// was queued.
export async function enqueueNotificationEmail(executor: Executor, input: {
  organizationId: string;
  category: NotificationEmailCategory;
  eventKey: string;
  threadKey: string;
  opensThread: boolean;
  content: NotificationEmailContent;
}): Promise<boolean> {
  // Alert and check emails are queued again on every check while open, so
  // the indexed lookup comes first.
  const [existing] = await executor.select({ id: notificationEmails.id }).from(notificationEmails).where(and(
    eq(notificationEmails.organizationId, input.organizationId),
    eq(notificationEmails.eventKey, input.eventKey),
  )).limit(1);
  if (existing) return false;
  const settings = await getEmailNotificationSettings(input.organizationId, executor);
  if (!settings[input.category]) return false;
  if (await notificationsPaused(input.organizationId, executor)) return false;
  if (!input.opensThread) {
    const [opener] = await executor.select({ id: notificationEmails.id }).from(notificationEmails).where(and(
      eq(notificationEmails.organizationId, input.organizationId),
      eq(notificationEmails.threadKey, input.threadKey),
      eq(notificationEmails.opensThread, true),
      inArray(notificationEmails.status, ["pending", "sending", "sent"]),
    )).limit(1);
    if (!opener) return false;
  }
  const inserted = await executor.insert(notificationEmails).values(input).onConflictDoNothing()
    .returning({ id: notificationEmails.id });
  return inserted.length > 0;
}

export async function notificationsPaused(
  organizationId: string,
  executor: Pick<Executor, "select"> = getDatabase(),
): Promise<boolean> {
  const [pause] = await executor.select({ organizationId: telemetryNotificationPauses.organizationId })
    .from(telemetryNotificationPauses)
    .where(eq(telemetryNotificationPauses.organizationId, organizationId))
    .limit(1);
  return Boolean(pause);
}

// The members an email goes to: everyone in the workspace who has not
// stopped these emails, without banned accounts.
export async function notificationEmailRecipients(
  organizationId: string,
): Promise<Array<{ email: string; userId: string }>> {
  const rows = await getDatabase()
    .select({ email: user.email, userId: user.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(emailNotificationOptOuts, and(
      eq(emailNotificationOptOuts.organizationId, member.organizationId),
      eq(emailNotificationOptOuts.userId, member.userId),
    ))
    .where(and(
      eq(member.organizationId, organizationId),
      isNull(emailNotificationOptOuts.userId),
      or(isNull(user.banned), eq(user.banned, false)),
    ));
  const seen = new Set<string>();
  return rows.filter((row) => {
    const email = row.email.trim().toLowerCase();
    if (!email || seen.has(email)) return false;
    seen.add(email);
    return true;
  });
}

// Counts an opening email against the workspace's hourly limit before it is
// sent, under a lock per workspace so workers sending at once can't pass the
// limit together. An email reserved in the last hour keeps its place, so a
// retry after a partial send isn't skipped; retries waiting to be sent still
// count. Returns whether the email may be sent.
export async function reserveNotificationEmailQuota(
  email: Pick<NotificationEmail, "id" | "organizationId">,
  limit: number,
  now: Date,
): Promise<boolean> {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`notification-email-quota:${email.organizationId}`}, 0))`);
    const since = new Date(now.getTime() - 3_600_000);
    const [row] = await tx.select({ sentAt: notificationEmails.sentAt }).from(notificationEmails)
      .where(eq(notificationEmails.id, email.id));
    if (row?.sentAt && row.sentAt >= since) return true;
    const [used] = await tx.select({ value: count() }).from(notificationEmails).where(and(
      eq(notificationEmails.organizationId, email.organizationId),
      eq(notificationEmails.opensThread, true),
      inArray(notificationEmails.status, ["pending", "sending", "sent", "failed"]),
      gte(notificationEmails.sentAt, since),
    ));
    if ((used?.value ?? 0) >= limit) return false;
    await tx.update(notificationEmails).set({ sentAt: now }).where(eq(notificationEmails.id, email.id));
    return true;
  });
}

// The status of the email a recovery follows.
export async function notificationEmailThreadStatus(
  organizationId: string,
  threadKey: string,
): Promise<NotificationEmail["status"] | null> {
  const [row] = await getDatabase().select({ status: notificationEmails.status }).from(notificationEmails).where(and(
    eq(notificationEmails.organizationId, organizationId),
    eq(notificationEmails.threadKey, threadKey),
    eq(notificationEmails.opensThread, true),
  )).limit(1);
  return row?.status ?? null;
}

export async function organizationName(organizationId: string): Promise<string | null> {
  const [row] = await getDatabase().select({ name: organization.name }).from(organization)
    .where(eq(organization.id, organizationId)).limit(1);
  return row?.name ?? null;
}

// What sending an email came to. A recovery whose opening email is still
// being sent waits.
export type NotificationEmailOutcome =
  | { status: "sent"; recipients: number }
  | { status: "cancelled" | "skipped" }
  | { status: "wait" };

export const notificationEmailRetryLimit = 10;
// Resend keeps idempotency keys for 24 hours, so an email is retried only
// inside that window.
const notificationEmailWindowMs = 23 * 3_600_000;

function retryAt(attempt: number, now: Date): Date {
  return new Date(now.getTime() + Math.min(3_600_000, 60_000 * 2 ** (attempt - 1)));
}

// Claims one due email at a time under a row lock and sends it after the
// lock is released. An interrupted worker's claim expires after five
// minutes; the attempt number keeps an expired claim from finishing a newer
// one.
export async function processPendingNotificationEmails(
  send: (email: NotificationEmail) => Promise<NotificationEmailOutcome>,
): Promise<void> {
  for (let pass = 0; pass < 25; pass++) {
    const email = await getDatabase().transaction(async (tx) => {
      const [row] = await tx.select().from(notificationEmails).where(and(
        inArray(notificationEmails.status, ["pending", "sending"]),
        lte(notificationEmails.nextAttemptAt, new Date()),
      )).orderBy(notificationEmails.nextAttemptAt).limit(1).for("update", { skipLocked: true });
      if (!row) return null;
      const [claimed] = await tx.update(notificationEmails).set({
        status: "sending", attempts: row.attempts + 1, nextAttemptAt: new Date(Date.now() + 5 * 60_000),
      }).where(eq(notificationEmails.id, row.id)).returning();
      return claimed!;
    });
    if (!email) break;
    const claim = and(
      eq(notificationEmails.id, email.id),
      eq(notificationEmails.status, "sending"),
      eq(notificationEmails.attempts, email.attempts),
    );
    const expired = Date.now() - email.createdAt.getTime() >= notificationEmailWindowMs ||
      email.attempts > notificationEmailRetryLimit;
    if (expired) {
      await getDatabase().update(notificationEmails).set({ status: "failed" }).where(claim);
      continue;
    }
    try {
      const outcome = await send(email);
      if (outcome.status === "wait") {
        // Waiting is not a failed attempt.
        await getDatabase().update(notificationEmails).set({
          status: "pending", attempts: email.attempts - 1, nextAttemptAt: new Date(Date.now() + 60_000),
        }).where(claim);
      } else if (outcome.status === "sent") {
        // An opening email keeps the time it was counted against the limit.
        await getDatabase().update(notificationEmails).set({
          status: "sent", sentAt: sql`coalesce(${notificationEmails.sentAt}, now())`, recipients: outcome.recipients,
        }).where(claim);
      } else {
        await getDatabase().update(notificationEmails).set({ status: outcome.status }).where(claim);
      }
    } catch (error) {
      await getDatabase().update(notificationEmails).set({
        status: email.attempts >= notificationEmailRetryLimit ? "failed" : "pending",
        nextAttemptAt: retryAt(email.attempts, new Date()),
      }).where(claim);
      console.warn(JSON.stringify({
        attempts: email.attempts,
        emailId: email.id,
        error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        event: "notification_email_failed",
        organizationId: email.organizationId,
      }));
    }
  }
  // Keep the outbox bounded without deleting emails still to send. An alert
  // or check email stays until its recovery is queued, for up to a year: a
  // recovery follows only a kept email, and a kept one isn't queued again
  // while its episode stays open. Error issues have no recovery.
  await getDatabase().delete(notificationEmails).where(and(
    inArray(notificationEmails.status, ["sent", "failed", "cancelled", "skipped"]),
    sql`${notificationEmails.createdAt} < now() - interval '30 days'`,
    or(
      eq(notificationEmails.opensThread, false),
      eq(notificationEmails.category, "errorIssues"),
      sql`${notificationEmails.createdAt} < now() - interval '365 days'`,
      sql`exists (select 1 from ${notificationEmails} as recovery where recovery.organization_id = ${notificationEmails.organizationId}
        and recovery.thread_key = ${notificationEmails.threadKey} and recovery.opens_thread = false)`,
    ),
  ));
}
