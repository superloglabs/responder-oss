import type { AgentOptions } from "../agents-api";
import type {
  Firewall,
  FirewallAddressSummary,
  FirewallBlockHours,
  FirewallChart,
  FirewallProvider,
  FirewallReason,
  FirewallSlackChannel,
  FirewallTarget,
} from "./firewall-model";
import { maxFirewallProjects } from "./firewall-model";
import { slackChannelLabel, slackChannels } from "./setup-data";
import type { ChecklistItem } from "./setup-shared";

export type FirewallTone = "danger" | "warning" | "neutral";

export const firewallReasonLabels: Record<FirewallReason, string> = {
  exploits: "Tried exploits",
  errors: "More errors than everyone",
  requests: "More requests than everyone",
};

export const firewallShortReasonLabels: Record<FirewallReason, string> = {
  exploits: "Tried exploits",
  errors: "More errors",
  requests: "More requests",
};

export const firewallBlockHoursLabels: Record<FirewallBlockHours, string> = {
  1: "1 hour",
  6: "6 hours",
  24: "24 hours",
  72: "3 days",
  168: "7 days",
};

// Dates and times are the member's own.
function localDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function daysBefore(date: Date, now: Date) {
  // Rounded, since a day with a clock change is not 24 hours long.
  return Math.round((localDay(now) - localDay(date)) / 86_400_000);
}

// Such as "3:06 PM".
export function timeLabel(date: Date) {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

// Such as "Today, 3:06 PM" or "Dec 21, 9:14 AM".
export function dateTimeLabel(date: Date, now: Date) {
  const days = daysBefore(date, now);
  const day = days === 0 ? "Today" : days === 1 ? "Yesterday" : days === -1 ? "Tomorrow"
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day}, ${timeLabel(date)}`;
}

// Such as "Today" or "Friday, Dec 26".
function dayHeading(date: Date, now: Date) {
  const days = daysBefore(date, now);
  return days === 0 ? "Today" : days === 1 ? "Yesterday"
    : date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}

// Such as "12m ago". An undecided address waits a day at most.
export function agoLabel(date: Date, now: Date) {
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  if (minutes < 1) return "Just now";
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

// How long a block still lasts, such as "22h left", rounded, so a block for a
// day does not start with 23 hours.
export function timeLeftLabel(until: Date, now: Date) {
  const minutes = Math.floor((until.getTime() - now.getTime()) / 60_000);
  if (minutes < 1) return "ending now";
  if (minutes < 60) return `${minutes}m left`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h left` : `${Math.floor(hours / 24)}d left`;
}

// Addresses in the order given, grouped by the day they were caught.
export function groupAddressesByDay<T extends { caughtAt: string }>(addresses: readonly T[], now: Date) {
  const groups: Array<{ key: number; label: string; addresses: T[] }> = [];
  for (const address of addresses) {
    const caught = new Date(address.caughtAt);
    const key = localDay(caught);
    const group = groups.at(-1);
    if (group?.key === key) group.addresses.push(address);
    else groups.push({ key, label: dayHeading(caught, now), addresses: [address] });
  }
  return groups;
}

// What was decided about an address, by whom, and a grey addition.
export function decisionLabel(
  address: Pick<FirewallAddressSummary, "status" | "decidedBy" | "blockedUntil" | "problem">,
  now: Date,
): { tone: FirewallTone; text: string; detail?: string } {
  const by = address.decidedBy ? ` by ${address.decidedBy}` : "";
  switch (address.status) {
    case "undecided": return { tone: "warning", text: address.problem ? "Couldn't block" : "Not decided" };
    case "blocked": return {
      tone: "danger",
      text: `Blocked${by}`,
      ...(address.blockedUntil && { detail: timeLeftLabel(new Date(address.blockedUntil), now) }),
    };
    case "ended": return { tone: "neutral", text: `Blocked${by}`, detail: "ended" };
    case "unblocked": return { tone: "neutral", text: `Unblocked${by}` };
    case "ignored": return { tone: "neutral", text: `Ignored${by}` };
    case "never_block": return { tone: "neutral", text: `Never block${by && `,${by}`}` };
    case "lifted": return { tone: "neutral", text: "Lifted, blocking paused" };
    case "not_blocked": return { tone: "neutral", text: address.problem ? "Couldn't block" : "Not blocked" };
  }
}

// The status alone, without who decided.
export function statusLabel(address: Pick<FirewallAddressSummary, "status" | "problem">) {
  if (address.status === "ended") return "Block ended";
  return decisionLabel({ ...address, decidedBy: null, blockedUntil: null }, new Date(0)).text;
}

// "a", "a and b", or "a, b, and c".
export function listNames(names: readonly string[]) {
  return new Intl.ListFormat("en-US", { type: "conjunction" }).format(names);
}

// Where caught addresses are posted at first: a channel called "security",
// or else where Signal posts findings.
export function defaultFirewallChannel(options: AgentOptions, findings: FirewallSlackChannel | null): FirewallSlackChannel | null {
  const security = slackChannels(options).find((channel) => slackChannelLabel(channel.displayName).toLowerCase() === "#security");
  return security ? { integrationAccountId: security.integrationAccountId, channelId: security.externalId } : findings;
}

// The channel's name, such as "#security". A channel the app no longer sees
// has none.
export function firewallChannelName(options: AgentOptions, channel: FirewallSlackChannel) {
  const found = slackChannels(options)
    .find((candidate) => candidate.integrationAccountId === channel.integrationAccountId && candidate.externalId === channel.channelId);
  return found ? slackChannelLabel(found.displayName) : "your Slack channel";
}

// What each mode does with a caught address. `channel` is where addresses
// are posted, or null when they are only listed in Firewall.
export function modeDescriptions(channel: string | null, blockHours: FirewallBlockHours): Record<Firewall["mode"], string> {
  const duration = firewallBlockHoursLabels[blockHours];
  return {
    monitor: `Superlog ${channel ? `posts the address to ${channel}` : "lists the address in Firewall"} with a Block button. Nothing is blocked until you click it.`,
    block: `Superlog blocks the address for ${duration} right away and ${channel ? `posts it to ${channel}` : "lists it in Firewall"} with an Unblock button.`,
  };
}

const targetNotes = {
  ready: { text: "Ready", tone: "muted" },
  needs_logs: { text: "Needs access logs", tone: "warning" },
  needs_waf: { text: "Needs AWS WAF", tone: "warning" },
  no_requests: { text: "No requests in 24 hours", tone: "muted" },
} as const;

const canProtect = (target: FirewallTarget) => target.state === "ready" || target.state === "no_requests";

// What is chosen before anyone chose: everything that is ready, except in a
// Vercel team with more projects than Firewall can protect.
export function initialTargets(targets: readonly FirewallTarget[]): string[] {
  const ready = targets.filter((target) => target.state === "ready");
  return ready.filter((target) => target.provider !== "vercel"
    || ready.filter((other) => other.integrationAccountId === target.integrationAccountId).length <= maxFirewallProjects)
    .map((target) => target.arn);
}

const targetNouns: Record<FirewallProvider, string> = { aws: "load balancers and sites", vercel: "projects" };

// Such as "load balancers, sites, and projects".
export function targetNoun(providers: readonly FirewallProvider[]) {
  return providers.length === 1 ? targetNouns[providers[0]!] : "load balancers, sites, and projects";
}

// Load balancers, sites, and projects as a list to choose from. One that is
// not ready can only be taken out. The account is named when there are several, and
// the location when two in it share a name.
export function targetItems(targets: readonly FirewallTarget[], selected: readonly string[]): ChecklistItem[] {
  const accounts = new Set(targets.map((target) => target.integrationAccountId)).size;
  return targets.map((target) => {
    const twin = targets.some((other) => other !== target && other.name === target.name && other.integrationAccountId === target.integrationAccountId);
    const detail = [accounts > 1 && target.accountName, twin && target.location].filter(Boolean).join(" · ");
    return {
      id: target.arn,
      label: target.name,
      ...(detail && { detail }),
      note: targetNotes[target.state],
      disabled: !canProtect(target) && !selected.includes(target.arn),
    };
  });
}

// What is wrong with an address or range typed into the never-block list, or
// null. The server checks it again.
export function neverBlockError(value: string, existing: readonly string[]): string | null {
  if (!value) return "Enter an address.";
  const [address = "", prefix, ...rest] = value.split("/");
  const v4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(address) && address.split(".").every((part) => Number(part) <= 255);
  const v6 = !v4 && address.includes(":") && URL.canParse(`http://[${address}]`);
  const prefixValid = prefix === undefined || (/^\d{1,3}$/u.test(prefix) && Number(prefix) <= (v4 ? 32 : 128));
  if ((!v4 && !v6) || rest.length > 0 || !prefixValid) return "Enter an IP address or a range, such as 203.0.113.0/24.";
  if (existing.includes(value)) return `${value} is already on the list.`;
  return null;
}

type Point = [x: number, y: number];

// A smooth line through the points that never goes past two neighbours.
function smoothLine(points: readonly Point[]) {
  const at = (index: number) => points[Math.min(points.length - 1, Math.max(0, index))]!;
  const round = (value: number) => Math.round(value * 10) / 10;
  return points.map(([x, y], index) => {
    if (index === 0) return `M${round(x)} ${round(y)}`;
    const [previousX, previousY] = at(index - 1);
    const within = (value: number) => Math.min(Math.max(previousY, y), Math.max(Math.min(previousY, y), value));
    const third = (x - previousX) / 3;
    return `C${round(previousX + third)} ${round(within(previousY + (y - at(index - 2)[1]) / 6))} `
      + `${round(x - third)} ${round(within(y - (at(index + 1)[1] - previousY) / 6))} ${round(x)} ${round(y)}`;
  }).join("");
}

// The chart of an address's requests: a grey line while it was quiet, then a
// red area from the minute before it stood out, and a dashed line at the
// next highest address's rate.
export function firewallChartPaths(
  chart: Pick<FirewallChart, "points" | "baseline">,
  { width, top, bottom }: { width: number; top: number; bottom: number },
) {
  const counts = chart.points.map((point) => point.count);
  const highest = Math.max(1, chart.baseline, ...counts);
  const y = (count: number) => bottom - (count / highest) * (bottom - top);
  const points = counts.map((count, index): Point => [counts.length > 1 ? (index / (counts.length - 1)) * width : 0, y(count)]);
  const loud = counts.findIndex((count) => count > Math.max(chart.baseline * 2, highest / 20));
  const start = loud < 0 ? points.length - 1 : Math.max(0, loud - 1);
  const quiet = points.slice(0, start + 1);
  const spike = loud < 0 ? [] : points.slice(start);
  const line = smoothLine(spike);
  return {
    baselineY: y(chart.baseline),
    quiet: quiet.length > 1 ? smoothLine(quiet) : "",
    spike: spike.length > 1 ? line : "",
    area: spike.length > 1 ? `${line}L${width} ${bottom}L${Math.round(spike[0]![0] * 10) / 10} ${bottom}Z` : "",
  };
}
