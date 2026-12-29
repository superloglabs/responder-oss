import { describe, expect, it } from "vitest";
import {
  activeNavigationSection,
  homePath,
  navigationBlocks,
  navigationOptions,
  newWorkspacePath,
  primaryNavigation,
  settingsInSidebar,
} from "./primary-navigation";

describe("primaryNavigation", () => {
  it("lists every product area by default", () => {
    expect(
      primaryNavigation({ automations: true, simplified: false }).map((item) => item.label),
    ).toEqual(["Agents", "Automations", "Skills", "Memory", "PRs", "Issues", "Scans", "Suggestions", "Settings"]);
  });

  it("hides automations, pull requests, skills, and memory without the automations capability", () => {
    const sections = primaryNavigation({ automations: false, simplified: false }).map((item) => item.section);
    expect(sections).not.toContain("automations");
    expect(sections).not.toContain("pull-requests");
    expect(sections).not.toContain("skills");
    expect(sections).not.toContain("memory");
  });

  it("promotes integrations and tag mode in simplified navigation", () => {
    expect(primaryNavigation({ automations: true, simplified: true })).toEqual([
      { label: "Automations", section: "automations", to: "/automations" },
      { label: "Skills", section: "skills", to: "/skills" },
      { label: "Memory", section: "memory", to: "/memory" },
      { label: "PRs", section: "pull-requests", to: "/pull-requests" },
      { label: "Integrations", section: "integrations", to: "/settings" },
      { label: "Tag mode", section: "tag-mode", to: "/settings/tag-mode" },
      { label: "Settings", section: "settings", to: "/settings/workspace" },
    ]);
  });

  it("lists logs, traces and metrics with the telemetry capability", () => {
    expect(
      primaryNavigation({ automations: true, simplified: false, telemetry: true }).map((item) => item.label),
    ).toEqual(["Home", "Agents", "Issues", "Scans", "Suggestions", "Automations", "Skills", "Memory", "PRs", "Overview", "Logs", "Metrics", "Traces", "Errors", "Settings"]);
    expect(
      primaryNavigation({ automations: true, simplified: true, telemetry: true }).map((item) => item.label),
    ).toEqual(["Home", "Automations", "Skills", "Memory", "PRs", "Overview", "Logs", "Metrics", "Traces", "Errors", "Settings"]);
  });

  it("lists the traces overview and search under Traces", () => {
    const traces = primaryNavigation({ automations: true, simplified: true, telemetry: true }).find((item) => item.section === "traces");

    expect(traces?.children).toEqual([
      { label: "Overview", to: "/traces" },
      { label: "Search", to: "/traces/search" },
    ]);
  });

  it("lists errors with telemetry", () => {
    expect(
      primaryNavigation({ automations: true, simplified: true, telemetry: true }).find((item) => item.section === "errors"),
    ).toEqual({ group: "Detect", label: "Errors", section: "errors", to: "/errors" });
    expect(primaryNavigation({ automations: true, simplified: true }).map((item) => item.label)).not.toContain("Errors");
  });

  it("lists alerts and synthetic checks only with telemetry and the alerts capability", () => {
    expect(
      primaryNavigation({ alerts: true, automations: true, dashboards: true, simplified: true, telemetry: true }).map((item) => item.label),
    ).toEqual(["Home", "Automations", "Skills", "Memory", "PRs", "Overview", "Dashboards", "Logs", "Metrics", "Traces", "Errors", "Alerts", "Synthetics", "Settings"]);
    expect(primaryNavigation({ alerts: true, automations: true, simplified: true }).map((item) => item.label)).not.toContain("Alerts");
    expect(
      primaryNavigation({ alerts: false, automations: true, simplified: true, telemetry: true }).map((item) => item.label),
    ).not.toContain("Alerts");
    expect(
      primaryNavigation({ alerts: false, automations: true, simplified: true, telemetry: true }).map((item) => item.label),
    ).not.toContain("Synthetics");
  });

  it("lists dashboards only with telemetry", () => {
    expect(
      primaryNavigation({ automations: true, dashboards: true, simplified: true, telemetry: true }).map((item) => item.label),
    ).toEqual(["Home", "Automations", "Skills", "Memory", "PRs", "Overview", "Dashboards", "Logs", "Metrics", "Traces", "Errors", "Settings"]);
    expect(
      primaryNavigation({ automations: true, dashboards: true, simplified: true }).map((item) => item.label),
    ).not.toContain("Dashboards");
    expect(
      primaryNavigation({ automations: true, dashboards: false, simplified: true, telemetry: true }).map((item) => item.label),
    ).not.toContain("Dashboards");
  });

  it("groups automation, explore and detect pages with telemetry", () => {
    const blocks = navigationBlocks(
      primaryNavigation({ alerts: true, automations: true, dashboards: true, simplified: true, telemetry: true }),
    ).map((block) => [block.group, block.items.map((item) => item.label)]);

    expect(blocks).toEqual([
      [undefined, ["Home"]],
      ["Automation", ["Automations", "Skills", "Memory", "PRs"]],
      ["Explore", ["Overview", "Dashboards", "Logs", "Metrics", "Traces"]],
      ["Detect", ["Errors", "Alerts", "Synthetics"]],
      [undefined, ["Settings"]],
    ]);
  });

  it("lists the other product areas above the groups with telemetry", () => {
    const blocks = navigationBlocks(
      primaryNavigation({ automations: true, simplified: false, telemetry: true }),
    ).map((block) => block.group ?? block.items[0].label);

    expect(blocks).toEqual(["Home", "Agents", "Issues", "Scans", "Suggestions", "Automation", "Explore", "Detect", "Settings"]);
  });

  it("lists only telemetry pages in a workspace that signed up for Telemetry", () => {
    const items = primaryNavigation(navigationOptions(["telemetry_payg", "telemetry", "dashboards", "alerts"]));
    expect(items.map((item) => item.label)).toEqual([
      "Home", "Overview", "Dashboards", "Logs", "Metrics", "Traces", "Errors", "Alerts", "Synthetics", "Settings",
    ]);
    expect(items.at(-1)).toEqual({ group: "Workspace", label: "Settings", section: "settings", to: "/settings/workspace" });
  });

  it("leaves pages ungrouped without telemetry", () => {
    expect(
      primaryNavigation({ alerts: true, automations: true, dashboards: true, simplified: true }).some((item) => item.group),
    ).toBe(false);
  });

  it("opens settings on integrations when telemetry moves them out of the sidebar", () => {
    expect(
      primaryNavigation({ automations: true, simplified: true, telemetry: true }).find((item) => item.section === "settings")?.to,
    ).toBe("/settings");
  });

  it("keeps simplified navigation usable without automations", () => {
    expect(
      primaryNavigation({ automations: false, simplified: true }).map((item) => item.label),
    ).toEqual(["Integrations", "Tag mode", "Settings"]);
  });

  it("lists Shield pages under the Shield group before and after setup", () => {
    expect(
      primaryNavigation({ automations: false, shield: true, shieldSetupComplete: false, simplified: true }).map(
        (item) => item.label,
      ),
    ).toEqual(["Setup", "Users", "Blocklist", "Settings"]);
    const liveNav = primaryNavigation({
      automations: false,
      shield: true,
      shieldSetupComplete: true,
      simplified: true,
    });
    expect(liveNav.map((item) => item.label)).toEqual([
      "Overview",
      "Users",
      "Blocklist",
      "Setup",
      "Settings",
    ]);
    expect(navigationBlocks(liveNav).map((block) => block.group)).toEqual(["Shield", "Workspace"]);
  });
});

describe("activeNavigationSection", () => {
  it("highlights settings for its tabs by default", () => {
    expect(activeNavigationSection("integrations", false)).toBe("settings");
    expect(activeNavigationSection("tag-mode", false)).toBe("settings");
  });

  it("highlights the promoted entries in simplified navigation", () => {
    expect(activeNavigationSection("integrations", true)).toBe("integrations");
    expect(activeNavigationSection("tag-mode", true)).toBe("tag-mode");
  });
});

describe("settingsInSidebar", () => {
  it("lists integrations and tag mode in the sidebar only for simplified navigation without telemetry", () => {
    expect(settingsInSidebar({ simplified: true })).toBe(true);
    expect(settingsInSidebar({ simplified: true, telemetry: true })).toBe(false);
    expect(settingsInSidebar({ simplified: false })).toBe(false);
  });
});

describe("homePath", () => {
  it("opens agents by default", () => {
    expect(homePath([])).toBe("/agents");
    expect(homePath(["automations"])).toBe("/agents");
  });

  it("opens automations in simplified navigation", () => {
    expect(homePath(["automations", "simplified_navigation"])).toBe("/automations");
  });

  it("opens Home in a workspace with telemetry", () => {
    expect(homePath(["simplified_navigation", "telemetry"])).toBe("/app");
    expect(homePath(["telemetry", "automations"])).toBe("/app");
    expect(homePath(["signal", "telemetry", "telemetry_payg"])).toBe("/app");
  });

  it("opens integrations in simplified navigation without automations", () => {
    expect(homePath(["simplified_navigation"])).toBe("/settings");
  });
});

describe("newWorkspacePath", () => {
  it("opens guided setup when the workspace has automations", () => {
    expect(newWorkspacePath(["automations", "simplified_navigation"])).toBe("/onboarding/code");
    expect(newWorkspacePath(["automations"])).toBe("/onboarding/code");
  });

  it("opens the agent form without automations", () => {
    expect(newWorkspacePath([])).toBe("/agents/new");
  });

  it("opens the application home when the capabilities could not be read", () => {
    expect(newWorkspacePath(null)).toBe("/app");
  });
});

describe("Signal home", () => {
  it("opens Signal's home, which chooses findings or setup", () => {
    expect(homePath(["signal"])).toBe("/signal");
    expect(homePath(["signal", "automations"])).toBe("/signal");
    expect(homePath(["automations"])).not.toBe("/signal");
  });
});

describe("onboarding", () => {
  it("opens the choice, then the chosen product's setup", () => {
    for (const path of [homePath, newWorkspacePath]) {
      expect(path(["onboarding"])).toBe("/onboarding/product");
      expect(path(["onboarding", "telemetry_payg", "telemetry"])).toBe("/onboarding/telemetry");
      expect(path(["onboarding", "signal"])).toBe("/signal");
    }
  });

  it("lists only setup and settings until setup is finished", () => {
    const base = { automations: false, onboarding: true, simplified: false };
    expect(primaryNavigation(base).map((item) => item.to)).toEqual(["/onboarding/product", "/settings/workspace"]);
    expect(primaryNavigation({ ...base, alerts: true, dashboards: true, telemetry: true }).map((item) => item.to))
      .toEqual(["/onboarding/telemetry", "/settings/workspace"]);
    expect(primaryNavigation({ ...base, signal: true, signalSetupComplete: false }).map((item) => item.to))
      .toEqual(["/signal/setup", "/settings/workspace"]);
  });
});

describe("Signal navigation", () => {
  it("shows only setup and settings until setup is complete", () => {
    expect(primaryNavigation({ automations: false, simplified: false, signal: true, signalSetupComplete: false })
      .map((item) => item.label)).toEqual(["Setup", "Settings"]);
    expect(primaryNavigation({ automations: false, simplified: false, signal: true, signalSetupComplete: true })
      .map((item) => item.label)).toEqual(["Findings", "Usage", "Settings"]);
    expect(primaryNavigation({ automations: false, simplified: false, signal: true })
      .map((item) => item.label)).toEqual(["Findings", "Usage", "Settings"]);
  });

  it("lists Firewall after Findings for workspaces that have it, once Signal is set up", () => {
    const labels = (capabilities: string[], signalSetupComplete: boolean) =>
      primaryNavigation({ ...navigationOptions(capabilities), signalSetupComplete }).map((item) => item.label);
    expect(labels(["signal", "firewall"], true)).toEqual(["Findings", "Firewall", "Usage", "Settings"]);
    expect(labels(["signal", "firewall"], false)).toEqual(["Setup", "Settings"]);
    expect(labels(["signal"], true)).toEqual(["Findings", "Usage", "Settings"]);
    expect(primaryNavigation(navigationOptions(["firewall"])).map((item) => item.section)).not.toContain("signal-firewall");
  });

  it("lists automations under their own group in a workspace that also has them", () => {
    const navigation = primaryNavigation({ automations: true, simplified: true, signal: true, signalSetupComplete: true });
    expect(navigation.map((item) => item.label))
      .toEqual(["Findings", "Usage", "Automations", "Skills", "Memory", "PRs", "Settings"]);
    expect(navigationBlocks(navigation).map((block) => block.group)).toEqual(["Signal", "Automation", "Workspace"]);
  });

  it("lists telemetry pages in a workspace that also has telemetry", () => {
    const navigation = primaryNavigation({
      alerts: true,
      automations: true,
      dashboards: true,
      signal: true,
      signalSetupComplete: true,
      simplified: true,
      telemetry: true,
    });
    expect(navigation.map((item) => item.label)).toEqual([
      "Home",
      "Findings", "Usage",
      "Automations", "Skills", "Memory", "PRs",
      "Overview", "Dashboards", "Logs", "Metrics", "Traces",
      "Errors", "Alerts", "Synthetics",
      "Settings",
    ]);
    expect(navigationBlocks(navigation).map((block) => block.group))
      .toEqual([undefined, "Signal", "Automation", "Explore", "Detect", "Workspace"]);
  });

  it("keeps automations reachable while Signal setup is unfinished", () => {
    expect(primaryNavigation({ automations: true, simplified: true, signal: true, signalSetupComplete: false })
      .map((item) => item.label)).toEqual(["Setup", "Automations", "Skills", "Memory", "PRs", "Settings"]);
  });
});
