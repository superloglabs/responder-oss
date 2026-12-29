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
  | "signal-firewall"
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
  | "telemetry-setup"
  | "traces";

export type NavigationGroup = "Automation" | "Detect" | "Explore" | "Shield" | "Signal" | "Telemetry" | "Workspace";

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
  // Shown only with Signal, once it is set up.
  firewall?: boolean;
  // The workspace is still choosing its product or setting it up.
  onboarding?: boolean;
  simplified: boolean;
  // The workspace signed up for Telemetry. It has no agents, so the pages
  // about their work are not listed.
  selfServeTelemetry?: boolean;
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
  // Until setup is finished there is nothing else to open. Signal's setup is
  // in its own group below, which also has Setup only.
  if (options.onboarding && !options.signal) {
    return [
      options.telemetry
        ? { group: "Telemetry", label: "Setup", section: "telemetry-setup", to: telemetryOnboardingPath }
        : { label: "Setup", section: "telemetry-setup", to: productChoicePath },
      { group: "Workspace", label: "Settings", section: "settings", to: "/settings/workspace" },
    ];
  }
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
  // A workspace with telemetry opens on Home.
  const home: NavigationItem[] = options.telemetry ? [{ label: "Home", section: "home", to: "/app" }] : [];
  const shieldItems: NavigationItem[] = options.shield
    ? options.shieldSetupComplete === false
      ? [
          { group: "Shield", label: "Setup", section: "shield-setup", to: "/shield/setup" },
          { group: "Shield", label: "Users", section: "shield-users", to: "/shield/users" },
          { group: "Shield", label: "Blocklist", section: "shield-blocklist", to: "/shield/blocklist" },
        ]
      : [
          { group: "Shield", label: "Overview", section: "shield-overview", to: "/shield/overview" },
          { group: "Shield", label: "Users", section: "shield-users", to: "/shield/users" },
          { group: "Shield", label: "Blocklist", section: "shield-blocklist", to: "/shield/blocklist" },
          { group: "Shield", label: "Setup", section: "shield-setup", to: "/shield/setup" },
        ]
    : [];
  // A Signal workspace that also has Shield, automations, or telemetry lists
  // them below Signal.
  if (options.signal) return [
    ...home,
    // Once set up, Signal's settings are in Settings.
    ...(options.signalSetupComplete === false ? [
      { group: "Signal" as const, label: "Setup", section: "signal-setup" as const, to: "/signal/setup" },
    ] : [
      { group: "Signal" as const, label: "Findings", section: "signal-findings" as const, to: "/signal/findings" },
      ...(options.firewall ? [
        { group: "Signal" as const, label: "Firewall", section: "signal-firewall" as const, to: "/signal/firewall" },
      ] : []),
      { group: "Signal" as const, label: "Usage", section: "signal-usage" as const, to: "/signal/usage" },
    ]),
    ...shieldItems,
    ...automations,
    ...telemetry,
    { group: "Workspace", label: "Settings", section: "settings", to: "/settings/workspace" },
  ];
  if (options.shield || (options.telemetry && options.selfServeTelemetry)) return [
    ...home,
    ...shieldItems,
    ...automations,
    ...telemetry,
    { group: "Workspace", label: "Settings", section: "settings", to: "/settings/workspace" },
  ];
  if (options.simplified) {
    const sidebarSettings = settingsInSidebar(options);
    return [
      ...home,
      ...automations,
      ...telemetry,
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
    ? [...home, agents, ...productAreas, ...automations, ...telemetry, settings]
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

// Whether the workspace has agents and their automations. One from before
// products has them without a capability that says so.
export function usesAutomations(capabilities: readonly string[]): boolean {
  return capabilities.includes("automations") ||
    !["onboarding", "shield", "signal", "telemetry"].some((product) => capabilities.includes(product));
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

// Where a new workspace chooses Signal or Telemetry, and where Telemetry is
// set up. Signal has its own setup.
export const productChoicePath = "/onboarding/product";
export const telemetryOnboardingPath = "/onboarding/telemetry";

function onboardingPath(capabilities: readonly string[]): string {
  if (capabilities.includes("signal")) return "/signal";
  return capabilities.includes("telemetry") ? telemetryOnboardingPath : productChoicePath;
}

// Where the application opens for a signed-in member: the first sidebar entry.
export function homePath(capabilities: readonly string[]): string {
  if (capabilities.includes("onboarding")) return onboardingPath(capabilities);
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
    firewall: capabilities.includes("firewall"),
    onboarding: capabilities.includes("onboarding"),
    selfServeTelemetry: capabilities.includes("telemetry_payg"),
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
  if (capabilities.includes("onboarding")) return onboardingPath(capabilities);
  if (capabilities.includes("signal")) return "/signal/setup";
  if (capabilities.includes("shield")) return "/shield/setup";
  return capabilities.includes("automations") ? "/onboarding/code" : "/agents/new";
}
