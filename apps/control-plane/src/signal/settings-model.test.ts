import { describe, expect, it } from "vitest";
import { findingsDestinationChosen, findingsDestinationText, settingsBody, withSettingsDefaults, type SignalSettings, type SignalSeverity } from "./model";
import { capOptions, fixPullRequestsDescription, maxSkippedServices, skippedServiceError } from "./settings-model";

describe("Signal settings", () => {
  it("offers the daily caps up to the most allowed", () => {
    expect(capOptions(50, null)).toEqual([10, 25, 50]);
    expect(capOptions(60, null)).toEqual([10, 25, 50, 60]);
    expect(capOptions(500, null)).toEqual([10, 25, 50, 100, 200, 500]);
    expect(capOptions(5, null)).toEqual([5]);
    expect(capOptions(50, 30)).toEqual([10, 25, 30, 50]);
  });

  it("accepts service names and prefixes the server accepts", () => {
    expect(skippedServiceError("load-tester", [])).toBeNull();
    expect(skippedServiceError("staging-*", [])).toBeNull();
    expect(skippedServiceError("svc:a/b.c_d", [])).toBeNull();
    expect(skippedServiceError("", [])).toBe("Enter a service name.");
    expect(skippedServiceError("*", [])).not.toBeNull();
    expect(skippedServiceError("a*b", [])).not.toBeNull();
    expect(skippedServiceError("two words", [])).not.toBeNull();
    expect(skippedServiceError("a".repeat(201), [])).toBe("Use 200 characters or fewer.");
    expect(skippedServiceError("api", ["api"])).toBe("api is already skipped.");
    expect(skippedServiceError("api", Array.from({ length: maxSkippedServices }, (_, index) => `s${index}`))).not.toBeNull();
  });

  it("fills settings an older server leaves out, and sends no read-only fields", () => {
    const settings = withSettingsDefaults({ enabled: true, setupComplete: true, slack: null, repositoryIds: ["r"] });
    expect(settings).toMatchObject({
      minimumSeverity: "SEV-3", dailyInvestigationCap: null, dismissalCooldownHours: 24, skippedServices: [], notes: "",
      slackScan: { enabled: false, channels: [] }, retentionDays: null, replicas: { connected: false }, discord: { connected: false }, pagerduty: { connected: false, severities: ["SEV-1"], error: null }, email: false, jira: null, linear: null,
      codingAgents: { agents: ["claude", "codex"], claudeSurface: "terminal" }, fixPullRequests: false,
      limits: { dailyInvestigationCap: 50 },
    });
    expect(Object.keys(settingsBody(settings)).sort()).toEqual([
      "codingAgents", "dailyInvestigationCap", "dismissalCooldownHours", "email", "enabled", "fixPullRequests", "jira", "linear", "minimumSeverity", "notes", "pagerdutySeverities", "repositoryIds", "retentionDays", "skippedServices", "slack", "slackScan",
    ]);
    expect(settingsBody(settings).fixPullRequests).toBe(false);
    expect(settingsBody({ ...settings, fixPullRequests: true }).fixPullRequests).toBe(true);
  });

  it("says what Open a fix PR does, and when Signal has no repositories to change", () => {
    expect(fixPullRequestsDescription({ fixPullRequests: false, repositoryIds: [] })).toContain("Add an Open a fix PR button");
    const noRepositories = fixPullRequestsDescription({ fixPullRequests: true, repositoryIds: [] });
    expect(noRepositories).toContain("no repositories to change");
    expect(noRepositories).toContain("Choose them under Sources");
    expect(fixPullRequestsDescription({ fixPullRequests: true, repositoryIds: ["r"] })).toContain("opens a pull request");
  });

  it("pages SEV-1 only when an older server sends no PagerDuty severities, and saves them in order", () => {
    const legacy = withSettingsDefaults({
      enabled: true, slack: null, repositoryIds: [], pagerduty: { connected: true, error: null } as unknown as SignalSettings["pagerduty"],
    });
    expect(legacy.pagerduty).toEqual({ connected: true, error: null, severities: ["SEV-1"] });
    const shuffled = { ...legacy, pagerduty: { ...legacy.pagerduty, severities: ["SEV-3", "SEV-1", "SEV-3"] as SignalSeverity[] } };
    expect(settingsBody(shuffled).pagerdutySeverities).toEqual(["SEV-1", "SEV-3"]);
  });

  it("lets findings go to a Slack channel, a Discord webhook, email, or more than one", () => {
    const slack = { integrationAccountId: "a", channelId: "C1" };
    const none = { slack: null, discord: { connected: false }, email: false };
    expect(findingsDestinationChosen(none)).toBe(false);
    expect(findingsDestinationChosen({ ...none, slack })).toBe(true);
    expect(findingsDestinationChosen({ ...none, discord: { connected: true } })).toBe(true);
    expect(findingsDestinationChosen({ ...none, email: true })).toBe(true);
    expect(findingsDestinationText({ ...none, slack, discord: { connected: true } })).toBe("Slack and Discord");
    expect(findingsDestinationText({ ...none, email: true })).toBe("workspace members by email");
    expect(findingsDestinationText({ ...none, slack, email: true })).toBe("Slack and to workspace members by email");
    expect(findingsDestinationText(none)).toBe("");
  });
});
