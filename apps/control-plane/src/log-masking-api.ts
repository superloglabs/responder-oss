import { apiErrorMessage } from "./agents-api";
import type {
  LogMaskingConfig,
  LogMaskingDetectorId,
  LogMaskingRule,
} from "../../../packages/core/src/telemetry/log-masking";

export type { LogMaskingConfig, LogMaskingDetectorId, LogMaskingRule };

export type LogMaskingDetector = {
  description: string;
  id: LogMaskingDetectorId;
  name: string;
  replacement: string;
};

export type LogMaskingState = {
  canEdit: boolean;
  detectors: LogMaskingDetector[];
  settings: LogMaskingConfig & { updatedAt: string | null };
};

const base = "/api/telemetry/log-masking";

// Null when this workspace or cell cannot receive telemetry.
export async function fetchLogMasking(): Promise<LogMaskingState | null> {
  const response = await fetch(base);
  if (response.status === 404) return null;
  const body = (await response.json().catch(() => null)) as LogMaskingState | null;
  if (!response.ok || !body) throw new Error(apiErrorMessage(body, response.status));
  return body;
}

export async function saveLogMasking(config: LogMaskingConfig): Promise<LogMaskingState["settings"]> {
  const response = await fetch(base, {
    body: JSON.stringify(config),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  const body = (await response.json().catch(() => null)) as { settings: LogMaskingState["settings"] } | null;
  if (!response.ok || !body) throw new Error(apiErrorMessage(body, response.status));
  return body.settings;
}

export async function previewLogMasking(config: LogMaskingConfig, sample: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`${base}/preview`, {
    body: JSON.stringify({ config, sample }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal,
  });
  const body = (await response.json().catch(() => null)) as { masked: string } | null;
  if (!response.ok || !body) throw new Error(apiErrorMessage(body, response.status));
  return body.masked;
}

// What a rule replaces, for the rule list.
export function ruleSummary(rule: LogMaskingRule): string {
  return rule.kind === "pattern"
    ? `Text matching ${rule.pattern} → ${rule.replacement}`
    : `Value of attribute ${rule.key} → ${rule.replacement}`;
}

// Whether the draft differs from what is saved. Order counts for rules, since
// they run in order.
export function maskingChanged(saved: LogMaskingConfig, draft: LogMaskingConfig): boolean {
  const detectors = (config: LogMaskingConfig) => [...config.detectors].sort().join(",");
  return detectors(saved) !== detectors(draft) || JSON.stringify(saved.rules) !== JSON.stringify(draft.rules);
}
