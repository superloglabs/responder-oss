import { Hono } from "hono";
import { z } from "zod";
import { billingIsEnabled, createBillingPortal } from "../../../../packages/core/src/billing/autumn.js";
import {
  cancelTelemetryPlan,
  resumeTelemetryPlan,
  TELEMETRY_PRICE_PER_GB,
  TELEMETRY_TRIAL_DAYS,
  telemetryBillingAccount,
} from "../../../../packages/core/src/billing/telemetry-billing.js";
import { monthKey, monthWindow, telemetrySpendSummary } from "../../../../packages/core/src/billing/telemetry-spend.js";
import { listOrganizationIntegrationAccounts } from "../../../../packages/core/src/db/integrations.js";
import { telemetryCardlessTrialEnd } from "../../../../packages/core/src/db/telemetry-cardless-trials.js";
import { organizationHasCapability } from "../../../../packages/core/src/db/organization-capabilities.js";
import { listTelemetryAlerts } from "../../../../packages/core/src/db/telemetry-alerts.js";
import { listTelemetryDashboards } from "../../../../packages/core/src/db/telemetry-dashboards.js";
import { listTelemetryIngestKeys } from "../../../../packages/core/src/db/telemetry-ingest-keys.js";
import { listTelemetrySources } from "../../../../packages/core/src/db/telemetry-sources.js";
import {
  dismissTelemetrySetup,
  getTelemetryWorkspaceSettings,
  setTelemetrySpendLimit,
  telemetryUsageByDay,
} from "../../../../packages/core/src/db/telemetry-workspace-settings.js";
import { getTelemetryClient, type TelemetryClient } from "../../../../packages/core/src/telemetry/client.js";
import { rollupAvailable } from "../../../../packages/core/src/telemetry/query.js";
import { controlPlaneBaseUrl } from "../integrations/urls.js";
import { getActiveTenant } from "../tenant.js";
import { limitedTelemetryClient } from "../workspace-limits.js";

// Home and the Telemetry part of billing for a workspace with telemetry: what arrived,
// how far setup got, and what telemetry costs this month.

type Tenant = { ok: true; organizationId: string; role: string; user: { email: string; id: string; name: string } };

export type HomeRouteDependencies = {
  account: typeof telemetryBillingAccount;
  arrivals: (organizationId: string) => Promise<ServiceArrival[]>;
  cardlessEnd: typeof telemetryCardlessTrialEnd;
  billingEnabled: () => boolean;
  cancelPlan: typeof cancelTelemetryPlan;
  dismissSetup: typeof dismissTelemetrySetup;
  hasCapability: typeof organizationHasCapability;
  now: () => Date;
  portal: typeof createBillingPortal;
  resumePlan: typeof resumeTelemetryPlan;
  settings: typeof getTelemetryWorkspaceSettings;
  setupFacts: (organizationId: string) => Promise<SetupFacts>;
  setSpendLimit: typeof setTelemetrySpendLimit;
  status: (organizationId: string) => Promise<TelemetryStatus>;
  tenant: (headers: Headers) => Promise<Tenant | { error: string; ok: false; status: 401 | 403 | 409 }>;
  usage: typeof telemetryUsageByDay;
};

export type SetupFacts = {
  alert: boolean;
  dashboard: boolean;
  production: boolean | null;
  send: boolean;
  slack: boolean;
};

export type TelemetryStatus = { lastSeenAt: string | null; services: number };

// Environments that don't count as a deployment.
const localEnvironments = new Set(["", "dev", "development", "local", "localhost", "test"]);

export function isDeployedEnvironment(environment: string): boolean {
  return !localEnvironments.has(environment.trim().toLowerCase());
}

function workspaceClient(organizationId: string): TelemetryClient | null {
  const client = getTelemetryClient();
  return client ? limitedTelemetryClient(client, organizationId) : null;
}

const METRIC_TABLES = [
  "otel_metrics_gauge",
  "otel_metrics_sum",
  "otel_metrics_histogram",
  "otel_metrics_exp_histogram",
  "otel_metrics_summary",
] as const;

type SeenRow = { last_seen: string; rows: string | number; services: string[] };

async function seen(client: TelemetryClient, query: string, organizationId: string): Promise<SeenRow | null> {
  const result = await client.query({
    clickhouse_settings: { max_execution_time: 5 },
    format: "JSONEachRow",
    query_params: { organizationId },
    query,
  });
  const [row] = (await result.json()) as SeenRow[];
  return row && Number(row.rows) > 0 ? row : null;
}

// Services that sent logs, spans, or metrics in the last day, and the latest
// minute any did. Logs and spans come from the per-minute rollup. Metrics
// are not in it, so each metric table is read too, scoped by the
// superlog.project_id resource attribute like the shared metric queries:
// the collector's metric tables have no SuperlogProjectId column. A metric
// table that is missing or slow is skipped.
export async function telemetryStatusFrom(client: TelemetryClient, organizationId: string): Promise<TelemetryStatus> {
  const events = (async () => {
    if (!(await rollupAvailable(client))) return null;
    return seen(client, `
      SELECT groupUniqArray(service) AS services, toString(max(minute)) AS last_seen, count() AS rows
      FROM events_per_minute
      WHERE project_id = {organizationId:String} AND signal IN ('logs', 'traces') AND minute >= now() - INTERVAL 1 DAY
    `, organizationId);
  })();
  const metrics = METRIC_TABLES.map((table) => seen(client, `
      SELECT groupUniqArray(ServiceName) AS services, toString(toDateTime(max(TimeUnix))) AS last_seen, count() AS rows
      FROM ${table}
      WHERE ResourceAttributes['superlog.project_id'] = {organizationId:String} AND TimeUnix >= now() - INTERVAL 1 DAY
    `, organizationId).catch(() => null));
  const rows = (await Promise.all([events, ...metrics])).filter((row): row is SeenRow => row !== null);
  if (rows.length === 0) return { lastSeenAt: null, services: 0 };
  const lastSeen = rows.map((row) => row.last_seen).sort().at(-1)!;
  return {
    lastSeenAt: `${lastSeen.replace(" ", "T")}Z`,
    services: new Set(rows.flatMap((row) => row.services)).size,
  };
}

export type ServiceArrival = {
  lastSeenAt: string;
  logs: number;
  metrics: number;
  name: string;
  traces: number;
};

type ArrivalRow = { c: string | number; last_seen: string; service: string; signal: "logs" | "metrics" | "traces" };

const arrivalLimit = 200;

// What each service sent in the last day, by signal, so a person moving
// services can check that every one of them arrived. Reads the same tables as
// telemetryStatusFrom. Services are listed by name, so rows stay in place
// while the page refreshes.
export async function telemetryArrivalsFrom(client: TelemetryClient, organizationId: string): Promise<ServiceArrival[]> {
  const read = async (query: string): Promise<ArrivalRow[]> => {
    const result = await client.query({
      clickhouse_settings: { max_execution_time: 5 },
      format: "JSONEachRow",
      query_params: { organizationId },
      query,
    });
    return (await result.json()) as ArrivalRow[];
  };
  const events = rollupAvailable(client).then((available) => available
    ? read(`
      SELECT service, signal, sum(c) AS c, toString(max(minute)) AS last_seen
      FROM events_per_minute
      WHERE project_id = {organizationId:String} AND signal IN ('logs', 'traces') AND minute >= now() - INTERVAL 1 DAY
      GROUP BY service, signal
      ORDER BY service
      LIMIT 2000
    `)
    : []);
  const metrics = METRIC_TABLES.map((table) => read(`
      SELECT ServiceName AS service, 'metrics' AS signal, count() AS c, toString(toDateTime(max(TimeUnix))) AS last_seen
      FROM ${table}
      WHERE ResourceAttributes['superlog.project_id'] = {organizationId:String} AND TimeUnix >= now() - INTERVAL 1 DAY
      GROUP BY service
      ORDER BY service
      LIMIT 2000
    `).catch((): ArrivalRow[] => []));
  const services = new Map<string, ServiceArrival>();
  for (const row of (await Promise.all([events, ...metrics])).flat()) {
    const name = row.service || "unknown_service";
    const lastSeenAt = `${row.last_seen.replace(" ", "T")}Z`;
    const service = services.get(name) ?? { lastSeenAt, logs: 0, metrics: 0, name, traces: 0 };
    service[row.signal] += Number(row.c);
    if (lastSeenAt > service.lastSeenAt) service.lastSeenAt = lastSeenAt;
    services.set(name, service);
  }
  return [...services.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, arrivalLimit);
}

async function telemetryArrivals(organizationId: string): Promise<ServiceArrival[]> {
  const client = workspaceClient(organizationId);
  return client ? telemetryArrivalsFrom(client, organizationId) : [];
}

async function telemetryStatus(organizationId: string): Promise<TelemetryStatus> {
  const client = workspaceClient(organizationId);
  return client ? telemetryStatusFrom(client, organizationId) : { lastSeenAt: null, services: 0 };
}

// Whether spans from a deployed environment arrived in the last day. Null
// when the check could not run.
async function sentFromDeployment(organizationId: string): Promise<boolean | null> {
  const client = workspaceClient(organizationId);
  if (!client) return null;
  try {
    const result = await client.query({
      clickhouse_settings: { max_execution_time: 5 },
      format: "JSONEachRow",
      query_params: { organizationId },
      query: `
        SELECT DISTINCT if(ResourceAttributes['deployment.environment.name'] != '',
          ResourceAttributes['deployment.environment.name'],
          ResourceAttributes['deployment.environment']) AS environment
        FROM otel_traces
        WHERE SuperlogProjectId = {organizationId:String} AND Timestamp >= now() - INTERVAL 1 DAY
        LIMIT 50
      `,
    });
    const rows = (await result.json()) as Array<{ environment: string }>;
    return rows.some((row) => isDeployedEnvironment(row.environment));
  } catch {
    return null;
  }
}

async function setupFacts(organizationId: string): Promise<SetupFacts> {
  const [keys, sources, dashboards, alerts, accounts, production] = await Promise.all([
    listTelemetryIngestKeys(organizationId),
    listTelemetrySources(organizationId),
    listTelemetryDashboards(organizationId),
    listTelemetryAlerts(organizationId),
    listOrganizationIntegrationAccounts(organizationId),
    sentFromDeployment(organizationId),
  ]);
  return {
    alert: alerts.length > 0,
    dashboard: dashboards.length > 0,
    production,
    send: keys.some((key) => key.lastUsedAt !== null) || sources.length > 0,
    slack: accounts.some((account) => account.provider === "slack" && account.status === "connected"),
  };
}

const defaultDependencies: HomeRouteDependencies = {
  account: telemetryBillingAccount,
  arrivals: telemetryArrivals,
  billingEnabled: billingIsEnabled,
  cardlessEnd: telemetryCardlessTrialEnd,
  cancelPlan: cancelTelemetryPlan,
  dismissSetup: dismissTelemetrySetup,
  hasCapability: organizationHasCapability,
  now: () => new Date(),
  portal: createBillingPortal,
  resumePlan: resumeTelemetryPlan,
  settings: getTelemetryWorkspaceSettings,
  setupFacts,
  setSpendLimit: setTelemetrySpendLimit,
  status: telemetryStatus,
  tenant: getActiveTenant,
  usage: telemetryUsageByDay,
};

function isAdmin(role: string): boolean {
  return role.split(",").some((value) => ["owner", "admin"].includes(value.trim()));
}

const spendLimitSchema = z.object({
  monthlyDollars: z.number().positive().max(1_000_000).nullable(),
});

export function createHomeRoutes(overrides: Partial<HomeRouteDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };

  async function access(headers: Headers): Promise<Tenant | { error: string; ok: false; status: 401 | 403 | 404 | 409 }> {
    const tenant = await dependencies.tenant(headers);
    if (tenant.ok === false) return tenant;
    if (!(await dependencies.hasCapability(tenant.organizationId, "telemetry"))) {
      return { error: "Not found", ok: false, status: 404 };
    }
    return tenant;
  }

  async function admin(headers: Headers): Promise<Tenant | { error: string; ok: false; status: 401 | 403 | 404 | 409 }> {
    const tenant = await access(headers);
    if (tenant.ok === false) return tenant;
    if (!isAdmin(tenant.role)) return { error: "Only workspace owners and admins can change billing", ok: false, status: 403 };
    return tenant;
  }

  return new Hono()
    .get("/home", async (context) => {
      const tenant = await access(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      const [settings, facts, status] = await Promise.all([
        dependencies.settings(tenant.organizationId),
        dependencies.setupFacts(tenant.organizationId).catch(() => null),
        dependencies.status(tenant.organizationId).catch(() => null),
      ]);
      return context.json({
        setup: { dismissed: settings.setupDismissedAt !== null, facts },
        status,
      });
    })
    // The services that sent telemetry in the last day, for setup to show
    // what has arrived.
    .get("/arrivals", async (context) => {
      const tenant = await access(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      try {
        return context.json({ services: await dependencies.arrivals(tenant.organizationId) });
      } catch (error) {
        console.error(JSON.stringify({
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "telemetry_arrivals_failed",
          organizationId: tenant.organizationId,
        }));
        return context.json({ error: "Could not check for new data" }, 502);
      }
    })
    .post("/home/setup/dismiss", async (context) => {
      const tenant = await access(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      await dependencies.dismissSetup(tenant.organizationId, tenant.user.id);
      return context.json({ dismissed: true });
    })
    .get("/usage", async (context) => {
      const tenant = await access(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      const now = dependencies.now();
      const month = context.req.query("month") ?? monthKey(now);
      const window = monthWindow(month);
      if (!window) return context.json({ error: "Choose a month as YYYY-MM" }, 400);
      const metered = await dependencies.hasCapability(tenant.organizationId, "telemetry_payg");
      const billingEnabled = dependencies.billingEnabled();
      const [rows, settings, cardlessEnd, account] = await Promise.all([
        dependencies.usage(tenant.organizationId, window.from, window.to),
        dependencies.settings(tenant.organizationId),
        metered && billingEnabled
          ? dependencies.cardlessEnd(tenant.organizationId).catch(() => null)
          : Promise.resolve(null),
        metered && billingEnabled
          ? dependencies.account(tenant.organizationId, { email: tenant.user.email, name: tenant.user.name }).then(
            (value) => ({ unavailable: false, value }),
            (error: unknown) => {
              console.error(JSON.stringify({
                errorMessage: error instanceof Error ? error.message : String(error),
                event: "telemetry_billing_account_failed",
                organizationId: tenant.organizationId,
              }));
              return { unavailable: true, value: null };
            },
          )
          : Promise.resolve({ unavailable: false, value: null }),
      ]);
      const summary = telemetrySpendSummary({ month, now, pricePerGb: TELEMETRY_PRICE_PER_GB, rows });
      return context.json({
        account: account.value,
        // The billing provider could not be read; the plan is unknown.
        accountUnavailable: account.unavailable,
        billingEnabled,
        canManage: isAdmin(tenant.role),
        // When the workspace's free week without a card ends or ended, while
        // it has no plan. Freebuff instant setup workspaces have one.
        cardlessEndsAt: cardlessEnd && account.value?.plan.status === "none" ? cardlessEnd.toISOString() : null,
        metered,
        pricePerGb: TELEMETRY_PRICE_PER_GB,
        spendLimitCents: settings.spendLimitCents,
        summary,
        trialDays: TELEMETRY_TRIAL_DAYS,
      });
    })
    .put("/usage/spend-limit", async (context) => {
      const tenant = await admin(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      const body = spendLimitSchema.safeParse(await context.req.json().catch(() => null));
      if (!body.success) return context.json({ error: "Enter a monthly limit in dollars" }, 400);
      const spendLimitCents = body.data.monthlyDollars === null ? null : Math.round(body.data.monthlyDollars * 100);
      await dependencies.setSpendLimit({ organizationId: tenant.organizationId, spendLimitCents, updatedBy: tenant.user.id });
      return context.json({ spendLimitCents });
    })
    .post("/usage/cancel", async (context) => {
      const tenant = await admin(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      if (!dependencies.billingEnabled()) return context.json({ error: "Billing is off" }, 409);
      const canceled = await dependencies.cancelPlan(tenant.organizationId);
      return canceled ? context.json({ canceled }) : context.json({ error: "There is no plan to cancel" }, 409);
    })
    .post("/usage/resume", async (context) => {
      const tenant = await admin(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      if (!dependencies.billingEnabled()) return context.json({ error: "Billing is off" }, 409);
      const resumed = await dependencies.resumePlan(tenant.organizationId);
      return resumed ? context.json({ resumed }) : context.json({ error: "There is no plan to keep" }, 409);
    })
    .post("/usage/portal", async (context) => {
      const tenant = await admin(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      if (!dependencies.billingEnabled()) return context.json({ error: "Billing is off" }, 409);
      const url = await dependencies.portal(tenant.organizationId, new URL("/settings/billing", controlPlaneBaseUrl()).toString());
      return context.json({ url });
    });
}
