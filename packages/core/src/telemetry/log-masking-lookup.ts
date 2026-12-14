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

  async function masker(organizationId: string): Promise<LogMasker | null> {
    const entry = cached.get(organizationId);
    if (entry && entry.expires > now()) return entry.masker;
    const inFlight = pending.get(organizationId);
    if (inFlight) return inFlight;
    const lookup = (async () => {
      try {
        const compiled = compileLogMasking(await options.load(organizationId));
        if (cached.size >= limit) cached.clear();
        cached.set(organizationId, { expires: now() + ttlMs, masker: compiled });
        return compiled;
      } catch (error) {
        if (entry) return entry.masker;
        throw error;
      }
    })().finally(() => pending.delete(organizationId));
    pending.set(organizationId, lookup);
    return lookup;
  }

  return {
    // Drops a workspace's cached rules after they change in this process.
    forget: (organizationId: string) => { cached.delete(organizationId); },
    masker,
  };
}

export const workspaceLogMasking = createLogMaskingLookup({ load: getTelemetryLogMasking });
