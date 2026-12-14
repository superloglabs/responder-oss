import { getTelemetryLogMasking } from "../db/telemetry-log-masking.js";
import { compileLogMasking, type LogMasker, type LogMaskingConfig } from "./log-masking.js";

// Each workspace's compiled masking rules, reused for `ttlMs`. A saved change
// reaches other processes within that time. When the rules cannot be read, the
// last ones read are used; with none, the lookup fails so the logs are refused
// rather than stored unmasked.
export function createLogMaskingLookup(options: {
  load: (organizationId: string) => Promise<LogMaskingConfig>;
  now?: () => number;
  ttlMs?: number;
}) {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 30_000;
  const limit = 10_000;
  const cached = new Map<string, { expires: number; masker: LogMasker | null }>();
  const pending = new Map<string, Promise<LogMasker | null>>();
  // Bumped by `forget`, so a load that started before a save does not cache
  // the rules it read.
  const generations = new Map<string, number>();

  async function masker(organizationId: string): Promise<LogMasker | null> {
    const entry = cached.get(organizationId);
    if (entry && entry.expires > now()) return entry.masker;
    const inFlight = pending.get(organizationId);
    if (inFlight) return inFlight;
    const generation = generations.get(organizationId) ?? 0;
    const current = () => (generations.get(organizationId) ?? 0) === generation;
    const lookup: Promise<LogMasker | null> = (async () => {
      try {
        const compiled = compileLogMasking(await options.load(organizationId));
        if (current()) {
          if (cached.size >= limit) cached.clear();
          cached.set(organizationId, { expires: now() + ttlMs, masker: compiled });
        }
        return compiled;
      } catch (error) {
        console.warn(JSON.stringify({
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "telemetry_log_masking_rules_unreadable",
          organizationId,
          usingCachedRules: Boolean(entry),
        }));
        if (!entry) throw error;
        // Keeps the last rules for another period rather than reading the
        // database on every request while it is failing.
        if (current()) cached.set(organizationId, { expires: now() + ttlMs, masker: entry.masker });
        return entry.masker;
      }
    })().finally(() => {
      if (pending.get(organizationId) === lookup) pending.delete(organizationId);
    });
    pending.set(organizationId, lookup);
    return lookup;
  }

  return {
    // Drops a workspace's cached rules after they change in this process.
    forget: (organizationId: string) => {
      cached.delete(organizationId);
      pending.delete(organizationId);
      generations.set(organizationId, (generations.get(organizationId) ?? 0) + 1);
    },
    masker,
  };
}

export const workspaceLogMasking = createLogMaskingLookup({ load: getTelemetryLogMasking });
