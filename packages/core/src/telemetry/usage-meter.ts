import { telemetryIsMetered } from "../billing/telemetry-billing.js";
import {
  addTelemetryUsage,
  type TelemetryUsageIncrement,
  type TelemetryUsageSignal,
} from "../db/telemetry-usage.js";

// Counts the telemetry bytes Superlog accepts for workspaces billed per GB.
// Counts add up in memory by workspace, signal, and hour, and are written to
// Postgres every few seconds, so ingest never waits on a write. A write that
// fails keeps its counts for the next flush.

const flushIntervalMs = 15_000;

function hourOf(date: Date): Date {
  const hour = new Date(date);
  hour.setUTCMinutes(0, 0, 0);
  return hour;
}

export class TelemetryUsageMeter {
  private counts = new Map<string, TelemetryUsageIncrement>();
  private flushing: Promise<boolean> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dependencies: {
      now: () => Date;
      write: (increments: TelemetryUsageIncrement[]) => Promise<void>;
    } = { now: () => new Date(), write: addTelemetryUsage },
    private readonly intervalMs = flushIntervalMs,
  ) {}

  add(organizationId: string, signal: TelemetryUsageSignal, bytes: number): void {
    if (!(bytes > 0)) return;
    const hour = hourOf(this.dependencies.now());
    const key = `${organizationId}|${signal}|${hour.toISOString()}`;
    const current = this.counts.get(key);
    if (current) current.bytes += bytes;
    else this.counts.set(key, { bytes, hour, organizationId, signal });
    this.start();
  }

  pending(): TelemetryUsageIncrement[] {
    return [...this.counts.values()].map((count) => ({ ...count }));
  }

  // Writes the counts pending when it runs. Flushes run one after another,
  // so a flush called during a write also writes what arrived meanwhile.
  // Resolves to false when the write failed and the counts were kept.
  flush(): Promise<boolean> {
    const next = (this.flushing ?? Promise.resolve(true)).then(() => this.write());
    this.flushing = next;
    void next.finally(() => {
      if (this.flushing === next) this.flushing = null;
    });
    return next;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.intervalMs);
    this.timer.unref?.();
  }

  private async write(): Promise<boolean> {
    if (this.counts.size === 0) return true;
    const batch = [...this.counts.values()];
    this.counts = new Map();
    try {
      await this.dependencies.write(batch);
      return true;
    } catch (error) {
      // Put the counts back, adding to what arrived meanwhile.
      for (const count of batch) {
        const key = `${count.organizationId}|${count.signal}|${count.hour.toISOString()}`;
        const current = this.counts.get(key);
        if (current) current.bytes += count.bytes;
        else this.counts.set(key, count);
      }
      console.warn(JSON.stringify({
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "telemetry_usage_flush_failed",
        rows: batch.length,
      }));
      return false;
    }
  }
}

export const telemetryUsageMeter = new TelemetryUsageMeter();

// Counts accepted bytes for a workspace billed per GB; others are skipped.
export async function recordTelemetryUsage(
  organizationId: string,
  signal: TelemetryUsageSignal,
  bytes: number,
  meter: TelemetryUsageMeter = telemetryUsageMeter,
): Promise<void> {
  if (!(bytes > 0) || !(await telemetryIsMetered(organizationId))) return;
  meter.add(organizationId, signal, bytes);
}

// Writes pending counts, for a process that is shutting down. A failed write
// is retried a few times; if the counts still can't be written, it rejects so
// the caller can log the bytes that will go unbilled.
export async function flushTelemetryUsage(
  meter: TelemetryUsageMeter = telemetryUsageMeter,
  { attempts = 3, delayMs = 1_000 }: { attempts?: number; delayMs?: number } = {},
): Promise<void> {
  meter.stop();
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if ((await meter.flush()) && meter.pending().length === 0) return;
    if (attempt < attempts && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  const bytes = meter.pending().reduce((total, count) => total + count.bytes, 0);
  throw new Error(`Telemetry usage was not written: ${bytes} bytes in ${meter.pending().length} rows`);
}
