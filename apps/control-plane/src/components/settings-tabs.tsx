import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { billingEnabled as loadBillingEnabled } from "../billing-api";
import { navigationOptions, settingsInSidebar } from "../primary-navigation";
import { useIngestAvailable } from "../use-ingest-available";
import { useTelemetryArchiveAvailable } from "../use-telemetry-archive-available";

export type SettingsSection =
  | "api-keys"
  | "archive"
  | "billing"
  | "ingest-keys"
  | "integrations"
  | "log-masking"
  | "mcp"
  | "models"
  | "tag-mode"
  | "workspace";

export function SettingsTabs({
  active,
  capabilities,
}: {
  active: SettingsSection;
  capabilities: string[];
}) {
  // Signal alone needs only workspace settings. With automations, the
  // workspace keeps the settings its automations use.
  if (capabilities.includes("signal") && !capabilities.includes("automations")) return (
    <SignalSettingsTabs active={active} />
  );
  return <ProductSettingsTabs active={active} capabilities={capabilities} />;
}

function SignalSettingsTabs({ active }: { active: SettingsSection }) {
  const archiveAvailable = useTelemetryArchiveAvailable();
  return (
    <nav aria-label="Settings sections" className="settingsTabs">
      <Link aria-current={active === "workspace" ? "page" : undefined} className={active === "workspace" ? "isActive" : undefined} to="/settings/workspace">Workspace</Link>
      {archiveAvailable || active === "archive" ? <ArchiveTab active={active} /> : null}
    </nav>
  );
}

function ArchiveTab({ active }: { active: SettingsSection }) {
  return (
    <Link
      aria-current={active === "archive" ? "page" : undefined}
      className={active === "archive" ? "isActive" : undefined}
      to="/settings/archive"
    >
      Archive
    </Link>
  );
}

function ProductSettingsTabs({ active, capabilities }: {
  active: SettingsSection;
  capabilities: string[];
}) {
  const [billingEnabled, setBillingEnabled] = useState(false);
  const ingestAvailable = useIngestAvailable();
  const archiveAvailable = useTelemetryArchiveAvailable();
  const automationsEnabled = capabilities.includes("automations");
  const sidebarSections = settingsInSidebar(navigationOptions(capabilities));

  useEffect(() => {
    let mounted = true;
    void loadBillingEnabled().then((enabled) => {
      if (mounted) setBillingEnabled(enabled);
    });
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <nav aria-label="Settings sections" className="settingsTabs">
      {sidebarSections ? null : (
        <>
          <Link
            aria-current={active === "integrations" ? "page" : undefined}
            className={active === "integrations" ? "isActive" : undefined}
            to="/settings"
          >
            Integrations
          </Link>
          <Link
            aria-current={active === "tag-mode" ? "page" : undefined}
            className={active === "tag-mode" ? "isActive" : undefined}
            to="/settings/tag-mode"
          >
            Tag mode
          </Link>
        </>
      )}
      <Link
        aria-current={active === "workspace" ? "page" : undefined}
        className={active === "workspace" ? "isActive" : undefined}
        to="/settings/workspace"
      >
        Workspace
      </Link>
      {automationsEnabled || active === "models" ? (
        <Link
          aria-current={active === "models" ? "page" : undefined}
          className={active === "models" ? "isActive" : undefined}
          to="/settings/models"
        >
          Models
        </Link>
      ) : null}
      <Link
        aria-current={active === "mcp" ? "page" : undefined}
        className={active === "mcp" ? "isActive" : undefined}
        to="/settings/mcp"
      >
        MCP
      </Link>
      <Link
        aria-current={active === "api-keys" ? "page" : undefined}
        className={active === "api-keys" ? "isActive" : undefined}
        to="/settings/api-keys"
      >
        API keys
      </Link>
      {ingestAvailable || active === "ingest-keys" ? (
        <Link
          aria-current={active === "ingest-keys" ? "page" : undefined}
          className={active === "ingest-keys" ? "isActive" : undefined}
          to="/settings/ingest-keys"
        >
          Ingest keys
        </Link>
      ) : null}
      <LogMaskingTab active={active} available={ingestAvailable} />
      {archiveAvailable || active === "archive" ? <ArchiveTab active={active} /> : null}
      {billingEnabled || active === "billing" ? (
        <Link
          aria-current={active === "billing" ? "page" : undefined}
          className={active === "billing" ? "isActive" : undefined}
          to="/settings/billing"
        >
          Billing
        </Link>
      ) : null}
    </nav>
  );
}

// Shown where the workspace can send telemetry to this cell.
function LogMaskingTab({ active, available }: { active: SettingsSection; available: boolean }) {
  if (!available && active !== "log-masking") return null;
  return (
    <Link
      aria-current={active === "log-masking" ? "page" : undefined}
      className={active === "log-masking" ? "isActive" : undefined}
      to="/settings/log-masking"
    >
      Log masking
    </Link>
  );
}
