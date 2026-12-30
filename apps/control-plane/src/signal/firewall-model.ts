import { apiErrorMessage } from "../agents-api";

// Firewall reads the access logs of a workspace's AWS load balancers,
// CloudFront sites, and Vercel projects, catches addresses that misbehave,
// and blocks them in AWS WAF or Vercel's firewall. Its API is part of the
// Signal service.

export type FirewallProvider = "aws" | "vercel";

// monitor: a person decides about every caught address. block: Superlog
// blocks it first and a person can undo that.
export type FirewallMode = "monitor" | "block";

// exploits: requests that match known attacks. errors: far more refused
// requests than anyone else. requests: far more requests than anyone else.
export const firewallReasons = ["exploits", "errors", "requests"] as const;
export type FirewallReason = (typeof firewallReasons)[number];

export const firewallBlockHours = [1, 6, 24, 72, 168] as const;
export type FirewallBlockHours = (typeof firewallBlockHours)[number];

export interface FirewallSlackChannel {
  integrationAccountId: string;
  channelId: string;
}

// ready: Superlog can read logs and block addresses. needs_update: the AWS
// account's stack has no Firewall role yet. needs_drains: no drain sends the
// Vercel team's logs to Superlog. needs_token: Firewall has no access token
// for the Vercel team, or Vercel refuses it. error: the provider could not be
// asked.
export interface FirewallAccount {
  integrationAccountId: string;
  provider: FirewallProvider;
  // Null for a Vercel team.
  awsAccountId: string | null;
  name: string;
  status: "ready" | "needs_update" | "needs_drains" | "needs_token" | "error";
}

// needs_logs: it writes no access logs to S3. needs_waf: it has no AWS WAF
// web ACL, so nothing could be blocked. no_requests: a Vercel project whose
// logs showed no visitor in the last day. It can still be chosen.
export type FirewallTargetState = "ready" | "needs_logs" | "needs_waf" | "no_requests";

// The most projects of one Vercel team Firewall can protect.
export const maxFirewallProjects = 40;

// A load balancer, CloudFront distribution, or Vercel project found in a
// connected account.
export interface FirewallTarget {
  integrationAccountId: string;
  provider: FirewallProvider;
  accountName: string;
  // A Vercel project has "vercel:" and its ID here.
  arn: string;
  kind: "load_balancer" | "cloudfront" | "vercel_project";
  name: string;
  // "CloudFront", "Vercel", or the load balancer's region.
  location: string;
  state: FirewallTargetState;
  selected: boolean;
}

// A target Firewall watches. `problem` says why it cannot right now, in
// plain words, or is null.
export interface FirewallWatchedTarget {
  arn: string;
  name: string;
  provider: FirewallProvider;
  accountName: string;
  problem: string | null;
}

export interface Firewall {
  // Whether this deployment can offer Firewall at all.
  available: boolean;
  // Where it can block addresses, connected or not.
  providers: FirewallProvider[];
  // Only owners and admins change the setup and settings. Every member can
  // decide about an address.
  canManage: boolean;
  setupComplete: boolean;
  enabled: boolean;
  mode: FirewallMode;
  blockHours: FirewallBlockHours;
  reasons: Record<FirewallReason, boolean>;
  // CIDR blocks or addresses, as people typed them.
  neverBlock: string[];
  // Where caught addresses are posted. Null posts nowhere.
  slack: FirewallSlackChannel | null;
  // Set while automatic blocking is paused because too many addresses
  // qualified in an hour.
  pausedUntil: string | null;
  // Names of the AWS accounts and Vercel teams with watched targets.
  accountNames: string[];
  targets: FirewallWatchedTarget[];
}

// undecided: waits for a person, for 24 hours. not_blocked: nobody decided
// in time. lifted: blocking paused itself and lifted it. ended: the block
// ran out.
export type FirewallAddressStatus =
  | "undecided" | "blocked" | "ended" | "unblocked" | "not_blocked" | "ignored" | "never_block" | "lifted";

export interface FirewallAddressSummary {
  id: string;
  // One IPv4 address, or an IPv6 /64 network.
  address: string;
  reason: FirewallReason;
  // The grey part of the reason, such as "412 attempts".
  detail: string;
  status: FirewallAddressStatus;
  // Who made the last decision: a person's name, "Superlog", or null when
  // nobody did.
  decidedBy: string | null;
  // While blocked, when the block ends.
  blockedUntil: string | null;
  // Why Superlog could not block it, or null.
  problem: string | null;
  caughtAt: string;
}

export interface FirewallAddressPage {
  // Everything that waits for a decision, whatever the filters' page.
  undecided: FirewallAddressSummary[];
  // Decided addresses, newest first.
  addresses: FirewallAddressSummary[];
  // Decided addresses that match the filters.
  total: number;
}

export interface FirewallDecision {
  id: string;
  tone: "danger" | "warning" | "neutral";
  // Such as "Blocked by Maya".
  decision: string;
  // Such as "For 24 hours, from Slack".
  details: string;
  at: string;
}

export interface FirewallChart {
  // Such as "Refused requests per minute".
  title: string;
  // Such as "230 from this address".
  total: string;
  // One count per minute.
  points: Array<{ at: string; count: number }>;
  // The next highest address's average per minute, drawn as a dashed line.
  baseline: number;
  // Such as "Other visitors, at most: 2 a minute".
  baselineLabel: string;
}

export interface FirewallAddressDetail extends FirewallAddressSummary {
  // Such as "Getting far more errors than anyone else on api.acme.dev."
  summary: string;
  // One or two sentences under "Why it was caught".
  explanation: string;
  provider: FirewallProvider;
  accountName: string;
  site: string;
  chart: FirewallChart;
  decisions: FirewallDecision[];
  requests: Array<{ method: string; path: string; count: number; status: string }>;
}

export type FirewallSettingsPatch = Partial<Pick<Firewall, "enabled" | "mode" | "blockHours" | "reasons" | "neverBlock" | "slack">>;

const root = "/api/signal/firewall";

async function request<T>(path: string, init?: { method: "POST" | "PUT"; body?: unknown }): Promise<T> {
  const response = await fetch(`${root}${path}`, init && {
    method: init.method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(init.body ?? {}),
  });
  const body = (await response.json().catch(() => null)) as T | null;
  if (!response.ok || !body) throw new Error(apiErrorMessage(body, response.status));
  return body;
}

export function fetchFirewall(): Promise<Firewall> {
  return request("");
}

// Asks AWS and Vercel about each connected account once, so it takes a second
// or two.
export async function fetchFirewallAccounts(): Promise<FirewallAccount[]> {
  return (await request<{ accounts: FirewallAccount[] }>("/accounts")).accounts;
}

// Saves the access token Firewall changes a Vercel team's firewall with.
// Vercel is asked first, so a token that does not work fails with a reason.
export async function saveFirewallToken(integrationAccountId: string, token: string): Promise<void> {
  await request(`/accounts/${encodeURIComponent(integrationAccountId)}/token`, { method: "PUT", body: { token } });
}

// Searches the connected accounts, so it can take several seconds.
export async function fetchFirewallTargets(): Promise<FirewallTarget[]> {
  return (await request<{ targets: FirewallTarget[] }>("/targets")).targets;
}

export function saveFirewallTargets(targets: Array<Pick<FirewallTarget, "integrationAccountId" | "arn">>): Promise<Firewall> {
  return request("/targets", { method: "PUT", body: { targets } });
}

// Finishes setup. It adds Superlog's rule in front of the chosen targets, so
// it can fail with a reason from AWS or Vercel.
export function turnOnFirewall(input: { mode: FirewallMode; slack: FirewallSlackChannel | null }): Promise<Firewall> {
  return request("/turn-on", { method: "POST", body: input });
}

export function saveFirewallSettings(patch: FirewallSettingsPatch): Promise<Firewall> {
  return request("/settings", { method: "PUT", body: patch });
}

export function fetchFirewallAddresses(filters: { days: number; search: string; limit: number }): Promise<FirewallAddressPage> {
  const query = new URLSearchParams({ days: String(filters.days), limit: String(filters.limit) });
  if (filters.search.trim()) query.set("search", filters.search.trim());
  return request(`/addresses?${query}`);
}

export function fetchFirewallAddress(id: string): Promise<FirewallAddressDetail> {
  return request(`/addresses/${encodeURIComponent(id)}`);
}

export function decideFirewallAddress(id: string, action: "block" | "unblock" | "never-block"): Promise<FirewallAddressDetail> {
  return request(`/addresses/${encodeURIComponent(id)}/${action}`, { method: "POST" });
}

// How to add the Firewall role to a connected account's stack. `consoleUrl`
// opens the stack's update page in AWS; its template link lasts 15 minutes.
export async function fetchFirewallStackUpdate(integrationAccountId: string): Promise<{ command: string; consoleUrl: string | null }> {
  const response = await fetch(`/api/integrations/aws/firewall/${encodeURIComponent(integrationAccountId)}/stack-update`);
  const body = (await response.json().catch(() => null)) as { command?: unknown; consoleUrl?: string | null } | null;
  if (!response.ok || typeof body?.command !== "string") throw new Error(apiErrorMessage(body, response.status));
  return { command: body.command, consoleUrl: body.consoleUrl ?? null };
}
