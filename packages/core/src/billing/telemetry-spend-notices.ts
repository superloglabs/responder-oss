import { and, eq, inArray } from "drizzle-orm";
import { member, organization, user } from "../db/auth-schema.js";
import { getDatabase } from "../db/client.js";
import {
  listTelemetrySpendLimits,
  recordTelemetrySpendNotice,
  telemetryUsageByDay,
} from "../db/telemetry-workspace-settings.js";
import { escapeHtml, sendEmail } from "../email.js";
import { billingIsEnabled } from "./autumn.js";
import { TELEMETRY_PRICE_PER_GB } from "./telemetry-billing.js";
import { dueSpendNotices, monthKey, monthWindow, telemetrySpendSummary } from "./telemetry-spend.js";

// Emails a workspace's owners and admins when its telemetry spend for the
// month reaches 80% and 100% of its limit. Telemetry keeps arriving past
// the limit; the notice is the control.

export type SpendNoticeDependencies = {
  billingEnabled: () => boolean;
  limits: typeof listTelemetrySpendLimits;
  recipients: (organizationId: string) => Promise<{ addresses: string[]; name: string }>;
  record: typeof recordTelemetrySpendNotice;
  send: typeof sendEmail;
  usage: typeof telemetryUsageByDay;
};

async function ownersAndAdmins(organizationId: string): Promise<{ addresses: string[]; name: string }> {
  const db = getDatabase();
  const [rows, [workspace]] = await Promise.all([
    db
      .select({ email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), inArray(member.role, ["owner", "admin"]))),
    db.select({ name: organization.name }).from(organization).where(eq(organization.id, organizationId)).limit(1),
  ]);
  return {
    addresses: [...new Set(rows.map((row) => row.email.trim().toLowerCase()))],
    name: workspace?.name ?? "your workspace",
  };
}

const defaults: SpendNoticeDependencies = {
  billingEnabled: billingIsEnabled,
  limits: listTelemetrySpendLimits,
  recipients: ownersAndAdmins,
  record: recordTelemetrySpendNotice,
  send: sendEmail,
  usage: telemetryUsageByDay,
};

function usageUrl(): string | null {
  const base = process.env.CONTROL_PLANE_URL ?? process.env.BETTER_AUTH_URL;
  if (!base) return null;
  try {
    return new URL("/settings/usage", base).toString();
  } catch {
    return null;
  }
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function spendNoticeEmail(input: {
  limitCents: number;
  name: string;
  spendCents: number;
  threshold: number;
  url: string | null;
}): { html: string; subject: string; text: string } {
  const reached = input.threshold >= 100 ? "reached" : `reached ${input.threshold}% of`;
  const subject = `Telemetry in ${input.name} ${reached} its ${dollars(input.limitCents)} monthly limit`;
  const sentence = `Telemetry sent to ${input.name} this month costs ${dollars(input.spendCents)}, ${input.threshold >= 100 ? "past" : `${input.threshold}% of`} the ${dollars(input.limitCents)} limit. Telemetry keeps arriving; change the limit or what your services send if this is more than you expected.`;
  return {
    html: `<p>${escapeHtml(sentence)}</p>${input.url ? `<p><a href="${escapeHtml(input.url)}">Open Usage and billing</a></p>` : ""}`,
    subject,
    text: `${sentence}${input.url ? `\n\n${input.url}` : ""}`,
  };
}

// One pass over every workspace with a limit. Each email carries an
// idempotency key, and a notice is recorded only after its emails went out,
// so a failed pass is retried by the next one without sending twice.
export async function notifyTelemetrySpendLimits(
  now = new Date(),
  overrides: Partial<SpendNoticeDependencies> = {},
): Promise<{ notices: number; workspaces: number }> {
  const deps = { ...defaults, ...overrides };
  if (!deps.billingEnabled()) return { notices: 0, workspaces: 0 };
  const month = monthKey(now);
  const window = monthWindow(month)!;
  const limits = await deps.limits();
  let notices = 0;
  for (const setting of limits) {
    if (!setting.spendLimitCents) continue;
    const rows = await deps.usage(setting.organizationId, window.from, window.to);
    const summary = telemetrySpendSummary({ month, now, pricePerGb: TELEMETRY_PRICE_PER_GB, rows });
    const spendCents = Math.floor(summary.telemetryCost * 100);
    const due = dueSpendNotices({
      limitCents: setting.spendLimitCents,
      month,
      noticedMonth: setting.spendNoticeMonth,
      noticedThresholds: setting.spendNoticeThresholds,
      spendCents,
    });
    if (due.length === 0) continue;
    // Only the highest threshold reached is emailed; the lower one is
    // recorded with it.
    const threshold = Math.max(...due);
    const { addresses, name } = await deps.recipients(setting.organizationId);
    const email = spendNoticeEmail({ limitCents: setting.spendLimitCents, name, spendCents, threshold, url: usageUrl() });
    for (const address of addresses) {
      await deps.send({
        ...email,
        idempotencyKey: `telemetry-spend:${setting.organizationId}:${month}:${setting.spendLimitCents}:${threshold}:${address}`,
        to: address,
      });
    }
    for (const reached of due) {
      if (await deps.record({ month, organizationId: setting.organizationId, spendLimitCents: setting.spendLimitCents, threshold: reached })) {
        notices += 1;
      }
    }
  }
  return { notices, workspaces: limits.length };
}
