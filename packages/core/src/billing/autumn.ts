import { randomUUID } from "node:crypto";
import { Autumn, ResponseValidationError, type Customer } from "autumn-js";
import { usesPlanModel } from "../automations/config.js";
import { getRunBillingAccount, type RunBillingAccount } from "../db/run-billing-accounts.js";
import { businessCheckoutSessionParams } from "./checkout.js";
import { sandboxTimeIsBilled } from "./usage-charges.js";

export const INVESTIGATIONS_FEATURE_ID = "responder_investigations";
export const FREE_PLAN_ID = "responder_free";
export const PAYG_PLAN_ID = "responder_pay_as_you_go";
export const INCLUDED_INVESTIGATIONS = 50;
export const OVERAGE_PRICE_DOLLARS = 1.5;

export interface BillingCustomerData {
  email?: string;
  name?: string;
}

export interface BillingSummary {
  configured: boolean;
  enabled: boolean;
  included: number;
  nextResetAt: number | null;
  overagePrice: number;
  payAsYouGo: boolean;
  remaining: number;
  usage: number;
}

export interface InvestigationAccess {
  allowed: boolean;
  configured: boolean;
  nextResetAt: number | null;
}

export interface InvestigationReservationAccess extends InvestigationAccess {
  reservationId: string | null;
}

let autumnClient: Autumn | undefined;
let autumnClientKey: string | undefined;

export function billingIsEnabled(): boolean {
  return process.env.BILLING_ENABLED === "true";
}

// The Autumn client, or null when no secret key is configured.
export function getAutumnClient(): Autumn | null {
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  if (!secretKey) return null;

  if (!autumnClient || autumnClientKey !== secretKey) {
    autumnClient = new Autumn({ secretKey });
    autumnClientKey = secretKey;
  }

  return autumnClient;
}

function requireAutumnClient(): Autumn {
  const client = getAutumnClient();
  if (!client) throw new Error("Autumn billing is not configured");
  return client;
}

async function getOrCreateCustomer(
  client: Autumn,
  organizationId: string,
  data: BillingCustomerData = {},
): Promise<Customer> {
  try {
    return await client.customers.getOrCreate({
      customerId: organizationId,
      autoEnablePlanId: FREE_PLAN_ID,
      email: data.email,
      name: data.name,
      metadata: { responderOrganizationId: organizationId },
    });
  } catch (error) {
    if (isFailOpenCustomer(error)) return unavailableCustomer();
    throw error;
  }
}

// When Autumn cannot be reached, the SDK answers with a customer whose id is
// null so callers can fail open, but its own response schema rejects that
// customer. A real customer always has an id.
function isFailOpenCustomer(error: unknown): boolean {
  if (!(error instanceof ResponseValidationError)) return false;
  const value = error.rawValue;
  return typeof value === "object" && value !== null && "id" in value && value.id === null;
}

function unavailableCustomer(): Customer {
  return {
    balances: {},
    billingControls: {},
    createdAt: 0,
    email: null,
    env: "live",
    fingerprint: null,
    flags: {},
    id: null,
    licenses: [],
    metadata: {},
    name: null,
    purchases: [],
    sendEmailReceipts: false,
    stripeId: null,
    subscriptions: [],
  };
}

export async function consumeInvestigation(
  organizationId: string,
  investigationId: string,
): Promise<InvestigationAccess> {
  if (!billingIsEnabled()) {
    return {
      allowed: true,
      configured: false,
      nextResetAt: null,
    };
  }
  const client = getAutumnClient();
  if (!client) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("AUTUMN_SECRET_KEY is required in production");
    }
    return {
      allowed: true,
      configured: false,
      nextResetAt: null,
    };
  }

  const customer = await getOrCreateCustomer(client, organizationId);
  if (customer.id === null) {
    // Autumn's SDK fails open during a provider outage. Preserve that behavior so
    // incident response is not taken down by the billing system.
    return {
      allowed: true,
      configured: true,
      nextResetAt: null,
    };
  }

  const result = await client.check({
    customerId: organizationId,
    featureId: INVESTIGATIONS_FEATURE_ID,
    requiredBalance: 1,
    sendEvent: true,
    properties: { investigationId },
  });

  return {
    allowed: result.allowed,
    configured: true,
    nextResetAt: result.balance?.nextResetAt ?? null,
  };
}

const investigationReservationLifetimeMs = 5 * 60 * 1000;

export async function reserveInvestigation(
  organizationId: string,
  investigationId: string,
): Promise<InvestigationReservationAccess> {
  if (!billingIsEnabled()) {
    return {
      allowed: true,
      configured: false,
      nextResetAt: null,
      reservationId: null,
    };
  }
  const client = getAutumnClient();
  if (!client) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("AUTUMN_SECRET_KEY is required in production");
    }
    return {
      allowed: true,
      configured: false,
      nextResetAt: null,
      reservationId: null,
    };
  }

  const customer = await getOrCreateCustomer(client, organizationId);
  if (customer.id === null) {
    return {
      allowed: true,
      configured: true,
      nextResetAt: null,
      reservationId: null,
    };
  }

  const reservationId = `investigation-rerun:${randomUUID()}`;
  // An expiring provider-side lock makes abandoned or failed rerun claims
  // self-releasing even if this process cannot send a release request.
  const result = await client.check({
    customerId: organizationId,
    featureId: INVESTIGATIONS_FEATURE_ID,
    requiredBalance: 1,
    sendEvent: true,
    properties: { investigationId },
    lock: {
      enabled: true,
      expiresAt: Date.now() + investigationReservationLifetimeMs,
      lockId: reservationId,
    },
  });

  return {
    allowed: result.allowed,
    configured: true,
    nextResetAt: result.balance?.nextResetAt ?? null,
    reservationId: result.allowed ? reservationId : null,
  };
}

export async function finalizeInvestigationReservation(
  reservationId: string,
  action: "confirm" | "release",
): Promise<void> {
  if (!billingIsEnabled()) return;
  await requireAutumnClient().balances.finalize(
    {
      action,
      lockId: reservationId,
    },
    {
      retries: {
        strategy: "backoff",
        retryConnectionErrors: true,
      },
    },
  );
}

export function summarizeBillingCustomer(customer: Customer): BillingSummary {
  const balance = customer.balances[INVESTIGATIONS_FEATURE_ID];
  const payAsYouGo = customer.subscriptions.some(
    (subscription) =>
      subscription.planId === PAYG_PLAN_ID && subscription.status === "active",
  );

  return {
    configured: true,
    enabled: true,
    included: INCLUDED_INVESTIGATIONS,
    nextResetAt: balance?.nextResetAt ?? null,
    overagePrice: OVERAGE_PRICE_DOLLARS,
    payAsYouGo,
    remaining: Math.max(0, balance?.remaining ?? INCLUDED_INVESTIGATIONS),
    usage: Math.max(0, balance?.usage ?? 0),
  };
}

export async function getBillingSummary(
  organizationId: string,
  data?: BillingCustomerData,
): Promise<BillingSummary> {
  if (!billingIsEnabled()) {
    return {
      configured: false,
      enabled: false,
      included: INCLUDED_INVESTIGATIONS,
      nextResetAt: null,
      overagePrice: OVERAGE_PRICE_DOLLARS,
      payAsYouGo: false,
      remaining: INCLUDED_INVESTIGATIONS,
      usage: 0,
    };
  }
  const client = getAutumnClient();
  if (!client) {
    return {
      configured: false,
      enabled: true,
      included: INCLUDED_INVESTIGATIONS,
      nextResetAt: null,
      overagePrice: OVERAGE_PRICE_DOLLARS,
      payAsYouGo: false,
      remaining: INCLUDED_INVESTIGATIONS,
      usage: 0,
    };
  }

  const customer = await getOrCreateCustomer(client, organizationId, data);
  return summarizeBillingCustomer(customer);
}

export async function createPayAsYouGoCheckout(
  organizationId: string,
  successUrl: string,
  data?: BillingCustomerData,
): Promise<string> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireAutumnClient();
  await getOrCreateCustomer(client, organizationId, data);
  const result = await client.billing.setupPayment({
    customerId: organizationId,
    planId: PAYG_PLAN_ID,
    successUrl,
    carryOverUsages: {
      enabled: true,
      featureIds: [INVESTIGATIONS_FEATURE_ID],
    },
  });
  return result.url;
}

export async function createBillingPortal(
  organizationId: string,
  returnUrl: string,
): Promise<string> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireAutumnClient();
  const result = await client.billing.openCustomerPortal({
    customerId: organizationId,
    returnUrl,
  });
  return result.url;
}

// Usage is metered against a separate plan group, so these plans change
// independently of investigation billing. The usage credit, in US dollars,
// covers Responder-funded model usage. Free, Pro, and Team also include
// machine hours for sandbox time.
export const AUTOMATION_INFERENCE_FEATURE_ID = "responder_automation_inference";
export const MACHINE_HOURS_FEATURE_ID = "responder_machine_hours";
export const AUTOMATION_FREE_PLAN_ID = "responder_plan_free";
export const AUTOMATION_PAID_PLANS = [
  { id: "responder_plan_pro", included: 100, machineHours: 50, name: "Pro", price: 100 },
  { id: "responder_plan_team", included: 200, machineHours: 500, name: "Team", price: 200 },
] as const;
export const AUTOMATION_FREE_ALLOWANCE_DOLLARS = 5;
export const AUTOMATION_FREE_MACHINE_HOURS = 2;

// Plans from before Free, Pro, and Team. Workspaces that have them keep them
// until they change plans. They have no machine hours, so where the edition
// prices sandbox time it is paid from the usage credit.
const LEGACY_AUTOMATION_PLANS = [
  { id: "responder_automations_free", included: 20, name: "Free", price: 0 },
  { id: "responder_automations_100", included: 100, name: "$100 / month", price: 100 },
  { id: "responder_automations_200", included: 200, name: "$200 / month", price: 200 },
] as const;

const usageTrackTimeoutMs = 30_000;

// A run may start while at least one cent of the allowance remains.
export const automationMinimumBalanceDollars = 0.01;
// A sandbox may start while at least a minute of machine time remains.
export const minimumMachineHours = 1 / 60;

export type AutomationPaidPlanId = (typeof AUTOMATION_PAID_PLANS)[number]["id"];
export type AutomationPlanId =
  | typeof AUTOMATION_FREE_PLAN_ID
  | AutomationPaidPlanId
  | (typeof LEGACY_AUTOMATION_PLANS)[number]["id"];

const automationPlans: ReadonlyArray<{
  id: AutomationPlanId;
  included: number;
  name: string;
  price: number;
}> = [
  { id: AUTOMATION_FREE_PLAN_ID, included: AUTOMATION_FREE_ALLOWANCE_DOLLARS, name: "Free", price: 0 },
  ...AUTOMATION_PAID_PLANS,
  ...LEGACY_AUTOMATION_PLANS,
];

function automationPlan(planId: AutomationPlanId) {
  return automationPlans.find((plan) => plan.id === planId) ?? automationPlans[0]!;
}

// Paid plans a workspace can switch to.
export function isAutomationPaidPlanId(value: unknown): value is AutomationPaidPlanId {
  return AUTOMATION_PAID_PLANS.some((plan) => plan.id === value);
}

// Free and Pro have one seat. Team, and the $200 plan from before it, let a
// workspace invite teammates.
const teammatePlanIds: ReadonlySet<AutomationPlanId> = new Set([
  "responder_plan_team",
  "responder_automations_200",
]);

export function automationPlanIncludesTeammates(planId: AutomationPlanId): boolean {
  return teammatePlanIds.has(planId);
}

export interface UsageBalanceSummary {
  granted: number;
  nextResetAt: number | null;
  // Usage past the granted amount is billed instead of stopping work.
  overageAllowed: boolean;
  remaining: number;
  // The balance never stops work.
  unlimited: boolean;
  usage: number;
}

export interface AutomationBillingSummary {
  allowance: number;
  cancelsAtPeriodEnd: boolean;
  configured: boolean;
  // Usage past the credit is billed instead of stopping work.
  creditOverageAllowed: boolean;
  // The credit never stops work.
  creditUnlimited: boolean;
  enabled: boolean;
  // The workspace may invite teammates.
  includesTeammates: boolean;
  // Null on plans that pay for sandbox time from the usage credit.
  machineHours: UsageBalanceSummary | null;
  nextResetAt: number | null;
  paid: boolean;
  // Start of the current billing period, when Autumn reports one.
  periodStart: number | null;
  planId: AutomationPlanId;
  planName: string;
  planPrice: number;
  plans: Array<{
    id: AutomationPaidPlanId;
    included: number;
    includesTeammates: boolean;
    machineHours: number;
    name: string;
    price: number;
  }>;
  remaining: number;
  // Set when the workspace pays per run on one model instead of from the
  // usage credit.
  runBilling: RunBillingSummary | null;
  scheduledPlanId: AutomationPlanId | null;
  scheduledPlanName: string | null;
  usage: number;
}

// One metered feature of the per-run account, as Autumn bills it.
export interface RunBillingUsage {
  featureId: string;
  // Included this period, summed over the account's plans.
  included: number;
  name: string;
  nextResetAt: number | null;
  // Charged so far this period for usage past what is included, in dollars.
  overageCost: number;
  // Price of `priceUnits` past what is included, in dollars. Null when usage
  // past it is not billed.
  price: number | null;
  priceUnits: number;
  // What is counted, in the plural, such as "spans".
  unit: string;
  unlimited: boolean;
  usage: number;
}

// The per-run account's plan and usage. The plan fields are null and usage
// is empty when Autumn could not report that account.
export interface RunBillingSummary {
  modelName: string;
  planName: string | null;
  // Monthly base price in dollars; 0 when the plan bills only usage.
  planPrice: number | null;
  // The billed feature: one per successful run.
  runFeatureId: string;
  usage: RunBillingUsage[];
}

export interface AutomationInferenceAccess {
  allowed: boolean;
  nextResetAt: number | null;
}

export interface WorkAllowance extends AutomationInferenceAccess {
  // The balance that stopped the work.
  exhausted: "machine_hours" | "usage_credit" | null;
  // Sandbox time is paid from the usage credit, as on plans without machine
  // hours.
  machinesUseCredit: boolean;
  // Set when the workspace pays per run instead.
  runBilling?: RunBillingAccount;
}

function automationPlanFromCustomer(customer: Customer): {
  active: AutomationPlanId | null;
  cancelsAtPeriodEnd: boolean;
  periodStart: number | null;
  scheduled: AutomationPlanId | null;
} {
  const find = (status: "active" | "scheduled") =>
    customer.subscriptions.find(
      (subscription) =>
        subscription.status === status &&
        automationPlans.some((plan) => plan.id === subscription.planId),
    );
  const active = find("active");
  return {
    active: (active?.planId as AutomationPlanId | undefined) ?? null,
    cancelsAtPeriodEnd: active?.canceledAt != null,
    periodStart: active?.currentPeriodStart ?? null,
    scheduled: (find("scheduled")?.planId as AutomationPlanId | undefined) ?? null,
  };
}

// The Autumn account is shared with another product, so the free automation
// plan is not auto-enabled. Attach it the first time an organization needs it.
async function ensureAutomationPlan(
  client: Autumn,
  organizationId: string,
  data?: BillingCustomerData,
): Promise<Customer> {
  const customer = await getOrCreateCustomer(client, organizationId, data);
  if (customer.id === null || automationPlanFromCustomer(customer).active) {
    return customer;
  }
  try {
    await client.billing.attach({
      customerId: organizationId,
      planId: AUTOMATION_FREE_PLAN_ID,
      redirectMode: "never",
    });
  } catch (error) {
    // A concurrent first run may have attached the plan already.
    const current = await getOrCreateCustomer(client, organizationId, data);
    if (automationPlanFromCustomer(current).active) return current;
    throw error;
  }
  return getOrCreateCustomer(client, organizationId, data);
}

function paidPlanSummaries(): AutomationBillingSummary["plans"] {
  return AUTOMATION_PAID_PLANS.map((plan) => ({
    ...plan,
    includesTeammates: automationPlanIncludesTeammates(plan.id),
  }));
}

function disabledAutomationSummary(configured: boolean, enabled: boolean): AutomationBillingSummary {
  return {
    allowance: AUTOMATION_FREE_ALLOWANCE_DOLLARS,
    cancelsAtPeriodEnd: false,
    configured,
    creditOverageAllowed: false,
    creditUnlimited: false,
    enabled,
    // Without billing, seats are not limited.
    includesTeammates: true,
    machineHours: {
      granted: AUTOMATION_FREE_MACHINE_HOURS,
      nextResetAt: null,
      overageAllowed: false,
      remaining: AUTOMATION_FREE_MACHINE_HOURS,
      unlimited: false,
      usage: 0,
    },
    nextResetAt: null,
    paid: false,
    periodStart: null,
    planId: AUTOMATION_FREE_PLAN_ID,
    planName: automationPlan(AUTOMATION_FREE_PLAN_ID).name,
    planPrice: 0,
    plans: paidPlanSummaries(),
    remaining: AUTOMATION_FREE_ALLOWANCE_DOLLARS,
    runBilling: null,
    scheduledPlanId: null,
    scheduledPlanName: null,
    usage: 0,
  };
}

function balanceSummary(balance: NonNullable<Customer["balances"][string]>): UsageBalanceSummary {
  return {
    granted: balance.granted,
    nextResetAt: balance.nextResetAt ?? null,
    overageAllowed: balance.overageAllowed,
    remaining: Math.max(0, balance.remaining),
    unlimited: balance.unlimited,
    usage: Math.max(0, balance.usage),
  };
}

// The per-run account's plan with the highest base price, so a free plan
// stacked under a paid one does not name it.
function runBillingPlan(customer: Customer) {
  const plans = customer.subscriptions
    .filter((subscription) => subscription.status === "active")
    .flatMap((subscription) => (subscription.plan ? [subscription.plan] : []));
  return plans.sort((a, b) =>
    (b.price?.amount ?? 0) - (a.price?.amount ?? 0) || Number(a.autoEnable) - Number(b.autoEnable)
  )[0] ?? null;
}

// Runs first, then the rest in a fixed order.
const runBillingFeatureOrder = ["spans", "logs", "metric_points"];

function runBillingUsage(featureId: string, balance: NonNullable<Customer["balances"][string]>): RunBillingUsage {
  const entries = balance.breakdown ?? [];
  const priced = entries.find((entry) => entry.price?.amount != null)?.price ?? null;
  // Each plan's grant is used up on its own, so overage is charged per grant.
  const overageCost = entries.reduce((total, entry) => {
    const amount = entry.price?.amount;
    if (amount == null || entry.unlimited) return total;
    const over = Math.max(0, entry.usage - entry.includedGrant - entry.prepaidGrant);
    return total + (over / (entry.price!.billingUnits || 1)) * amount;
  }, 0);
  return {
    featureId,
    included: balance.unlimited ? 0 : Math.max(0, balance.granted),
    name: balance.feature?.name ?? featureId,
    nextResetAt: balance.nextResetAt ?? null,
    overageCost,
    price: priced?.amount ?? null,
    priceUnits: priced?.billingUnits || 1,
    unit: balance.feature?.display?.plural ?? featureId,
    unlimited: balance.unlimited,
    usage: Math.max(0, balance.usage),
  };
}

export function summarizeRunBilling(
  account: RunBillingAccount,
  runCustomer: Customer | null,
): RunBillingSummary {
  const plan = runCustomer ? runBillingPlan(runCustomer) : null;
  const rank = (featureId: string) => {
    if (featureId === account.featureId) return -1;
    const index = runBillingFeatureOrder.indexOf(featureId);
    return index === -1 ? runBillingFeatureOrder.length : index;
  };
  const usage = Object.entries(runCustomer?.balances ?? {})
    .flatMap(([featureId, balance]) => (balance ? [runBillingUsage(featureId, balance)] : []))
    .sort((a, b) => rank(a.featureId) - rank(b.featureId) || a.featureId.localeCompare(b.featureId));
  return {
    modelName: account.modelName,
    planName: plan?.name ?? null,
    planPrice: !plan ? null : !plan.price ? 0 : plan.price.interval === "month" ? plan.price.amount : null,
    runFeatureId: account.featureId,
    usage,
  };
}

export function summarizeAutomationBillingCustomer(
  customer: Customer,
  runBillingAccount: RunBillingAccount | null = null,
  runCustomer: Customer | null = null,
): AutomationBillingSummary {
  const balance = customer.balances[AUTOMATION_INFERENCE_FEATURE_ID];
  const machineHours = customer.balances[MACHINE_HOURS_FEATURE_ID];
  const plan = automationPlanFromCustomer(customer);
  const current = automationPlan(plan.active ?? AUTOMATION_FREE_PLAN_ID);
  const allowance = balance?.granted ?? current.included;
  const runBilling = activeRunBilling(runBillingAccount, customer);
  return {
    allowance,
    cancelsAtPeriodEnd: plan.cancelsAtPeriodEnd,
    configured: true,
    creditOverageAllowed: balance?.overageAllowed ?? false,
    // Paying per run, neither balance stops work, so no notice or banner
    // reports them.
    creditUnlimited: runBilling !== null || (balance?.unlimited ?? false),
    enabled: true,
    // Autumn returns no customer during an outage. Seats are not limited
    // then, as usage is not. Paying per run does not limit seats either.
    includesTeammates: customer.id === null || runBilling !== null ||
      automationPlanIncludesTeammates(current.id),
    machineHours: machineHours
      ? { ...balanceSummary(machineHours), unlimited: runBilling !== null || machineHours.unlimited }
      : null,
    nextResetAt: balance?.nextResetAt ?? null,
    paid: current.price > 0,
    periodStart: plan.periodStart,
    planId: current.id,
    planName: current.name,
    planPrice: current.price,
    plans: paidPlanSummaries(),
    remaining: Math.max(0, balance?.remaining ?? allowance),
    runBilling: runBilling && summarizeRunBilling(runBilling, runCustomer),
    scheduledPlanId: plan.scheduled,
    scheduledPlanName: plan.scheduled ? automationPlan(plan.scheduled).name : null,
    usage: Math.max(0, balance?.usage ?? 0),
  };
}

// With `failOpen: false`, throws when Autumn cannot be reached instead of
// returning the summary of an empty customer.
export async function getAutomationBillingSummary(
  organizationId: string,
  data?: BillingCustomerData,
  options: { failOpen?: boolean } = {},
): Promise<AutomationBillingSummary> {
  if (!billingIsEnabled()) return disabledAutomationSummary(false, false);
  const client = getAutomationClientOrNull();
  if (!client) return disabledAutomationSummary(false, true);
  const [customer, runBillingAccount] = await Promise.all([
    ensureAutomationPlan(client, organizationId, data),
    getRunBillingAccount(organizationId),
  ]);
  if (customer.id === null && options.failOpen === false) {
    throw new Error("Autumn could not be reached");
  }
  const runBilling = activeRunBilling(runBillingAccount, customer);
  const runCustomer = runBilling ? await getRunBillingCustomer(client, runBilling.customerId) : null;
  return summarizeAutomationBillingCustomer(customer, runBillingAccount, runCustomer);
}

// The per-run account with its plans. Null when Autumn cannot report it, so
// the summary still loads without the plan's details.
async function getRunBillingCustomer(client: Autumn, customerId: string): Promise<Customer | null> {
  try {
    return await client.customers.get({ customerId, expand: ["subscriptions.plan", "balances.feature"] });
  } catch (error) {
    console.warn("Unable to load the per-run billing account", { customerId, error });
    return null;
  }
}

function getAutomationClientOrNull(): Autumn | null {
  const client = getAutumnClient();
  if (!client && process.env.NODE_ENV === "production") {
    throw new Error("AUTUMN_SECRET_KEY is required in production");
  }
  return client;
}

// Read-only check that metered work may start or continue. It does not
// deduct anything; usage is reported as it is measured.
export async function checkUsageAllowance(
  organizationId: string,
  requiredDollars = automationMinimumBalanceDollars,
): Promise<AutomationInferenceAccess> {
  if (!billingIsEnabled()) return { allowed: true, nextResetAt: null };
  const client = getAutomationClientOrNull();
  if (!client) return { allowed: true, nextResetAt: null };
  // A workspace that pays per run does not use the usage credit.
  if (await organizationRunBilling(organizationId)) return { allowed: true, nextResetAt: null };

  const check = () =>
    client.check({
      customerId: organizationId,
      featureId: AUTOMATION_INFERENCE_FEATURE_ID,
      requiredBalance: Math.max(automationMinimumBalanceDollars, requiredDollars),
    });
  // A new organization may have no Autumn customer yet (404), and an existing
  // customer may have no automation plan yet (no balance). Set up both once.
  let result = await check().catch((error: unknown) => {
    if (hasStatus(error, 404)) return null;
    throw error;
  });
  if (!result || (!result.allowed && result.balance === null)) {
    const customer = await ensureAutomationPlan(client, organizationId);
    if (customer.id === null) return { allowed: true, nextResetAt: null };
    result = await check();
  }
  return {
    allowed: result.allowed,
    nextResetAt: result.balance?.nextResetAt ?? null,
  };
}

function balanceAllows(
  balance: NonNullable<Customer["balances"][string]>,
  required: number,
): boolean {
  return balance.unlimited || balance.overageAllowed || balance.remaining >= required;
}

// Read-only check that a run may start a sandbox. The usage credit must last
// when the run uses Responder-funded models or the plan pays for sandbox time
// from it; machine hours must last on plans that include them. A balance
// whose plan bills usage past it does not stop the run.
export async function checkWorkAllowance(
  organizationId: string,
  options: { responderModels: boolean },
): Promise<WorkAllowance> {
  const open: WorkAllowance = {
    allowed: true,
    exhausted: null,
    machinesUseCredit: false,
    nextResetAt: null,
  };
  if (!billingIsEnabled()) return open;
  const client = getAutomationClientOrNull();
  if (!client) return open;
  const [customer, runBillingAccount] = await Promise.all([
    ensureAutomationPlan(client, organizationId),
    getRunBillingAccount(organizationId),
  ]);
  const runBilling = activeRunBilling(runBillingAccount, customer);
  if (runBilling) {
    // The run's price is charged to the per-run account, so only that
    // account decides whether it may start.
    const result = await client.check({
      customerId: runBilling.customerId,
      featureId: runBilling.featureId,
    });
    return {
      allowed: result.allowed,
      exhausted: result.allowed ? null : "usage_credit",
      machinesUseCredit: false,
      nextResetAt: result.balance?.nextResetAt ?? null,
      runBilling,
    };
  }
  if (customer.id === null) return open;

  const credit = customer.balances[AUTOMATION_INFERENCE_FEATURE_ID];
  const machineHours = customer.balances[MACHINE_HOURS_FEATURE_ID];
  const machinesUseCredit = !machineHours && sandboxTimeIsBilled();
  // Machine hours first: when both balances are used up, the workspace's own
  // model key would not let work start either.
  if (machineHours && !balanceAllows(machineHours, minimumMachineHours)) {
    return {
      allowed: false,
      exhausted: "machine_hours",
      machinesUseCredit,
      nextResetAt: machineHours.nextResetAt ?? null,
    };
  }
  if (
    (options.responderModels || machinesUseCredit) &&
    !(credit && balanceAllows(credit, automationMinimumBalanceDollars))
  ) {
    return {
      allowed: false,
      exhausted: "usage_credit",
      machinesUseCredit,
      nextResetAt: credit?.nextResetAt ?? null,
    };
  }
  return { ...open, machinesUseCredit };
}

// Short, so a plan change reaches settlement within a minute or two.
const machineHoursLookupLifetimeMs = 60_000;
const machineHoursLookups = new Map<string, { expiresAt: number; value: boolean }>();

// Whether the organization's plan meters sandbox time in machine hours rather
// than paying for it from the usage credit. Throws when Autumn cannot answer,
// so the caller retries rather than charging the wrong balance.
export async function organizationUsesMachineHours(organizationId: string): Promise<boolean> {
  const now = Date.now();
  const cached = machineHoursLookups.get(organizationId);
  if (cached && cached.expiresAt > now) return cached.value;
  for (const [key, entry] of machineHoursLookups) {
    if (entry.expiresAt <= now) machineHoursLookups.delete(key);
  }
  const customer = await getOrCreateCustomer(requireAutumnClient(), organizationId);
  if (customer.id === null) throw new Error("Autumn did not return the billing customer");
  const value = customer.balances[MACHINE_HOURS_FEATURE_ID] !== undefined;
  machineHoursLookups.set(organizationId, {
    expiresAt: now + machineHoursLookupLifetimeMs,
    value,
  });
  return value;
}

// A per-run account applies until the workspace moves to a paid plan. During
// an Autumn outage the plan is unknown and the account still applies.
function activeRunBilling(
  account: RunBillingAccount | null,
  customer: Customer,
): RunBillingAccount | null {
  if (!account) return null;
  const plan = automationPlanFromCustomer(customer).active;
  return plan && automationPlan(plan).price > 0 ? null : account;
}

const runBillingLookups = new Map<string, { expiresAt: number; value: RunBillingAccount | null }>();

// The workspace's per-run account while it applies. Brokered requests and
// usage reports read it, so it is cached as briefly as the machine hours
// lookup. Throws when Autumn cannot answer.
export async function organizationRunBilling(organizationId: string): Promise<RunBillingAccount | null> {
  if (!billingIsEnabled()) return null;
  const now = Date.now();
  const cached = runBillingLookups.get(organizationId);
  if (cached && cached.expiresAt > now) return cached.value;
  for (const [key, entry] of runBillingLookups) {
    if (entry.expiresAt <= now) runBillingLookups.delete(key);
  }
  const account = await getRunBillingAccount(organizationId);
  const value = account
    ? activeRunBilling(account, await getOrCreateCustomer(requireAutumnClient(), organizationId))
    : null;
  runBillingLookups.set(organizationId, { expiresAt: now + machineHoursLookupLifetimeMs, value });
  return value;
}

// Why the workspace may not save or enable an automation on this model, or
// null when it may. Throws when billing cannot be read, so the save fails
// rather than storing an automation that would not run.
export async function automationModelRefusal(
  organizationId: string,
  configuration: { model: string; modelProvider: string },
): Promise<string | null> {
  const account = await organizationRunBilling(organizationId);
  const planModel = usesPlanModel(configuration);
  if (!account) {
    return planModel ? "This workspace's plan does not provide a model. Choose a model." : null;
  }
  if (planModel) return null;
  return `This workspace's plan runs automations on the ${account.modelName} model. Choose it, or move to Pro or Team in billing settings to use other models.`;
}

// Counts one run against the per-run account. The run ID is the idempotency
// key, so a retry cannot count it twice.
export async function trackBilledRun(input: {
  account: RunBillingAccount;
  organizationId: string;
  runId: string;
}): Promise<void> {
  if (!billingIsEnabled()) return;
  try {
    await requireAutumnClient().track(
      {
        customerId: input.account.customerId,
        featureId: input.account.featureId,
        properties: { organizationId: input.organizationId, runId: input.runId },
        value: 1,
      },
      {
        headers: { "Idempotency-Key": `billed-run:${input.runId}` },
        timeoutMs: usageTrackTimeoutMs,
      },
    );
  } catch (error) {
    if (!hasStatus(error, 409)) throw error;
  }
}

function hasStatus(error: unknown, status: number): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    error.statusCode === status
  );
}

async function trackUsage(input: {
  featureId: string;
  idempotencyKey: string;
  organizationId: string;
  properties: Record<string, string>;
  value: number;
}): Promise<void> {
  if (!billingIsEnabled()) return;
  const client = requireAutumnClient();
  if (input.value === 0) return;
  // A workspace that pays per run is not charged for model or sandbox usage.
  if (await organizationRunBilling(input.organizationId)) return;
  try {
    await client.track(
      {
        customerId: input.organizationId,
        featureId: input.featureId,
        properties: input.properties,
        value: input.value,
      },
      {
        headers: { "Idempotency-Key": input.idempotencyKey },
        timeoutMs: usageTrackTimeoutMs,
      },
    );
  } catch (error) {
    if (!hasStatus(error, 409)) throw error;
  }
}

// Reports one charge against the usage credit. The idempotency key must be
// stable for the charged record, so a retry after an uncertain response
// cannot charge twice.
export async function trackUsageCharge(input: {
  chargeMicros: number;
  idempotencyKey: string;
  organizationId: string;
  properties: Record<string, string>;
}): Promise<void> {
  if (input.chargeMicros <= 0) return;
  await trackUsage({
    featureId: AUTOMATION_INFERENCE_FEATURE_ID,
    idempotencyKey: input.idempotencyKey,
    organizationId: input.organizationId,
    properties: input.properties,
    value: input.chargeMicros / 1_000_000,
  });
}

// Returns a reported charge to the usage credit. Autumn adds a negative
// value back to the balance. The idempotency key must differ from the
// charge's key and be stable for the credited record.
export async function creditUsageCharge(input: {
  chargeMicros: number;
  idempotencyKey: string;
  organizationId: string;
  properties: Record<string, string>;
}): Promise<void> {
  if (input.chargeMicros <= 0) return;
  await trackUsage({
    featureId: AUTOMATION_INFERENCE_FEATURE_ID,
    idempotencyKey: input.idempotencyKey,
    organizationId: input.organizationId,
    properties: input.properties,
    value: -input.chargeMicros / 1_000_000,
  });
}

// Reports sandbox time against the machine hours balance, with the same
// idempotency rule as usage charges.
export async function trackMachineHours(input: {
  hours: number;
  idempotencyKey: string;
  organizationId: string;
  properties: Record<string, string>;
}): Promise<void> {
  if (input.hours <= 0) return;
  await trackUsage({
    featureId: MACHINE_HOURS_FEATURE_ID,
    idempotencyKey: input.idempotencyKey,
    organizationId: input.organizationId,
    properties: input.properties,
    value: input.hours,
  });
}

// Returns reported sandbox time to the machine hours balance, with the same
// idempotency rule as usage credits.
export async function creditMachineHours(input: {
  hours: number;
  idempotencyKey: string;
  organizationId: string;
  properties: Record<string, string>;
}): Promise<void> {
  if (input.hours <= 0) return;
  await trackUsage({
    featureId: MACHINE_HOURS_FEATURE_ID,
    idempotencyKey: input.idempotencyKey,
    organizationId: input.organizationId,
    properties: input.properties,
    value: -input.hours,
  });
}

// Reports one model request. The usage row ID is the idempotency key.
export async function trackAutomationInferenceUsage(input: {
  costMicros: number;
  model: string;
  organizationId: string;
  runId: string;
  usageId: string;
}): Promise<void> {
  await trackUsageCharge({
    chargeMicros: input.costMicros,
    idempotencyKey: `automation-usage:${input.usageId}`,
    organizationId: input.organizationId,
    properties: { model: input.model, runId: input.runId },
  });
}

export async function changeAutomationPlan(
  organizationId: string,
  planId: AutomationPaidPlanId,
  successUrl: string,
  data?: BillingCustomerData,
): Promise<{ url: string | null }> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireAutumnClient();
  await ensureAutomationPlan(client, organizationId, data);
  const result = await client.billing.attach({
    customerId: organizationId,
    planId,
    redirectMode: "if_required",
    successUrl,
    checkoutSessionParams: businessCheckoutSessionParams,
  });
  return { url: result.paymentUrl ?? null };
}

// Paid automation plans end at the close of the billing period. The next
// allowance check then attaches the free automation plan again.
export async function cancelAutomationPlan(organizationId: string): Promise<boolean> {
  return updateAutomationPlanCancellation(organizationId, "cancel_end_of_cycle");
}

// Keeps the current paid plan after a cancellation was scheduled.
export async function resumeAutomationPlan(organizationId: string): Promise<boolean> {
  return updateAutomationPlanCancellation(organizationId, "uncancel");
}

async function updateAutomationPlanCancellation(
  organizationId: string,
  cancelAction: "cancel_end_of_cycle" | "uncancel",
): Promise<boolean> {
  if (!billingIsEnabled()) throw new Error("Billing is disabled");
  const client = requireAutumnClient();
  const customer = await getOrCreateCustomer(client, organizationId);
  const planId = automationPlanFromCustomer(customer).active;
  if (!planId || automationPlan(planId).price === 0) return false;
  await client.billing.update({ cancelAction, customerId: organizationId, planId });
  return true;
}
