import type { Customer } from "autumn-js";
import { AUTOMATION_PAID_PLANS, getAutumnClient, getOrCreateCustomer, LEGACY_AUTOMATION_PLANS, PAYG_PLAN_ID, type BillingCustomerData } from "./autumn.js";
import { customerCard, TELEMETRY_PAYG_PLAN_ID } from "./telemetry-billing.js";

// What a workspace's plans share: one card, one billing email, and the
// invoices of every plan. Signal and Telemetry are separate plans on the same
// billing customer, each invoiced on its own date.

export type WorkspaceInvoice = {
  createdAt: number;
  currency: string;
  id: string;
  // What the invoice is for, such as "Telemetry" or "Signal Pro".
  product: string;
  status: string;
  total: number;
  url: string | null;
};

export type WorkspaceBillingAccount = {
  card: { brand: string; last4: string } | null;
  email: string | null;
  invoices: WorkspaceInvoice[];
};

const productNames = new Map<string, string>([
  [TELEMETRY_PAYG_PLAN_ID, "Telemetry"],
  // The hosted Signal service owns these plans. Team kept its first ID.
  ["signal_pro", "Signal Pro"],
  ["signal_max", "Signal Team"],
  [PAYG_PLAN_ID, "Investigations"],
  ...AUTOMATION_PAID_PLANS.map((plan): [string, string] => [plan.id, `Automations ${plan.name}`]),
  // Named by their price, which the invoice shows.
  ...LEGACY_AUTOMATION_PLANS.map((plan): [string, string] => [plan.id, "Automations"]),
]);

export function invoiceProduct(planIds: readonly string[]): string {
  const names = [...new Set(planIds.map((id) => productNames.get(id)).filter((name) => name !== undefined))];
  return names.length > 0 ? names.join(" and ") : "Superlog";
}

const invoiceLimit = 24;

export async function workspaceBillingAccount(
  organizationId: string,
  data: BillingCustomerData = {},
): Promise<WorkspaceBillingAccount> {
  const client = getAutumnClient();
  if (!client) throw new Error("Autumn billing is not configured");
  // The member's email and name are used only if this read creates the
  // customer.
  await getOrCreateCustomer(client, organizationId, data);
  const customer = await client.customers.get({ customerId: organizationId, expand: ["payment_method", "invoices"] });
  const full = customer as unknown as Customer & {
    invoices?: Array<{ createdAt: number; currency: string; hostedInvoiceUrl?: string | null; planIds: string[]; status: string; stripeId: string; total: number }>;
    paymentMethod?: unknown;
  };
  return {
    card: customerCard(full.paymentMethod),
    email: full.email ?? null,
    // Starting a trial makes an invoice for nothing, which would only be noise.
    invoices: (full.invoices ?? [])
      .filter((invoice) => invoice.total !== 0)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, invoiceLimit)
      .map((invoice) => ({
        createdAt: invoice.createdAt,
        currency: invoice.currency,
        id: invoice.stripeId,
        product: invoiceProduct(invoice.planIds),
        status: invoice.status,
        total: invoice.total,
        url: invoice.hostedInvoiceUrl ?? null,
      })),
  };
}
