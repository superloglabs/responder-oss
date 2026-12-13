import { apiErrorMessage } from "../agents-api";

export type ShieldMode = "off" | "watch" | "block" | "shadow" | "enforce";
export type ShieldUiMode = "off" | "watch" | "block";
export type ShieldUserStatus = "blocked" | "watching" | "allowed" | "safe";
export type ShieldRequestDecision = "allowed" | "watching" | "blocked";
export type ShieldOverviewPeriod = "24h" | "7d" | "30d" | "all";
export type ShieldUsersPeriod = "7d" | "14d" | "30d";
export type ShieldUsersFilter = "all" | "blocked" | "watching" | "allowed";

export type ShieldTactic =
  | "recon_scan"
  | "app_enumeration"
  | "path_bruteforce"
  | "exploit_attempt"
  | "agentic_probe";

export interface ShieldSlackChannel {
  integrationAccountId: string;
  channelId: string;
}

export type ShieldAlertMention = "" | "@here" | "@channel";

export interface ShieldAlertSettings {
  slack: ShieldSlackChannel | null;
  mentionOnSignedInBlock: ShieldAlertMention;
  groupByUser: boolean;
}

export interface ShieldSettings {
  mode: ShieldMode;
  uiMode: ShieldUiMode;
  setupComplete: boolean;
  threshold: number;
  banTtlSeconds: number;
  neverBlockCidrs: string[];
  m2mPathPrefixes: string[];
  neverBlockRules: string[];
  safeActors: string[];
  serviceHost: string | null;
  sdkLabel: string | null;
  alertSettings: ShieldAlertSettings;
}

export interface ShieldApiKeySummary {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface ShieldBanRecord {
  id: string;
  cursor: number;
  ip: string | null;
  authHash: string | null;
  reason: string;
  score: number;
  source: "auto" | "manual";
  detectionId: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface ShieldLoggedRequest {
  id: string;
  index: number;
  ts: string;
  ip: string;
  host: string;
  method: string;
  uri: string;
  path: string;
  query: Record<string, string>;
  status: number;
  score: number;
  scoreDelta: number;
  decision: ShieldRequestDecision;
  latencyMs: number;
  addedMs: number;
  bytes: number;
  headers: Record<string, string>;
  responseBodyPreview: string;
  triggeredBlock?: boolean;
}

export interface ShieldUserSummary {
  actorId: string;
  displayName: string;
  email: string | null;
  userId: string | null;
  planLabel: string | null;
  isSignedIn: boolean;
  authHash: string | null;
  ipsSeen: string[];
  originLocation: string;
  originNetwork: string;
  requestCount: number;
  blockedRequestCount: number;
  watchingRequestCount: number;
  score: number;
  status: ShieldUserStatus;
  blockSource: "auto" | "manual" | null;
  primaryTactic: ShieldTactic | null;
  pattern: string | null;
  explanation: string;
  firstSeenAt: string;
  lastSeenAt: string;
  blockedUntil: string | null;
}

export interface ShieldUserDetail extends ShieldUserSummary {
  recentRequests: ShieldLoggedRequest[];
}

export interface ShieldSetupStateResponse {
  setupComplete: boolean;
  hasApiKey: boolean;
  hasReceivedEvents: boolean;
  uiMode: ShieldUiMode;
  serviceHost: string | null;
  sdkLabel: string;
  eventsScoredTotal: number;
  recentRequests5m: number;
  instanceCount: number;
  lastEventAt: string | null;
  ingestEndpoint: string;
  settings: ShieldSettings;
  apiKeys: ShieldApiKeySummary[];
}

export interface ShieldRecentRequestRow {
  id: string;
  ts: string;
  actorId: string;
  displayName: string;
  subtitle: string;
  isSignedIn: boolean;
  originLocation: string;
  originNetwork: string;
  pattern: string | null;
  score: number;
  decision: ShieldRequestDecision;
}

export interface ShieldOverviewResponse {
  settings: ShieldSettings;
  onboarding: {
    hasApiKey: boolean;
    hasReceivedEvents: boolean;
    lastEventAt: string | null;
    ingestEndpoint: string;
  };
  dashboard: {
    period: string;
    uiMode: ShieldUiMode;
    setupComplete: boolean;
    serviceHost: string | null;
    sdkLabel: string | null;
    metrics: {
      requestsChecked: number;
      uniqueUsers: number;
      blockedRequests: number;
      blockedPercent: number;
      usersBlocked: number;
      usersBlockedByShield: number;
      usersBlockedByTeam: number;
      usersWatching: number;
    };
    activity: {
      buckets: Array<{ label: string; allowed: number; watching: number; blocked: number }>;
      totals: { allowed: number; watching: number; blocked: number };
      biggestSpike: string | null;
    };
    origins: {
      totalLocations: number;
      rows: Array<{ location: string; network: string; blockedRequests: number }>;
    };
    recentRequests: ShieldRecentRequestRow[];
  };
  apiKeys: ShieldApiKeySummary[];
  activeBans: ShieldBanRecord[];
}

export interface ShieldUsersResponse {
  summary: {
    usersSeen: number;
    blocked: number;
    watching: number;
    totalRequests: number;
    flaggedRequests: number;
    blockedRequests: number;
    watchingRequests: number;
    uiMode: ShieldUiMode;
    serviceHost: string | null;
  };
  counts: {
    all: number;
    blocked: number;
    watching: number;
    allowed: number;
  };
  flaggedActivity: Array<{ label: string; blocked: number; watching: number }>;
  total: number;
  users: ShieldUserSummary[];
}

export interface ShieldBlocklistResponse {
  uiMode: ShieldUiMode;
  serviceHost: string | null;
  banTtlSeconds: number;
  neverBlockRules: string[];
  activeBans: ShieldBanRecord[];
  blockedUsers: ShieldUserSummary[];
  safeUsers: ShieldUserSummary[];
}

async function shieldJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/shield${path}`, init);
  const body = (await response.json().catch(() => null)) as T | null;
  if (!response.ok) throw new Error(apiErrorMessage(body, response.status));
  return body as T;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

// Posts a test alert to the channel. Shield answers an error with a message
// people can act on, such as inviting the app to the channel.
export async function sendShieldTestAlert(slack: ShieldSlackChannel): Promise<void> {
  const response = await fetch("/api/shield/alerts/test", jsonBody("POST", { slack }));
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
  throw new Error(
    typeof body?.message === "string" && body.message.trim()
      ? body.message
      : apiErrorMessage(body, response.status),
  );
}

export function fetchShieldSetupState() {
  return shieldJson<ShieldSetupStateResponse>("/setup-state");
}

export function bootstrapShieldKey() {
  return shieldJson<{
    created: boolean;
    key: ShieldApiKeySummary | null;
    secretKey: string | null;
  }>("/setup/bootstrap-key", { method: "POST" });
}

export function fetchShieldOverview(period: ShieldOverviewPeriod = "7d") {
  return shieldJson<ShieldOverviewResponse>(`/overview?period=${encodeURIComponent(period)}`);
}

export function fetchShieldUsers(input: {
  period: ShieldUsersPeriod;
  filter: ShieldUsersFilter;
  search?: string;
}) {
  const query = new URLSearchParams({
    period: input.period,
    filter: input.filter,
    ...(input.search?.trim() ? { search: input.search.trim() } : {}),
  });
  return shieldJson<ShieldUsersResponse>(`/users?${query}`);
}

export function fetchShieldUserDetail(actorId: string) {
  const query = new URLSearchParams({ id: actorId });
  return shieldJson<{
    user: ShieldUserDetail;
    blockLine: number;
    uiMode: ShieldUiMode;
    serviceHost: string | null;
  }>(`/actor?${query}`);
}

export function blockShieldUser(
  actorId: string,
  options?: { reason?: string; ttlSeconds?: number },
) {
  return shieldJson<{ ok: boolean; user: ShieldUserDetail }>(
    "/actor/block",
    jsonBody("POST", { actorId, ...options }),
  );
}

export function unblockShieldUser(actorId: string) {
  return shieldJson<{ ok: boolean; user: ShieldUserDetail }>(
    "/actor/unblock",
    jsonBody("POST", { actorId }),
  );
}

export function markShieldUserSafe(actorId: string, safe = true) {
  return shieldJson<{ ok: boolean; user: ShieldUserDetail }>(
    "/actor/safe",
    jsonBody("POST", { actorId, safe }),
  );
}

export function fetchShieldBlocklist() {
  return shieldJson<ShieldBlocklistResponse>("/blocklist");
}

export async function updateShieldSettings(
  patch: Partial<{
    mode: ShieldMode;
    setupComplete: boolean;
    threshold: number;
    banTtlSeconds: number;
    neverBlockRules: string[];
    neverBlockCidrs: string[];
    m2mPathPrefixes: string[];
    alertSettings: Partial<ShieldAlertSettings>;
  }>,
) {
  return (await shieldJson<{ settings: ShieldSettings }>("/settings", jsonBody("PATCH", patch)))
    .settings;
}

export function createShieldApiKey(name: string) {
  return shieldJson<{ key: ShieldApiKeySummary; secretKey: string }>(
    "/keys",
    jsonBody("POST", { name }),
  );
}

export function revokeShieldApiKey(keyId: string) {
  return shieldJson<{ ok: boolean }>(`/keys/${encodeURIComponent(keyId)}`, {
    method: "DELETE",
  });
}

export async function createManualShieldBan(input: {
  ip?: string;
  actorId?: string;
  authHash?: string;
  reason?: string;
  ttlSeconds?: number;
}) {
  return (await shieldJson<{ ban: ShieldBanRecord }>("/bans", jsonBody("POST", input))).ban;
}

export function revokeShieldBan(banId: string) {
  return shieldJson<{ ok: boolean }>(`/bans/${encodeURIComponent(banId)}`, {
    method: "DELETE",
  });
}

export function simulateShieldProbe() {
  return shieldJson<{ ok: boolean; flaggedCount: number }>("/simulate-probe", {
    method: "POST",
  });
}

export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  const deltaSeconds = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 1000));
  if (deltaSeconds < 5) return "just now";
  if (deltaSeconds < 60) return `${deltaSeconds}s ago`;
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  return `${days}d ago`;
}

export function formatCompactNumber(value: number): string {
  if (value >= 999_950) return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/u, "")}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/u, "")}k`;
  if (value >= 1_000) return value.toLocaleString();
  return String(value);
}

export function shieldModePillLabel(mode: ShieldUiMode, serviceHost: string | null): string {
  const verb = mode === "block" ? "Blocking" : mode === "watch" ? "Watching" : "Off";
  return serviceHost ? `${verb} · ${serviceHost}` : verb;
}
