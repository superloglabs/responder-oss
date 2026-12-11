export type NavigationSection =
  | "agents"
  | "ai-models"
  | "alerts"
  | "automations"
  | "dashboards"
  | "errors"
  | "home"
  | "integrations"
  | "issues"
  | "logs"
  | "memory"
  | "metrics"
  | "pull-requests"
  | "signal-setup"
  | "signal-findings"
  | "signal-usage"
  | "scans"
  | "settings"
  | "shield-overview"
  | "shield-users"
  | "shield-blocklist"
  | "shield-setup"
  | "skills"
  | "suggestions"
  | "synthetics"
  | "tag-mode"
  | "telemetry-overview"
  | "traces"
  | "usage-billing";

export type NavigationGroup = "Automation" | "Detect" | "Explore" | "Shield" | "Signal" | "Workspace";

export interface NavigationItem {
  // Pages within the section, listed under it while it is open.
  children?: Array<{ label: string; to: string }>;
  // The labeled sidebar block the item belongs to.
  group?: NavigationGroup;
  label: string;
  section: NavigationSection;
  to: string;
}

interface NavigationOptions {
  // Shown only with telemetry.
  alerts?: boolean;
  automations: boolean;
  // Shown only with telemetry.
  dashboards?: boolean;
  simplified: boolean;
  shield?: boolean;
  shieldSetupComplete?: boolean;
  signal?: boolean;
  // False until a Signal workspace finishes setup; it then sees only setup.
  signalSetupComplete?: boolean;
  telemetry?: boolean;
}

// Organizations with simplified navigation see automations and the pages
// automations depend on. The other product areas stay reachable by URL.
// With telemetry the sidebar groups automation and telemetry pages under
// labels, and lists the remaining product areas above them.
export function primaryNavigation(options: NavigationOptions): NavigationItem[] {
  const grouped = Boolean(options.telemetry || options.signal || options.shield);
  const inGroup = (group: NavigationGroup, items: NavigationItem[]) =>
    grouped ? items.map((item) => ({ ...item, group })) : items;
  // Skills and memory extend automations and pull requests come from their
  // runs, so they appear with them.
  const automations = options.automations
    ? inGroup("Automation", [
        { label: "Automations", section: "automations", to: "/automations" },
        { label: "Skills", section: "skills", to: "/skills" },
        { label: "Memory", section: "memory", to: "/memory" },
        { label: "PRs", section: "pull-requests", to: "/pull-requests" },
      ])
    : [];
  const telemetry = options.telemetry
    ? [
        ...inGroup("Explore", [
          { label: "Overview", section: "telemetry-overview", to: "/telemetry" },
          ...(options.dashboards ? [{ label: "Dashboards", section: "dashboards" as const, to: "/dashboards" }] : []),
          { label: "Logs", section: "logs", to: "/logs" },
          { label: "Metrics", section: "metrics", to: "/metrics" },
          {
            children: [
              { label: "Overview", to: "/traces" },
              { label: "Search", to: "/traces/search" },
            ],
            label: "Traces",
            section: "traces",
            to: "/traces",
          },
        ]),
        // Errors come with telemetry; alerts and synthetic checks need alerts.
        ...inGroup("Detect", [
          { label: "Errors", section: "errors", to: "/errors" },
          ...(options.alerts
            ? [
                { label: "Alerts", section: "alerts" as const, to: "/alerts" },
                { label: "Synthetics", section: "synthetics" as const, to: "/synthetics" },
              ]
            : []),
        ]),
      ]
    : [];
  // A workspace with telemetry opens on Home, and sees its telemetry spend
  // in Usage and billing.
  const home: NavigationItem[] = options.telemetry ? [{ label: "Home", section: "home", to: "/app" }] : [];
  const usage = (group?: NavigationGroup): NavigationItem[] => options.telemetry
    ? [{ ...(group ? { group } : {}), label: "Usage and billing", section: "usage-billing", to: "/settings/usage" }]
    : [];
  // A Signal workspace that also has automations or telemetry lists them
  // below Signal.
  if (options.signal) return [
    ...home,
    ...(options.signalSetupComplete === false ? [] : [
      { group: "Signal" as const, label: "Findings", section: "signal-findings" as const, to: "/signal/findings" },
      { group: "Signal" as const, label: "Usage", section: "signal-usage" as const, to: "/signal/usage" },
    ]),
    { group: "Signal", label: "Setup", section: "signal-setup", to: "/signal/setup" },
    ...automations,
    ...telemetry,
    ...usage("Workspace"),
    { group: "Workspace", label: "Settings", section: "settings", to: "/settings/workspace" },
  ];
  if (options.shield) return [
    ...home,
    ...(options.shieldSetupComplete === false
      ? [
          { group: "Shield" as const, label: "Setup", section: "shield-setup" as const, to: "/shield/setup" },
          { group: "Shield" as const, label: "Users", section: "shield-users" as const, to: "/shield/users" },
          { group: "Shield" as const, label: "Blocklist", section: "shield-blocklist" as const, to: "/shield/blocklist" },
        ]
      : [
          { group: "Shield" as const, label: "Overview", section: "shield-overview" as const, to: "/shield/overview" },
          { group: "Shield" as const, label: "Users", section: "shield-users" as const, to: "/shield/users" },
          { group: "Shield" as const, label: "Blocklist", section: "shield-blocklist" as const, to: "/shield/blocklist" },
          { group: "Shield" as const, label: "Setup", section: "shield-setup" as const, to: "/shield/setup" },
        ]),
    ...automations,
    ...telemetry,
    ...usage("Workspace"),
    { group: "Workspace", label: "Settings", section: "settings", to: "/settings/workspace" },
  ];
  if (options.simplified) {
    const sidebarSettings = settingsInSidebar(options);
    return [
      ...home,
      ...automations,
      ...telemetry,
      ...usage(),
      ...(sidebarSettings
        ? [
            { label: "Integrations", section: "integrations" as const, to: "/settings" },
            { label: "Tag mode", section: "tag-mode" as const, to: "/settings/tag-mode" },
          ]
        : []),
      { label: "Settings", section: "settings", to: sidebarSettings ? "/settings/workspace" : "/settings" },
    ];
  }
  const agents: NavigationItem = { label: "Agents", section: "agents", to: "/agents" };
  const productAreas: NavigationItem[] = [
    { label: "Issues", section: "issues", to: "/issues" },
    { label: "Scans", section: "scans", to: "/scans" },
    { label: "Suggestions", section: "suggestions", to: "/suggestions" },
  ];
  const settings: NavigationItem = { label: "Settings", section: "settings", to: "/settings" };
  // Ungrouped pages go above the groups so none reads as part of one.
  return grouped
    ? [...home, agents, ...productAreas, ...automations, ...telemetry, ...usage(), settings]
    : [agents, ...automations, ...productAreas, settings];
}

// Consecutive items of one group form a labeled block. Ungrouped items are
// blocks of their own.
export function navigationBlocks(
  items: NavigationItem[],
): Array<{ group?: NavigationGroup; items: NavigationItem[] }> {
  const blocks: Array<{ group?: NavigationGroup; items: NavigationItem[] }> = [];
  for (const item of items) {
    const last = blocks.at(-1);
    if (item.group && last?.group === item.group) last.items.push(item);
    else blocks.push({ group: item.group, items: [item] });
  }
  return blocks;
}

// Simplified navigation gives integrations and tag mode their own sidebar
// entries. With telemetry they stay settings tabs.
export function settingsInSidebar(options: Pick<NavigationOptions, "simplified" | "telemetry" | "signal" | "shield">): boolean {
  return !options.signal && !options.shield && options.simplified && !options.telemetry;
}

// Integrations and tag mode highlight settings while they are settings tabs.
export function activeNavigationSection(
  active: NavigationSection,
  sidebarSettings: boolean,
): NavigationSection {
  return !sidebarSettings && (active === "integrations" || active === "tag-mode")
    ? "settings"
    : active;
}

// Where the application opens for a signed-in member: the first sidebar entry.
export function homePath(capabilities: readonly string[]): string {
  // Home is the landing page of a workspace with telemetry. Signal's home
  // opens findings once Signal is on, and setup until then.
  if (capabilities.includes("telemetry")) return "/app";
  if (capabilities.includes("signal")) return "/signal";
  if (capabilities.includes("shield")) return "/shield";
  return primaryNavigation(navigationOptions(capabilities))[0].to;
}

export function navigationOptions(capabilities: readonly string[]): NavigationOptions {
  return {
    alerts: capabilities.includes("alerts"),
    automations: capabilities.includes("automations"),
    dashboards: capabilities.includes("dashboards"),
    shield: capabilities.includes("shield"),
    signal: capabilities.includes("signal"),
    simplified: capabilities.includes("simplified_navigation"),
    telemetry: capabilities.includes("telemetry"),
  };
}

// Where a member lands after creating a workspace: guided setup that ends at
// its first automation, or its first agent when the workspace has no
// automations. When the capabilities could not be read, the application home
// chooses later.
export function newWorkspacePath(capabilities: readonly string[] | null): string {
  if (!capabilities) return "/app";
  if (capabilities.includes("signal")) return "/signal/setup";
  if (capabilities.includes("shield")) return "/shield/setup";
  return capabilities.includes("automations") ? "/onboarding/code" : "/agents/new";
}
