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
  maxRules: number;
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

// One change, applied by the server to the stored rules.
export type LogMaskingChange =
  | { change: "detector"; enabled: boolean; id: LogMaskingDetectorId }
  | { change: "add_rule"; rule: LogMaskingRule }
  | { change: "remove_rule"; id: string };

export async function changeLogMasking(change: LogMaskingChange): Promise<LogMaskingState["settings"]> {
  const response = await fetch(base, {
    body: JSON.stringify(change),
    headers: { "content-type": "application/json" },
    method: "PATCH",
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
