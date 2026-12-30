import { describe, expect, it } from "vitest";
import type { AgentOptions } from "../agents-api";
import type { FirewallAddressSummary, FirewallTarget } from "./firewall-model";
import {
  agoLabel,
  dateTimeLabel,
  decisionLabel,
  defaultFirewallChannel,
  firewallChannelName,
  firewallChartPaths,
  groupAddressesByDay,
  initialTargets,
  listNames,
  modeDescriptions,
  neverBlockError,
  statusLabel,
  targetItems,
  targetNoun,
  timeLeftLabel,
} from "./firewall-presentation";

// Local times, since members see their own.
const now = new Date(2026, 11, 28, 15, 10);
const at = (month: number, day: number, hour: number, minute = 0) => new Date(2026, month - 1, day, hour, minute);

const options = (...names: string[]) => ({
  accounts: [], repositories: [], secrets: [],
  resources: names.map((displayName, index) => ({ id: `r${index}`, integrationAccountId: "slack-account", kind: "slack_channel", externalId: `C${index}`, displayName })),
}) as unknown as AgentOptions;

describe("Firewall times", () => {
  it("labels days next to today by name", () => {
    expect(dateTimeLabel(at(12, 28, 14, 59), now)).toBe("Today, 2:59 PM");
    expect(dateTimeLabel(at(12, 27, 23, 5), now)).toBe("Yesterday, 11:05 PM");
    expect(dateTimeLabel(at(12, 29, 15, 6), now)).toBe("Tomorrow, 3:06 PM");
    expect(dateTimeLabel(at(12, 21, 9, 14), now)).toBe("Dec 21, 9:14 AM");
  });

  it("says how long ago an address was caught", () => {
    expect(agoLabel(at(12, 28, 15, 10), now)).toBe("Just now");
    expect(agoLabel(at(12, 28, 14, 58), now)).toBe("12m ago");
    expect(agoLabel(at(12, 27, 16, 0), now)).toBe("23h ago");
  });

  it("says how long a block lasts", () => {
    expect(timeLeftLabel(at(12, 28, 15, 10), now)).toBe("ending now");
    expect(timeLeftLabel(at(12, 28, 15, 50), now)).toBe("40m left");
    expect(timeLeftLabel(at(12, 29, 13, 20), now)).toBe("22h left");
    expect(timeLeftLabel(at(12, 29, 15, 9), now)).toBe("24h left");
    expect(timeLeftLabel(at(12, 31, 16, 0), now)).toBe("3d left");
  });

  it("groups addresses by the day they were caught, keeping their order", () => {
    const groups = groupAddressesByDay([
      { id: "a", caughtAt: at(12, 28, 15, 6).toISOString() },
      { id: "b", caughtAt: at(12, 28, 0, 1).toISOString() },
      { id: "c", caughtAt: at(12, 27, 23, 59).toISOString() },
      { id: "d", caughtAt: at(12, 25, 9, 2).toISOString() },
    ], now);
    expect(groups.map((group) => [group.label, group.addresses.map(({ id }) => id)])).toEqual([
      ["Today", ["a", "b"]],
      ["Yesterday", ["c"]],
      ["Friday, Dec 25", ["d"]],
    ]);
  });
});

describe("Firewall decisions", () => {
  const address = (patch: Partial<FirewallAddressSummary>) =>
    ({ status: "undecided" as const, decidedBy: null, blockedUntil: null, problem: null, ...patch });

  it("names who decided and how the block stands", () => {
    expect(decisionLabel(address({}), now)).toEqual({ tone: "warning", text: "Not decided" });
    expect(decisionLabel(address({ problem: "It has no AWS WAF." }), now).text).toBe("Couldn't block");
    expect(decisionLabel(address({ status: "blocked", decidedBy: "Maya", blockedUntil: at(12, 29, 14).toISOString() }), now))
      .toEqual({ tone: "danger", text: "Blocked by Maya", detail: "23h left" });
    expect(decisionLabel(address({ status: "ended", decidedBy: "Superlog" }), now))
      .toEqual({ tone: "neutral", text: "Blocked by Superlog", detail: "ended" });
    expect(decisionLabel(address({ status: "never_block", decidedBy: "Maya" }), now).text).toBe("Never block, by Maya");
    expect(decisionLabel(address({ status: "never_block" }), now).text).toBe("Never block");
    expect(decisionLabel(address({ status: "not_blocked" }), now).text).toBe("Not blocked");
    expect(decisionLabel(address({ status: "lifted", decidedBy: "Superlog" }), now).text).toBe("Lifted, blocking paused");
  });

  it("has a status without a name", () => {
    expect(statusLabel({ status: "blocked", problem: null })).toBe("Blocked");
    expect(statusLabel({ status: "ended", problem: null })).toBe("Block ended");
    expect(statusLabel({ status: "never_block", problem: null })).toBe("Never block");
  });
});

describe("Firewall setup", () => {
  it("posts to a channel called security, or else where findings go", () => {
    const findings = { integrationAccountId: "slack-account", channelId: "C0" };
    expect(defaultFirewallChannel(options("incidents", "#Security"), findings)).toEqual({ integrationAccountId: "slack-account", channelId: "C1" });
    expect(defaultFirewallChannel(options("incidents", "security-review"), findings)).toBe(findings);
    expect(defaultFirewallChannel(options(), null)).toBeNull();
    expect(firewallChannelName(options("incidents"), findings)).toBe("#incidents");
    expect(firewallChannelName(options(), findings)).toBe("your Slack channel");
  });

  it("says where addresses go when nothing is posted", () => {
    expect(modeDescriptions("#security", 24).block)
      .toBe("Superlog blocks the address for 24 hours right away and posts it to #security with an Unblock button.");
    expect(modeDescriptions(null, 24).monitor)
      .toBe("Superlog lists the address in Firewall with a Block button. Nothing is blocked until you click it.");
  });

  it("lets only ready load balancers be chosen, and any be taken out", () => {
    const target = (arn: string, patch: Partial<FirewallTarget> = {}): FirewallTarget => ({
      integrationAccountId: "one", provider: "aws", accountName: "acme-production", arn, kind: "load_balancer", name: arn, location: "eu-west-3", state: "ready", selected: false, ...patch,
    });
    const targets = [target("api"), target("web", { state: "needs_waf" }), target("old", { state: "needs_logs" })];
    expect(targetItems(targets, ["old"])).toEqual([
      { id: "api", label: "api", note: { text: "Ready", tone: "muted" }, disabled: false },
      { id: "web", label: "web", note: { text: "Needs AWS WAF", tone: "warning" }, disabled: true },
      { id: "old", label: "old", note: { text: "Needs access logs", tone: "warning" }, disabled: false },
    ]);
    expect(targetItems([target("a", { name: "api" }), target("b", { name: "api", location: "us-east-1" })], []).map((item) => item.detail))
      .toEqual(["eu-west-3", "us-east-1"]);
    expect(targetItems([target("a"), target("b", { integrationAccountId: "two", accountName: "acme-staging" })], []).map((item) => item.detail))
      .toEqual(["acme-production", "acme-staging"]);
  });

  it("lets a Vercel project without requests be chosen, but does not choose it", () => {
    const project = (arn: string, patch: Partial<FirewallTarget> = {}): FirewallTarget => ({
      integrationAccountId: "team", provider: "vercel", accountName: "Acme", arn, kind: "vercel_project", name: arn, location: "Vercel", state: "ready", selected: false, ...patch,
    });
    const targets = [project("web"), project("docs", { state: "no_requests" })];
    expect(targetItems(targets, [])).toEqual([
      { id: "web", label: "web", note: { text: "Ready", tone: "muted" }, disabled: false },
      { id: "docs", label: "docs", note: { text: "No requests in 24 hours", tone: "muted" }, disabled: false },
    ]);
    expect(initialTargets(targets)).toEqual(["web"]);
    // Nobody can tell which 40 of a team's projects matter.
    const many = Array.from({ length: 41 }, (_, index) => project(`p${index}`));
    expect(initialTargets([...many, project("other", { integrationAccountId: "second" })])).toEqual(["other"]);
    expect(initialTargets(many.slice(1))).toHaveLength(40);
  });

  it("names what can be protected", () => {
    expect(targetNoun(["aws"])).toBe("load balancers and sites");
    expect(targetNoun(["vercel"])).toBe("projects");
    expect(targetNoun(["aws", "vercel"])).toBe("load balancers, sites, and projects");
  });

  it("lists names in a sentence", () => {
    expect(listNames(["a"])).toBe("a");
    expect(listNames(["a", "b", "c"])).toBe("a, b, and c");
  });
});

describe("the never-block list", () => {
  it("accepts addresses and ranges", () => {
    for (const value of ["203.0.113.9", "203.0.113.0/24", "2001:db8::1", "2001:db8::/48"]) expect(neverBlockError(value, [])).toBeNull();
  });

  it("explains what is wrong", () => {
    expect(neverBlockError("", [])).toBe("Enter an address.");
    for (const value of ["office", "203.0.113", "203.0.113.256", "203.0.113.0/33", "203.0.113.0/", "2001:db8::/129", "1.2.3.4/8/8"]) {
      expect(neverBlockError(value, [])).toMatch(/^Enter an IP address or a range/u);
    }
    expect(neverBlockError("203.0.113.9", ["203.0.113.9"])).toBe("203.0.113.9 is already on the list.");
  });
});

describe("the requests chart", () => {
  const size = { width: 100, top: 0, bottom: 100 };
  const points = (...counts: number[]) => counts.map((count, index) => ({ at: new Date(index * 60_000).toISOString(), count }));

  it("turns red the minute before the address stood out", () => {
    const paths = firewallChartPaths({ points: points(0, 2, 0, 50, 100), baseline: 2 }, size);
    expect(paths.baselineY).toBe(98);
    expect(paths.quiet.startsWith("M0 100")).toBe(true);
    expect(paths.quiet.endsWith("50 100")).toBe(true);
    expect(paths.spike.startsWith("M50 100")).toBe(true);
    expect(paths.spike.endsWith("100 0")).toBe(true);
    expect(paths.area.endsWith("L100 100L50 100Z")).toBe(true);
  });

  it("stays grey when it never stood out, and draws a spike from the first minute", () => {
    expect(firewallChartPaths({ points: points(1, 1, 1), baseline: 2 }, size)).toMatchObject({ spike: "", area: "" });
    expect(firewallChartPaths({ points: points(90, 100), baseline: 2 }, size)).toMatchObject({ quiet: "" });
    expect(firewallChartPaths({ points: [], baseline: 0 }, size)).toMatchObject({ quiet: "", spike: "", area: "" });
  });
});
