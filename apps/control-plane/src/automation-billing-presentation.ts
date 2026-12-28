import { billingDate } from "./billing-presentation";

// The Automations section of the Billing page, from GET /api/billing.

type AutomationPlanId = string;

export interface UsageBalance {
  granted: number;
  nextResetAt: number | null;
  overageAllowed: boolean;
  remaining: number;
  usage: number;
}

// One metered feature of the per-run account.
export interface RunBillingUsage {
  featureId: string;
  included: number;
  name: string;
  nextResetAt: number | null;
  overageCost: number;
  price: number | null;
  priceUnits: number;
  unit: string;
  unlimited: boolean;
  usage: number;
}

// The plan the workspace pays per run on. Plan fields are null and usage is
// empty when billing could not read it.
export interface RunBilling {
  modelName: string;
  planName: string | null;
  planPrice: number | null;
  runFeatureId: string;
  usage: RunBillingUsage[];
}

export interface AutomationBillingSummary {
  allowance: number;
  // Charged this period, in dollars. Null when it could not be loaded.
  breakdown?: { inference: number; sandbox: number } | null;
  cancelsAtPeriodEnd: boolean;
  configured: boolean;
  creditOverageAllowed: boolean;
  enabled: boolean;
  // Null on plans that pay for sandbox time from the usage credit.
  machineHours: UsageBalance | null;
  nextResetAt: number | null;
  paid: boolean;
  planId: AutomationPlanId;
  planName: string;
  planPrice: number;
  plans: Array<{
    id: AutomationPlanId;
    included: number;
    includesTeammates?: boolean;
    machineHours: number;
    name: string;
    price: number;
  }>;
  remaining: number;
  // Set when the workspace pays per run on one model instead of from the
  // usage credit.
  runBilling?: RunBilling | null;
  // The usage credit also pays for sandbox time.
  sandboxTimeBilled: boolean;
  scheduledPlanId: AutomationPlanId | null;
  scheduledPlanName: string | null;
  usage: number;
}

export interface BillingSummary {
  automations: AutomationBillingSummary | null;
  configured: boolean;
  enabled: boolean;
  included: number;
  nextResetAt: number | null;
  overagePrice: number;
  payAsYouGo: boolean;
  remaining: number;
  usage: number;
  // The organization pays for all work from the usage allowance instead of
  // investigation credits.
  usageBased?: boolean;
}

// One metered amount: what was used of what the plan includes.
export interface UsageRow {
  // What usage past the included amount has cost this period.
  cost: string | null;
  included: number;
  label: string;
  text: string;
  used: number;
}

function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

function wholeDollars(value: number): string {
  return Number.isInteger(value) ? `$${value}` : dollars(value);
}

function count(value: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 1,
    notation: value >= 100_000 ? "compact" : "standard",
  }).format(value);
}

function row(label: string, used: number, included: number, format: (value: number) => string, unit = ""): UsageRow {
  return { cost: null, included, label, text: `${format(used)} of ${format(included)}${unit}`, used };
}

export function usageRows(summary: BillingSummary): UsageRow[] {
  const rows: UsageRow[] = [];
  if (!summary.usageBased) {
    const extra = Math.max(0, summary.usage - summary.included);
    rows.push({
      ...row("Investigations", summary.usage, summary.included, count),
      cost: extra > 0 ? dollars(extra * summary.overagePrice) : null,
    });
  }
  const automations = summary.automations;
  if (!automations) return rows;
  if (automations.runBilling) {
    const { runFeatureId, usage } = automations.runBilling;
    return [...rows, ...usage.map((item): UsageRow => {
      const label = item.featureId === runFeatureId ? "Runs" : item.name;
      if (item.unlimited) {
        return { cost: null, included: 0, label, text: `${count(item.usage)} · unlimited`, used: item.usage };
      }
      return {
        ...row(label, item.usage, item.included, count),
        cost: item.price !== null && item.usage > item.included ? dollars(item.overageCost) : null,
      };
    })];
  }
  const paysForMore = automations.sandboxTimeBilled || automations.machineHours;
  rows.push(row(paysForMore ? "Usage credit" : "AI usage", automations.usage, automations.allowance, dollars));
  if (automations.machineHours) {
    rows.push(row("Machine hours", automations.machineHours.usage, automations.machineHours.granted, count, " h"));
  }
  return rows;
}

// What the plan costs and includes.
export function planTerms(summary: AutomationBillingSummary): string {
  const run = summary.runBilling;
  if (run) {
    if (run.planPrice === null) return "Billed for each successful run";
    return run.planPrice > 0
      ? `${wholeDollars(run.planPrice)} / month, plus usage past what is included`
      : "Billed for usage past what is included";
  }
  const plan = summary.plans.find((candidate) => candidate.id === summary.planId);
  if (plan) {
    const included = `${wholeDollars(plan.included)} of usage credit and ${plan.machineHours} machine hours`;
    return `$${plan.price} / month · ${plan.includesTeammates ? `unlimited seats, ${included}` : included}`;
  }
  const price = summary.planPrice > 0 ? `${wholeDollars(summary.planPrice)} / month · ` : "";
  return summary.machineHours
    ? `${price}${wholeDollars(summary.allowance)} of usage credit once and ${summary.machineHours.granted} machine hours a month`
    : `${price}${wholeDollars(summary.allowance)} of ${summary.sandboxTimeBilled ? "usage" : "AI usage"} a month`;
}

function resetsAt(summary: AutomationBillingSummary): number | null {
  const runs = (summary.runBilling?.usage ?? []).flatMap((item) => (item.nextResetAt ? [item.nextResetAt] : []));
  if (runs.length > 0) return Math.min(...runs);
  return summary.nextResetAt ?? summary.machineHours?.nextResetAt ?? null;
}

// When a cancelled plan stops: "January 8".
export function planEnd(summary: AutomationBillingSummary): string {
  const at = resetsAt(summary);
  return at ? billingDate(at) : "after this billing period";
}

// When the plan renews, ends, or changes.
export function planDates(summary: AutomationBillingSummary): string | null {
  const at = resetsAt(summary);
  const date = at ? billingDate(at) : null;
  if (summary.cancelsAtPeriodEnd) return `Ends ${planEnd(summary)}`;
  if (summary.scheduledPlanName) {
    return `Changes to ${summary.scheduledPlanName} ${date ? `on ${date}` : "after this billing period"}`;
  }
  if (!date) return null;
  if (summary.paid) return `Renews ${date}`;
  // The credit of the free plan is given once; only its hours reset.
  return !summary.runBilling && !summary.nextResetAt ? `Machine hours reset ${date}` : `Resets ${date}`;
}

// What happens when the included usage runs out.
export function limitNote(summary: AutomationBillingSummary): string {
  if (summary.runBilling) {
    return `Automations run on the ${summary.runBilling.modelName} model, with model usage and machine time included.`;
  }
  if (summary.creditOverageAllowed) {
    return summary.machineHours && !summary.machineHours.overageAllowed
      ? "Usage past the credit is billed at the end of the period. When the machine hours run out, new runs wait until they reset."
      : "Usage past what is included is billed at the end of the period.";
  }
  if (summary.sandboxTimeBilled) return "When the credit runs out, new runs wait until it resets.";
  return "When the credit runs out, runs on your own API key or ChatGPT subscription keep working.";
}
