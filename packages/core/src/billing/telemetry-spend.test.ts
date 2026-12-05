import { describe, expect, it } from "vitest";
import { dueSpendNotices, monthKey, monthWindow, telemetrySpendSummary } from "./telemetry-spend.js";

const GB = 1_000_000_000;

describe("monthWindow", () => {
  it("reads a month in UTC", () => {
    expect(monthWindow("2026-12")).toEqual({
      daysInMonth: 31,
      from: new Date("2026-12-01T00:00:00Z"),
      to: new Date("2027-01-01T00:00:00Z"),
    });
    expect(monthWindow("2028-02")?.daysInMonth).toBe(29);
  });

  it("refuses anything else", () => {
    expect(monthWindow("2026-13")).toBeNull();
    expect(monthWindow("december")).toBeNull();
  });

  it("refuses years Date.UTC would move into the 1900s", () => {
    expect(monthWindow("0001-01")).toBeNull();
    expect(monthWindow("0099-12")).toBeNull();
    expect(monthWindow("1970-01")?.from).toEqual(new Date("1970-01-01T00:00:00Z"));
  });

  it("names the month of a date in UTC", () => {
    expect(monthKey(new Date("2026-12-31T23:30:00-02:00"))).toBe("2027-01");
  });
});

describe("telemetrySpendSummary", () => {
  const rows = [
    { bytes: 10 * GB, day: "2026-12-01", signal: "logs" as const },
    { bytes: 5 * GB, day: "2026-12-01", signal: "traces" as const },
    { bytes: 20 * GB, day: "2026-12-03", signal: "logs" as const },
    { bytes: 1 * GB, day: "2026-12-03", signal: "metrics" as const },
  ];

  it("totals each signal and the month at the price per GB", () => {
    const summary = telemetrySpendSummary({ month: "2026-12", now: new Date("2026-12-04T12:00:00Z"), pricePerGb: 0.04, rows });
    expect(summary.signals.logs).toEqual({ bytes: 30 * GB, cost: expect.closeTo(1.2, 6), gb: 30 });
    expect(summary.signals.traces.gb).toBe(5);
    expect(summary.signals.metrics.gb).toBe(1);
    expect(summary.totalBytes).toBe(36 * GB);
    expect(summary.telemetryCost).toBeCloseTo(1.44, 6);
    expect(summary.totalCost).toBeCloseTo(1.44, 6);
  });

  it("builds a cumulative series up to today, including empty days", () => {
    const summary = telemetrySpendSummary({ month: "2026-12", now: new Date("2026-12-04T12:00:00Z"), pricePerGb: 0.04, rows });
    expect(summary.daily.map((day) => day.day)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(summary.daily.map((day) => Number(day.cumulative.toFixed(2)))).toEqual([0.6, 0.6, 1.44, 1.44]);
  });

  it("projects the current month at the rate so far", () => {
    const summary = telemetrySpendSummary({ month: "2026-12", now: new Date("2026-12-04T12:00:00Z"), pricePerGb: 0.04, rows });
    // 3.5 days elapsed of 31.
    expect(summary.forecast).toBeCloseTo((1.44 / 3.5) * 31, 6);
  });

  it("counts a fixed monthly charge from the first day and in the forecast", () => {
    const summary = telemetrySpendSummary({ fixedMonthly: 100, month: "2026-12", now: new Date("2026-12-04T12:00:00Z"), pricePerGb: 0.04, rows });
    expect(summary.daily[0]?.cumulative).toBeCloseTo(100.6, 6);
    expect(summary.totalCost).toBeCloseTo(101.44, 6);
    expect(summary.forecast).toBeCloseTo(100 + (1.44 / 3.5) * 31, 6);
  });

  it("covers every day of a past month and has no forecast", () => {
    const summary = telemetrySpendSummary({ month: "2026-11", now: new Date("2026-12-04T12:00:00Z"), pricePerGb: 0.04, rows: [] });
    expect(summary.daily).toHaveLength(30);
    expect(summary.forecast).toBeNull();
  });

  it("doesn't project wildly in a month's first minutes", () => {
    const summary = telemetrySpendSummary({
      month: "2026-12",
      now: new Date("2026-12-01T00:05:00Z"),
      pricePerGb: 0.04,
      rows: [{ bytes: GB, day: "2026-12-01", signal: "logs" }],
    });
    expect(summary.forecast).toBeCloseTo(0.04 * 24 * 31, 6);
  });
});

describe("dueSpendNotices", () => {
  const base = { limitCents: 10_000, month: "2026-12", noticedMonth: null, noticedThresholds: [] };

  it("notices 80% and 100% once each", () => {
    expect(dueSpendNotices({ ...base, spendCents: 7_999 })).toEqual([]);
    expect(dueSpendNotices({ ...base, spendCents: 8_000 })).toEqual([80]);
    expect(dueSpendNotices({ ...base, spendCents: 10_000 })).toEqual([80, 100]);
    expect(dueSpendNotices({ ...base, noticedMonth: "2026-12", noticedThresholds: [80], spendCents: 12_000 })).toEqual([100]);
    expect(dueSpendNotices({ ...base, noticedMonth: "2026-12", noticedThresholds: [80, 100], spendCents: 12_000 })).toEqual([]);
  });

  it("starts over in a new month", () => {
    expect(dueSpendNotices({ ...base, noticedMonth: "2026-11", noticedThresholds: [80, 100], spendCents: 9_000 })).toEqual([80]);
  });
});
