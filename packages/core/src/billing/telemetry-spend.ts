// What a workspace's telemetry costs over a calendar month (UTC), from the
// bytes recorded in telemetry_usage. Shown on Home and Usage and billing,
// and checked against the workspace's spend limit.

export type TelemetrySpendSignal = "logs" | "metrics" | "traces";

export const telemetrySpendSignals: readonly TelemetrySpendSignal[] = ["logs", "traces", "metrics"];

// Owners and admins get an email when the month's spend reaches these shares
// of the limit.
export const spendNoticeThresholds = [80, 100] as const;

const BYTES_PER_GB = 1_000_000_000;
const DAY_MS = 86_400_000;

export type TelemetrySpendDay = {
  // Spend so far this month at the end of the day, in dollars.
  cumulative: number;
  // YYYY-MM-DD.
  day: string;
};

export type TelemetrySpendSummary = {
  daily: TelemetrySpendDay[];
  daysInMonth: number;
  // Projected month total at the current rate, in dollars; null for a past
  // or future month.
  forecast: number | null;
  month: string;
  signals: Record<TelemetrySpendSignal, { bytes: number; cost: number; gb: number }>;
  telemetryCost: number;
  totalBytes: number;
  // Telemetry plus the fixed monthly amount, in dollars.
  totalCost: number;
};

export function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

// A YYYY-MM month from 1970 on as [from, to) in UTC, or null for anything
// else.
export function monthWindow(month: string): { daysInMonth: number; from: Date; to: Date } | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/u.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  if (year < 1970) return null;
  const index = Number(match[2]) - 1;
  const from = new Date(Date.UTC(year, index, 1));
  const to = new Date(Date.UTC(year, index + 1, 1));
  return { daysInMonth: Math.round((to.getTime() - from.getTime()) / DAY_MS), from, to };
}

export function bytesToGb(bytes: number): number {
  return bytes / BYTES_PER_GB;
}

export function telemetrySpendSummary(input: {
  // Signal's plan or another fixed charge for the month, counted from day 1.
  fixedMonthly?: number;
  month: string;
  now: Date;
  pricePerGb: number;
  rows: Array<{ bytes: number; day: string; signal: TelemetrySpendSignal }>;
}): TelemetrySpendSummary {
  const window = monthWindow(input.month);
  if (!window) throw new Error(`Not a month: ${input.month}`);
  const fixed = input.fixedMonthly ?? 0;
  const signals = Object.fromEntries(
    telemetrySpendSignals.map((signal) => [signal, { bytes: 0, cost: 0, gb: 0 }]),
  ) as TelemetrySpendSummary["signals"];
  const byDay = new Map<string, number>();
  for (const row of input.rows) {
    const entry = signals[row.signal];
    if (!entry) continue;
    entry.bytes += row.bytes;
    byDay.set(row.day, (byDay.get(row.day) ?? 0) + row.bytes);
  }
  for (const entry of Object.values(signals)) {
    entry.gb = bytesToGb(entry.bytes);
    entry.cost = entry.gb * input.pricePerGb;
  }
  const totalBytes = telemetrySpendSignals.reduce((sum, signal) => sum + signals[signal].bytes, 0);
  const telemetryCost = bytesToGb(totalBytes) * input.pricePerGb;

  // Days run to today for the current month, to the end for a past one, and
  // are empty for a future one.
  const lastDay = input.now >= window.to
    ? window.daysInMonth
    : input.now < window.from ? 0 : Math.floor((input.now.getTime() - window.from.getTime()) / DAY_MS) + 1;
  const daily: TelemetrySpendDay[] = [];
  let bytesSoFar = 0;
  for (let index = 0; index < lastDay; index += 1) {
    const day = new Date(window.from.getTime() + index * DAY_MS).toISOString().slice(0, 10);
    bytesSoFar += byDay.get(day) ?? 0;
    daily.push({ cumulative: fixed + bytesToGb(bytesSoFar) * input.pricePerGb, day });
  }

  const current = input.now >= window.from && input.now < window.to;
  // The rate so far, carried to the end of the month. A month a few minutes
  // old would project wildly, so at least an hour counts as elapsed.
  const elapsedDays = Math.max((input.now.getTime() - window.from.getTime()) / DAY_MS, 1 / 24);
  const forecast = current ? fixed + (telemetryCost / elapsedDays) * window.daysInMonth : null;
  return {
    daily,
    daysInMonth: window.daysInMonth,
    forecast,
    month: input.month,
    signals,
    telemetryCost,
    totalBytes,
    totalCost: fixed + telemetryCost,
  };
}

// The thresholds a month's spend has reached that were not noticed yet.
export function dueSpendNotices(input: {
  limitCents: number;
  month: string;
  noticedMonth: string | null;
  noticedThresholds: readonly number[];
  spendCents: number;
}): number[] {
  if (input.limitCents <= 0) return [];
  const noticed = input.noticedMonth === input.month ? new Set(input.noticedThresholds) : new Set<number>();
  return spendNoticeThresholds.filter(
    (threshold) => input.spendCents * 100 >= input.limitCents * threshold && !noticed.has(threshold),
  );
}
