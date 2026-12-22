import type { BillingInvoice } from "./billing-account-api";
import type { TelemetryUsage } from "./workspace-home-api";
import { cardLabel, formatBytes, monthLabel } from "./workspace-home-presentation";

// "January 8", with the year only for a date far from today.
export function billingDate(ms: number, now = Date.now()): string {
  const near = Math.abs(ms - now) < 120 * 86_400_000;
  return new Date(ms).toLocaleDateString("en-US", {
    day: "numeric", month: "long", timeZone: "UTC", ...(near ? {} : { year: "numeric" }),
  });
}

export function invoiceDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { day: "numeric", month: "long", timeZone: "UTC", year: "numeric" });
}

export function invoiceAmount(invoice: Pick<BillingInvoice, "currency" | "total">): string {
  return invoice.total.toLocaleString("en-US", { currency: invoice.currency.toUpperCase(), style: "currency" });
}

export function invoiceStatus(status: string): string {
  return status ? status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " ") : "";
}

// "Visa ending in 4242 · billed to sam@example.com".
export function cardDescription(account: { card: { brand: string; last4: string } | null; email: string | null }): string {
  const card = cardLabel(account.card);
  if (!card) return "No card yet.";
  return account.email ? `${card} · billed to ${account.email}` : card;
}

// What there is before the first invoice.
export function noInvoicesNote(products: { signal: boolean; telemetry: boolean }): string {
  if (products.telemetry && !products.signal) return "None yet. Billing starts when the trial ends, monthly in arrears.";
  if (products.signal && !products.telemetry) return "None yet. The card is charged when you choose a plan.";
  return "None yet.";
}

type UsageFacts = Pick<TelemetryUsage, "account" | "billingEnabled" | "metered"> & {
  summary: Pick<TelemetryUsage["summary"], "month" | "totalBytes">;
};

// "214 GB" and what follows it: "sent in December · next invoice January 10".
export function telemetrySent(usage: UsageFacts, currentMonth: string, now = Date.now()): { amount: string; detail: string } {
  const plan = usage.account?.plan;
  const parts = [`sent in ${monthLabel(usage.summary.month).split(" ")[0]}`];
  if (usage.summary.month === currentMonth && usage.metered && usage.billingEnabled) {
    if (plan?.status === "trialing") parts.push("not charged during your free trial");
    else if (plan?.status === "active" && plan.currentPeriodEnd) parts.push(`next invoice ${billingDate(plan.currentPeriodEnd, now)}`);
    else if (plan?.status === "canceling" && plan.currentPeriodEnd) parts.push(`ends ${billingDate(plan.currentPeriodEnd, now)}`);
  }
  return { amount: formatBytes(usage.summary.totalBytes), detail: parts.join(" · ") };
}
