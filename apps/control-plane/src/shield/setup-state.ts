import { useEffect, useSyncExternalStore } from "react";
import { fetchShieldSetupState } from "./shield-api";

export type ShieldSetupState = "loading" | "incomplete" | "complete" | "unknown";

// Kept per workspace, so a late answer for one workspace never replaces
// another workspace's state.
const states = new Map<string, ShieldSetupState>();
const versions = new Map<string, number>();
const listeners = new Set<() => void>();
const requests = new Map<string, Promise<void>>();

function nextVersion(organizationId: string): number {
  const v = (versions.get(organizationId) ?? 0) + 1;
  versions.set(organizationId, v);
  return v;
}

function publish(organizationId: string, state: ShieldSetupState) {
  nextVersion(organizationId);
  states.set(organizationId, state);
  for (const listener of listeners) listener();
}

export function shieldSetupStateFor(organizationId: string): ShieldSetupState | null {
  return states.get(organizationId) ?? null;
}

export function resetShieldSetupState() {
  states.clear();
  versions.clear();
  requests.clear();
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
  const started = versions.get(organizationId) ?? 0;
  const request = fetchShieldSetupState()
    .then((res) => {
      if ((versions.get(organizationId) ?? 0) === started) {
        publishShieldSetupComplete(organizationId, Boolean(res.setupComplete));
      }
    })
    .catch(() => {
      if ((versions.get(organizationId) ?? 0) === started) publish(organizationId, "unknown");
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
  const active = enabled && organizationId ? organizationId : null;
  const state = useSyncExternalStore(
    subscribe,
    () => (active ? shieldSetupStateFor(active) : null),
    () => null,
  );
  const known = state !== null;
  useEffect(() => {
    if (active && !known) void loadShieldSetupState(active);
  }, [active, known]);
  if (!active) return null;
  return state ?? "loading";
}
