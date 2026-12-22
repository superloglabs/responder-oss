import { eq } from "drizzle-orm";
import { organization } from "../db/auth-schema.js";
import { getDatabase } from "../db/client.js";
import {
  listTelemetrySpendLimits,
  recordTelemetrySpendNotice,
  telemetryUsageByDay,
} from "../db/telemetry-workspace-settings.js";
import { escapeHtml } from "../email.js";
import { billingIsEnabled } from "./autumn.js";
import { deliverEmailOnce, ownerAndAdminEmails } from "./notifications.js";
import { TELEMETRY_PRICE_PER_GB } from "./telemetry-billing.js";
import { dueSpendNotices, monthKey, monthWindow, telemetrySpendSummary } from "./telemetry-spend.js";

// Emails a workspace's owners and admins when its telemetry spend for the
// month reaches 80% and 100% of its limit. Telemetry keeps arriving past
// the limit; the notice is the control.

export type SpendNoticeDependencies = {
  billingEnabled: () => boolean;
  deliver: typeof deliverEmailOnce;
  limits: typeof listTelemetrySpendLimits;
  recipients: (organizationId: string) => Promise<{ addresses: string[]; name: string }>;
  record: typeof recordTelemetrySpendNotice;
  usage: typeof telemetryUsageByDay;
};

async function ownersAndAdmins(organizationId: string): Promise<{ addresses: string[]; name: string }> {
  const [addresses, [workspace]] = await Promise.all([
    ownerAndAdminEmails(organizationId),
    getDatabase()
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1),
  ]);
  return { addresses, name: workspace?.name ?? "your workspace" };
}

const defaults: SpendNoticeDependencies = {
  billingEnabled: billingIsEnabled,
  deliver: deliverEmailOnce,
  limits: listTelemetrySpendLimits,
  recipients: ownersAndAdmins,
  record: recordTelemetrySpendNotice,
  usage: telemetryUsageByDay,
};

function usageUrl(): string | null {
  const base = process.env.CONTROL_PLANE_URL ?? process.env.BETTER_AUTH_URL;
  if (!base) return null;
  try {
    return new URL("/settings/billing", base).toString();
  } catch {
    return null;
  }
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

// The email names only the threshold and the limit, not the current spend,
// so a retry sends the same content under the same idempotency key.
export function spendNoticeEmail(input: {
  limitCents: number;
  name: string;
  threshold: number;
  url: string | null;
}): { html: string; subject: string; text: string } {
  const reached = input.threshold >= 100 ? "reached" : `reached ${input.threshold}% of`;
  const subject = `Telemetry in ${input.name} ${reached} its ${dollars(input.limitCents)} monthly limit`;
  const sentence = `Telemetry sent to ${input.name} this month ${input.threshold >= 100 ? "reached the" : `reached ${input.threshold}% of the`} ${dollars(input.limitCents)} monthly limit. Telemetry keeps arriving; change the limit or what your services send if this is more than you expected.`;
  return {
    html: `<p>${escapeHtml(sentence)}</p>${input.url ? `<p><a href="${escapeHtml(input.url)}">Open Usage and billing</a></p>` : ""}`,
    subject,
    text: `${sentence}${input.url ? `\n\n${input.url}` : ""}`,
  };
}

// One pass over every workspace with a limit. Each owner and admin gets each
// threshold's email once, tracked per address; thresholds are recorded once
// every address has its email, so failed deliveries are retried by later
// passes. When spend has already reached the limit, only the limit's email
// goes out and the lower threshold is recorded with it. A workspace that
// fails does not stop the others.
export async function notifyTelemetrySpendLimits(
  now = new Date(),
  overrides: Partial<SpendNoticeDependencies> = {},
): Promise<{ failed: number; notices: number; workspaces: number }> {
  const deps = { ...defaults, ...overrides };
  const result = { failed: 0, notices: 0, workspaces: 0 };
  if (!deps.billingEnabled()) return result;
  const month = monthKey(now);
  const window = monthWindow(month)!;
  const limits = await deps.limits();
  result.workspaces = limits.length;
  for (const setting of limits) {
    const limitCents = setting.spendLimitCents;
    if (!limitCents) continue;
    try {
      const rows = await deps.usage(setting.organizationId, window.from, window.to);
      const summary = telemetrySpendSummary({ month, now, pricePerGb: TELEMETRY_PRICE_PER_GB, rows });
      const spendCents = Math.floor(summary.telemetryCost * 100);
      const due = dueSpendNotices({
        limitCents,
        month,
        noticedMonth: setting.spendNoticeMonth,
        noticedThresholds: setting.spendNoticeThresholds,
        spendCents,
      });
      if (due.length === 0) continue;
      const { addresses, name } = await deps.recipients(setting.organizationId);
      const top = Math.max(...due);
      // Each emailed threshold with the thresholds its email covers.
      const emails = spendCents >= limitCents ? [{ covers: due, threshold: top }] : due.map((threshold) => ({ covers: [threshold], threshold }));
      for (const { covers, threshold } of emails) {
        const email = spendNoticeEmail({ limitCents, name, threshold, url: usageUrl() });
        const periodKey = `telemetry-spend:${month}:${limitCents}:${threshold}`;
        let complete = true;
        for (const address of addresses) {
          const state = await deps.deliver({ address, email, organizationId: setting.organizationId, periodKey });
          if (state !== "done") complete = false;
        }
        if (!complete) continue;
        for (const covered of covers) {
          if (await deps.record({ month, organizationId: setting.organizationId, spendLimitCents: limitCents, threshold: covered })) {
            result.notices += 1;
          }
        }
      }
    } catch (error) {
      result.failed += 1;
      console.error(JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
        event: "telemetry_spend_notice_failed",
        organizationId: setting.organizationId,
      }));
    }
  }
  return result;
}
