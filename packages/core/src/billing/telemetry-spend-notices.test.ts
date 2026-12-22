import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyTelemetrySpendLimits, spendNoticeEmail } from "./telemetry-spend-notices.js";

const GB = 1_000_000_000;
const organizationId = "15151515-1515-4515-8515-151515151515";

type Limit = {
  organizationId: string;
  setupDismissedAt: null;
  spendLimitCents: number;
  spendNoticeMonth: string | null;
  spendNoticeThresholds: number[];
};

function limit(id: string, noticed: number[] = [], noticedMonth: string | null = null): Limit {
  return { organizationId: id, setupDismissedAt: null, spendLimitCents: 1_000, spendNoticeMonth: noticedMonth, spendNoticeThresholds: noticed };
}

function setup(input: { bytes: number; limits?: Limit[]; noticed?: number[]; noticedMonth?: string | null }) {
  const deliver = vi.fn<(delivery: {
    address: string;
    email: { subject: string };
    organizationId: string;
    periodKey: string;
  }) => Promise<"done" | "retry">>(async () => "done");
  const record = vi.fn<(notice: { month: string; organizationId: string; spendLimitCents: number; threshold: number }) => Promise<boolean>>(async () => true);
  const deps = {
    billingEnabled: () => true,
    deliver,
    limits: vi.fn(async () => input.limits ?? [limit(organizationId, input.noticed, input.noticedMonth)]),
    recipients: vi.fn(async () => ({ addresses: ["owner@example.com", "admin@example.com"], name: "Acme" })),
    record,
    usage: vi.fn(async () => [{ bytes: input.bytes, day: "2026-12-02", signal: "logs" as const }]),
  };
  return { deliver, deps, record };
}

describe("notifyTelemetrySpendLimits", () => {
  const now = new Date("2026-12-05T10:00:00Z");
  afterEach(() => vi.restoreAllMocks());

  it("sends nothing below 80%", async () => {
    // $7.96 of $10.
    const { deliver, deps } = setup({ bytes: 199 * GB });
    expect(await notifyTelemetrySpendLimits(now, deps)).toEqual({ failed: 0, notices: 0, workspaces: 1 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("emails every owner and admin at 80% and records it", async () => {
    // $8.00 of $10.
    const { deliver, deps, record } = setup({ bytes: 200 * GB });
    expect(await notifyTelemetrySpendLimits(now, deps)).toEqual({ failed: 0, notices: 1, workspaces: 1 });
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({
      address: "owner@example.com",
      email: { subject: "Telemetry in Acme reached 80% of its $10.00 monthly limit" },
      organizationId,
      periodKey: "telemetry-spend:2026-12:1000:80",
    });
    expect(record).toHaveBeenCalledWith({ month: "2026-12", organizationId, spendLimitCents: 1_000, threshold: 80 });
  });

  it("sends only the limit email when spend jumps past it, and records both thresholds", async () => {
    const { deliver, deps, record } = setup({ bytes: 300 * GB });
    expect(await notifyTelemetrySpendLimits(now, deps)).toEqual({ failed: 0, notices: 2, workspaces: 1 });
    expect(deliver.mock.calls.map(([call]) => [call.periodKey, call.address])).toEqual([
      ["telemetry-spend:2026-12:1000:100", "owner@example.com"],
      ["telemetry-spend:2026-12:1000:100", "admin@example.com"],
    ]);
    expect(deliver.mock.calls[0]?.[0].email.subject).toBe("Telemetry in Acme reached its $10.00 monthly limit");
    expect(record.mock.calls.map(([call]) => call.threshold)).toEqual([80, 100]);
  });

  it("sends the same email for a threshold whatever the spend is when it's retried", async () => {
    const first = setup({ bytes: 200 * GB });
    first.deliver.mockResolvedValue("retry");
    await notifyTelemetrySpendLimits(now, first.deps);
    const second = setup({ bytes: 230 * GB });
    await notifyTelemetrySpendLimits(now, second.deps);
    expect(second.deliver.mock.calls[0]?.[0].email).toEqual(first.deliver.mock.calls[0]?.[0].email);
  });

  it("keeps a threshold open while any recipient still needs the email", async () => {
    const { deliver, deps, record } = setup({ bytes: 200 * GB });
    deliver.mockImplementation(async ({ address }) => (address === "owner@example.com" ? "retry" : "done"));
    expect(await notifyTelemetrySpendLimits(now, deps)).toEqual({ failed: 0, notices: 0, workspaces: 1 });
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(record).not.toHaveBeenCalled();
  });

  it("goes on to the next workspace when one fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const other = "16161616-1616-4616-8616-161616161616";
    const { deliver, deps } = setup({ bytes: 200 * GB, limits: [limit(organizationId), limit(other)] });
    deps.usage.mockRejectedValueOnce(new Error("database is down"));
    expect(await notifyTelemetrySpendLimits(now, deps)).toEqual({ failed: 1, notices: 1, workspaces: 2 });
    expect(deliver.mock.calls.every(([call]) => call.organizationId === other)).toBe(true);
  });

  it("doesn't repeat a threshold already noticed this month", async () => {
    const { deliver, deps } = setup({ bytes: 220 * GB, noticed: [80], noticedMonth: "2026-12" });
    await notifyTelemetrySpendLimits(now, deps);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("does nothing when billing is off", async () => {
    const { deliver, deps } = setup({ bytes: 300 * GB });
    expect(await notifyTelemetrySpendLimits(now, { ...deps, billingEnabled: () => false })).toEqual({ failed: 0, notices: 0, workspaces: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe("spendNoticeEmail", () => {
  it("says telemetry keeps arriving and links to the page", () => {
    const email = spendNoticeEmail({ limitCents: 5_000, name: "Acme", threshold: 100, url: "https://superlog.sh/settings/billing" });
    expect(email.text).toContain("Telemetry sent to Acme this month reached the $50.00 monthly limit. Telemetry keeps arriving");
    expect(email.text).toContain("https://superlog.sh/settings/billing");
    expect(email.html).toContain("<a href=\"https://superlog.sh/settings/billing\">");
  });

  it("names the share of the limit below it", () => {
    const email = spendNoticeEmail({ limitCents: 5_000, name: "Acme", threshold: 80, url: null });
    expect(email.subject).toBe("Telemetry in Acme reached 80% of its $50.00 monthly limit");
    expect(email.text).toContain("reached 80% of the $50.00 monthly limit");
  });
});
