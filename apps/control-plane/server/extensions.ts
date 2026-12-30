import type { MiddlewareHandler } from "hono";
import { getActiveTenant } from "./tenant.js";

// A deployment can run one extension: a separate service, reachable only
// from the control plane, that serves its own API under a path prefix and
// handles its own Slack buttons. The control plane signs people in and
// forwards their requests with the member and workspace in headers, so the
// extension never reads session cookies.
export interface ExtensionConfig {
  // The extension's origin on the private network, such as
  // `http://extension.internal:3100`.
  origin: string;
  // Sent as a bearer token on every forwarded request.
  token: string;
  // Requests under this path are forwarded, such as `/api/example`.
  pathPrefix: string;
  // Optional. Slack block actions whose action ID starts with this are
  // forwarded to `<pathPrefix>/internal/slack-interactions`.
  slackActionPrefix: string | null;
}

export const extensionUserHeader = "x-responder-user-id";
export const extensionOrganizationHeader = "x-responder-organization-id";
export const extensionRoleHeader = "x-responder-member-role";
export const shieldPathPrefix = "/api/shield";

const forwardedRequestHeaders = ["accept", "content-type", "user-agent"];
const shieldForwardedRequestHeaders = [...forwardedRequestHeaders, "x-shield-key"];
const forwardedResponseHeaders = ["cache-control", "content-type"];
const requestTimeoutMs = 30_000;
// An invitation waits for this answer, so it is short.
const seatsTimeoutMs = 5_000;
// Removing Firewall's rule asks AWS WAF in every region it is used in.
const firewallReleaseTimeoutMs = 25_000;

export function extensionConfig(environment: NodeJS.ProcessEnv = process.env): ExtensionConfig | null {
  const url = environment.RESPONDER_EXTENSION_URL?.trim();
  const token = environment.RESPONDER_EXTENSION_TOKEN?.trim();
  const pathPrefix = environment.RESPONDER_EXTENSION_PATH_PREFIX?.trim().replace(/\/+$/u, "");
  if (!url || !token || !pathPrefix) return null;
  // An invalid setting turns the extension off rather than failing requests.
  const origin = extensionOrigin(url);
  if (!/^\/api\/[a-z0-9-]+$/u.test(pathPrefix) || !origin) {
    console.error(JSON.stringify({ event: "extension_config_invalid" }));
    return null;
  }
  return {
    origin,
    token,
    pathPrefix,
    slackActionPrefix: environment.RESPONDER_EXTENSION_SLACK_ACTION_PREFIX?.trim() || null,
  };
}

export function shieldExtensionConfig(environment: NodeJS.ProcessEnv = process.env): ExtensionConfig | null {
  const url = environment.RESPONDER_SHIELD_URL?.trim();
  const token = environment.RESPONDER_SHIELD_TOKEN?.trim() || environment.RESPONDER_EXTENSION_TOKEN?.trim();
  if (!url || !token) return null;
  const origin = extensionOrigin(url);
  if (!origin) {
    console.error(JSON.stringify({ event: "shield_extension_config_invalid" }));
    return null;
  }
  return {
    origin,
    token,
    pathPrefix: shieldPathPrefix,
    slackActionPrefix: null,
  };
}

// The URL must be a bare HTTP origin, so every forwarded path lands where it
// was meant to.
function extensionOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username || url.password || url.search || url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  ) {
    return null;
  }
  return url.origin;
}

export function isExtensionPath(path: string, config: ExtensionConfig): boolean {
  return path === config.pathPrefix || path.startsWith(`${config.pathPrefix}/`);
}

// The URL parser has already resolved `.` and `..` segments. Only plain path
// characters are forwarded: a percent-encoded character or an empty segment
// could be read by the extension as a different path from the one checked
// here, such as `%69nternal` for `internal`.
function forwardablePath(pathname: string): string | null {
  return /^(?:\/[A-Za-z0-9._~-]+)+\/?$/u.test(pathname) ? pathname : null;
}

function isInternalPath(path: string, config: ExtensionConfig): boolean {
  return isExtensionPath(path.toLowerCase(), { ...config, pathPrefix: `${config.pathPrefix}/internal` });
}

export interface ExtensionProxyDependencies {
  config: () => ExtensionConfig | null;
  extraConfigs?: () => ReadonlyArray<ExtensionConfig | null>;
  tenant: (headers: Headers) => ReturnType<typeof getActiveTenant>;
  fetch: typeof fetch;
}

const defaultDependencies: ExtensionProxyDependencies = {
  config: extensionConfig,
  extraConfigs: () => [shieldExtensionConfig()],
  tenant: getActiveTenant,
  fetch: (input, init) => fetch(input, init),
};

// Forwards requests under a configured extension prefix. The member and
// workspace are added only for a signed-in member of the active workspace;
// headers of the same names sent by the browser are never forwarded.
export function extensionProxy(
  dependencies: ExtensionProxyDependencies = defaultDependencies,
): MiddlewareHandler {
  return async function extensionProxyRequest(context, next) {
    const url = new URL(context.req.url);
    const candidates = [...(dependencies.extraConfigs?.() ?? []), dependencies.config()];
    const config = candidates.find(
      (candidate): candidate is ExtensionConfig => candidate !== null && isExtensionPath(url.pathname, candidate),
    );
    if (!config) return next();
    const path = forwardablePath(url.pathname);
    // Its internal routes are reached only from inside the deployment.
    if (!path || isInternalPath(path, config)) {
      return context.json({ error: "Not found" }, 404);
    }

    const isShield = config.pathPrefix === shieldPathPrefix;
    const allowedHeaders = isShield ? shieldForwardedRequestHeaders : forwardedRequestHeaders;
    const headers = new Headers({ authorization: `Bearer ${config.token}` });
    for (const name of allowedHeaders) {
      const value = context.req.header(name);
      if (value) headers.set(name, value);
    }
    const tenant = await dependencies.tenant(context.req.raw.headers);
    if (tenant.ok) {
      headers.set(extensionUserHeader, tenant.user.id);
      headers.set(extensionOrganizationHeader, tenant.organizationId);
      headers.set(extensionRoleHeader, tenant.role);
    }

    const target = new URL(`${path}${url.search}`, config.origin);
    if (target.origin !== config.origin) return context.json({ error: "Not found" }, 404);
    const method = context.req.method;
    const isSseStream = isShield && method === "GET" && path.endsWith("/bans/stream");
    const sseConnectController = isSseStream ? new AbortController() : null;
    const sseConnectTimer = sseConnectController
      ? setTimeout(
          () => sseConnectController.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
          requestTimeoutMs,
        )
      : null;
    try {
      const response = await dependencies.fetch(target, {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : await context.req.arrayBuffer(),
        redirect: "manual",
        signal: sseConnectController ? sseConnectController.signal : AbortSignal.timeout(requestTimeoutMs),
      });
      if (sseConnectTimer) clearTimeout(sseConnectTimer);
      const responseHeaders = new Headers();
      for (const name of forwardedResponseHeaders) {
        const value = response.headers.get(name);
        if (value) responseHeaders.set(name, value);
      }
      return new Response(response.body, { status: response.status, headers: responseHeaders });
    } catch (error) {
      if (sseConnectTimer) clearTimeout(sseConnectTimer);
      console.error(JSON.stringify({
        event: "extension_request_failed",
        errorName: error instanceof Error ? error.name : typeof error,
        path: context.req.path,
      }));
      return context.json({ error: "This service is unavailable. Try again shortly." }, 502);
    }
  };
}

// Whether a verified Slack block action belongs to the extension.
export function isExtensionSlackAction(
  actions: ReadonlyArray<{ action_id: string }>,
  config: ExtensionConfig | null,
): config is ExtensionConfig & { slackActionPrefix: string } {
  const prefix = config?.slackActionPrefix;
  return Boolean(prefix) && actions.some((action) => action.action_id.startsWith(prefix!));
}

// Hands a verified Slack block action payload to the extension. Slack needs
// an answer within three seconds, so the caller acknowledges it first and
// the extension answers through the payload's response URL.
export async function forwardExtensionSlackAction(
  payload: unknown,
  config: ExtensionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const target = new URL(`${config.pathPrefix}/internal/slack-interactions`, config.origin);
  if (target.origin !== config.origin) throw new Error("The extension path is invalid");
  const response = await fetchImpl(target.toString(), {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "manual",
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  // Only the status matters; the body is released so the connection is reused.
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) throw new Error(`The extension answered ${response.status}`);
}

// A plan the extension offers so a workspace can invite teammates.
export interface ExtensionTeamPlanOffer {
  planId: string;
  name: string;
  price: number;
  included: number;
}

// Whether the extension's plan lets a workspace invite teammates. Null when
// the extension has no answer for the workspace, such as one that does not
// use it, so the workspace's other plans decide.
export interface ExtensionSeats {
  includesTeammates: boolean | null;
  offer: ExtensionTeamPlanOffer | null;
}

const noExtensionSeats: ExtensionSeats = { includesTeammates: null, offer: null };

function parseExtensionSeats(value: unknown): ExtensionSeats | null {
  if (typeof value !== "object" || value === null) return null;
  const { includesTeammates, offer } = value as Record<string, unknown>;
  if (includesTeammates !== null && typeof includesTeammates !== "boolean") return null;
  if (offer === null || offer === undefined) return { includesTeammates, offer: null };
  if (typeof offer !== "object") return null;
  const { planId, name, price, included } = offer as Record<string, unknown>;
  if (
    typeof planId !== "string" || typeof name !== "string" ||
    typeof price !== "number" || typeof included !== "number"
  ) {
    return null;
  }
  return { includesTeammates, offer: { planId, name, price, included } };
}

// Asks the extension about a workspace's seats. Throws when it cannot
// answer, so the caller decides what an unknown answer means.
export async function extensionSeats(
  organizationId: string,
  config: ExtensionConfig | null = extensionConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<ExtensionSeats> {
  if (!config) return noExtensionSeats;
  const target = new URL(`${config.pathPrefix}/internal/seats`, config.origin);
  if (target.origin !== config.origin) throw new Error("The extension path is invalid");
  target.searchParams.set("organizationId", organizationId);
  const response = await fetchImpl(target.toString(), {
    headers: { authorization: `Bearer ${config.token}` },
    redirect: "manual",
    signal: AbortSignal.timeout(seatsTimeoutMs),
  });
  // An extension without the route has no answer.
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return noExtensionSeats;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The extension answered ${response.status}`);
  }
  const seats = parseExtensionSeats(await response.json());
  if (!seats) throw new Error("The extension's seats answer is invalid");
  return seats;
}

export type ExtensionFirewallRelease = { ok: true } | { error: string; ok: false };

// Asks the extension to remove what its Firewall added to an AWS account or
// Vercel team, before the connection is deleted. Throws when the extension cannot be
// reached. Without an extension, or in one without Firewall, there is nothing
// to remove.
export async function releaseExtensionFirewall(
  input: { integrationAccountId: string; organizationId: string },
  config: ExtensionConfig | null = extensionConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<ExtensionFirewallRelease> {
  if (!config) return { ok: true };
  const target = new URL(`${config.pathPrefix}/internal/firewall/release`, config.origin);
  if (target.origin !== config.origin) throw new Error("The extension path is invalid");
  const response = await fetchImpl(target.toString(), {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify(input),
    redirect: "manual",
    signal: AbortSignal.timeout(firewallReleaseTimeoutMs),
  });
  if (response.ok || response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: true };
  }
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (response.status === 409 && typeof body?.error === "string") return { error: body.error, ok: false };
  throw new Error(`The extension answered ${response.status}`);
}
