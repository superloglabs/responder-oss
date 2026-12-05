import type { Autumn, Customer } from "autumn-js";
import { organizationHasCapability } from "../db/organization-capabilities.js";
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
// Ingest refuses their telemetry until the trial has started. Other
// workspaces, including Signal's, are neither metered nor refused.

export const TELEMETRY_PAYG_PLAN_ID = "telemetry_payg";
export const TELEMETRY_GB_FEATURE_ID = "telemetry_gb";
export const TELEMETRY_PRICE_PER_GB = 0.04;
export const TELEMETRY_TRIAL_DAYS = 7;
// Where a workspace that has not started its trial starts it, on the cell's
// origin.
export const TELEMETRY_TRIAL_PATH = "/telemetry/trial";

const BYTES_PER_GB = 1_000_000_000;

export type TelemetryBillingStatus = {
  active: boolean;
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
const allowedCache = cachedCheck((allowed) => (allowed ? 5 * 60_000 : shortTtlMs));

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

export async function telemetryBillingStatus(organizationId: string): Promise<TelemetryBillingStatus> {
  const required = billingIsEnabled() && await organizationHasCapability(organizationId, "telemetry_payg");
  if (!required) return { active: false, required: false, trialEndsAt: null };
  const subscription = payAsYouGoSubscription(await getCustomer(requireClient(), organizationId));
  return {
    active: subscription !== null,
    required: true,
    trialEndsAt: subscription?.trialEndsAt ? new Date(subscription.trialEndsAt).toISOString() : null,
  };
}

// Whether ingest accepts the workspace's telemetry. A billing or capability
// lookup error lets it through: losing a customer's data is worse than a few
// unbilled minutes. That answer is checked again within 15 seconds.
export function telemetryIngestAllowed(organizationId: string): Promise<boolean> {
  if (!billingIsEnabled()) return Promise.resolve(true);
  return allowedCache.get(organizationId, async () => {
    try {
      if (!(await telemetryIsMetered(organizationId))) return true;
      return (await telemetryBillingStatus(organizationId)).active;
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

// The Stripe checkout that starts the trial. Null when the plan is already
// active or trialing.
export async function createTelemetryTrialCheckout(
  organizationId: string,
  successUrl: string,
  data?: BillingCustomerData,
): Promise<string | null> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireClient();
  if (payAsYouGoSubscription(await getCustomer(client, organizationId, data))) return null;
  const result = await client.billing.attach({
    checkoutSessionParams: businessCheckoutSessionParams,
    customerId: organizationId,
    planId: TELEMETRY_PAYG_PLAN_ID,
    redirectMode: "always",
    successUrl,
  });
  forgetTelemetryBilling(organizationId);
  return result.paymentUrl ?? null;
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
  now: () => Date;
  release: typeof releaseTelemetryUsageReport;
  track: (report: TelemetryUsageReport, gb: number) => Promise<void>;
};

export const telemetryUsageReportDefaults: TelemetryUsageReportDependencies = {
  claim: claimUnreportedTelemetryUsage,
  complete: completeTelemetryUsageReport,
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
  for (;;) {
    const reports = await dependencies.claim({ limit: reportBatch, notBefore, settledBefore, staleMs: staleClaimMs });
    for (const report of reports) {
      const bytes = report.reportingBytes - report.reportedBytes;
      try {
        if (bytes > 0) await dependencies.track(report, telemetryUsageGb(bytes));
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
