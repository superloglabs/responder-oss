import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { Hono } from "hono";
import { billingIsEnabled } from "../../../packages/core/src/billing/autumn.js";
import {
  createTelemetryTrialCheckout,
  telemetryBillingStatus,
  telemetryPlanStarted,
} from "../../../packages/core/src/billing/telemetry-billing.js";
import {
  deleteNewOrganization,
  listMemberOrganizationsWithCapability,
  offeredWorkspaceProducts,
  organizationHasCapability,
  setOrganizationCapability,
  withSignupLock,
} from "../../../packages/core/src/db/organization-capabilities.js";
import type { OrganizationCapability } from "../../../packages/core/src/db/schema.js";
import { getAuth } from "./auth.js";
import { workspaceHasSignalPlan, type SignalCaller } from "./signal-extension.js";
import { getActiveTenant, type ActiveTenantResult } from "./tenant.js";

// Sign-up from an MCP client. The OAuth page creates the person's workspace
// here instead of through Better Auth's organization endpoint, so the server
// can tell it came from an MCP client's sign-in: the request carries the
// page's signed authorization query, which only this server can sign and
// which expires with the authorization request. Such a workspace gets
// telemetry with dashboards and alerts, billed per GB after a trial that
// needs a card; until the trial starts, ingest refuses its telemetry.
//
// Anyone can reach the page by registering an MCP client, so the signature
// proves only that the workspace was made during an MCP sign-in, which is
// the case these capabilities are for. It grants nothing a person could not
// get by connecting an MCP client.
//
// The web agent sign-up (/telemetry/start) creates the same workspace
// without an OAuth request: it ends with a prompt holding an ingest key for
// the person's coding agent. It needs no proof of where it came from, since
// the capabilities only bill: ingest refuses the workspace's telemetry until
// its trial, which needs a card, has started. Where billing is off, nothing
// is charged anyway.

// telemetry_payg comes first: a workspace must never hold telemetry without
// the billing that pays for it.
export const mcpSignupCapabilities = [
  "telemetry_payg",
  "telemetry",
  "dashboards",
  "alerts",
  "signal",
] as const satisfies readonly OrganizationCapability[];

type ActiveTenant = Extract<ActiveTenantResult, { ok: true }>;

export type McpSignupRouteDependencies = {
  billingEnabled: () => boolean;
  createCheckout: typeof createTelemetryTrialCheckout;
  createOrganization: (input: { headers: Headers; name: string; slug: string }) => Promise<{ id: string }>;
  deleteOrganization: (organizationId: string) => Promise<void>;
  getTenant: (headers: Headers) => Promise<ActiveTenantResult>;
  getUserId: (headers: Headers) => Promise<string | null>;
  grantCapability: typeof setOrganizationCapability;
  hasCapability: typeof organizationHasCapability;
  // Whether this deployment lets a workspace turn Telemetry on by itself.
  offersTelemetry: () => boolean;
  // The person's workspaces that are billed per GB.
  paygWorkspaces: (userId: string) => Promise<Array<{ id: string; name: string }>>;
  // Whether the workspace pays for Signal.
  signalPlan: (caller: SignalCaller) => Promise<boolean>;
  // Whether a workspace without the per-GB capability has the plan already.
  planStarted: typeof telemetryPlanStarted;
  status: typeof telemetryBillingStatus;
  verifyQuery: (query: string) => Promise<boolean>;
  // Runs `run` while holding a lock for this person, so their concurrent
  // sign-ups check for a pending trial and create the workspace one at a time.
  withPersonLock: <T>(userId: string, run: () => Promise<T>) => Promise<T>;
};

const defaultDependencies: McpSignupRouteDependencies = {
  billingEnabled: billingIsEnabled,
  createCheckout: createTelemetryTrialCheckout,
  async createOrganization({ headers, name, slug }) {
    const created = await getAuth().api.createOrganization({ body: { name, slug }, headers });
    if (!created?.id) throw new Error("Organization was not created");
    return { id: created.id };
  },
  deleteOrganization: deleteNewOrganization,
  getTenant: getActiveTenant,
  async getUserId(headers) {
    const session = await getAuth().api.getSession({ headers });
    return session?.user.id ?? null;
  },
  grantCapability: setOrganizationCapability,
  hasCapability: organizationHasCapability,
  offersTelemetry: () => offeredWorkspaceProducts()?.telemetry.includes("telemetry_payg") ?? false,
  paygWorkspaces: (userId) => listMemberOrganizationsWithCapability(userId, "telemetry_payg"),
  signalPlan: (caller) => workspaceHasSignalPlan(caller),
  planStarted: telemetryPlanStarted,
  status: telemetryBillingStatus,
  async verifyQuery(query) {
    const secret = process.env.BETTER_AUTH_SECRET;
    if (!secret) return false;
    return verifyOAuthQueryParams(query, secret).catch(() => false);
  },
  withPersonLock: withSignupLock,
};

function isWorkspaceAdmin(role: string): boolean {
  return role.split(",").some((value) => ["owner", "admin"].includes(value.trim()));
}

// Checkout returns to the app's own origin, never to one from the request.
function appUrl(requestUrl: string, path: string): string {
  const configured = process.env.BETTER_AUTH_URL;
  const origin = configured ? new URL(configured).origin : new URL(requestUrl).origin;
  return new URL(path, origin).toString();
}

const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// An Add telemetry source page, such as /telemetry/setup/opentelemetry.
const sourcePattern = /^[a-z]{1,32}$/u;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
// A slug is the name's letters and digits plus a 37-character unique suffix.
const maximumSlugLength = 140;

function errorMessage(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const body = (error as { body?: { message?: unknown } }).body;
  if (typeof body?.message === "string") return body.message;
  return null;
}

export function createMcpSignupRoutes(overrides: Partial<McpSignupRouteDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };

  // How the workspace is billed for telemetry. `payg` has the per-GB
  // capability. `offered` doesn't have Telemetry yet and can add it: it
  // starts the trial first, and the capability follows (product-routes.ts).
  async function telemetryAccess(organizationId: string): Promise<"payg" | "offered" | null> {
    if (await dependencies.hasCapability(organizationId, "telemetry_payg")) return "payg";
    if (!dependencies.offersTelemetry()) return null;
    return (await dependencies.hasCapability(organizationId, "telemetry")) ? null : "offered";
  }

  async function adminTenant(headers: Headers): Promise<
    { ok: true; tenant: ActiveTenant } | { ok: false; error: string; status: 401 | 403 | 404 | 409 }
  > {
    const tenant = await dependencies.getTenant(headers);
    if (tenant.ok === false) return tenant;
    if (!isWorkspaceAdmin(tenant.role)) {
      return { ok: false, error: "Only workspace owners and admins can start the trial", status: 403 };
    }
    if ((await telemetryAccess(tenant.organizationId)) === null) {
      return { ok: false, error: "Not found", status: 404 };
    }
    return { ok: true, tenant };
  }

  return new Hono()
    // Creates the workspace and grants it the MCP sign-up capabilities.
    .post("/workspace", async (context) => {
      const userId = await dependencies.getUserId(context.req.raw.headers);
      if (!userId) return context.json({ error: "Unauthorized" }, 401);
      const body = (await context.req.json().catch(() => null)) as
        | { flow?: unknown; name?: unknown; oauthQuery?: unknown; slug?: unknown }
        | null;
      const web = body?.flow === "web";
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      const slug = typeof body?.slug === "string" ? body.slug : "";
      const oauthQuery = typeof body?.oauthQuery === "string" ? body.oauthQuery : "";
      if (name.length < 2 || name.length > 100 || !slugPattern.test(slug) || slug.length > maximumSlugLength) {
        return context.json({ error: "Use at least two characters, including a letter or number" }, 400);
      }
      if (!web && (!oauthQuery || !(await dependencies.verifyQuery(oauthQuery)))) {
        return context.json({ error: "This sign-in link has expired. Connect Superlog again from your MCP client." }, 400);
      }
      // The pending-trial check and the creation run under one lock per
      // person, so two sign-ups at once can't both pass the check.
      type Outcome = { response: Response } | { organizationId: string };
      const respond = (body: unknown, status: 400 | 409 | 500 | 502): Outcome =>
        ({ response: context.json(body, status) });
      const outcome = await dependencies.withPersonLock(userId, async (): Promise<Outcome> => {
        // One trial at a time: while one of the person's per-GB workspaces has
        // not started its trial, they finish that one instead of making more.
        if (dependencies.billingEnabled()) {
          for (const workspace of await dependencies.paygWorkspaces(userId)) {
            if (!(await dependencies.status(workspace.id)).active) {
              return respond({
                code: "trial_not_started",
                error: `Start the free trial for ${workspace.name} first, or use that workspace.`,
                workspace,
              }, 409);
            }
          }
        }
        let organizationId: string;
        try {
          ({ id: organizationId } = await dependencies.createOrganization({
            headers: context.req.raw.headers,
            name,
            slug,
          }));
        } catch (error) {
          const message = errorMessage(error);
          if (message) return respond({ error: message }, 400);
          console.error("Unable to create the workspace", error);
          return respond({ error: "Could not create the workspace. Try again." }, 500);
        }
        try {
          for (const capability of mcpSignupCapabilities) {
            await dependencies.grantCapability({ capability, enabled: true, organizationId, updatedBy: userId });
          }
          // This sign-up already chose what the workspace does.
          await dependencies.grantCapability({ capability: "onboarding", enabled: false, organizationId, updatedBy: userId });
        } catch (error) {
          console.error(JSON.stringify({
            errorCode: error instanceof Error ? error.constructor.name : "unknown",
            event: "mcp_signup_capability_grant_failed",
            organizationId,
          }));
          // Without its billing the workspace must not stay half set up; a
          // retry creates a new one.
          await dependencies.deleteOrganization(organizationId).catch((cause: unknown) => {
            console.error(JSON.stringify({
              errorCode: cause instanceof Error ? cause.constructor.name : "unknown",
              event: "mcp_signup_workspace_cleanup_failed",
              organizationId,
            }));
          });
          return respond({ error: "Could not set up the workspace. Try again." }, 502);
        }
        return { organizationId };
      });
      if ("response" in outcome) return outcome.response;
      const { organizationId } = outcome;
      console.info(JSON.stringify({
        event: web ? "agent_signup_workspace_created" : "mcp_signup_workspace_created",
        organizationId,
      }));
      return context.json({ id: organizationId, trialRequired: dependencies.billingEnabled() }, 201);
    })
    // Whether the active workspace still needs to start its trial. With
    // `?signal=1`, while it hasn't, `signalPlan` also says whether it pays
    // for Signal: such a workspace connects an MCP client without the trial,
    // for Signal's tools, and still needs the trial to send telemetry.
    .get("/trial", async (context) => {
      const askSignal = context.req.query("signal") === "1";
      const tenant = await dependencies.getTenant(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      const telemetry = await telemetryAccess(tenant.organizationId);
      // A workspace without Telemetry connects an MCP client as it is; only
      // turning Telemetry on asks it for the trial.
      if (telemetry === null || (telemetry === "offered" && askSignal)) return context.json({ error: "Not found" }, 404);
      const canStart = isWorkspaceAdmin(tenant.role);
      if (!dependencies.billingEnabled()) {
        return context.json({ active: true, billingEnabled: false, canStart, cardlessEndsAt: null, trialEndsAt: null });
      }
      try {
        if (telemetry === "offered") {
          const active = await dependencies.planStarted(tenant.organizationId);
          return context.json({ active, billingEnabled: true, canStart, cardlessEndsAt: null, trialEndsAt: null });
        }
        const status = await dependencies.status(tenant.organizationId);
        const signalPlan = !askSignal || status.active
          ? undefined
          : await dependencies.signalPlan({
            organizationId: tenant.organizationId,
            role: tenant.role,
            userId: tenant.user.id,
          }).catch((error: unknown) => {
            // Without an answer, the page asks for the trial.
            console.error(JSON.stringify({
              errorMessage: error instanceof Error ? error.message : String(error),
              event: "mcp_signup_signal_plan_check_failed",
              organizationId: tenant.organizationId,
            }));
            return false;
          });
        return context.json({
          active: status.active,
          billingEnabled: true,
          canStart,
          cardlessEndsAt: status.cardlessEndsAt,
          signalPlan,
          trialEndsAt: status.trialEndsAt,
        });
      } catch (error) {
        console.error("Unable to load telemetry billing", error);
        return context.json({ error: "Unable to load billing" }, 502);
      }
    })
    // Starts checkout for the trial. From the OAuth page, checkout returns to
    // the same signed authorization request, so the flow resumes; from the
    // web agent sign-up, to its prompt; from Add telemetry, to the page it
    // was started on; from Telemetry setup, to its next step; from elsewhere in the app, to the trial page.
    .post("/trial", async (context) => {
      const access = await adminTenant(context.req.raw.headers);
      if (access.ok === false) return context.json({ error: access.error }, access.status);
      const { tenant } = access;
      if (!dependencies.billingEnabled()) return context.json({ url: null });
      const body = (await context.req.json().catch(() => null)) as
        | { flow?: unknown; oauthQuery?: unknown; session?: unknown; source?: unknown }
        | null;
      // The prompt resumes only for the workspace the checkout was for.
      let returnPath = body?.flow === "web"
        ? `/telemetry/start?trial=started&workspace=${encodeURIComponent(tenant.organizationId)}`
        : "/telemetry/trial?status=started";
      if (body?.flow === "setup") {
        const source = typeof body.source === "string" && sourcePattern.test(body.source) ? `/${body.source}` : "";
        returnPath = `/telemetry/setup${source}?status=started`;
      }
      // Setting up Telemetry continues at its next step.
      if (body?.flow === "onboarding") {
        const source = typeof body.source === "string" && sourcePattern.test(body.source) ? `&from=${body.source}` : "";
        returnPath = `/onboarding/telemetry/send?status=started${source}`;
      }
      // A coding agent's setup session continues on the same page.
      if (body?.flow === "web" && typeof body.session === "string" && sessionIdPattern.test(body.session)) {
        returnPath = `/telemetry/start?session=${body.session}&trial=started`;
      }
      if (typeof body?.oauthQuery === "string" && body.oauthQuery) {
        if (!(await dependencies.verifyQuery(body.oauthQuery))) {
          return context.json({ error: "This sign-in link has expired. Connect Superlog again from your MCP client." }, 400);
        }
        returnPath = `/oauth/authorize?${body.oauthQuery}&trial=started`;
      }
      try {
        const url = await dependencies.createCheckout(
          tenant.organizationId,
          appUrl(context.req.url, returnPath),
          { email: tenant.user.email, name: tenant.user.name },
        );
        return context.json({ url });
      } catch (error) {
        console.error("Unable to start telemetry trial checkout", error);
        return context.json({ error: "Unable to start checkout" }, 502);
      }
    });
}
