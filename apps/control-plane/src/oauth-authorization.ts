// The authorization server sends people to /oauth/authorize with the MCP
// client's request in a signed query. These helpers read the parts the page
// shows; the server checks the signature when the page continues the flow.

export interface OAuthAuthorizationRequest {
  clientId: string;
  redirectHost: string | null;
}

export function oauthAuthorizationRequest(
  search: string,
): OAuthAuthorizationRequest | null {
  const params = new URLSearchParams(search);
  const clientId = params.get("client_id");
  if (!clientId || !params.has("sig")) return null;
  return { clientId, redirectHost: redirectHost(params.get("redirect_uri")) };
}

function redirectHost(redirectUri: string | null): string | null {
  if (!redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    if (url.protocol === "http:" || url.protocol === "https:") return url.host;
    // Custom schemes open a desktop app; show the scheme with any host.
    return url.host ? `${url.protocol}//${url.host}` : url.protocol.replace(/:$/, "");
  } catch {
    return null;
  }
}

export function oauthClientDisplayName(name: unknown): string {
  return typeof name === "string" && name.trim() ? name.trim() : "An MCP client";
}

// The consent and continue endpoints answer with the next URL instead of a
// redirect, because the page calls them with fetch.
export function oauthNextUrl(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const url = (body as { url?: unknown }).url;
  return typeof url === "string" && url ? url : null;
}

export function oauthErrorMessage(body: unknown): string {
  if (typeof body === "object" && body !== null) {
    const { error_description: description, message } = body as {
      error_description?: unknown;
      message?: unknown;
    };
    if (typeof description === "string" && description) return description;
    if (typeof message === "string" && message) return message;
  }
  return "Could not finish connecting. Start again from your MCP client.";
}

// The signed authorization request in the page's query, without parameters
// the page added afterwards (such as `trial`). The server verifies it to
// know a workspace was created during an MCP sign-in, and checkout returns
// to it. Mirrors the OAuth provider client's own reconstruction: the
// signature, the list of signed names, and the parameters it names.
export function signedOAuthQuery(search: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has("sig")) return null;
  const signedNames = new Set(params.getAll("ba_param"));
  if (signedNames.size === 0) return null;
  const signed = new URLSearchParams();
  for (const [key, value] of params.entries()) {
    if (key === "sig" || key === "ba_param" || signedNames.has(key)) signed.append(key, value);
  }
  return signed.toString();
}

// Whether the signed request has expired, after which the authorization
// server refuses consent and the person must start again from their client.
export function oauthRequestExpired(search: string, now = Date.now()): boolean {
  const exp = Number(new URLSearchParams(search).get("exp"));
  return Number.isFinite(exp) && exp > 0 && exp * 1000 < now;
}

// Checkout sends the person back with `trial=started`.
export function trialStartedOnReturn(search: string): boolean {
  return new URLSearchParams(search).get("trial") === "started";
}

// Whether a workspace must start its telemetry trial before it connects an
// MCP client, from /api/mcp-signup/trial?signal=1. A workspace that pays for
// Signal connects without it, for Signal's tools. No answer, as for a
// workspace not billed per GB, needs no trial.
export function trialNeededBeforeConsent(status: unknown): boolean {
  if (typeof status !== "object" || status === null) return false;
  const { active, signalPlan } = status as { active?: unknown; signalPlan?: unknown };
  return active === false && signalPlan !== true;
}

// Claude Code registers as "Claude Code (<server name>)", where the server
// name is what the person called Superlog in `claude mcp add`.
const claudeCodeClient = /^claude code \(([^)]+)\)$/iu;

// What to send the agent if it does not start setup on its own. Claude Code
// lists MCP prompts as slash commands named after the server, with
// characters other than letters, digits, - and _ replaced by _; other
// clients get the request as text.
export function mcpSetupPrompt(clientName: string | null): string {
  if (!clientName || !/claude code/iu.test(clientName)) return "Set up Superlog in this project";
  const server = claudeCodeClient.exec(clientName.trim())?.[1]?.trim().replace(/[^A-Za-z0-9_-]/gu, "_");
  return `/mcp__${server || "superlog"}__setup`;
}

// The client's name in copy, for clients that registered none.
export function mcpClientLabel(clientName: string | null): string {
  if (clientName && (claudeCodeClient.test(clientName.trim()) || /\(claude code\)$/iu.test(clientName.trim()))) {
    return "Claude Code";
  }
  return clientName && clientName !== "An MCP client" ? clientName : "your agent";
}
