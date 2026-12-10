import {
  getEmailNotificationSettings,
  notificationEmailRecipients,
  notificationEmailThreadStatus,
  notificationsPaused,
  organizationName,
  processPendingNotificationEmails,
  reserveNotificationEmailQuota,
  type NotificationEmail,
  type NotificationEmailOutcome,
} from "@responder/core/db/notification-emails";
import { sendEmail } from "@responder/core/email";
import { notificationEmailUnsubscribeUrl } from "@responder/core/notification-email-unsubscribe";
import { renderNotificationEmail } from "@responder/core/notification-emails";

// Opening emails (alerts firing, checks failing, error issues) a workspace
// sends per hour. Past it they are skipped; recoveries of emails already sent
// still go out, and don't count.
export const notificationEmailsPerHour = 30;

export interface NotificationEmailDependencies {
  // Time between two members' copies. Resend limits how many requests a
  // second the account can send, and other emails share that limit.
  gapMs: number;
  now: () => Date;
  organizationName: typeof organizationName;
  origin: string | null;
  paused: typeof notificationsPaused;
  recipients: typeof notificationEmailRecipients;
  reserve: typeof reserveNotificationEmailQuota;
  send: typeof sendEmail;
  settings: typeof getEmailNotificationSettings;
  threadStatus: typeof notificationEmailThreadStatus;
  unsubscribeUrl: typeof notificationEmailUnsubscribeUrl;
}

export const defaultNotificationEmailDependencies: NotificationEmailDependencies = {
  gapMs: 600,
  now: () => new Date(),
  organizationName,
  origin: process.env.RESPONDER_APP_URL ?? process.env.BETTER_AUTH_URL ?? null,
  paused: (organizationId) => notificationsPaused(organizationId),
  recipients: notificationEmailRecipients,
  reserve: reserveNotificationEmailQuota,
  send: sendEmail,
  settings: getEmailNotificationSettings,
  threadStatus: notificationEmailThreadStatus,
  unsubscribeUrl: notificationEmailUnsubscribeUrl,
};

// The app's origin, or null when it isn't a usable HTTP URL, so a bad value
// leaves the links out instead of failing every send.
function appOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

// Sends one queued email to each member separately, so members don't see
// each other's addresses. Each member's copy has its own idempotency key, so
// a retry after a partial failure doesn't send anyone a second copy.
export async function deliverNotificationEmail(
  email: NotificationEmail,
  dependencies: NotificationEmailDependencies = defaultNotificationEmailDependencies,
): Promise<NotificationEmailOutcome> {
  const settings = await dependencies.settings(email.organizationId);
  if (!settings[email.category]) return { status: "cancelled" };
  // A pause silences emails already queued too.
  if (await dependencies.paused(email.organizationId)) return { status: "cancelled" };
  if (!email.opensThread) {
    const opener = await dependencies.threadStatus(email.organizationId, email.threadKey);
    if (opener === "pending" || opener === "sending") return { status: "wait" };
    if (opener !== "sent") return { status: "cancelled" };
  }
  const recipients = await dependencies.recipients(email.organizationId);
  if (recipients.length === 0) return { status: "cancelled" };
  if (email.opensThread && !(await dependencies.reserve(email, notificationEmailsPerHour, dependencies.now()))) {
    console.warn(JSON.stringify({
      emailId: email.id, event: "notification_email_skipped", organizationId: email.organizationId, reason: "hourly_limit",
    }));
    return { status: "skipped" };
  }
  const workspaceName = (await dependencies.organizationName(email.organizationId)) ?? "your workspace";
  const origin = appOrigin(dependencies.origin);
  const settingsUrl = origin ? new URL("/settings/workspace", origin).toString() : null;
  let delivered = 0;
  const failures: unknown[] = [];
  for (const [index, recipient] of recipients.entries()) {
    if (index > 0 && dependencies.gapMs > 0) await new Promise((resolve) => setTimeout(resolve, dependencies.gapMs));
    const unsubscribeUrl = origin
      ? dependencies.unsubscribeUrl(origin, { organizationId: email.organizationId, userId: recipient.userId })
      : null;
    const message = renderNotificationEmail(email.content, { settingsUrl, unsubscribeUrl, workspaceName });
    // One member's failure doesn't hold up the others. The retry sends
    // every copy again with the same keys, and Resend drops the ones it
    // already sent.
    try {
      const sent = await dependencies.send({
        ...message,
        headers: unsubscribeUrl
          ? { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
          : undefined,
        idempotencyKey: `notification-email/${email.id}/${recipient.userId}`,
        to: recipient.email,
      });
      if (sent) delivered += 1;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} of ${recipients.length} copies failed: ${
      failures[0] instanceof Error ? failures[0].message : String(failures[0])}`);
  }
  // Email isn't configured outside production, so nothing was sent.
  if (delivered === 0) return { status: "cancelled" };
  console.info(JSON.stringify({
    category: email.category, emailId: email.id, event: "notification_email_sent",
    organizationId: email.organizationId, recipients: delivered,
  }));
  return { recipients: delivered, status: "sent" };
}

export async function processNotificationEmails(): Promise<void> {
  await processPendingNotificationEmails((email) => deliverNotificationEmail(email));
}
