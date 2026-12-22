import { apiErrorMessage } from "./agents-api";

// The card, billing email, and invoices every plan of a workspace shares;
// see packages/core/src/billing/workspace-account.ts.

export type BillingInvoice = {
  createdAt: number;
  currency: string;
  id: string;
  product: string;
  status: string;
  total: number;
  url: string | null;
};

export type BillingAccount = {
  // Null where the deployment does not bill.
  account: { card: { brand: string; last4: string } | null; email: string | null; invoices: BillingInvoice[] } | null;
  billingEnabled: boolean;
  canManage: boolean;
};

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json().catch(() => null)) as T | null;
  if (!response.ok || !body) throw new Error(apiErrorMessage(body, response.status));
  return body;
}

export function fetchBillingAccount(): Promise<BillingAccount> {
  return json("/api/billing/account");
}

export function openBillingPortal(): Promise<{ url: string }> {
  return json("/api/billing/portal", { method: "POST" });
}
