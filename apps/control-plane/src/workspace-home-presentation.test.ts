import { describe, expect, it } from "vitest";
import {
  cardLabel,
  chartMax,
  formatBytes,
  formatDollars,
  cardStep,
  freeWeek,
  freeWeekPlan,
  monthLabel,
  newErrorDays,
  planSummary,
  recentMonths,
  setupSteps,
  spendChart,
  timeAgo,
} from "./workspace-home-presentation";

describe("formatting", () => {
  it("formats money, bytes, and cards", () => {
    expect(formatDollars(1.84)).toBe("$1.84");
    expect(formatDollars(1234.5)).toBe("$1,234.50");
    expect(formatBytes(46_000_000_000)).toBe("46.0 GB");
    expect(formatBytes(312_400_000)).toBe("312 MB");
    expect(formatBytes(0)).toBe("0 GB");
  });

  it("moves to the next unit before rounding reaches 1000", () => {
    expect(formatBytes(999_600)).toBe("1 MB");
    expect(formatBytes(999_400)).toBe("999 KB");
    expect(formatBytes(999_999_999)).toBe("1.0 GB");
    expect(formatBytes(999_960_000_000)).toBe("1.00 TB");
    expect(formatBytes(999_940_000_000)).toBe("999.9 GB");
    expect(cardLabel({ brand: "visa", last4: "4242" })).toBe("Visa ending in 4242");
    expect(cardLabel(null)).toBeNull();
  });

  it("says how long ago", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    expect(timeAgo("2026-12-05T11:59:48Z", now)).toBe("12 seconds ago");
    expect(timeAgo("2026-12-05T11:56:00Z", now)).toBe("4 minutes ago");
    expect(timeAgo("2026-12-04T12:00:00Z", now)).toBe("1 day ago");
  });

  it("names months and lists recent ones", () => {
    expect(monthLabel("2026-12")).toBe("December 2026");
    expect(recentMonths(new Date("2027-01-15T00:00:00Z"), 3)).toEqual(["2027-01", "2026-12", "2026-11"]);
  });
});

describe("spendChart", () => {
  it("picks a round top with three steps", () => {
    expect(chartMax(13.5)).toBe(15);
    expect(chartMax(128)).toBe(150);
    expect(chartMax(0)).toBe(3);
    expect(chartMax(0.4)).toBeCloseTo(0.6, 6);
  });

  it("draws the month so far and the forecast to its end", () => {
    const chart = spendChart({
      daily: [{ cumulative: 0, day: "2026-12-01" }, { cumulative: 3, day: "2026-12-02" }],
      daysInMonth: 31,
      forecast: 13.5,
      totalCost: 3,
    }, 300, 100);
    expect(chart.labels).toEqual(["$15", "$10", "$5", "$0"]);
    expect(chart.usageLine).toBe("M0 100 L10 80");
    expect(chart.area).toBe("M0 100 L10 80 L10 100 L0 100 Z");
    expect(chart.forecastLine).toBe("M10 80 L300 10");
    expect(chart.todayX).toBe(10);
  });

  it("has no forecast for a past month", () => {
    const chart = spendChart({ daily: [{ cumulative: 1, day: "2026-11-01" }], daysInMonth: 30, forecast: null, totalCost: 1 }, 300, 100);
    expect(chart.forecastLine).toBeNull();
    expect(chart.todayX).toBeNull();
  });
});

describe("spendChart labels", () => {
  const summary = (totalCost: number) => ({ daily: [{ cumulative: totalCost, day: "2026-12-01" }], daysInMonth: 31, forecast: null, totalCost });

  it("keeps small ticks apart", () => {
    expect(spendChart(summary(0.012), 300, 100).labels).toEqual(["$0.015", "$0.010", "$0.005", "$0"]);
    expect(spendChart(summary(0.001), 300, 100).labels).toEqual(["$0.0015", "$0.0010", "$0.0005", "$0"]);
  });

  it("uses cents for ordinary amounts", () => {
    expect(spendChart(summary(7), 300, 100).labels).toEqual(["$7.50", "$5", "$2.50", "$0"]);
    expect(spendChart(summary(0.5), 300, 100).labels).toEqual(["$0.60", "$0.40", "$0.20", "$0"]);
  });
});

describe("setupSteps", () => {
  it("counts done steps and picks the first one left", () => {
    const result = setupSteps({ alert: true, dashboard: true, production: false, send: true, slack: true });
    expect(result.done).toBe(4);
    expect(result.next).toMatchObject({ id: "production", number: 5, title: "Send from production" });
  });

  it("doesn't hold setup back when production couldn't be checked", () => {
    expect(setupSteps({ alert: true, dashboard: true, production: null, send: true, slack: true }).next).toBeNull();
  });

  it("starts with sending telemetry", () => {
    expect(setupSteps({ alert: false, dashboard: false, production: false, send: false, slack: false }).next?.id).toBe("send");
  });
});

describe("newErrorDays", () => {
  it("counts issues by the UTC day they were first seen", () => {
    const counts = newErrorDays([
      { firstSeenAt: "2026-12-05T08:00:00Z" },
      { firstSeenAt: "2026-12-05T01:00:00Z" },
      { firstSeenAt: "2026-12-03T23:00:00Z" },
      { firstSeenAt: "2026-10-01T00:00:00Z" },
    ], new Date("2026-12-05T12:00:00Z"), 7);
    expect(counts).toEqual([0, 0, 0, 0, 1, 0, 2]);
  });
});

describe("planSummary", () => {
  const now = Date.parse("2026-12-05T00:00:00Z");

  it("shows the trial's days left and progress", () => {
    const summary = planSummary({ currentPeriodEnd: null, startedAt: null, status: "trialing", trialEndsAt: Date.parse("2026-12-10T00:00:00Z") }, 7, now);
    expect(summary).toMatchObject({ label: "Free trial", value: "5 days left" });
    expect(summary.progress).toBeCloseTo(2 / 7, 6);
    expect(summary.note).toBe("Ends December 10. Billing starts then, monthly in arrears.");
  });

  it("shows the next invoice once paid, and the end when canceling", () => {
    const end = Date.parse("2027-01-01T00:00:00Z");
    expect(planSummary({ currentPeriodEnd: end, startedAt: null, status: "active", trialEndsAt: null }, 7, now)).toMatchObject({ label: "Next invoice", value: "Jan 1" });
    expect(planSummary({ currentPeriodEnd: end, startedAt: null, status: "canceling", trialEndsAt: null }, 7, now)).toMatchObject({ label: "Ends", value: "Jan 1" });
  });

  it("says when the trial hasn't started", () => {
    expect(planSummary(null, 7, now)).toMatchObject({ value: "Not started" });
  });

  it("says the plan is unknown when billing could not be read", () => {
    expect(planSummary("unavailable", 7, now)).toMatchObject({ label: "Plan", progress: null, value: "Unavailable" });
  });
});

describe("free week", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");

  it("is absent without a cardless trial", () => {
    expect(freeWeek(null, now)).toBeNull();
    expect(freeWeek("not a date", now)).toBeNull();
  });

  it("asks for a card before and after the week ends", () => {
    const open = freeWeek("2026-12-15T09:00:00.000Z", now)!;
    expect(open.ended).toBe(false);
    expect(cardStep(open, 0.04)).toEqual({
      detail: "Telemetry is free until Dec 15. Add a card to keep it flowing after that, at $0.04 per GB.",
      title: "Add a card",
    });
    expect(freeWeekPlan(open)).toEqual({ label: "Free until", value: "Dec 15" });

    const ended = freeWeek("2026-12-09T09:00:00.000Z", now)!;
    expect(ended.ended).toBe(true);
    expect(cardStep(ended, 0.04).detail).toBe("Add a card to turn telemetry back on. You pay $0.04 per GB from then.");
    expect(freeWeekPlan(ended)).toEqual({ label: "Free week", value: "Ended" });
  });
});
