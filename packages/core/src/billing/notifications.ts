import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { member, organization, user } from "../db/auth-schema.js";
import { getDatabase } from "../db/client.js";
import { billingNotificationDeliveries } from "../db/schema.js";
import { escapeHtml, sendEmail } from "../email.js";
import type { UsageLimit } from "./usage-limit.js";

// A failed or abandoned delivery waits this long before it is tried again.
export const BILLING_NOTICE_RETRY_AFTER_MS = 5 * 60 * 1_000;
// Resend keeps idempotency keys for 24 hours, so a delivery that failed after
// an uncertain response is retried only inside that window.
export const BILLING_NOTICE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1_000;

function billingUrl(): string | null {
  const configuredUrl = process.env.CONTROL_PLANE_URL ?? process.env.BETTER_AUTH_URL;
  if (!configuredUrl) return null;
  try {
    return new URL("/settings/billing", configuredUrl).toString();
  } catch {
    return null;
  }
}

const unknownUsageLimit: UsageLimit = {
  balance: null,
  investigations: true,
  modelRunsOnly: false,
};

function limitSentence(usage: UsageLimit | null): string {
  if (!usage) {
    return "Superlog has paused new investigations because this workspace used all 50 included investigations this month.";
  }
  const runs = usage.modelRunsOnly
    ? "automation runs that use Superlog's models"
    : "automation runs";
  const paused = usage.investigations ? `new investigations and ${runs}` : `new ${runs}`;
  const balance = usage.balance === "usage_credit"
    ? "included usage credit"
    : usage.balance === "machine_hours"
      ? "included machine hours"
      : "included usage";
  return `Superlog has paused ${paused} because this workspace used its ${balance} for this billing period. Work already in progress finishes, and new work resumes when the allowance resets.`;
}

function limitAction(usageBased: boolean, url: string | null): string {
  if (usageBased) {
    return url
      ? `Upgrade the plan to resume now: ${url}`
      : "Upgrade the plan in Superlog Billing to resume now.";
  }
  return url
    ? `Enable pay as you go ($1.50 per investigation) to resume: ${url}`
    : "Enable pay as you go ($1.50 per investigation) in Superlog Billing to resume.";
}

// A null usage limit is the investigation credit notice.
export function billingLimitEmail(
  organizationName: string,
  usage: UsageLimit | null,
  url = billingUrl(),
): { html: string; subject: string; text: string } {
  const usageBased = usage !== null;
  const sentence = limitSentence(usage);
  const action = url
    ? `<p><a href="${escapeHtml(url)}">${usageBased ? "Upgrade the plan" : "Enable pay as you go"}</a></p>`
    : `<p>${escapeHtml(limitAction(usageBased, null))}</p>`;
  return {
    html: `<p>Workspace: <strong>${escapeHtml(organizationName)}</strong></p>
<p>${escapeHtml(sentence)}</p>
${action}`,
    subject: `Superlog paused new work in ${organizationName}`,
    text: `Workspace: ${organizationName}\n\n${sentence}\n\n${limitAction(usageBased, url)}`,
  };
}

// Only workspace owners and admins can change the plan, so the notice goes to
// their email and nowhere else.
async function ownerAndAdminEmails(organizationId: string): Promise<string[]> {
  const rows = await getDatabase()
    .select({ email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, organizationId),
        inArray(member.role, ["owner", "admin"]),
      ),
    );
  return [...new Set(rows.map((row) => row.email.trim().toLowerCase()))];
}

async function claimDelivery(
  organizationId: string,
  periodKey: string,
  address: string,
  usageBased: boolean,
): Promise<string | null> {
  const db = getDatabase();
  const inserted = await db
    .insert(billingNotificationDeliveries)
    .values({
      destination: address,
      integrationAccountId: null,
      kind: "email",
      organizationId,
      periodKey,
      usageBased,
    })
    .onConflictDoNothing()
    .returning({ id: billingNotificationDeliveries.id });
  if (inserted[0]) return inserted[0].id;

  const staleBefore = new Date(Date.now() - BILLING_NOTICE_RETRY_AFTER_MS);
  const retryAfter = new Date(Date.now() - BILLING_NOTICE_RETRY_WINDOW_MS);
  const claimed = await db
    .update(billingNotificationDeliveries)
    .set({ status: "pending", lastError: null, updatedAt: new Date() })
    .where(
      and(
        eq(billingNotificationDeliveries.organizationId, organizationId),
        eq(billingNotificationDeliveries.periodKey, periodKey),
        isNull(billingNotificationDeliveries.integrationAccountId),
        eq(billingNotificationDeliveries.kind, "email"),
        eq(billingNotificationDeliveries.destination, address),
        gt(billingNotificationDeliveries.createdAt, retryAfter),
        // A failed delivery waits as long as an abandoned claim before it is
        // tried again, so repeated blocked work does not retry it each time.
        inArray(billingNotificationDeliveries.status, ["failed", "pending"]),
        lt(billingNotificationDeliveries.updatedAt, staleBefore),
      ),
    )
    .returning({ id: billingNotificationDeliveries.id });
  return claimed[0]?.id ?? null;
}

async function organizationName(organizationId: string): Promise<string> {
  const rows = await getDatabase()
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  return rows[0]?.name ?? "Your workspace";
}

async function deliverNotification(
  organizationId: string,
  periodKey: string,
  address: string,
  usage: UsageLimit | null,
  name: () => Promise<string>,
): Promise<void> {
  const deliveryId = await claimDelivery(organizationId, periodKey, address, usage !== null);
  if (!deliveryId) return;

  try {
    const sent = await sendEmail({
      ...billingLimitEmail(await name(), usage),
      idempotencyKey: `billing-notice/${deliveryId}`,
      to: address,
    });
    if (!sent) throw new Error("Email is not configured");
    await getDatabase()
      .update(billingNotificationDeliveries)
      .set({
        status: "sent",
        attemptCount: sql`${billingNotificationDeliveries.attemptCount} + 1`,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(billingNotificationDeliveries.id, deliveryId));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown delivery error";
    console.error(JSON.stringify({
      deliveryId,
      error: message,
      event: "billing_notice_delivery_failed",
      kind: "email",
      organizationId,
    }));
    await getDatabase()
      .update(billingNotificationDeliveries)
      .set({
        status: "failed",
        attemptCount: sql`${billingNotificationDeliveries.attemptCount} + 1`,
        lastError: message,
        updatedAt: new Date(),
      })
      .where(eq(billingNotificationDeliveries.id, deliveryId));
  }
}

// Each address receives the notice once per billing period.
export function billingLimitPeriodKey(
  nextResetAt: number | null,
  now = new Date(),
): string {
  return nextResetAt
    ? `reset:${nextResetAt}`
    : `month:${now.toISOString().slice(0, 7)}`;
}

export async function notifyBillingLimitReached(
  organizationId: string,
  nextResetAt: number | null,
  options: {
    // The balance and work, when known; defaults to all new work.
    usage?: UsageLimit | null;
    usageBased?: boolean;
  } = {},
): Promise<void> {
  const periodKey = billingLimitPeriodKey(nextResetAt);
  const usage = options.usageBased ? (options.usage ?? unknownUsageLimit) : null;
  const addresses = await ownerAndAdminEmails(organizationId);
  let name: Promise<string> | undefined;
  const lookupName = () => (name ??= organizationName(organizationId));
  await Promise.all(
    addresses.map((address) =>
      deliverNotification(organizationId, periodKey, address, usage, lookupName),
    ),
  );
}
