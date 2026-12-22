import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { authClient } from "../auth-client";
import { billingEnabled as loadBillingEnabled } from "../billing-api";
import { useOrganizationCapabilities } from "../organization-capabilities";
import { navigationOptions, settingsInSidebar } from "../primary-navigation";
import { useSignalSetupState } from "../signal/setup-state";
import { settingsMenu, type SettingsSection } from "../settings-menu";
import { useIngestAvailable } from "../use-ingest-available";
import { useTelemetryArchiveAvailable } from "../use-telemetry-archive-available";
import { AppShell } from "./app-shell";
import { NavigationIcon } from "./navigation-icon";
import "./settings.css";

// Sections that are sidebar pages, without the settings menu, in simplified
// navigation.
const standaloneSections = {
  integrations: { description: "Connect the services Superlog can use.", title: "Integrations" },
  "tag-mode": {
    description: "Choose what Superlog can use and change when someone mentions it in Slack.",
    title: "Tag mode",
  },
} as const;

// A settings page: the menu of every section on the left, the page beside it.
export function SettingsShell({ active, children }: { active: SettingsSection; children: ReactNode }) {
  const capabilities = useOrganizationCapabilities();
  const section = active === "integrations" || active === "tag-mode" ? active : null;

  if (section && settingsInSidebar(navigationOptions(capabilities))) {
    return (
      <AppShell active={section} density="settings" redesigned>
        <div className="settingsPageHeading">
          <header className="workspaceHeading"><h1><NavigationIcon section={section} />{standaloneSections[section].title}</h1></header>
          <div className="settingsPageHeading__navigation"><p>{standaloneSections[section].description}</p></div>
        </div>
        {children}
      </AppShell>
    );
  }
  return (
    <AppShell active="settings" density="settings" redesigned>
      <div className="settingsShell">
        <header className="workspaceHeading"><h1><NavigationIcon section="settings" signal />Settings</h1></header>
        <div className="settingsShell__columns">
          <SettingsMenu active={active} capabilities={capabilities} />
          <div className="settingsShell__content">{children}</div>
        </div>
      </div>
    </AppShell>
  );
}

function SettingsMenu({ active, capabilities }: { active: SettingsSection; capabilities: string[] }) {
  const organizationId = authClient.useSession().data?.session.activeOrganizationId;
  const signalSetup = useSignalSetupState(organizationId, capabilities.includes("signal"));
  const [billingEnabled, setBillingEnabled] = useState(false);
  const ingestAvailable = useIngestAvailable();
  const archiveAvailable = useTelemetryArchiveAvailable();
  useEffect(() => {
    let mounted = true;
    void loadBillingEnabled().then((enabled) => {
      if (mounted) setBillingEnabled(enabled);
    });
    return () => { mounted = false; };
  }, []);

  const groups = settingsMenu({
    active,
    archiveAvailable,
    billingEnabled,
    capabilities,
    ingestAvailable,
    signalSetupComplete: signalSetup === "complete" || signalSetup === "unknown",
  });
  return (
    <nav aria-label="Settings sections" className="settingsMenu">
      {groups.map((group) => (
        <div aria-labelledby={`settings-menu-${group.label.toLowerCase()}`} className="settingsMenu__group" key={group.label} role="group">
          <span className="settingsMenu__label" id={`settings-menu-${group.label.toLowerCase()}`}>{group.label}</span>
          {group.items.map((item) => (
            <Link
              aria-current={item.section === active ? "page" : undefined}
              className={item.section === active ? "isActive" : undefined}
              key={item.section}
              to={item.to}
            >
              {item.label}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}
