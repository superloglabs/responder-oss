import { apiErrorMessage } from "./agents-api";
import type { TelemetryArchiveView } from "../server/telemetry/archive-routes";

export type { TelemetryArchiveView };

export interface TelemetryArchiveState {
  archive: TelemetryArchiveView | null;
  canManage: boolean;
}

const base = "/api/telemetry/archive";

async function send(path: string, init: RequestInit): Promise<TelemetryArchiveView> {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json" },
  });
  const body = (await response.json().catch(() => null)) as { archive?: TelemetryArchiveView } | null;
  if (!response.ok || !body?.archive) throw new Error(apiErrorMessage(body, response.status));
  return body.archive;
}

// Null when this workspace or cell cannot archive telemetry.
export async function fetchTelemetryArchive(): Promise<TelemetryArchiveState | null> {
  const response = await fetch(base);
  if (response.status === 404) return null;
  const body = (await response.json().catch(() => null)) as TelemetryArchiveState | null;
  if (!response.ok || !body) throw new Error(apiErrorMessage(body, response.status));
  return body;
}

export function saveTelemetryArchiveDestination(input: {
  bucket: string;
  createBucket: boolean;
  prefix: string;
  region: string;
}): Promise<TelemetryArchiveView> {
  return send("", { body: JSON.stringify(input), method: "PUT" });
}

// With an account ID, after the stack is deployed; without one, to check an
// archive again after fixing its stack.
export function checkTelemetryArchive(accountId?: string): Promise<TelemetryArchiveView> {
  return send("/check", { body: JSON.stringify(accountId ? { accountId } : {}), method: "POST" });
}

export async function removeTelemetryArchive(): Promise<void> {
  const response = await fetch(base, { method: "DELETE" });
  if (!response.ok) throw new Error(apiErrorMessage(await response.json().catch(() => null), response.status));
}

export function telemetryArchiveLocation(archive: Pick<TelemetryArchiveView, "bucket" | "prefix">): string {
  return `s3://${archive.bucket}/${archive.prefix}`;
}

export function telemetryArchiveStatusText(
  archive: Pick<TelemetryArchiveView, "exportedThrough" | "status">,
  formatTime: (iso: string) => string,
): string {
  switch (archive.status) {
    case "awaiting_stack":
      return "Waiting for the CloudFormation stack";
    case "checking":
      return "Checking access to the bucket…";
    case "failed":
      return "Superlog cannot write to the bucket";
    case "active":
      return archive.exportedThrough
        ? `Archiving. Complete through ${formatTime(archive.exportedThrough)}`
        : "Archiving";
  }
}
