import { describe, expect, it } from "vitest";
import { automationTemplates } from "./automation-templates";
import {
  connectedProviders,
  onboardingStepAtPath,
  onboardingStepFromPath,
  onboardingSteps,
  recommendedTemplates,
  returnedConnectionError,
  templateProviders,
} from "./onboarding-presentation";

const ids = (connected: string[]) => recommendedTemplates(connected).map(({ template }) => template.id);

describe("onboarding steps", () => {
  it("lists the same steps on every installation", () => {
    expect(onboardingSteps).toEqual(["workspace", "code", "alerts", "usage", "templates"]);
  });

  it("opens the code step for unknown steps and the finished workspace step", () => {
    expect(onboardingStepFromPath("alerts")).toBe("alerts");
    expect(onboardingStepFromPath("plan")).toBe("code");
    expect(onboardingStepFromPath("workspace")).toBe("code");
    expect(onboardingStepFromPath(undefined)).toBe("code");
  });

  it("reads the step from setup URLs only", () => {
    expect(onboardingStepAtPath("/onboarding/usage")).toBe("usage");
    expect(onboardingStepAtPath("/onboarding/")).toBe("code");
    expect(onboardingStepAtPath("/onboarding")).toBe("code");
    expect(onboardingStepAtPath("/onboarding-guide")).toBeNull();
    expect(onboardingStepAtPath("/onboarding/product")).toBeNull();
    expect(onboardingStepAtPath("/onboarding/telemetry")).toBeNull();
    expect(onboardingStepAtPath("/app")).toBeNull();
  });
});

describe("connectedProviders", () => {
  it("counts only providers with a working connection", () => {
    expect(connectedProviders([
      { id: "github", state: "connected" },
      { id: "sentry", state: "available" },
      { id: "slack", state: "setup_required" },
    ])).toEqual(["github"]);
  });
});

describe("returnedConnectionError", () => {
  it("explains a failed or cancelled connection for the provider it names", () => {
    expect(returnedConnectionError("?integration=posthog&status=error&reason=connection_failed", "posthog"))
      .toBe("The connection could not be completed.");
    expect(returnedConnectionError("?integration=posthog&status=error&reason=cancelled", "posthog"))
      .toBe("The connection was cancelled.");
  });

  it("tells the person who can connect a GitHub installation they cannot fully see", () => {
    expect(returnedConnectionError("?integration=github&status=error&reason=partial_repository_access", "github"))
      .toMatch(/organization owner or admin, or someone with access to every repository of that installation/u);
  });

  it("tells the person who can connect a GitHub installation they can only partly write to", () => {
    expect(returnedConnectionError("?integration=github&status=error&reason=read_only_repository_access", "github"))
      .toMatch(/write access to every repository of that installation/u);
  });

  it("tells the person who can connect a Slack workspace another Superlog workspace holds", () => {
    expect(returnedConnectionError("?integration=slack&status=error&reason=slack_team_connected_elsewhere", "slack"))
      .toMatch(/owner or admin of that Superlog workspace/u);
  });

  it("ignores other providers, successful connections, and plain visits", () => {
    expect(returnedConnectionError("?integration=datadog&status=error", "posthog")).toBeNull();
    expect(returnedConnectionError("?integration=posthog&status=connected", "posthog")).toBeNull();
    expect(returnedConnectionError("", "posthog")).toBeNull();
  });
});

describe("recommendedTemplates", () => {
  it("lists trigger and connector providers once", () => {
    const sentryAlerts = automationTemplates.find((template) => template.id === "triage-sentry-issues")!;
    expect(templateProviders(sentryAlerts)).toEqual(["sentry", "github", "slack"]);
  });

  it("starts with Slack triage and Sentry alerts when Sentry is connected", () => {
    expect(ids(["github", "sentry", "slack"])).toEqual([
      "triage-slack-alerts",
      "triage-sentry-issues",
      "match-reports-to-errors",
    ]);
  });

  it("alerts on errors from Datadog or Grafana when Sentry is not connected", () => {
    expect(ids(["github", "datadog", "slack"]).slice(0, 2)).toEqual(["triage-slack-alerts", "alert-on-critical-datadog-errors"]);
    expect(ids(["github", "grafana", "slack"]).slice(0, 2)).toEqual(["triage-slack-alerts", "alert-on-critical-grafana-errors"]);
    expect(ids(["github", "sentry", "grafana", "slack"]).slice(0, 2)).toEqual(["triage-slack-alerts", "triage-sentry-issues"]);
  });

  it("offers one error alert even when several error tools are connected", () => {
    const alerts = ids(["github", "sentry", "datadog", "grafana", "slack"])
      .filter((id) => ["triage-sentry-issues", "alert-on-critical-datadog-errors", "alert-on-critical-grafana-errors"].includes(id));
    expect(alerts).toEqual(["triage-sentry-issues"]);
  });

  it("triages Slack alerts with the error tools the workspace connected", () => {
    const [triage] = recommendedTemplates(["github", "grafana", "slack"]);
    expect(triage).toMatchObject({ missing: [], providers: ["slack", "grafana", "github"] });
    const [unconnected] = recommendedTemplates(["github"]);
    expect(unconnected).toMatchObject({ missing: ["slack", "sentry"], providers: ["slack", "sentry", "github"] });
  });

  it("puts the reliability check third when Sentry, Datadog, and Slack are connected", () => {
    expect(ids(["github", "sentry", "datadog", "slack"])[2]).toBe("reliability-check");
  });

  it("recommends community answers to a Discord workspace after the first two", () => {
    expect(ids(["github", "discord"])[2]).toBe("answer-community-questions");
  });

  it("recommends what needs the fewest connections after the first two", () => {
    const [, , third] = recommendedTemplates(["github"]);
    expect(third).toMatchObject({ missing: [], template: { id: "update-docs" } });
  });

  it("names the providers a recommendation still needs", () => {
    const [first] = recommendedTemplates([]);
    expect(first.missing).toContain("github");
  });
});
