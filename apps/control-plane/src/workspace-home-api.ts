import { apiErrorMessage } from "./agents-api";

// Home, Billing, and Telemetry setup read these; see server/telemetry/home-routes.ts.

export type SetupFacts = {
  alert: boolean;
  dashboard: boolean;
  // Null when Superlog couldn't check.
  production: boolean | null;
  send: boolean;
  slack: boolean;
};

export type WorkspaceHome = {
  setup: { dismissed: boolean; facts: SetupFacts | null };
  status: { lastSeenAt: string | null; services: number } | null;
};

export type TelemetrySignal = "logs" | "metrics" | "traces";

export type TelemetrySpendSummary = {
  daily: Array<{ cumulative: number; day: string }>;
  daysInMonth: number;
  forecast: number | null;
  month: string;
  signals: Record<TelemetrySignal, { bytes: number; cost: number; gb: number }>;
  telemetryCost: number;
  totalBytes: number;
  totalCost: number;
};

export type TelemetryPlan = {
  currentPeriodEnd: number | null;
  startedAt: number | null;
  status: "none" | "trialing" | "active" | "canceling";
  trialEndsAt: number | null;
};

export type TelemetryUsage = {
  account: {
    card: { brand: string; last4: string } | null;
    invoices: Array<{ createdAt: number; currency: string; id: string; status: string; total: number; url: string | null }>;
    plan: TelemetryPlan;
  } | null;
  // The billing provider could not be read, so the plan is unknown.
  accountUnavailable: boolean;
  billingEnabled: boolean;
  canManage: boolean;
  // When the free week without a card ends or ended, while the workspace has
  // no plan. Only Freebuff instant-setup workspaces have one.
  cardlessEndsAt: string | null;
  metered: boolean;
  pricePerGb: number;
  spendLimitCents: number | null;
  summary: TelemetrySpendSummary;
  trialDays: number;
};

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json().catch(() => null)) as T | null;
  if (!response.ok) throw new Error(apiErrorMessage(body, response.status));
  return body as T;
}

function send(method: string, body?: unknown): RequestInit {
  return body === undefined
    ? { method }
    : { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method };
}

export function fetchWorkspaceHome(): Promise<WorkspaceHome> {
  return json("/api/telemetry/home");
}

export function dismissSetup(): Promise<{ dismissed: boolean }> {
  return json("/api/telemetry/home/setup/dismiss", send("POST"));
}

export function fetchTelemetryUsage(month?: string): Promise<TelemetryUsage> {
  return json(`/api/telemetry/usage${month ? `?month=${encodeURIComponent(month)}` : ""}`);
}

export function saveSpendLimit(monthlyDollars: number | null): Promise<{ spendLimitCents: number | null }> {
  return json("/api/telemetry/usage/spend-limit", send("PUT", { monthlyDollars }));
}

export function cancelTelemetryPlan(): Promise<{ canceled: boolean }> {
  return json("/api/telemetry/usage/cancel", send("POST"));
}

export function resumeTelemetryPlan(): Promise<{ resumed: boolean }> {
  return json("/api/telemetry/usage/resume", send("POST"));
}

// Opens checkout to add a card to a workspace billed per GB. Null when the
// plan is already active or billing is off.
export function startCardCheckout(): Promise<{ url: string | null }> {
  return json("/api/mcp-signup/trial", send("POST", {}));
}

// The trial's checkout from Telemetry setup, which returns to its next step.
export function startTelemetryCheckout(source: string): Promise<{ url: string | null }> {
  return json("/api/mcp-signup/trial", send("POST", { flow: "onboarding", source }));
}

export type TelemetryArrival = { lastSeenAt: string; logs: number; metrics: number; name: string; traces: number };

// The services that sent telemetry in the last day.
export function fetchTelemetryArrivals(): Promise<{ services: TelemetryArrival[] }> {
  return json("/api/telemetry/arrivals");
}
