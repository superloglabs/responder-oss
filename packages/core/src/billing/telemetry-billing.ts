import type { Autumn, Customer } from "autumn-js";
import { organizationHasCapability } from "../db/organization-capabilities.js";
import { telemetryCardlessTrialEnd } from "../db/telemetry-cardless-trials.js";
import {
  claimUnreportedTelemetryUsage,
  completeTelemetryUsageReport,
  releaseTelemetryUsageReport,
  type TelemetryUsageReport,
} from "../db/telemetry-usage.js";
import { billingIsEnabled, getAutumnClient, type BillingCustomerData } from "./autumn.js";
import { businessCheckoutSessionParams } from "./checkout.js";

// Telemetry billed per GB: workspaces made through an MCP client's sign-in
// have the `telemetry_payg` capability. They start a 7-day trial with a card,
// then pay for the uncompressed OTLP bytes Superlog accepts, of any signal.
// Ingest refuses their telemetry until the trial has started, except during
// a cardless trial: a window, such as the one Freebuff instant setup opens,
// in which the workspace sends telemetry before a card is added. Other
// workspaces, including Signal's, are neither metered nor refused.

export const TELEMETRY_PAYG_PLAN_ID = "telemetry_payg";
export const TELEMETRY_GB_FEATURE_ID = "telemetry_gb";
export const TELEMETRY_PRICE_PER_GB = 0.04;
export const TELEMETRY_TRIAL_DAYS = 7;
// Where a workspace that has not started its trial starts it, on the cell's
// origin.
export const TELEMETRY_TRIAL_PATH = "/telemetry/trial";

const BYTES_PER_GB = 1_000_000_000;
const hourMs = 60 * 60 * 1000;

export type TelemetryBillingStatus = {
  // Whether the workspace may send telemetry now: its plan is active or
  // trialing, or its cardless trial is open.
  active: boolean;
  // When the workspace's cardless trial ends or ended, while no plan is
  // active. It is in the future while telemetry still flows without a card.
  cardlessEndsAt: string | null;
  required: boolean;
  trialEndsAt: string | null;
};

type Cached = { expires: number; value: boolean };
// A loaded answer, with how long to keep it when that differs from the
// cache's own rule.
type Loaded = boolean | { ttlMs: number; value: boolean };
const cacheLimit = 10_000;

function cachedCheck(ttl: (value: boolean) => number) {
  const entries = new Map<string, Cached>();
  const pending = new Map<string, Promise<boolean>>();
  return {
    clear: (organizationId?: string) => {
      if (organizationId) entries.delete(organizationId);
      else entries.clear();
    },
    get: (organizationId: string, load: () => Promise<Loaded>, now = Date.now()): Promise<boolean> => {
      const cached = entries.get(organizationId);
      if (cached && cached.expires > now) return Promise.resolve(cached.value);
      const running = pending.get(organizationId);
      if (running) return running;
      const lookup = load()
        .then((loaded) => {
          const { ttlMs, value } = typeof loaded === "boolean" ? { ttlMs: ttl(loaded), value: loaded } : loaded;
          if (entries.size >= cacheLimit) entries.clear();
          entries.set(organizationId, { expires: Date.now() + ttlMs, value });
          return value;
        })
        .finally(() => pending.delete(organizationId));
      pending.set(organizationId, lookup);
      return lookup;
    },
  };
}

// Whether a workspace is billed per GB changes only when its capability is
// granted, so a minute's delay is fine.
const meteredCache = cachedCheck(() => 60_000);
// A workspace that just started its trial waits at most 15 seconds before
// ingest accepts it; one that is allowed is checked again every 5 minutes.
// An answer given because billing could not be read is kept only briefly.
const shortTtlMs = 15_000;
const allowedTtlMs = 5 * 60_000;
const allowedCache = cachedCheck((allowed) => (allowed ? allowedTtlMs : shortTtlMs));

// Whether ingest meters the workspace's telemetry. Cached, since ingest asks
// on every request.
export function telemetryIsMetered(organizationId: string): Promise<boolean> {
  if (!billingIsEnabled()) return Promise.resolve(false);
  return meteredCache.get(organizationId, () => organizationHasCapability(organizationId, "telemetry_payg"));
}

function payAsYouGoSubscription(customer: Customer) {
  return customer.subscriptions.find(
    (subscription) => subscription.planId === TELEMETRY_PAYG_PLAN_ID && subscription.status === "active",
  ) ?? null;
}

function requireClient(): Autumn {
  const client = getAutumnClient();
  if (!client) throw new Error("Autumn billing is not configured");
  return client;
}

async function getCustomer(client: Autumn, organizationId: string, data: BillingCustomerData = {}): Promise<Customer> {
  return client.customers.getOrCreate({
    customerId: organizationId,
    email: data.email,
    metadata: { responderOrganizationId: organizationId },
    name: data.name,
  });
}

export async function telemetryBillingStatus(
  organizationId: string,
  now = Date.now(),
): Promise<TelemetryBillingStatus> {
  const required = billingIsEnabled() && await organizationHasCapability(organizationId, "telemetry_payg");
  if (!required) return { active: false, cardlessEndsAt: null, required: false, trialEndsAt: null };
  const [customer, cardlessEnd] = await Promise.all([
    getCustomer(requireClient(), organizationId),
    telemetryCardlessTrialEnd(organizationId),
  ]);
  const subscription = payAsYouGoSubscription(customer);
  const cardlessEndsAt = subscription === null ? cardlessEnd : null;
  return {
    active: subscription !== null || (cardlessEndsAt !== null && cardlessEndsAt.getTime() > now),
    cardlessEndsAt: cardlessEndsAt?.toISOString() ?? null,
    required: true,
    trialEndsAt: subscription?.trialEndsAt ? new Date(subscription.trialEndsAt).toISOString() : null,
  };
}

// Whether the workspace has a per-GB plan, trialing or paid, whatever its
// capabilities. A workspace that adds Telemetry later starts the plan first,
// and is billed per GB only from then on.
export async function telemetryPlanStarted(organizationId: string): Promise<boolean> {
  if (!billingIsEnabled()) return false;
  return payAsYouGoSubscription(await getCustomer(requireClient(), organizationId)) !== null;
}

// Whether ingest accepts the workspace's telemetry. A billing or capability
// lookup error lets it through: losing a customer's data is worse than a few
// unbilled minutes. That answer is checked again within 15 seconds.
export function telemetryIngestAllowed(organizationId: string): Promise<boolean> {
  if (!billingIsEnabled()) return Promise.resolve(true);
  return allowedCache.get(organizationId, async () => {
    try {
      if (!(await telemetryIsMetered(organizationId))) return true;
      const status = await telemetryBillingStatus(organizationId);
      // A cardless trial's answer is kept no longer than the trial lasts, so
      // ingest stops when it ends.
      const cardlessLeft = status.active && status.cardlessEndsAt ? Date.parse(status.cardlessEndsAt) - Date.now() : null;
      return cardlessLeft === null
        ? status.active
        : { ttlMs: Math.max(1_000, Math.min(allowedTtlMs, cardlessLeft)), value: status.active };
    } catch (error) {
      console.warn(JSON.stringify({
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "telemetry_billing_check_failed",
        organizationId,
      }));
      return { ttlMs: shortTtlMs, value: true };
    }
  });
}

// Forgets cached answers for a workspace, as when its trial starts.
export function forgetTelemetryBilling(organizationId?: string): void {
  meteredCache.clear(organizationId);
  allowedCache.clear(organizationId);
}

// The plan's free trial for a workspace that had a cardless trial: the days
// left of it, so adding a card doesn't start a second free period, or none
// once it has ended. Undefined keeps the plan's own trial.
export function cardlessTrialOverride(
  cardlessEnd: Date | null,
  now = Date.now(),
): { cardRequired: true; durationLength: number; durationType: "day" } | null | undefined {
  if (!cardlessEnd) return undefined;
  const days = Math.ceil((cardlessEnd.getTime() - now) / (24 * 60 * 60 * 1000));
  return days > 0 ? { cardRequired: true, durationLength: days, durationType: "day" } : null;
}

// The Stripe checkout that starts the plan. Null when the plan is already
// active or trialing. A workspace that had a cardless trial gets what is left
// of it as the plan's trial, and none once it has ended.
export async function createTelemetryTrialCheckout(
  organizationId: string,
  successUrl: string,
  data?: BillingCustomerData,
): Promise<string | null> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireClient();
  if (payAsYouGoSubscription(await getCustomer(client, organizationId, data))) return null;
  const freeTrial = cardlessTrialOverride(await telemetryCardlessTrialEnd(organizationId));
  const result = await client.billing.attach({
    checkoutSessionParams: businessCheckoutSessionParams,
    customerId: organizationId,
    ...(freeTrial === undefined ? {} : { customize: { freeTrial } }),
    planId: TELEMETRY_PAYG_PLAN_ID,
    redirectMode: "always",
    successUrl,
  });
  forgetTelemetryBilling(organizationId);
  return result.paymentUrl ?? null;
}

export type TelemetryPlanState = {
  // Milliseconds since the epoch; null when Autumn doesn't say.
  currentPeriodEnd: number | null;
  startedAt: number | null;
  status: "none" | "trialing" | "active" | "canceling";
  trialEndsAt: number | null;
};

export type TelemetryBillingAccount = {
  card: { brand: string; last4: string } | null;
  invoices: Array<{ createdAt: number; currency: string; id: string; status: string; total: number; url: string | null }>;
  plan: TelemetryPlanState;
};

// The card on a customer, from Autumn's expanded Stripe payment method.
export function customerCard(paymentMethod: unknown): { brand: string; last4: string } | null {
  if (!paymentMethod || typeof paymentMethod !== "object") return null;
  const card = (paymentMethod as { card?: unknown }).card;
  if (!card || typeof card !== "object") return null;
  const { brand, last4 } = card as { brand?: unknown; last4?: unknown };
  return typeof brand === "string" && typeof last4 === "string" ? { brand, last4 } : null;
}

export function telemetryPlanState(customer: Pick<Customer, "subscriptions">, now = Date.now()): TelemetryPlanState {
  const subscription = customer.subscriptions.find(
    (entry) => entry.planId === TELEMETRY_PAYG_PLAN_ID && entry.status === "active",
  );
  if (!subscription) return { currentPeriodEnd: null, startedAt: null, status: "none", trialEndsAt: null };
  const trialing = subscription.trialEndsAt !== null && subscription.trialEndsAt > now;
  return {
    currentPeriodEnd: subscription.currentPeriodEnd,
    startedAt: subscription.startedAt,
    status: subscription.canceledAt !== null ? "canceling" : trialing ? "trialing" : "active",
    trialEndsAt: subscription.trialEndsAt,
  };
}

// The workspace's plan, card, and per-GB plan invoices. The billing customer
// is shared with Signal, so other plans' invoices are left out. The member's
// email and name are passed in case this read creates the customer.
export async function telemetryBillingAccount(
  organizationId: string,
  data?: BillingCustomerData,
): Promise<TelemetryBillingAccount> {
  const client = requireClient();
  await getCustomer(client, organizationId, data);
  const customer = await client.customers.get({ customerId: organizationId, expand: ["payment_method", "invoices"] });
  const full = customer as unknown as Customer & {
    invoices?: Array<{ createdAt: number; currency: string; hostedInvoiceUrl?: string | null; planIds: string[]; status: string; stripeId: string; total: number }>;
    paymentMethod?: unknown;
  };
  return {
    card: customerCard(full.paymentMethod),
    invoices: (full.invoices ?? [])
      .filter((invoice) => invoice.planIds.includes(TELEMETRY_PAYG_PLAN_ID))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 12)
      .map((invoice) => ({
        createdAt: invoice.createdAt,
        currency: invoice.currency,
        id: invoice.stripeId,
        status: invoice.status,
        total: invoice.total,
        url: invoice.hostedInvoiceUrl ?? null,
      })),
    plan: telemetryPlanState(full),
  };
}

// Ends the per-GB plan at the close of the current period; telemetry is
// refused after that. Returns false when there was no plan to cancel.
export async function cancelTelemetryPlan(organizationId: string): Promise<boolean> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireClient();
  if (!payAsYouGoSubscription(await getCustomer(client, organizationId))) return false;
  await client.billing.update({ cancelAction: "cancel_end_of_cycle", customerId: organizationId, planId: TELEMETRY_PAYG_PLAN_ID });
  forgetTelemetryBilling(organizationId);
  return true;
}

// Keeps the per-GB plan after a cancellation was scheduled.
export async function resumeTelemetryPlan(organizationId: string): Promise<boolean> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireClient();
  if (!payAsYouGoSubscription(await getCustomer(client, organizationId))) return false;
  await client.billing.update({ cancelAction: "uncancel", customerId: organizationId, planId: TELEMETRY_PAYG_PLAN_ID });
  forgetTelemetryBilling(organizationId);
  return true;
}

export function telemetryUsageGb(bytes: number): number {
  return bytes / BYTES_PER_GB;
}

// The key Autumn deduplicates a report by: the row and the total it brings
// the row to, so a resent report is counted once.
export function telemetryUsageIdempotencyKey(report: Pick<TelemetryUsageReport, "id" | "reportingBytes">): string {
  return `telemetry-usage:${report.id}:${report.reportingBytes}`;
}

function hasStatus(error: unknown, status: number): boolean {
  return typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === status;
}

export type TelemetryUsageReportDependencies = {
  claim: typeof claimUnreportedTelemetryUsage;
  complete: typeof completeTelemetryUsageReport;
  // When the workspace's per-GB plan started, trialing or paid, in
  // milliseconds; null without one. Usage sent before it, as during a
  // cardless trial, is not billed.
  planStart: (organizationId: string) => Promise<number | null>;
  now: () => Date;
  release: typeof releaseTelemetryUsageReport;
  track: (report: TelemetryUsageReport, gb: number) => Promise<void>;
};

export const telemetryUsageReportDefaults: TelemetryUsageReportDependencies = {
  claim: claimUnreportedTelemetryUsage,
  complete: completeTelemetryUsageReport,
  planStart: async (organizationId) => {
    const subscription = payAsYouGoSubscription(await getCustomer(requireClient(), organizationId));
    if (!subscription) return null;
    // A plan whose start Autumn doesn't report bills everything it sees.
    return subscription.startedAt ?? 0;
  },
  now: () => new Date(),
  release: releaseTelemetryUsageReport,
  track: async (report, gb) => {
    try {
      await requireClient().track(
        {
          customerId: report.organizationId,
          featureId: TELEMETRY_GB_FEATURE_ID,
          properties: { hour: report.hour.toISOString(), signal: report.signal },
          value: gb,
        },
        { headers: { "Idempotency-Key": telemetryUsageIdempotencyKey(report) }, timeoutMs: 10_000 },
      );
    } catch (error) {
      // Autumn answers 409 for a key it has already counted.
      if (!hasStatus(error, 409)) throw error;
    }
  },
};

// Hours are reported once they have ended and the meters have flushed them.
const settleMs = 65 * 60_000;
// A claim not finished in this long was cut off and is claimed again.
const staleClaimMs = 10 * 60_000;
// A row is retried with the same idempotency key for at most this long after
// it can first be reported, so every retry falls inside Autumn's idempotency
// window. Rows still unreported after that stay in telemetry_usage for
// reconciliation rather than risk a duplicate charge.
const retryWindowMs = 23 * 60 * 60_000;
const reportBatch = 200;

// Reports metered telemetry to billing: each hourly row's bytes not yet
// reported, as GB. Reports that fail are released and retried by a later pass
// with the same amount and key, for up to 23 hours.
export async function reportTelemetryUsage(
  dependencies: TelemetryUsageReportDependencies = telemetryUsageReportDefaults,
): Promise<{ failed: number; reported: number }> {
  if (!billingIsEnabled()) return { failed: 0, reported: 0 };
  const settledBefore = new Date(dependencies.now().getTime() - settleMs);
  const notBefore = new Date(settledBefore.getTime() - retryWindowMs);
  let failed = 0;
  let reported = 0;
  // Each workspace's plan is looked up once per run.
  const plans = new Map<string, Promise<number | null>>();
  const planStart = (organizationId: string) => {
    let plan = plans.get(organizationId);
    if (!plan) {
      plan = dependencies.planStart(organizationId);
      plans.set(organizationId, plan);
    }
    return plan;
  };
  // Billed when the plan existed during the report's hour.
  const billable = async (report: TelemetryUsageReport) => {
    const start = await planStart(report.organizationId);
    return start !== null && report.hour.getTime() + hourMs > start;
  };
  for (;;) {
    const reports = await dependencies.claim({ limit: reportBatch, notBefore, settledBefore, staleMs: staleClaimMs });
    for (const report of reports) {
      const bytes = report.reportingBytes - report.reportedBytes;
      try {
        if (bytes > 0 && await billable(report)) await dependencies.track(report, telemetryUsageGb(bytes));
        await dependencies.complete(report.id, report.reportingBytes);
        reported += 1;
      } catch (error) {
        failed += 1;
        console.warn(JSON.stringify({
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "telemetry_usage_report_failed",
          organizationId: report.organizationId,
          usageId: report.id,
        }));
        await dependencies.release(report.id, report.claimedAt).catch(() => undefined);
      }
    }
    // A failed report is released for the next pass, not this one.
    if (reports.length < reportBatch || failed > 0) break;
  }
  return { failed, reported };
}
