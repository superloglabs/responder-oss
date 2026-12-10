import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDatabase, getDatabase } from "./client.js";
import { member, organization, user } from "./auth-schema.js";
import { notificationEmails, telemetryNotificationPauses } from "./schema.js";
import { recordErrorOccurrences } from "./error-issues.js";
import {
  enqueueNotificationEmail,
  getEmailNotificationSettings,
  notificationEmailRecipients,
  notificationEmailThreadStatus,
  processPendingNotificationEmails,
  reserveNotificationEmailQuota,
  saveEmailNotificationSettings,
  setEmailNotificationsOptedOut,
  type NotificationEmail,
} from "./notification-emails.js";
import { groupErrorCandidates } from "../telemetry/error-issues.js";

const content = { details: [], heading: "Checkout errors is firing", link: null, paragraphs: [], subject: "Alert firing: Checkout errors" };

// Run against a disposable, migrated PostgreSQL database only. The outbox
// worker drains every workspace's emails, so give this file its own database.
const testUrl = process.env.TEST_NOTIFICATION_EMAIL_DATABASE_URL;
describe.skipIf(!testUrl)("notification email outbox (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const owner = randomUUID();
  const teammate = randomUUID();

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "1");
    const now = new Date();
    await getDatabase().insert(organization).values({ id: organizationId, name: "Email test", slug: organizationId, createdAt: now });
    await getDatabase().insert(user).values([
      { createdAt: now, email: `owner-${owner}@example.com`, emailVerified: true, id: owner, name: "Owner", updatedAt: now },
      { createdAt: now, email: `mate-${teammate}@example.com`, emailVerified: true, id: teammate, name: "Mate", updatedAt: now },
    ]);
    await getDatabase().insert(member).values([
      { createdAt: now, id: randomUUID(), organizationId, role: "owner", userId: owner },
      { createdAt: now, id: randomUUID(), organizationId, role: "member", userId: teammate },
    ]);
  });
  afterAll(async () => {
    await getDatabase().delete(organization).where(eq(organization.id, organizationId));
    await getDatabase().delete(user).where(eq(user.id, owner));
    await getDatabase().delete(user).where(eq(user.id, teammate));
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  function queue(eventKey: string, threadKey: string, opensThread: boolean) {
    return enqueueNotificationEmail(getDatabase(), {
      category: "alerts", content, eventKey, opensThread, organizationId, threadKey,
    });
  }

  it("queues nothing until the workspace turns emails on", async () => {
    expect(await getEmailNotificationSettings(organizationId)).toEqual({ alerts: false, errorIssues: false });
    expect(await queue("episode-0:firing", "episode-0", true)).toBe(false);

    expect(await saveEmailNotificationSettings(organizationId, { alerts: true })).toEqual({ alerts: true, errorIssues: false });
    expect(await queue("episode-1:firing", "episode-1", true)).toBe(true);
    // The same event is queued once.
    expect(await queue("episode-1:firing", "episode-1", true)).toBe(false);
  });

  it("queues a recovery only after its opening email", async () => {
    expect(await queue("episode-2:recovered", "episode-2", false)).toBe(false);
    expect(await queue("episode-1:recovered", "episode-1", false)).toBe(true);
  });

  it("queues nothing, recoveries included, while the workspace's notifications are paused", async () => {
    expect(await queue("episode-5:firing", "episode-5", true)).toBe(true);
    await getDatabase().insert(telemetryNotificationPauses).values({ organizationId });
    expect(await queue("episode-3:firing", "episode-3", true)).toBe(false);
    expect(await queue("episode-5:recovered", "episode-5", false)).toBe(false);
    await getDatabase().delete(telemetryNotificationPauses).where(eq(telemetryNotificationPauses.organizationId, organizationId));
    await getDatabase().update(notificationEmails).set({ status: "cancelled" }).where(eq(notificationEmails.eventKey, "episode-5:firing"));
  });

  it("emails every member who hasn't stopped them", async () => {
    expect((await notificationEmailRecipients(organizationId)).map((recipient) => recipient.userId).sort())
      .toEqual([owner, teammate].sort());
    await setEmailNotificationsOptedOut(organizationId, teammate, true);
    expect((await notificationEmailRecipients(organizationId)).map((recipient) => recipient.userId)).toEqual([owner]);
    await setEmailNotificationsOptedOut(organizationId, teammate, false);
  });

  it("sends, holds a recovery for its opening email, and retries a failure", async () => {
    const sent: string[] = [];
    let failOnce = true;
    await processPendingNotificationEmails(async (email: NotificationEmail) => {
      if (!email.opensThread) {
        const opener = await notificationEmailThreadStatus(email.organizationId, email.threadKey);
        if (opener !== "sent") return { status: "wait" };
      }
      if (email.opensThread && failOnce) {
        failOnce = false;
        throw new Error("Resend down");
      }
      sent.push(email.eventKey);
      return { recipients: 2, status: "sent" };
    });
    const rows = await getDatabase().select().from(notificationEmails).where(eq(notificationEmails.organizationId, organizationId));
    const firing = rows.find((row) => row.eventKey === "episode-1:firing")!;
    const recovery = rows.find((row) => row.eventKey === "episode-1:recovered")!;
    expect(firing).toEqual(expect.objectContaining({ attempts: 1, status: "pending" }));
    expect(recovery).toEqual(expect.objectContaining({ attempts: 0, status: "pending" }));
    expect(sent).toEqual([]);

    // Due now: the retried opening email goes first, then its recovery.
    await getDatabase().update(notificationEmails).set({ nextAttemptAt: new Date(Date.now() - 1_000) })
      .where(eq(notificationEmails.id, firing.id));
    await getDatabase().update(notificationEmails).set({ nextAttemptAt: new Date() })
      .where(eq(notificationEmails.id, recovery.id));
    await processPendingNotificationEmails(async (email) => {
      if (!email.opensThread && (await notificationEmailThreadStatus(email.organizationId, email.threadKey)) !== "sent") {
        return { status: "wait" };
      }
      sent.push(email.eventKey);
      return { recipients: 2, status: "sent" };
    });
    expect(sent).toEqual(["episode-1:firing", "episode-1:recovered"]);
  });

  it("counts opening emails against the hourly limit once, so retries keep their place", async () => {
    const now = new Date();
    // episode-1's firing email was sent, so one place is used.
    expect(await queue("episode-6:firing", "episode-6", true)).toBe(true);
    expect(await queue("episode-7:firing", "episode-7", true)).toBe(true);
    const rows = await getDatabase().select().from(notificationEmails).where(eq(notificationEmails.organizationId, organizationId));
    const six = rows.find((row) => row.eventKey === "episode-6:firing")!;
    const seven = rows.find((row) => row.eventKey === "episode-7:firing")!;
    await getDatabase().update(notificationEmails).set({ status: "sending" })
      .where(eq(notificationEmails.organizationId, organizationId));

    expect(await reserveNotificationEmailQuota(six, 2, now)).toBe(true);
    expect(await reserveNotificationEmailQuota(seven, 2, now)).toBe(false);
    // A retry of an email that already has its place isn't refused.
    expect(await reserveNotificationEmailQuota(six, 2, now)).toBe(true);
    // A reserved email waiting for its retry still holds its place.
    await getDatabase().update(notificationEmails).set({ status: "pending" }).where(eq(notificationEmails.id, six.id));
    expect(await reserveNotificationEmailQuota(seven, 2, now)).toBe(false);
    await getDatabase().update(notificationEmails).set({ status: "sending" }).where(eq(notificationEmails.id, six.id));
    // Workers reserving at once can't pass the limit together.
    const results = await Promise.all([six, seven].map((email) => reserveNotificationEmailQuota(email, 3, now)));
    expect(results.filter(Boolean)).toHaveLength(2);
    await getDatabase().update(notificationEmails).set({ status: "cancelled" })
      .where(eq(notificationEmails.organizationId, organizationId));
    await getDatabase().update(notificationEmails).set({ status: "sent" })
      .where(eq(notificationEmails.eventKey, "episode-1:firing"));
    await getDatabase().update(notificationEmails).set({ status: "sent" })
      .where(eq(notificationEmails.eventKey, "episode-1:recovered"));
  });

  it("keeps an alert email past 30 days while its recovery may still follow", async () => {
    expect(await queue("episode-8:firing", "episode-8", true)).toBe(true);
    expect(await queue("episode-9:firing", "episode-9", true)).toBe(true);
    const old = new Date(Date.now() - 40 * 86_400_000);
    await getDatabase().update(notificationEmails).set({ createdAt: old, sentAt: old, status: "sent" })
      .where(eq(notificationEmails.eventKey, "episode-8:firing"));
    // A firing email that wasn't sent is kept as well.
    await getDatabase().update(notificationEmails).set({ createdAt: old, status: "cancelled" })
      .where(eq(notificationEmails.eventKey, "episode-9:firing"));
    await getDatabase().update(notificationEmails).set({ createdAt: old })
      .where(eq(notificationEmails.eventKey, "episode-1:firing"));
    await processPendingNotificationEmails(async () => ({ status: "cancelled" }));

    const keys = (await getDatabase().select({ eventKey: notificationEmails.eventKey }).from(notificationEmails)
      .where(eq(notificationEmails.organizationId, organizationId))).map((row) => row.eventKey);
    // episode-8 may still recover; episode-1 recovered already.
    expect(keys).toContain("episode-8:firing");
    expect(keys).toContain("episode-9:firing");
    expect(keys).not.toContain("episode-1:firing");
  });

  it("drops queued emails of a kind the workspace turns off", async () => {
    expect(await queue("episode-4:firing", "episode-4", true)).toBe(true);
    await saveEmailNotificationSettings(organizationId, { alerts: false });
    const [row] = await getDatabase().select().from(notificationEmails).where(eq(notificationEmails.eventKey, "episode-4:firing"));
    expect(row!.status).toBe("cancelled");
  });

  it("queues an email with the error issue it reports", async () => {
    await saveEmailNotificationSettings(organizationId, { errorIssues: true });
    const [occurrence] = groupErrorCandidates([{
      attrs: {}, resource_attrs: {}, body: "", candidate_id: randomUUID(), discovered_ms: String(Date.now()),
      exception_message: "boom", exception_stacktrace: "", exception_type: "EmailTestError", kind: "log", project_id: organizationId,
      seen_ms: String(Date.now() + 1000), service: "api", severity: "ERROR", span_id: "", span_name: "", trace_id: "",
    }]);
    const { issueId } = await getDatabase().transaction((tx) => recordErrorOccurrences(tx, occurrence!));
    const [row] = await getDatabase().select().from(notificationEmails)
      .where(eq(notificationEmails.eventKey, `error-issue:${issueId}:new`));
    expect(row).toEqual(expect.objectContaining({
      category: "errorIssues",
      content: expect.objectContaining({ subject: expect.stringContaining("New error:") }),
      opensThread: true,
      status: "pending",
    }));
  });
});
