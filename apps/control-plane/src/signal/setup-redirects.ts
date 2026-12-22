import { signalSettingsPath } from "../settings-menu";

// Where each setup step's settings are once setup is complete. Links made
// before that, such as where a provider's sign-in comes back to, still work.
const stepSections: Record<string, string> = {
  code: "sources",
  context: "sources",
  notifications: "notifications",
  repositories: "sources",
  slack: "notifications",
  sources: "sources",
  telemetry: "sources",
};

export function settingsPathForStep(step?: string, provider?: string, mode?: string): string {
  if (step === "plan") return "/settings/billing";
  const section = (step && stepSections[step]) || "investigations";
  const page = provider && step && ["context", "sources", "telemetry"].includes(step)
    ? `/${provider}${mode ? `/${mode}` : ""}`
    : "";
  return `${signalSettingsPath}/${section}${page}`;
}
