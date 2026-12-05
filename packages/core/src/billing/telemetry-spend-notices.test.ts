import { describe, expect, it, vi } from "vitest";
import { notifyTelemetrySpendLimits, spendNoticeEmail } from "./telemetry-spend-notices.js";

const GB = 1_000_000_000;
const organizationId = "15151515-1515-4515-8515-151515151515";

function setup(input: { bytes: number; noticed?: number[]; noticedMonth?: string | null }) {
  const send = vi.fn(async (message: { idempotencyKey: string; subject: string; to: string }) => Boolean(message));
  const record = vi.fn(async () => true);
  const deps = {
    billingEnabled: () => true,
    limits: vi.fn(async () => [{
      organizationId,
      setupDismissedAt: null,
      spendLimitCents: 1_000,
      spendNoticeMonth: input.noticedMonth ?? null,
      spendNoticeThresholds: input.noticed ?? [],
    }]),
    recipients: vi.fn(async () => ({ addresses: ["owner@example.com", "admin@example.com"], name: "Acme" })),
    record,
    send,
    usage: vi.fn(async () => [{ bytes: input.bytes, day: "2026-12-02", signal: "logs" as const }]),
  };
  return { deps, record, send };
}

describe("notifyTelemetrySpendLimits", () => {
  const now = new Date("2026-12-05T10:00:00Z");

  it("sends nothing below 80%", async () => {
    // $7.96 of $10.
    const { deps, send } = setup({ bytes: 199 * GB });
    expect(await notifyTelemetrySpendLimits(now, deps)).toEqual({ notices: 0, workspaces: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("emails every owner and admin at 80% and records it", async () => {
    // $8.00 of $10.
    const { deps, record, send } = setup({ bytes: 200 * GB });
    expect(await notifyTelemetrySpendLimits(now, deps)).toEqual({ notices: 1, workspaces: 1 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      idempotencyKey: `telemetry-spend:${organizationId}:2026-12:1000:80:owner@example.com`,
      subject: "Telemetry in Acme reached 80% of its $10.00 monthly limit",
      to: "owner@example.com",
    });
    expect(record).toHaveBeenCalledWith({ month: "2026-12", organizationId, spendLimitCents: 1_000, threshold: 80 });
  });

  it("emails once for the highest threshold when both are reached together", async () => {
    const { deps, record, send } = setup({ bytes: 300 * GB });
    await notifyTelemetrySpendLimits(now, deps);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ subject: "Telemetry in Acme reached its $10.00 monthly limit" });
    expect(record).toHaveBeenCalledTimes(2);
  });

  it("doesn't repeat a threshold already noticed this month", async () => {
    const { deps, send } = setup({ bytes: 220 * GB, noticed: [80], noticedMonth: "2026-12" });
    await notifyTelemetrySpendLimits(now, deps);
    expect(send).not.toHaveBeenCalled();
  });

  it("does nothing when billing is off", async () => {
    const { deps, send } = setup({ bytes: 300 * GB });
    expect(await notifyTelemetrySpendLimits(now, { ...deps, billingEnabled: () => false })).toEqual({ notices: 0, workspaces: 0 });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("spendNoticeEmail", () => {
  it("says telemetry keeps arriving and links to the page", () => {
    const email = spendNoticeEmail({ limitCents: 5_000, name: "Acme", spendCents: 5_210, threshold: 100, url: "https://superlog.sh/settings/usage" });
    expect(email.text).toContain("costs $52.10, past the $50.00 limit. Telemetry keeps arriving");
    expect(email.text).toContain("https://superlog.sh/settings/usage");
    expect(email.html).toContain("<a href=\"https://superlog.sh/settings/usage\">");
  });
});
