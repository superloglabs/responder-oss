import { postSignupJson, signupApiError } from "./mcp-signup-api";

// The browser side of a coding agent's setup session (see
// server/agent-setup-routes.ts): the agent opens /telemetry/start?session=<id>
// and the person approves it for a workspace.

export type AgentSetupSummary = {
  client: string | null;
  code: string;
  expiresAt: string;
  status: "approved" | "delivered" | "denied" | "expired" | "pending";
};

const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function agentSetupSessionId(search: string): string | null {
  const id = new URLSearchParams(search).get("session");
  return id && sessionIdPattern.test(id) ? id : null;
}

// The agent's name in copy, or a generic one when it gave none.
export function agentSetupClientLabel(client: string | null): string {
  return client?.trim() || "your agent";
}

// Why the session can't be approved, or null when it can.
export function agentSetupClosedReason(summary: Pick<AgentSetupSummary, "status">): string | null {
  switch (summary.status) {
    case "pending":
      return null;
    case "expired":
      return "This setup link expired. Ask your agent to start again; it will open a new link.";
    case "denied":
      return "You cancelled this setup. Ask your agent to start again if you change your mind.";
    case "approved":
      return "You already approved this setup. Go back to your agent; it picks up its keys on its next check.";
    case "delivered":
      return "This setup link was already used. Go back to your agent; it has its keys.";
  }
}

export async function fetchAgentSetupSummary(id: string): Promise<AgentSetupSummary | null> {
  const response = await fetch(`/api/agent-setup/sessions/${encodeURIComponent(id)}/summary`, { credentials: "include" });
  if (response.status === 404) return null;
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(signupApiError(payload));
  return payload as AgentSetupSummary;
}

export async function approveAgentSetup(id: string, code: string): Promise<void> {
  await postSignupJson(`/api/agent-setup/sessions/${encodeURIComponent(id)}/approve`, { code });
}

export async function denyAgentSetup(id: string): Promise<void> {
  await postSignupJson(`/api/agent-setup/sessions/${encodeURIComponent(id)}/deny`, {});
}
