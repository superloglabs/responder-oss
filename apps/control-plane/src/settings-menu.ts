import { settingsInSidebar, navigationOptions } from "./primary-navigation";

export type SettingsSection =
  | "api-keys"
  | "archive"
  | "billing"
  | "ingest-keys"
  | "integrations"
  | "log-masking"
  | "mcp"
  | "models"
  | "signal-investigations"
  | "signal-notifications"
  | "signal-sources"
  | "tag-mode"
  | "workspace";

type SettingsItem = { label: string; section: SettingsSection; to: string };
export type SettingsGroup = { items: SettingsItem[]; label: "Automation" | "Signal" | "Telemetry" | "Workspace" };

export const signalSettingsPath = "/settings/signal";

// The settings menu: the workspace's own pages, then one group for each
// product it uses. The open page is always listed, whatever the workspace
// uses, so a link to it never opens a menu without it.
export function settingsMenu(input: {
  active: SettingsSection;
  archiveAvailable: boolean;
  billingEnabled: boolean;
  capabilities: readonly string[];
  ingestAvailable: boolean;
  signalSetupComplete: boolean;
}): SettingsGroup[] {
  const { active, capabilities } = input;
  const has = (capability: string) => capabilities.includes(capability);
  const signal = has("signal");
  const telemetry = has("telemetry");
  // A workspace from before products has the agents and their automations.
  const automations = has("automations") || (!signal && !telemetry && !has("onboarding"));
  const sidebar = settingsInSidebar(navigationOptions(capabilities));
  const signalOnly = signal && !telemetry && !automations;
  const choosing = has("onboarding") && !telemetry;
  const item = (shown: boolean, section: SettingsSection, label: string, to: string): SettingsItem[] =>
    shown || active === section ? [{ label, section, to }] : [];

  const groups: SettingsGroup[] = [
    {
      items: [
        ...item(true, "workspace", "General", "/settings/workspace"),
        // Telemetry shows its usage there even where nothing is billed.
        ...item(input.billingEnabled || telemetry, "billing", "Billing", "/settings/billing"),
        ...item(!sidebar && !signalOnly && !choosing, "integrations", "Integrations", "/settings"),
        ...item(!signalOnly && !choosing, "mcp", "MCP", "/settings/mcp"),
        ...item(!signalOnly && !choosing, "api-keys", "API keys", "/settings/api-keys"),
      ],
      label: "Workspace",
    },
    {
      items: [
        ...item(signal && input.signalSetupComplete, "signal-investigations", "Investigations", `${signalSettingsPath}/investigations`),
        ...item(signal && input.signalSetupComplete, "signal-sources", "Sources", `${signalSettingsPath}/sources`),
        ...item(signal && input.signalSetupComplete, "signal-notifications", "Notifications", `${signalSettingsPath}/notifications`),
      ],
      label: "Signal",
    },
    {
      items: [
        ...item(input.ingestAvailable && !signalOnly, "ingest-keys", "Ingest keys", "/settings/ingest-keys"),
        ...item(input.ingestAvailable && !signalOnly, "log-masking", "Log masking", "/settings/log-masking"),
        ...item(input.archiveAvailable, "archive", "Archive", "/settings/archive"),
      ],
      label: "Telemetry",
    },
    {
      items: [
        ...item(automations && !sidebar, "tag-mode", "Tag mode", "/settings/tag-mode"),
        ...item(has("automations"), "models", "Models", "/settings/models"),
      ],
      label: "Automation",
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}
