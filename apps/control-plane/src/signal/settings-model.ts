import type { SignalCooldownHours, SignalRetentionDays, SignalSettings, SignalSeverity } from "./model";

export const severityOptions: Array<{ value: SignalSeverity; label: string }> = [
  { value: "SEV-1", label: "SEV-1" },
  { value: "SEV-2", label: "SEV-2 and up" },
  { value: "SEV-3", label: "All" },
];

export const cooldownOptions: Array<{ value: SignalCooldownHours; label: string }> = [
  { value: 6, label: "After 6 hours" },
  { value: 24, label: "After 1 day" },
  { value: 72, label: "After 3 days" },
  { value: 168, label: "After 7 days" },
];

export const retentionOptions: Array<{ value: SignalRetentionDays | null; label: string }> = [
  { value: null, label: "Keep everything" },
  { value: 30, label: "30 days" },
  { value: 60, label: "60 days" },
  { value: 90, label: "90 days" },
  { value: 365, label: "1 year" },
];

const capPresets = [10, 25, 50, 100, 200];

// Daily caps to choose from: the presets up to the most allowed, the most
// allowed itself, and a stored cap that is not a preset.
export function capOptions(max: number, current: number | null) {
  const values = new Set([...capPresets.filter((value) => value <= max), max]);
  if (current !== null && current <= max) values.add(current);
  return [...values].sort((a, b) => a - b);
}

const fixPullRequestsAbout = "Signal fixes the problem in your selected repositories, opens a pull request, and posts it in the finding's thread.";

export function fixPullRequestsDescription(settings: Pick<SignalSettings, "fixPullRequests" | "repositoryIds">) {
  if (!settings.fixPullRequests) return `Add an Open a fix PR button to findings in Slack. ${fixPullRequestsAbout}`;
  if (settings.repositoryIds.length === 0) {
    return "Findings posted from now on have Open a fix PR, but Signal has no repositories to change. Choose them under Sources.";
  }
  return `Findings posted from now on have Open a fix PR. ${fixPullRequestsAbout}`;
}

export const maxSkippedServices = 50;
const skippedServicePattern = /^[A-Za-z0-9._:/-]+\*?$/u;

// Why a service name cannot be skipped, or null when it can.
export function skippedServiceError(value: string, existing: readonly string[]) {
  if (!value) return "Enter a service name.";
  if (value.length > 200) return "Use 200 characters or fewer.";
  if (!skippedServicePattern.test(value)) return "Use letters, numbers, and . _ : / -, with an optional * at the end.";
  if (existing.includes(value)) return `${value} is already skipped.`;
  if (existing.length >= maxSkippedServices) return `Signal can skip up to ${maxSkippedServices} services.`;
  return null;
}
