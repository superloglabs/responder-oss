import { useEffect, useSyncExternalStore } from "react";
import { fetchShieldSetupState } from "./shield-api";

export type ShieldSetupState = "loading" | "incomplete" | "complete" | "unknown";

// Kept per workspace, so a late answer for one workspace never replaces
// another workspace's state.
const states = new Map<string, ShieldSetupState>();
// A load may publish only while its workspace's generation is unchanged.
// Each generation is a fresh object, so one can never repeat after a reset.
const generations = new Map<string, object>();
const listeners = new Set<() => void>();
const requests = new Map<string, Promise<void>>();

function currentGeneration(organizationId: string): object {
  let generation = generations.get(organizationId);
  if (!generation) {
    generation = {};
    generations.set(organizationId, generation);
  }
  return generation;
}

function notify() {
  for (const listener of listeners) listener();
}

function publish(organizationId: string, state: ShieldSetupState) {
  generations.set(organizationId, {});
  states.set(organizationId, state);
  notify();
}

export function shieldSetupStateFor(organizationId: string): ShieldSetupState | null {
  return states.get(organizationId) ?? null;
}

export function resetShieldSetupState() {
  states.clear();
  generations.clear();
  requests.clear();
  notify();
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
  const started = currentGeneration(organizationId);
  const isCurrent = () => generations.get(organizationId) === started;
  const request: Promise<void> = fetchShieldSetupState()
    .then((res) => {
      if (isCurrent()) publishShieldSetupComplete(organizationId, Boolean(res.setupComplete));
    })
    .catch(() => {
      if (isCurrent()) publish(organizationId, "unknown");
    })
    .finally(() => {
      if (requests.get(organizationId) === request) requests.delete(organizationId);
    });
  requests.set(organizationId, request);
  return request;
}

export function subscribeShieldSetupState(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useShieldSetupState(
  organizationId: string | null | undefined,
  enabled: boolean,
): ShieldSetupState | null {
  const active = enabled && organizationId ? organizationId : null;
  const state = useSyncExternalStore(
    subscribeShieldSetupState,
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
