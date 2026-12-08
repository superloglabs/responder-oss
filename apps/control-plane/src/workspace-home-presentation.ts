import type { SetupFacts, TelemetryPlan, TelemetrySpendSummary } from "./workspace-home-api";

const DAY_MS = 86_400_000;

export function formatDollars(value: number): string {
  return `$${value.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
}

// 46.0 GB, 312 MB, 1.24 TB. Each unit starts where the smaller one would
// round up to 1000.
export function formatBytes(bytes: number): string {
  if (bytes >= 999.95e9) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 999.5e6) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 999.5e3) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes > 0) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  return "0 GB";
}

export function cardLabel(card: { brand: string; last4: string } | null): string | null {
  if (!card) return null;
  const brand = card.brand ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1) : "Card";
  return `${brand} ending in ${card.last4}`;
}

// "12 seconds ago", "4 minutes ago", "3 hours ago", "2 days ago".
export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  const unit = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"} ago`;
  if (seconds < 60) return unit(seconds, "second");
  if (seconds < 3_600) return unit(Math.floor(seconds / 60), "minute");
  if (seconds < 86_400) return unit(Math.floor(seconds / 3_600), "hour");
  return unit(Math.floor(seconds / 86_400), "day");
}

// "2h", "1d", "5m" for list rows.
export function shortAge(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1_440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1_440)}d`;
}

// The month as "December 2026".
export function monthLabel(month: string): string {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, index! - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC", year: "numeric" });
}

// The last few months, newest first, for the month picker.
export function recentMonths(now: Date, count = 6): string[] {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - index, 1));
    return date.toISOString().slice(0, 7);
  });
}

// The smallest of 1, 2, 2.5, 5 times a power of ten that fits three equal
// steps above the value.
export function chartMax(value: number): number {
  if (value <= 0) return 3;
  const step = value / 3;
  const power = 10 ** Math.floor(Math.log10(step));
  const nice = [1, 2, 2.5, 5, 10].find((factor) => factor * power >= step) ?? 10;
  return nice * power * 3;
}

export type SpendChart = {
  area: string;
  forecastLine: string | null;
  labels: string[];
  max: number;
  // The latest day's point, where the forecast starts.
  point: { x: number; y: number } | null;
  ticks: number[];
  todayX: number | null;
  usageLine: string;
};

const round = (value: number) => Math.round(value * 10) / 10;

// Decimal places that show a tick step exactly, at least cents.
function tickDecimals(step: number): number {
  for (let places = 2; places < 8; places += 1) {
    const scaled = step * 10 ** places;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6) return places;
  }
  return 8;
}

// The cumulative spend line across the month, its area, and the forecast
// from the latest day to the month's end, for a plot of the given size.
export function spendChart(summary: Pick<TelemetrySpendSummary, "daily" | "daysInMonth" | "forecast" | "totalCost">, width: number, height: number): SpendChart {
  const max = chartMax(Math.max(summary.totalCost, summary.forecast ?? 0));
  const ticks = [3, 2, 1, 0].map((step) => (max / 3) * step);
  const places = tickDecimals(max / 3);
  const span = Math.max(summary.daysInMonth - 1, 1);
  const x = (index: number) => round((index / span) * width);
  const y = (value: number) => round(height - (value / max) * height);
  const points = summary.daily.map((day, index) => ({ x: x(index), y: y(day.cumulative) }));
  const usageLine = points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x} ${point.y}`).join(" ");
  const last = points.at(-1) ?? null;
  const area = last ? `${usageLine} L${last.x} ${height} L0 ${height} Z` : "";
  const forecastLine = last && summary.forecast !== null ? `M${last.x} ${last.y} L${width} ${y(summary.forecast)}` : null;
  return {
    area,
    forecastLine,
    labels: ticks.map((tick) => `$${Number.isInteger(tick) ? tick : tick.toFixed(places)}`),
    max,
    point: last,
    ticks,
    todayX: summary.forecast !== null && last ? last.x : null,
    usageLine,
  };
}

export type SetupStepId = "send" | "dashboard" | "alert" | "slack" | "production";

export type SetupStep = {
  detail: string;
  done: boolean;
  id: SetupStepId;
  title: string;
};

const steps: Array<Omit<SetupStep, "done">> = [
  { detail: "Install OpenTelemetry with your coding agent, or connect a platform.", id: "send", title: "Send telemetry" },
  { detail: "Chart requests, errors, and latency for each service.", id: "dashboard", title: "Build a dashboard" },
  { detail: "Get told when errors or latency pass a threshold.", id: "alert", title: "Add alerts" },
  { detail: "Alerts and new errors post to a channel your team reads.", id: "slack", title: "Connect Slack" },
  { detail: "Telemetry only arrives from local environments so far. Set the three variables where you deploy.", id: "production", title: "Send from production" },
];

export function setupSteps(facts: SetupFacts): { done: number; next: (SetupStep & { number: number }) | null; steps: SetupStep[] } {
  const list = steps.map((step) => ({ ...step, done: step.id === "production" ? facts.production !== false : facts[step.id] }));
  const index = list.findIndex((step) => !step.done);
  return {
    done: list.filter((step) => step.done).length,
    next: index === -1 ? null : { ...list[index]!, number: index + 1 },
    steps: list,
  };
}

// New error issues per UTC day for the last `days` days, oldest first.
export function newErrorDays(issues: Array<{ firstSeenAt: string }>, now: Date, days = 28): number[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const counts = Array.from({ length: days }, () => 0);
  for (const issue of issues) {
    const seen = Date.parse(issue.firstSeenAt);
    const age = Math.floor((today - Date.UTC(new Date(seen).getUTCFullYear(), new Date(seen).getUTCMonth(), new Date(seen).getUTCDate())) / DAY_MS);
    if (age >= 0 && age < days) counts[days - 1 - age]! += 1;
  }
  return counts;
}

export type PlanSummary = {
  // Short label for the plan's state, such as "Free trial".
  label: string;
  // The headline value, such as "5 days left" or "Jan 1".
  value: string;
  // Share of the trial used, 0 to 1; null outside the trial.
  progress: number | null;
  note: string;
};

const dateLabel = (ms: number, withYear = false) => new Date(ms).toLocaleDateString("en-US", {
  day: "numeric", month: withYear ? "long" : "short", timeZone: "UTC", ...(withYear ? { year: "numeric" } : {}),
});

// "unavailable" is a plan the billing provider could not tell us about.
export function planSummary(plan: TelemetryPlan | "unavailable" | null, trialDays: number, now = Date.now()): PlanSummary {
  if (plan === "unavailable") {
    return { label: "Plan", note: "Billing couldn't be reached. Reload the page to try again.", progress: null, value: "Unavailable" };
  }
  if (!plan || plan.status === "none") {
    return { label: "Free trial", note: "Start the trial to send telemetry.", progress: null, value: "Not started" };
  }
  if (plan.status === "trialing" && plan.trialEndsAt) {
    const daysLeft = Math.max(0, Math.ceil((plan.trialEndsAt - now) / DAY_MS));
    const total = trialDays * DAY_MS;
    return {
      label: "Free trial",
      note: `Ends ${dateLabel(plan.trialEndsAt, true).replace(/, \d{4}$/u, "")}. Billing starts then, monthly in arrears.`,
      progress: Math.min(1, Math.max(0, 1 - (plan.trialEndsAt - now) / total)),
      value: `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`,
    };
  }
  if (plan.status === "canceling") {
    return {
      label: "Ends",
      note: "Telemetry stops being accepted when the plan ends.",
      progress: null,
      value: plan.currentPeriodEnd ? dateLabel(plan.currentPeriodEnd) : "Soon",
    };
  }
  return {
    label: "Next invoice",
    note: "Billed monthly for what you sent.",
    progress: null,
    value: plan.currentPeriodEnd ? dateLabel(plan.currentPeriodEnd) : "Monthly",
  };
}

// The week a Freebuff instant-setup workspace sends telemetry in before a
// card is added. Null for every other workspace, and once a card is added.
export type FreeWeek = { ended: boolean; endsAt: number };

export function freeWeek(cardlessEndsAt: string | null | undefined, now = Date.now()): FreeWeek | null {
  const endsAt = cardlessEndsAt ? Date.parse(cardlessEndsAt) : Number.NaN;
  if (Number.isNaN(endsAt)) return null;
  return { ended: endsAt <= now, endsAt };
}

// The Set up card's step while the workspace has no card. It comes before
// the other steps and can't be dismissed.
export function cardStep(week: FreeWeek, pricePerGb: number): { detail: string; title: string } {
  return {
    detail: week.ended
      ? `Add a card to turn telemetry back on. You pay $${pricePerGb} per GB from then.`
      : `Telemetry is free until ${dateLabel(week.endsAt)}. Add a card to keep it flowing after that, at $${pricePerGb} per GB.`,
    title: "Add a card",
  };
}

export function freeWeekEnd(week: FreeWeek): string {
  return dateLabel(week.endsAt);
}

// The billing card's headline during and after the free week.
export function freeWeekPlan(week: FreeWeek): { label: string; value: string } {
  return week.ended ? { label: "Free week", value: "Ended" } : { label: "Free until", value: freeWeekEnd(week) };
}
