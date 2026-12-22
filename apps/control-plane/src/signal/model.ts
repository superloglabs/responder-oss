import { apiErrorMessage } from "../agents-api";

export const signalSeverities = ["SEV-1", "SEV-2", "SEV-3"] as const;
export type SignalSeverity = (typeof signalSeverities)[number];
// resolved: the issue filed for the finding was completed in its tracker.
export type SignalFindingStatus = "new" | "accepted" | "irrelevant" | "resolved";

export interface SignalFindingSummary {
  id: string;
  title: string;
  subtitle: string;
  severity: SignalSeverity;
  service: string | null;
  status: SignalFindingStatus;
  postedAt: string;
  // Posted after the workspace's free findings ran out, before it chose a
  // plan. Only its title shows until it does. Missing from older servers.
  locked?: boolean;
}

export interface SignalEvidence {
  kind: "logs" | "traces" | "metrics" | "code" | "provider";
  title: string;
  detail: string;
  // What the cited query returned. Missing from older findings and from
  // evidence with nothing to chart or list.
  data?: SignalEvidenceData;
}

export interface SignalEvidenceData {
  // Where the data came from, such as Superlog or Honeycomb.
  source: string;
  // The same query in the source: a path in this app, or the provider's
  // https link.
  url: string | null;
  views: SignalEvidenceView[];
}

export type SignalEvidenceView =
  | {
    type: "chart";
    title: string;
    unit: "none" | "duration_ms" | "duration_s" | "bytes" | "percent";
    // Bucket start times in milliseconds since the epoch.
    buckets: number[];
    stepMs: number;
    series: Array<{ name: string; values: Array<number | null> }>;
  }
  | { type: "logs"; rows: SignalEvidenceLog[] }
  | { type: "spans"; rows: SignalEvidenceSpan[] }
  | { type: "table"; columns: string[]; rows: Array<Array<string | number | null>> };

export interface SignalEvidenceLog {
  timestamp: string | null;
  severity: string;
  service: string;
  message: string;
  traceId: string | null;
  fields: Record<string, string>;
}

export interface SignalEvidenceSpan {
  timestamp: string | null;
  name: string;
  service: string;
  durationMs: number | null;
  status: string;
  traceId: string | null;
  fields: Record<string, string>;
}

// A link to open a query in its source. Paths stay in this app; other links
// must be https.
export function evidenceLink(url: string | null): { internal: boolean; href: string } | null {
  if (!url) return null;
  // Browsers read a backslash as a slash, so /\host is another site.
  if (url.startsWith("/")) return /^\/(?![/\\])[^\\\s]*$/u.test(url) ? { internal: true, href: url } : null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? { internal: false, href: parsed.toString() } : null;
  } catch {
    return null;
  }
}

export interface SignalFindingDetail extends SignalFindingSummary {
  impact: string;
  affectedUsers: number | null;
  affectedRequests: number | null;
  rootCause: string;
  suggestedFix: string;
  evidence: SignalEvidence[];
  prompt: string;
  // Missing from older servers.
  jira?: SignalFindingJira;
  linear?: SignalFindingLinear;
  // When the finding was resolved, while it is.
  resolvedAt?: string | null;
}

export interface SignalJiraIssue {
  key: string;
  url: string;
}

export interface SignalFindingJira {
  // Whether members can file the finding in Jira.
  enabled: boolean;
  issue: SignalJiraIssue | null;
  // Why Signal could not file it automatically.
  error: string | null;
}

export interface SignalLinearIssue {
  identifier: string;
  url: string;
}

export interface SignalFindingLinear {
  // Whether members can file the finding in Linear.
  enabled: boolean;
  issue: SignalLinearIssue | null;
  // Why Signal could not file it automatically.
  error: string | null;
}

// button: members file findings with a button. automatic: Signal files
// every posted finding.
export type SignalJiraMode = "button" | "automatic";
export type SignalLinearMode = SignalJiraMode;

export interface SignalLinearSettings {
  integrationAccountId: string;
  teamId: string;
  teamKey: string;
  mode: SignalLinearMode;
}

export interface SignalJiraSettings {
  integrationAccountId: string;
  projectId: string;
  projectKey: string;
  issueTypeId: string;
  mode: SignalJiraMode;
}

export interface SignalUsageDay {
  date: string;
  total: number;
  accepted: number;
}

export type SignalCooldownHours = 6 | 24 | 72 | 168;
export type SignalRetentionDays = 30 | 60 | 90 | 365;

export interface SignalSlackChannel {
  integrationAccountId: string;
  channelId: string;
}

// Coding agents a finding's Slack message opens with its prompt filled in,
// and the Claude Code apps Open in Claude can start.
export const signalCodingAgents = ["claude", "codex", "conductor", "capy", "cmux", "replicas"] as const;
export type SignalCodingAgent = (typeof signalCodingAgents)[number];
export type SignalClaudeSurface = "terminal" | "desktop" | "web";

export interface SignalCodingAgents {
  // In button order. Agents get a button while they fit on one line with
  // the other buttons; the rest go in a menu at the end of it.
  agents: SignalCodingAgent[];
  claudeSurface: SignalClaudeSurface;
}

export interface SignalSettings {
  enabled: boolean;
  // True once Signal has been turned on, even if it is off now.
  setupComplete?: boolean;
  slack: SignalSlackChannel | null;
  repositoryIds: string[];
  // Findings below it stay on the Findings page: not posted, not billed.
  minimumSeverity: SignalSeverity;
  // Null allows the most the workspace may set, `limits.dailyInvestigationCap`.
  dailyInvestigationCap: number | null;
  dismissalCooldownHours: SignalCooldownHours;
  // Exact service names, or a prefix ending in "*".
  skippedServices: string[];
  notes: string;
  // Whether investigations search Slack for problems the team already
  // knows about, and the channels they search.
  slackScan: { enabled: boolean; channels: SignalSlackChannel[] };
  // Days Signal keeps findings, investigations, and the data it stored for
  // them. Null keeps them until the workspace is deleted.
  retentionDays: SignalRetentionDays | null;
  // The Jira project findings are filed in, or null when Jira is off.
  jira: SignalJiraSettings | null;
  // The Linear team findings are filed in, or null when Linear is off.
  // Missing from older servers.
  linear?: SignalLinearSettings | null;
  codingAgents: SignalCodingAgents;
  // Whether findings posted to Slack have Open a fix PR, which asks Signal
  // to fix the problem in the selected repositories and open a pull request.
  fixPullRequests: boolean;
  // Whether a Replicas automation webhook is saved, which adds Send to
  // Replicas to findings in Slack. The URL itself is never sent back.
  replicas: { connected: boolean };
  // Whether a Discord channel webhook is saved. Findings are posted to it,
  // and to the Slack channel when one is chosen too. The URL itself is
  // never sent back.
  discord: { connected: boolean };
  // Whether a PagerDuty integration key is saved, which SEV-1 findings
  // page, and why PagerDuty refused the last page. The key itself is never
  // sent back.
  pagerduty: SignalPagerDuty;
  // Whether every posted finding is emailed to the workspace's members.
  email: boolean;
  // Why Slack or Discord refuses Signal's posts, or null while posts go
  // through. Findings waiting to be posted expire a day after they were made.
  delivery: SignalDeliveryProblem | null;
  limits: { dailyInvestigationCap: number };
}

export interface SignalPagerDuty {
  connected: boolean;
  // The severities whose findings page PagerDuty.
  severities: SignalSeverity[];
  error: { message: string; since: string } | null;
}

export interface SignalDeliveryProblem {
  problem: "not_in_channel" | "channel_gone" | "access_revoked" | "disconnected" | "discord_webhook_gone";
  since: string;
  waiting: number;
  firstExpiresAt: string | null;
}

export interface SignalPlan {
  id: string;
  name: string;
  price: number;
  included: number;
  // Dollars per finding past the included ones. Null when the included
  // findings are a cap.
  overagePrice: number | null;
  // Whether the workspace can invite teammates on this plan.
  includesTeammates: boolean;
}

export interface SignalBilling {
  // False where the deployment does not bill, such as local development.
  enabled: boolean;
  plan: { id: string; name: string; price: number; cancelsAtPeriodEnd: boolean } | null;
  included: number;
  // Whether findings past `included` are billed instead of stopping Signal.
  overageAllowed: boolean;
  used: number;
  remaining: number;
  // Milliseconds since the epoch.
  resetsAt: number | null;
  plans: SignalPlan[];
  // Whether the workspace may choose how long Signal keeps its data: on
  // Team, or where the deployment does not bill.
  includesRetention?: boolean;
  // The findings a workspace gets free once it adds a card, and whether it
  // has. Missing from older servers.
  freeFindings?: { count: number; granted: boolean };
}

// What a locked finding shows: what was found, not why.
export interface SignalLockedFinding {
  id: string;
  title: string;
  severity: SignalSeverity;
  service: string | null;
  status: SignalFindingStatus;
  postedAt: string;
}

export class SignalFindingLockedError extends Error {
  constructor(message: string, readonly finding: SignalLockedFinding) {
    super(message);
  }
}

export const signalPeriods = [7, 14, 30] as const;
export type SignalPeriod = (typeof signalPeriods)[number];
export const findingsPageSize = 25;

async function signalJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/signal${path}`, init);
  const body = (await response.json().catch(() => null)) as T | null;
  if (!response.ok) throw new Error(apiErrorMessage(body, response.status));
  return body as T;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export function fetchFindings(input: { days: SignalPeriod; limit?: number; search: string; offset: number }) {
  const query = new URLSearchParams({
    days: String(input.days),
    limit: String(input.limit ?? findingsPageSize),
    offset: String(input.offset),
    ...(input.search.trim() ? { search: input.search.trim() } : {}),
  });
  return signalJson<{ total: number; findings: SignalFindingSummary[] }>(`/findings?${query}`);
}

// Throws SignalFindingLockedError for a locked finding.
export async function fetchFinding(id: string) {
  const response = await fetch(`/api/signal/findings/${encodeURIComponent(id)}`);
  const body = (await response.json().catch(() => null)) as unknown;
  if (response.status === 402 && isLocked(body)) throw new SignalFindingLockedError(body.error, body.finding);
  if (!response.ok) throw new Error(apiErrorMessage(body, response.status));
  return body as SignalFindingDetail;
}

function isLocked(body: unknown): body is { error: string; code: "locked"; finding: SignalLockedFinding } {
  return typeof body === "object" && body !== null && (body as { code?: unknown }).code === "locked"
    && typeof (body as { finding?: unknown }).finding === "object" && (body as { finding?: unknown }).finding !== null;
}

export function setFindingStatus(id: string, status: SignalFindingStatus) {
  return signalJson<{ status: SignalFindingStatus }>(`/findings/${encodeURIComponent(id)}/status`, jsonBody("POST", { status }));
}

export function recordPromptCopied(id: string) {
  return signalJson<{ status: SignalFindingStatus }>(`/findings/${encodeURIComponent(id)}/copied`, { method: "POST" });
}

// Files the finding in Jira, or returns the issue already filed for it.
export function fileFindingInJira(id: string) {
  return signalJson<{ issue: SignalJiraIssue; created: boolean }>(`/findings/${encodeURIComponent(id)}/jira`, { method: "POST" });
}

// Files the finding in Linear, or returns the issue already filed for it.
export function fileFindingInLinear(id: string) {
  return signalJson<{ issue: SignalLinearIssue; created: boolean }>(`/findings/${encodeURIComponent(id)}/linear`, { method: "POST" });
}

export interface SignalLinearTeam { id: string; key: string; name: string }

export async function fetchLinearTeams(integrationAccountId: string) {
  const query = new URLSearchParams({ integrationAccountId });
  return (await signalJson<{ teams: SignalLinearTeam[] }>(`/linear/teams?${query}`)).teams;
}

export interface SignalJiraProject { id: string; key: string; name: string }
export interface SignalJiraIssueType { id: string; name: string }

export async function fetchJiraProjects(integrationAccountId: string) {
  const query = new URLSearchParams({ integrationAccountId });
  return (await signalJson<{ projects: SignalJiraProject[] }>(`/jira/projects?${query}`)).projects;
}

export async function fetchJiraIssueTypes(integrationAccountId: string, projectId: string) {
  const query = new URLSearchParams({ integrationAccountId });
  return (await signalJson<{ issueTypes: SignalJiraIssueType[] }>(
    `/jira/projects/${encodeURIComponent(projectId)}/issue-types?${query}`,
  )).issueTypes;
}

export function fetchUsage(days: SignalPeriod) {
  return signalJson<{ daily: SignalUsageDay[] }>(`/usage?days=${days}`);
}

// Older servers return only `enabled`, `slack`, and `repositoryIds`; the
// other fields take the server's defaults.
export function withSettingsDefaults(settings: Partial<SignalSettings> & Pick<SignalSettings, "enabled" | "slack" | "repositoryIds">): SignalSettings {
  return {
    ...settings,
    minimumSeverity: settings.minimumSeverity ?? "SEV-3",
    dailyInvestigationCap: settings.dailyInvestigationCap ?? null,
    dismissalCooldownHours: settings.dismissalCooldownHours ?? 24,
    skippedServices: settings.skippedServices ?? [],
    notes: settings.notes ?? "",
    slackScan: settings.slackScan ?? { enabled: false, channels: [] },
    retentionDays: settings.retentionDays ?? null,
    jira: settings.jira ?? null,
    linear: settings.linear ?? null,
    codingAgents: settings.codingAgents ?? { agents: ["claude", "codex"], claudeSurface: "terminal" },
    fixPullRequests: settings.fixPullRequests ?? false,
    replicas: settings.replicas ?? { connected: false },
    discord: settings.discord ?? { connected: false },
    pagerduty: {
      ...(settings.pagerduty ?? { connected: false, error: null }),
      // Older servers send no severities; they page SEV-1 only.
      severities: settings.pagerduty?.severities ?? ["SEV-1"],
    },
    email: settings.email ?? false,
    delivery: settings.delivery ?? null,
    limits: settings.limits ?? { dailyInvestigationCap: 50 },
  };
}

// What a save sends: everything but the read-only fields.
export function settingsBody(settings: SignalSettings) {
  return {
    enabled: settings.enabled,
    slack: settings.slack,
    email: settings.email,
    repositoryIds: settings.repositoryIds,
    minimumSeverity: settings.minimumSeverity,
    // In severity order, without repeats.
    pagerdutySeverities: signalSeverities.filter((severity) => settings.pagerduty.severities.includes(severity)),
    dailyInvestigationCap: settings.dailyInvestigationCap,
    dismissalCooldownHours: settings.dismissalCooldownHours,
    skippedServices: settings.skippedServices,
    notes: settings.notes,
    slackScan: settings.slackScan,
    retentionDays: settings.retentionDays,
    jira: settings.jira,
    linear: settings.linear ?? null,
    codingAgents: settings.codingAgents,
    fixPullRequests: settings.fixPullRequests,
  };
}

export async function fetchSignalSettings() {
  return withSettingsDefaults(await signalJson<SignalSettings>("/settings"));
}

export async function saveSignalSettings(settings: SignalSettings) {
  return withSettingsDefaults(await signalJson<SignalSettings>("/settings", jsonBody("PUT", settingsBody(settings))));
}

// Posts a message with the buttons findings get to the findings channel.
export async function sendSignalTestMessage() {
  return signalJson<{ channelId: string }>("/settings/test-message", { method: "POST" });
}

// Saves the webhook URL of a Replicas automation, or removes it with null.
export async function saveReplicasWebhook(webhookUrl: string | null) {
  return withSettingsDefaults(await signalJson<SignalSettings>("/settings/replicas", jsonBody("PUT", { webhookUrl })));
}

// Saves the integration key of a PagerDuty Events API v2 integration, or
// removes it with null. SEV-1 findings posted from then on page it.
export async function savePagerDutyKey(routingKey: string | null) {
  return withSettingsDefaults(await signalJson<SignalSettings>("/settings/pagerduty", jsonBody("PUT", { routingKey })));
}

// Pages the saved PagerDuty service with a test incident.
export async function sendPagerDutyTestPage() {
  return signalJson<{ sent: true }>("/settings/pagerduty/test", { method: "POST" });
}

// Why a Discord webhook was not saved. refused: Discord rejected the test
// message. unavailable: Discord did not answer, so the URL may be fine.
export type DiscordSaveErrorCode = "invalid_url" | "refused" | "unavailable" | "last_destination" | "failed";

export class DiscordSaveError extends Error {
  constructor(message: string, readonly code: DiscordSaveErrorCode) {
    super(message);
    this.name = "DiscordSaveError";
  }
}

const discordHosts = new Set(["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"]);
const discordWebhookPath = /^\/api(?:\/v\d{1,2})?\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{60,100}\/?$/u;

// What is wrong with a pasted Discord webhook URL before it is sent, or
// null when it has the form Signal accepts. The server checks it again.
export function discordWebhookUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "Paste a Discord webhook URL; it starts with https://discord.com/api/webhooks/.";
  }
  if (url.hostname === "slack.com" || url.hostname.endsWith(".slack.com")) {
    return "This is a Slack link. Paste a Discord webhook URL; it starts with https://discord.com/api/webhooks/.";
  }
  if (discordHosts.has(url.hostname) && url.pathname.startsWith("/channels/")) {
    return "This is a link to a Discord channel. Paste the channel's webhook URL; it starts with https://discord.com/api/webhooks/.";
  }
  const valid = url.protocol === "https:" && discordHosts.has(url.hostname) && url.port === "" &&
    url.username === "" && url.password === "" && url.search === "" && url.hash === "" &&
    discordWebhookPath.test(url.pathname);
  return valid ? null : "Paste a Discord webhook URL; it starts with https://discord.com/api/webhooks/.";
}

// Saves the webhook URL of a Discord channel, or removes it with null.
// Signal posts a short message to the channel to check the URL first.
export async function saveDiscordWebhook(webhookUrl: string | null) {
  let response: Response;
  try {
    response = await fetch("/api/signal/settings/discord", jsonBody("PUT", { webhookUrl }));
  } catch {
    throw new DiscordSaveError("Could not reach Superlog. Try again in a minute.", "unavailable");
  }
  const body = await response.json().catch(() => null) as (SignalSettings & { code?: string }) | null;
  if (!response.ok) {
    const code = body?.code;
    throw new DiscordSaveError(
      apiErrorMessage(body, response.status),
      code === "invalid_url" || code === "refused" || code === "unavailable" || code === "last_destination"
        ? code
        : response.status >= 500 ? "unavailable" : "failed",
    );
  }
  return withSettingsDefaults(body as SignalSettings);
}

// Where findings go: a Slack channel, a Discord webhook, email, or more
// than one.
export function findingsDestinationChosen(settings: Pick<SignalSettings, "slack" | "discord" | "email">) {
  return Boolean(settings.slack) || settings.discord.connected || settings.email;
}

// Where findings go, in words: "Slack", "Slack and Discord", or "workspace
// members by email". Empty when nothing is chosen.
export function findingsDestinationText(settings: Pick<SignalSettings, "slack" | "discord" | "email">) {
  const channels = [settings.slack ? "Slack" : null, settings.discord.connected ? "Discord" : null].filter(Boolean).join(" and ");
  const email = settings.email ? "workspace members by email" : "";
  return [channels, email].filter(Boolean).join(" and to ");
}

export function fetchSignalBilling() {
  return signalJson<SignalBilling>("/billing");
}

// Returns the checkout page, or no URL when the plan changed without one.
// Checkout returns to setup, to Billing, or to a finding the plan unlocks.
export type SignalCheckoutReturn = "/settings/billing" | `/signal/findings/${string}`;

export function startSignalCheckout(planId: string, returnTo?: SignalCheckoutReturn) {
  return signalJson<{ url: string | null }>("/billing/checkout", jsonBody("POST", { planId, returnTo }));
}

// Grants the workspace's free findings once it has a card on file. Without
// one, returns the page to add it, which comes back to setup.
export function startSignalFreeFindings() {
  return signalJson<{ granted: boolean; url: string | null }>("/billing/free-findings", jsonBody("POST", { returnTo: "/signal/setup/plan" }));
}

// Whether the workspace is on its free findings: granted, and no plan yet.
export function onFreeFindings(billing: SignalBilling) {
  return billing.enabled && billing.plan === null && billing.freeFindings?.granted === true;
}

// Whether the workspace can still add a card for its free findings.
export function canStartFreeFindings(billing: SignalBilling) {
  return billing.enabled && billing.plan === null && billing.freeFindings !== undefined && !billing.freeFindings.granted;
}

export function openSignalBillingPortal() {
  return signalJson<{ url: string }>("/billing/portal", { method: "POST" });
}

// Ends the plan when its paid period ends.
export function cancelSignalPlan() {
  return signalJson<{ ok: true }>("/billing/cancel", { method: "POST" });
}

// Keeps the plan after it was set to end.
export function resumeSignalPlan() {
  return signalJson<{ ok: true }>("/billing/resume", { method: "POST" });
}

// Signal can be turned on with a plan, with free findings or findings
// granted by hand, or where the deployment does not bill.
export function canTurnOnSignal(billing: SignalBilling) {
  return !billing.enabled || billing.plan !== null || billing.included > 0 || billing.freeFindings?.granted === true;
}

export function shortDate(date: Date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function utcDay(date: Date) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

// "Today", "Yesterday", or a short date, by UTC day.
export function dayLabel(date: Date, now: Date) {
  const days = Math.round((utcDay(now) - utcDay(date)) / 86_400_000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : shortDate(date);
}

// How long ago a finding was posted: minutes and hours today, then the day.
export function foundLabel(date: Date, now: Date) {
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  if (utcDay(date) === utcDay(now)) {
    if (minutes < 1) return "Just now";
    if (minutes < 60) return `${minutes}m ago`;
    return `${Math.floor(minutes / 60)}h ago`;
  }
  return dayLabel(date, now);
}

// Findings in the order given, grouped by the UTC day they were posted.
export function groupFindingsByDay<T extends { postedAt: string }>(findings: readonly T[], now: Date) {
  const groups: Array<{ key: string; label: string; findings: T[] }> = [];
  for (const finding of findings) {
    const posted = new Date(finding.postedAt);
    const key = posted.toISOString().slice(0, 10);
    const group = groups.at(-1);
    if (group?.key === key) group.findings.push(finding);
    else groups.push({ key, label: dayLabel(posted, now), findings: [finding] });
  }
  return groups;
}

export function usageTotals(daily: readonly SignalUsageDay[]) {
  const total = daily.reduce((sum, day) => sum + day.total, 0);
  const accepted = daily.reduce((sum, day) => sum + day.accepted, 0);
  return { total, accepted, acceptedPercent: total ? accepted / total * 100 : 0 };
}

// A round axis maximum, so small counts do not fill the whole chart.
export function chartMax(values: readonly number[]) {
  const highest = Math.max(0, ...values);
  return highest <= 3 ? 3 : Math.ceil(highest / 3) * 3;
}

export function findingStatusLabel(status: SignalFindingStatus) {
  return status === "accepted" ? "Accepted" : status === "irrelevant" ? "Irrelevant" : status === "resolved" ? "Resolved" : "New";
}

// The OAuth start of a provider, coming back to the given setup page.
export function connectionStartUrl(connectUrl: string, returnTo: string) {
  const url = new URL(connectUrl, window.location.origin);
  url.searchParams.set("returnTo", returnTo);
  return `${url.pathname}${url.search}`;
}

// The top of an evidence chart's axis: three equal steps of 1, 2, 2.5, or 5
// times a power of ten, so each gridline reads as a round number.
export function evidenceAxisMax(values: ReadonlyArray<number | null>): number {
  const highest = Math.max(0, ...values.filter((value): value is number => value !== null && Number.isFinite(value)));
  if (highest === 0) return 3;
  const rough = highest / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= rough) ?? 10 * power;
  return Number((step * 3).toPrecision(12));
}

// The axis of an evidence chart: from zero, or from a round number below the
// lowest value when some are negative, in three equal round steps.
export function evidenceAxisRange(values: ReadonlyArray<number | null>): { min: number; max: number } {
  const present = values.filter((value): value is number => value !== null && Number.isFinite(value));
  const low = Math.min(0, ...present);
  const high = Math.max(0, ...present);
  if (low === 0) return { min: 0, max: evidenceAxisMax(present) };
  if (high === 0) return { min: -evidenceAxisMax(present.map((value) => -value)), max: 0 };
  const round = (value: number) => Number(value.toPrecision(12));
  let step = evidenceAxisMax([high - low]) / 3;
  for (;;) {
    const min = Math.floor(low / step) * step;
    if (min + 3 * step >= high) return { min: round(min), max: round(min + 3 * step) };
    step = evidenceAxisMax([3 * step * 1.0001]) / 3;
  }
}

const compactAxisNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

// A short axis label, such as 20K, 30s, or 250ms.
export function evidenceAxisLabel(value: number, unit: SignalEvidenceUnit): string {
  if (value === 0) return unit === "duration_ms" || unit === "duration_s" ? "0s" : "0";
  if (value < 0) return `-${evidenceAxisLabel(-value, unit)}`;
  if (unit === "duration_ms" || unit === "duration_s") {
    const milliseconds = unit === "duration_s" ? value * 1000 : value;
    if (milliseconds >= 60_000) return `${compactAxisNumber.format(milliseconds / 60_000)}m`;
    if (milliseconds >= 1000) return `${compactAxisNumber.format(milliseconds / 1000)}s`;
    return `${compactAxisNumber.format(milliseconds)}ms`;
  }
  if (unit === "bytes") {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let size = value;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index += 1;
    }
    return `${compactAxisNumber.format(size)}${units[index]}`;
  }
  return `${compactAxisNumber.format(value)}${unit === "percent" ? "%" : ""}`;
}

export type SignalEvidenceUnit = Extract<SignalEvidenceView, { type: "chart" }>["unit"];

// "1-minute buckets", "10-minute buckets", "1-hour buckets".
export function evidenceBucketLabel(stepMs: number): string {
  const units: Array<[number, string]> = [[86_400_000, "day"], [3_600_000, "hour"], [60_000, "minute"], [1000, "second"]];
  for (const [size, name] of units) {
    if (stepMs >= size && stepMs % size === 0) return `${stepMs / size}-${name} buckets`;
  }
  return "";
}

// One unitless series of whole numbers draws as bars, like a count;
// anything else as lines.
export function evidenceChartBars(view: Extract<SignalEvidenceView, { type: "chart" }>): boolean {
  return view.unit === "none" && view.series.length === 1 && view.series[0]!.values.every((value) => value === null || (Number.isInteger(value) && value >= 0));
}

// A legend's value: the total of a count, or a line's latest value.
export function evidenceLegendValue(values: ReadonlyArray<number | null>, bars: boolean): number | null {
  const present = values.filter((value): value is number => value !== null);
  if (present.length === 0) return null;
  return bars ? present.reduce((sum, value) => sum + value, 0) : present.at(-1)!;
}
