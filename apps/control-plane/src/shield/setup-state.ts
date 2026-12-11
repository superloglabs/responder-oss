import { useEffect, useSyncExternalStore } from "react";
import { fetchShieldSetupState } from "./shield-api";

export type ShieldSetupState = "loading" | "incomplete" | "complete" | "unknown";

let current: { organizationId: string; state: ShieldSetupState } | null = null;
let version = 0;
const listeners = new Set<() => void>();
const requests = new Map<string, Promise<void>>();

function publish(organizationId: string, state: ShieldSetupState) {
  version += 1;
  current = { organizationId, state };
  for (const listener of listeners) listener();
}

export function publishShieldSetupComplete(organizationId: string, complete: boolean) {
  publish(organizationId, complete ? "complete" : "incomplete");
}

export function loadShieldSetupState(
  organizationId: string,
  options: { retry?: boolean } = {},
): Promise<void> {
  const pending = requests.get(organizationId);
  if (pending) return pending;
  if (options.retry) publish(organizationId, "loading");
  const started = version;
  const request = fetchShieldSetupState()
    .then((res) => {
      if (version === started) {
        publishShieldSetupComplete(
          organizationId,
          Boolean(res.setupComplete || res.hasReceivedEvents),
        );
      }
    })
    .catch(() => {
      if (version === started) publish(organizationId, "unknown");
    })
    .finally(() => requests.delete(organizationId));
  requests.set(organizationId, request);
  return request;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useShieldSetupState(
  organizationId: string | null | undefined,
  enabled: boolean,
): ShieldSetupState | null {
  const snapshot = useSyncExternalStore(subscribe, () => current, () => null);
  const known = Boolean(enabled && organizationId && snapshot?.organizationId === organizationId);
  useEffect(() => {
    if (enabled && organizationId && !known) void loadShieldSetupState(organizationId);
  }, [enabled, organizationId, known]);
  if (!enabled || !organizationId) return null;
  return known ? snapshot!.state : "loading";
}
