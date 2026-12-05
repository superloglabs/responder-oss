import { Hono } from "hono";
import { telemetryBillingStatus } from "../../../packages/core/src/billing/telemetry-billing.js";
import {
  agentSetupPollIntervalSeconds,
  approveAgentSetupSession,
  createAgentSetupSession,
  denyAgentSetupSession,
  formatAgentSetupCode,
  getAgentSetupSession,
  pollAgentSetupSession,
} from "../../../packages/core/src/db/agent-setup-sessions.js";
import { organizationReceivesTelemetry } from "../../../packages/core/src/db/organization-capabilities.js";
import { getOrganizationName } from "../../../packages/core/src/db/organizations.js";
import { getAuth } from "./auth.js";
import { cellOrigin } from "./integrations/urls.js";
import { createRateLimiter } from "./rate-limit.js";
import { getActiveTenantSession, type ActiveTenantSessionResult } from "./tenant.js";

// A coding agent with no ingest key and no MCP connection gets one through
// the browser, like a device sign-in:
//
// 1. The agent creates a session and opens its link for the person.
// 2. The person signs up or in at /telemetry/start?session=<id>, picks or
//    creates a workspace, starts its trial when it needs one, and approves
//    the session after checking that the code matches the agent's.
// 3. The agent polls with its poll token. The first poll after approval
//    creates an ingest key and a workspace API key and returns them, once.
//    The API key acts as the approver, so the agent can build dashboards,
//    alerts, and Slack notifications through the REST API in the same
//    session. It is created only while the approver's sign-in still exists.
//
// Session creation needs no sign-in, so it is capped per client address and
// in total. A session only ever yields keys for the workspace its approver
// chose, after they checked the code.

// Pending sessions allowed at once, across everyone. Past it, creation
// answers 503 until older sessions expire.
export const maximumPendingAgentSetupSessions = 2_000;
const maximumClientNameLength = 100;

export type AgentSetupRouteDependencies = {
  approve: typeof approveAgentSetupSession;
  billingStatus: typeof telemetryBillingStatus;
  create: typeof createAgentSetupSession;
  deny: typeof denyAgentSetupSession;
  get: typeof getAgentSetupSession;
  getTenant: (headers: Headers) => Promise<ActiveTenantSessionResult>;
  getUserId: (headers: Headers) => Promise<string | null>;
  origin: () => string;
  poll: typeof pollAgentSetupSession;
  rateLimiter: { take(key: string): { allowed: boolean } };
  receivesTelemetry: (organizationId: string) => Promise<boolean>;
  workspaceName: (organizationId: string) => Promise<string | null>;
};

const defaultDependencies: AgentSetupRouteDependencies = {
  approve: approveAgentSetupSession,
  billingStatus: telemetryBillingStatus,
  create: createAgentSetupSession,
  deny: denyAgentSetupSession,
  get: getAgentSetupSession,
  getTenant: (headers) => getActiveTenantSession(headers),
  async getUserId(headers) {
    const session = await getAuth().api.getSession({ headers });
    return session?.user.id ?? null;
  },
  origin: cellOrigin,
  poll: pollAgentSetupSession,
  // Ten sessions per client address every ten minutes.
  rateLimiter: createRateLimiter({ limit: 10, windowMs: 10 * 60_000 }),
  receivesTelemetry: organizationReceivesTelemetry,
  workspaceName: getOrganizationName,
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

// The agent's name as it gave it, without control characters.
export function agentClientName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
  return name ? name.slice(0, maximumClientNameLength) : null;
}

function bearer(headers: Headers): string | null {
  const authorization = headers.get("authorization");
  return authorization?.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() || null : null;
}

// Whether the workspace may receive a key now: a workspace billed per GB
// sends telemetry only once its trial has started.
async function trialAllows(dependencies: AgentSetupRouteDependencies, organizationId: string): Promise<boolean> {
  const billing = await dependencies.billingStatus(organizationId);
  return !billing.required || billing.active;
}

export function createAgentSetupRoutes(overrides: Partial<AgentSetupRouteDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };

  return new Hono()
    .post("/sessions", async (context) => {
      const address = context.req.header("x-responder-client-ip")?.split(",")[0]?.trim() || "unknown";
      if (!dependencies.rateLimiter.take(address).allowed) {
        return context.json({ error: "Too many setup sessions from this address. Try again in a few minutes." }, 429);
      }
      const body = (await context.req.json().catch(() => null)) as { client?: unknown } | null;
      const created = await dependencies.create({
        clientName: agentClientName(body?.client),
        maximumPending: maximumPendingAgentSetupSessions,
      });
      if (!created) return context.json({ error: "Superlog is busy. Try again in a few minutes." }, 503);
      const origin = dependencies.origin();
      console.info(JSON.stringify({ event: "agent_setup_session_created", sessionId: created.id }));
      return context.json({
        code: formatAgentSetupCode(created.code),
        expiresAt: created.expiresAt.toISOString(),
        id: created.id,
        interval: agentSetupPollIntervalSeconds,
        pollToken: created.pollToken,
        pollUrl: `${origin}/api/agent-setup/sessions/${created.id}`,
        url: `${origin}/telemetry/start?session=${created.id}`,
      }, 201);
    })
    // The agent's poll. 202 until the person approves, then the key once.
    .get("/sessions/:id", async (context) => {
      const id = context.req.param("id");
      const token = bearer(context.req.raw.headers);
      if (!uuidPattern.test(id) || !token) return context.json({ error: "Not found" }, 404);
      const result = await dependencies.poll({ deliver: (organizationId) => trialAllows(dependencies, organizationId), id, pollToken: token });
      switch (result.status) {
        case "not_found":
          return context.json({ error: "Not found" }, 404);
        case "pending":
          return context.json({ status: "pending" }, 202);
        case "approved":
          return context.json({ status: "waiting_for_trial" }, 202);
        case "denied":
          return context.json({ error: "The person cancelled this setup. Start a new session.", status: "denied" }, 410);
        case "expired":
          return context.json({ error: "This setup session expired. Start a new one.", status: "expired" }, 410);
        case "gone":
          return context.json({ error: "This session's key was already delivered. Start a new session for another key.", status: "delivered" }, 410);
        case "delivered": {
          const origin = dependencies.origin();
          const endpoint = `${origin}/api/ingest`;
          console.info(JSON.stringify({ event: "agent_setup_key_delivered", organizationId: result.organizationId, sessionId: id }));
          return context.json({
            apiBase: `${origin}/api/v1`,
            apiKey: result.apiToken,
            apiKeyExpiresAt: result.apiKeyExpiresAt?.toISOString() ?? null,
            ...(result.apiToken ? {} : {
              apiKeyError: "The person signed out before the keys were sent, so there is no API key. Telemetry works with the ingest key; for dashboards and alerts, start a new session and have them approve it again.",
            }),
            endpoint,
            environment: {
              OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
              OTEL_EXPORTER_OTLP_HEADERS: `x-api-key=${result.token}`,
              OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
            },
            ingestKey: result.token,
            mcp: { url: `${origin}/api/mcp` },
            status: "delivered",
            // The keys are already committed as delivered, so a failed name
            // lookup must not turn this into an error the agent can't retry.
            workspace: { name: await dependencies.workspaceName(result.organizationId).catch(() => null) },
          });
        }
      }
    })
    // What the browser page shows. Any signed-in person with the link may
    // read it; approving still needs the code and a workspace of theirs.
    .get("/sessions/:id/summary", async (context) => {
      const id = context.req.param("id");
      if (!(await dependencies.getUserId(context.req.raw.headers))) return context.json({ error: "Unauthorized" }, 401);
      const session = uuidPattern.test(id) ? await dependencies.get(id) : null;
      if (!session) return context.json({ error: "Not found" }, 404);
      return context.json({
        client: session.clientName,
        code: formatAgentSetupCode(session.code),
        expiresAt: session.expiresAt.toISOString(),
        status: session.status,
      });
    })
    // Approves the session for the person's active workspace.
    .post("/sessions/:id/approve", async (context) => {
      const id = context.req.param("id");
      const tenant = await dependencies.getTenant(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      if (!uuidPattern.test(id)) return context.json({ error: "Not found" }, 404);
      const body = (await context.req.json().catch(() => null)) as { code?: unknown } | null;
      if (typeof body?.code !== "string") return context.json({ error: "Enter the code your agent shows" }, 400);
      if (!(await dependencies.receivesTelemetry(tenant.organizationId))) {
        return context.json({ error: "This workspace can't receive telemetry. Choose another workspace." }, 409);
      }
      if (!(await trialAllows(dependencies, tenant.organizationId))) {
        return context.json({ error: "Start the workspace's trial first.", code: "telemetry_trial_required" }, 409);
      }
      const result = await dependencies.approve({
        code: body.code,
        id,
        organizationId: tenant.organizationId,
        sessionId: tenant.sessionId,
        userId: tenant.user.id,
      });
      if (result === "code_mismatch") return context.json({ error: "That code doesn't match this session" }, 400);
      if (result === "not_pending") {
        return context.json({ error: "This setup session has expired or was already used. Start again from your agent." }, 410);
      }
      console.info(JSON.stringify({ event: "agent_setup_session_approved", organizationId: tenant.organizationId, sessionId: id }));
      return context.json({ status: "approved" });
    })
    .post("/sessions/:id/deny", async (context) => {
      const id = context.req.param("id");
      if (!(await dependencies.getUserId(context.req.raw.headers))) return context.json({ error: "Unauthorized" }, 401);
      if (!uuidPattern.test(id)) return context.json({ error: "Not found" }, 404);
      await dependencies.deny({ id });
      return context.json({ status: "denied" });
    });
}
