import { describe, expect, it } from "vitest";
import { settingsMenu, type SettingsSection } from "./settings-menu";

const menu = (capabilities: string[], overrides: Partial<Parameters<typeof settingsMenu>[0]> = {}) =>
  Object.fromEntries(settingsMenu({
    active: "workspace",
    archiveAvailable: false,
    billingEnabled: true,
    capabilities,
    ingestAvailable: true,
    signalSetupComplete: true,
    ...overrides,
  }).map((group) => [group.label, group.items.map((item) => item.label)]));

const telemetry = ["telemetry_payg", "telemetry", "dashboards", "alerts"];

describe("settingsMenu", () => {
  it("shows a Signal workspace its own pages and Signal's", () => {
    expect(menu(["signal"])).toEqual({
      Signal: ["Investigations", "Sources", "Notifications"],
      Workspace: ["General", "Billing"],
    });
  });

  it("leaves Signal's settings out until its setup is complete", () => {
    expect(menu(["signal"], { signalSetupComplete: false })).toEqual({ Workspace: ["General", "Billing"] });
  });

  it("shows a Telemetry workspace nothing of Signal", () => {
    expect(menu(telemetry)).toEqual({
      Telemetry: ["Ingest keys", "Log masking"],
      Workspace: ["General", "Billing", "Integrations", "MCP", "API keys"],
    });
  });

  it("shows a Shield workspace no automation pages", () => {
    expect(menu(["shield"])).not.toHaveProperty("Automation");
    // One from before products has them.
    expect(menu([])).toMatchObject({ Automation: ["Tag mode"] });
  });

  it("groups both products when both are on", () => {
    expect(Object.keys(menu(["signal", ...telemetry]))).toEqual(["Workspace", "Signal", "Telemetry"]);
  });

  it("keeps automation pages for workspaces with automations", () => {
    expect(menu(["automations"], { ingestAvailable: false })).toEqual({
      Automation: ["Tag mode", "Models"],
      Workspace: ["General", "Billing", "Integrations", "MCP", "API keys"],
    });
    // Simplified navigation has integrations and tag mode in the sidebar.
    expect(menu(["automations", "simplified_navigation"], { ingestAvailable: false })).toEqual({
      Automation: ["Models"],
      Workspace: ["General", "Billing", "MCP", "API keys"],
    });
  });

  it("shows only general pages while the workspace is choosing", () => {
    expect(menu(["onboarding"], { ingestAvailable: false })).toEqual({ Workspace: ["General", "Billing"] });
  });

  it("shows Billing where only Telemetry's usage is on it", () => {
    expect(menu(["signal"], { billingEnabled: false }).Workspace).not.toContain("Billing");
    expect(menu(telemetry, { billingEnabled: false }).Workspace).toContain("Billing");
  });

  it("always lists the open page", () => {
    for (const active of ["ingest-keys", "mcp", "models"] satisfies SettingsSection[]) {
      const sections = settingsMenu({
        active, archiveAvailable: false, billingEnabled: false, capabilities: ["signal"], ingestAvailable: false, signalSetupComplete: true,
      }).flatMap((group) => group.items.map((item) => item.section));
      expect(sections).toContain(active);
    }
  });
});
