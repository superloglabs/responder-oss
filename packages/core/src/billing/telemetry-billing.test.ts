import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attach: vi.fn(),
  capability: vi.fn(),
  cardlessEnd: vi.fn(),
  get: vi.fn(),
  getOrCreate: vi.fn(),
  track: vi.fn(),
  update: vi.fn(),
}));

vi.mock("../db/organization-capabilities.js", () => ({
  organizationHasCapability: mocks.capability,
}));
vi.mock("../db/telemetry-cardless-trials.js", () => ({
  telemetryCardlessTrialEnd: mocks.cardlessEnd,
}));
vi.mock("../db/telemetry-usage.js", () => ({
  claimUnreportedTelemetryUsage: vi.fn(),
  completeTelemetryUsageReport: vi.fn(),
  releaseTelemetryUsageReport: vi.fn(),
}));
vi.mock("./autumn.js", () => ({
  billingIsEnabled: () => process.env.BILLING_ENABLED === "true",
  getAutumnClient: () => ({
    billing: { attach: mocks.attach, update: mocks.update },
    customers: { get: mocks.get, getOrCreate: mocks.getOrCreate },
    track: mocks.track,
  }),
}));

const {
  TELEMETRY_GB_FEATURE_ID,
  cancelTelemetryPlan,
  resumeTelemetryPlan,
  cardlessTrialOverride,
  createTelemetryTrialCheckout,
  customerCard,
  forgetTelemetryBilling,
  reportTelemetryUsage,
  telemetryBillingStatus,
  telemetryUsageReportDefaults,
  telemetryIngestAllowed,
  telemetryIsMetered,
  telemetryBillingAccount,
  telemetryPlanState,
  telemetryUsageIdempotencyKey,
} = await import("./telemetry-billing.js");

const organizationId = "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1";
const trialEndsAt = Date.parse("2026-12-11T12:00:00.000Z");

function customer(subscriptions: Array<{ planId: string; status: string; trialEndsAt?: number | null }>) {
  return { id: organizationId, subscriptions: subscriptions.map((subscription) => ({ trialEndsAt: null, ...subscription })) };
}

describe("telemetry billing", () => {
  beforeEach(() => {
    process.env.BILLING_ENABLED = "true";
    forgetTelemetryBilling();
    mocks.capability.mockResolvedValue(true);
    mocks.getOrCreate.mockResolvedValue(customer([]));
    mocks.cardlessEnd.mockResolvedValue(null);
  });

  afterEach(() => {
    delete process.env.BILLING_ENABLED;
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("requires nothing of workspaces without the per-GB capability or with billing off", async () => {
    mocks.capability.mockResolvedValue(false);
    expect(await telemetryBillingStatus(organizationId)).toEqual({ active: false, cardlessEndsAt: null, required: false, trialEndsAt: null });
    expect(await telemetryIngestAllowed(organizationId)).toBe(true);
    expect(await telemetryIsMetered(organizationId)).toBe(false);

    delete process.env.BILLING_ENABLED;
    forgetTelemetryBilling();
    mocks.capability.mockResolvedValue(true);
    expect(await telemetryIngestAllowed(organizationId)).toBe(true);
    expect(await telemetryIsMetered(organizationId)).toBe(false);
    expect(mocks.getOrCreate).not.toHaveBeenCalled();
  });

  it("reports a trialing plan as active with its end", async () => {
    mocks.getOrCreate.mockResolvedValue(customer([
      { planId: "responder_free", status: "active" },
      { planId: "telemetry_payg", status: "active", trialEndsAt },
    ]));

    expect(await telemetryBillingStatus(organizationId)).toEqual({
      active: true,
      cardlessEndsAt: null,
      required: true,
      trialEndsAt: "2026-12-11T12:00:00.000Z",
    });
  });

  it("accepts telemetry during a cardless trial and refuses it after", async () => {
    const endsAt = new Date("2026-12-15T12:00:00.000Z");
    mocks.cardlessEnd.mockResolvedValue(endsAt);

    expect(await telemetryBillingStatus(organizationId, Date.parse("2026-12-08T12:00:00.000Z"))).toEqual({
      active: true,
      cardlessEndsAt: "2026-12-15T12:00:00.000Z",
      required: true,
      trialEndsAt: null,
    });
    expect(await telemetryBillingStatus(organizationId, endsAt.getTime())).toEqual({
      active: false,
      cardlessEndsAt: "2026-12-15T12:00:00.000Z",
      required: true,
      trialEndsAt: null,
    });
  });

  it("stops accepting telemetry when the cardless trial ends, whatever the cache holds", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-15T11:59:30.000Z") });
    mocks.cardlessEnd.mockResolvedValue(new Date("2026-12-15T12:00:00.000Z"));
    expect(await telemetryIngestAllowed(organizationId)).toBe(true);

    vi.setSystemTime(new Date("2026-12-15T12:00:01.000Z"));
    expect(await telemetryIngestAllowed(organizationId)).toBe(false);
  });

  it("reports the plan rather than the cardless trial once a card is added", async () => {
    mocks.cardlessEnd.mockResolvedValue(new Date("2026-12-15T12:00:00.000Z"));
    mocks.getOrCreate.mockResolvedValue(customer([{ planId: "telemetry_payg", status: "active", trialEndsAt }]));

    expect(await telemetryBillingStatus(organizationId, Date.parse("2026-12-08T12:00:00.000Z"))).toEqual({
      active: true,
      cardlessEndsAt: null,
      required: true,
      trialEndsAt: "2026-12-11T12:00:00.000Z",
    });
  });

  it("refuses ingest before the trial and caches the answer briefly", async () => {
    expect(await telemetryIngestAllowed(organizationId)).toBe(false);
    expect(await telemetryIngestAllowed(organizationId)).toBe(false);
    expect(mocks.getOrCreate).toHaveBeenCalledTimes(1);

    mocks.getOrCreate.mockResolvedValue(customer([{ planId: "telemetry_payg", status: "active" }]));
    forgetTelemetryBilling(organizationId);
    expect(await telemetryIngestAllowed(organizationId)).toBe(true);
  });

  it("lets ingest through when billing cannot be reached", async () => {
    mocks.getOrCreate.mockRejectedValue(new Error("Autumn is down"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(await telemetryIngestAllowed(organizationId)).toBe(true);
  });

  it("lets ingest through when the capability lookup fails", async () => {
    mocks.capability.mockRejectedValue(new Error("database down"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(await telemetryIngestAllowed(organizationId)).toBe(true);
  });

  it("checks again soon after letting ingest through on an error", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-04T12:00:00.000Z") });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.getOrCreate.mockRejectedValueOnce(new Error("Autumn is down"));
    expect(await telemetryIngestAllowed(organizationId)).toBe(true);

    vi.setSystemTime(new Date("2026-12-04T12:00:20.000Z"));
    expect(await telemetryIngestAllowed(organizationId)).toBe(false);
  });

  it("starts the trial through checkout, and not again once it is active", async () => {
    mocks.attach.mockResolvedValue({ paymentUrl: "https://checkout.stripe.com/c/pay/abc" });

    expect(await createTelemetryTrialCheckout(organizationId, "https://superlog.sh/oauth/authorize?x=1", { email: "ash@example.com" }))
      .toBe("https://checkout.stripe.com/c/pay/abc");
    expect(mocks.attach).toHaveBeenCalledWith(expect.objectContaining({
      customerId: organizationId,
      planId: "telemetry_payg",
      redirectMode: "always",
      successUrl: "https://superlog.sh/oauth/authorize?x=1",
    }));

    mocks.attach.mockClear();
    mocks.getOrCreate.mockResolvedValue(customer([{ planId: "telemetry_payg", status: "active" }]));
    expect(await createTelemetryTrialCheckout(organizationId, "https://superlog.sh/")).toBeNull();
    expect(mocks.attach).not.toHaveBeenCalled();
  });

  it("carries a cardless trial's remaining days into checkout instead of a new trial", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-10T12:00:00.000Z") });
    mocks.attach.mockResolvedValue({ paymentUrl: "https://checkout.stripe.com/c/pay/abc" });
    mocks.cardlessEnd.mockResolvedValue(new Date("2026-12-15T12:00:00.000Z"));

    await createTelemetryTrialCheckout(organizationId, "https://superlog.sh/");
    expect(mocks.attach).toHaveBeenLastCalledWith(expect.objectContaining({
      customize: { freeTrial: { cardRequired: true, durationLength: 5, durationType: "day" } },
    }));

    vi.setSystemTime(new Date("2026-12-16T12:00:00.000Z"));
    await createTelemetryTrialCheckout(organizationId, "https://superlog.sh/");
    expect(mocks.attach).toHaveBeenLastCalledWith(expect.objectContaining({ customize: { freeTrial: null } }));
  });
});

describe("telemetry usage reports", () => {
  const hour = new Date("2026-12-04T09:00:00.000Z");
  const claimedAt = new Date("2026-12-04T11:58:00.000Z");
  const report = (id: string, reportedBytes: number, reportingBytes: number) => ({
    claimedAt,
    hour,
    id,
    organizationId,
    reportedBytes,
    reportingBytes,
    signal: "logs" as const,
  });

  beforeEach(() => {
    process.env.BILLING_ENABLED = "true";
  });

  afterEach(() => {
    delete process.env.BILLING_ENABLED;
    vi.restoreAllMocks();
  });

  function dependencies(reports: ReturnType<typeof report>[], track = vi.fn(async () => undefined)) {
    return {
      claim: vi.fn().mockResolvedValueOnce(reports).mockResolvedValue([]),
      complete: vi.fn(async () => undefined),
      planStart: vi.fn(async (): Promise<number | null> => 0),
      now: () => new Date("2026-12-04T12:00:00.000Z"),
      release: vi.fn(async () => undefined),
      track,
    };
  }

  it("reports each row's unreported bytes as GB and marks them reported", async () => {
    const deps = dependencies([report("row-1", 0, 2_500_000_000), report("row-2", 1_000_000_000, 1_500_000_000)]);

    expect(await reportTelemetryUsage(deps)).toEqual({ failed: 0, reported: 2 });
    expect(deps.track).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: "row-1" }), 2.5);
    expect(deps.track).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: "row-2" }), 0.5);
    expect(deps.complete).toHaveBeenCalledWith("row-1", 2_500_000_000);
    expect(deps.complete).toHaveBeenCalledWith("row-2", 1_500_000_000);
    expect(deps.claim).toHaveBeenCalledWith(expect.objectContaining({
      settledBefore: new Date("2026-12-04T10:55:00.000Z"),
      // Rows are retried for 23 hours after they can first be reported, inside
      // Autumn's idempotency window, and then left for reconciliation.
      notBefore: new Date("2026-12-03T11:55:00.000Z"),
    }));
  });

  it("releases a failed report for a later pass with the same key", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const deps = dependencies([report("row-1", 0, 1_000)], vi.fn(async () => {
      throw new Error("timeout");
    }));

    expect(await reportTelemetryUsage(deps)).toEqual({ failed: 1, reported: 0 });
    expect(deps.complete).not.toHaveBeenCalled();
    expect(deps.release).toHaveBeenCalledWith("row-1", claimedAt);
    expect(telemetryUsageIdempotencyKey(report("row-1", 0, 1_000))).toBe("telemetry-usage:row-1:1000");
  });

  it("tracks with the idempotency key and treats a duplicate as reported", async () => {
    mocks.track.mockRejectedValueOnce(Object.assign(new Error("duplicate"), { statusCode: 409 }));

    await telemetryUsageReportDefaults.track(report("row-1", 0, 1_000), 0.000001);

    expect(mocks.track).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: organizationId, featureId: TELEMETRY_GB_FEATURE_ID, value: 0.000001 }),
      expect.objectContaining({ headers: { "Idempotency-Key": "telemetry-usage:row-1:1000" } }),
    );
    mocks.track.mockRejectedValueOnce(Object.assign(new Error("server error"), { statusCode: 500 }));
    await expect(telemetryUsageReportDefaults.track(report("row-1", 0, 1_000), 0.000001)).rejects.toThrow("server error");
  });

  it("marks usage sent without a plan as reported without billing it", async () => {
    const deps = dependencies([report("row-1", 0, 1_000), report("row-2", 0, 2_000)]);
    deps.planStart.mockResolvedValue(null);

    expect(await reportTelemetryUsage(deps)).toEqual({ failed: 0, reported: 2 });
    expect(deps.track).not.toHaveBeenCalled();
    expect(deps.complete).toHaveBeenCalledWith("row-1", 1_000);
    // One lookup per workspace per run.
    expect(deps.planStart).toHaveBeenCalledTimes(1);
  });

  it("doesn't bill usage from before the plan started, reported after it", async () => {
    // The report's hour is 09:00 to 10:00; the plan started at 10:30.
    const deps = dependencies([report("row-1", 0, 1_000)]);
    deps.planStart.mockResolvedValue(Date.parse("2026-12-04T10:30:00.000Z"));
    expect(await reportTelemetryUsage(deps)).toEqual({ failed: 0, reported: 1 });
    expect(deps.track).not.toHaveBeenCalled();

    // A plan that started during the hour bills it.
    const during = dependencies([report("row-1", 0, 1_000)]);
    during.planStart.mockResolvedValue(Date.parse("2026-12-04T09:30:00.000Z"));
    await reportTelemetryUsage(during);
    expect(during.track).toHaveBeenCalled();
  });

  it("does nothing with billing off", async () => {
    delete process.env.BILLING_ENABLED;
    const deps = dependencies([report("row-1", 0, 1_000)]);

    expect(await reportTelemetryUsage(deps)).toEqual({ failed: 0, reported: 0 });
    expect(deps.claim).not.toHaveBeenCalled();
  });
});

describe("telemetry plan and account", () => {
  const now = Date.parse("2026-12-05T00:00:00.000Z");
  const subscription = (fields: Record<string, unknown>) => ({
    canceledAt: null, currentPeriodEnd: null, planId: "telemetry_payg", startedAt: now - 86_400_000, status: "active", trialEndsAt: null, ...fields,
  });

  it("reads the plan's state", () => {
    expect(telemetryPlanState({ subscriptions: [] } as never, now).status).toBe("none");
    expect(telemetryPlanState({ subscriptions: [subscription({ trialEndsAt })] } as never, now)).toMatchObject({ status: "trialing", trialEndsAt });
    expect(telemetryPlanState({ subscriptions: [subscription({ currentPeriodEnd: trialEndsAt })] } as never, now)).toMatchObject({ currentPeriodEnd: trialEndsAt, status: "active" });
    expect(telemetryPlanState({ subscriptions: [subscription({ canceledAt: now })] } as never, now).status).toBe("canceling");
    expect(telemetryPlanState({ subscriptions: [subscription({ planId: "signal_pro" })] } as never, now).status).toBe("none");
  });

  it("reads the card from Stripe's payment method", () => {
    expect(customerCard({ card: { brand: "visa", last4: "4242" } })).toEqual({ brand: "visa", last4: "4242" });
    expect(customerCard({ type: "us_bank_account" })).toBeNull();
    expect(customerCard(null)).toBeNull();
  });

  it("lists the newest invoices with the card and plan", async () => {
    mocks.getOrCreate.mockResolvedValue(customer([]));
    mocks.get.mockResolvedValue({
      invoices: [
        { createdAt: 1, currency: "usd", hostedInvoiceUrl: null, planIds: ["telemetry_payg"], status: "paid", stripeId: "in_old", total: 1 },
        { createdAt: 2, currency: "usd", hostedInvoiceUrl: "https://invoice.example.com", planIds: ["telemetry_payg"], status: "paid", stripeId: "in_new", total: 2.5 },
        { createdAt: 3, currency: "usd", hostedInvoiceUrl: null, planIds: ["signal_pro"], status: "paid", stripeId: "in_signal", total: 100 },
      ],
      paymentMethod: { card: { brand: "mastercard", last4: "5372" } },
      subscriptions: [subscription({ trialEndsAt: Date.now() + 86_400_000 })],
    });
    const account = await telemetryBillingAccount(organizationId, { email: "ada@example.com", name: "Ada" });
    expect(mocks.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({ customerId: organizationId, email: "ada@example.com", name: "Ada" }));
    expect(mocks.get).toHaveBeenCalledWith({ customerId: organizationId, expand: ["payment_method", "invoices"] });
    expect(account.card).toEqual({ brand: "mastercard", last4: "5372" });
    expect(account.invoices.map((invoice) => invoice.id)).toEqual(["in_new", "in_old"]);
    expect(account.invoices[0]?.url).toBe("https://invoice.example.com");
    expect(account.plan.status).toBe("trialing");
  });

  it("cancels at the end of the period only when there's a plan", async () => {
    process.env.BILLING_ENABLED = "true";
    mocks.getOrCreate.mockResolvedValue(customer([]));
    expect(await cancelTelemetryPlan(organizationId)).toBe(false);
    mocks.getOrCreate.mockResolvedValue(customer([{ planId: "telemetry_payg", status: "active" }]));
    expect(await cancelTelemetryPlan(organizationId)).toBe(true);
    expect(mocks.update).toHaveBeenCalledWith({ cancelAction: "cancel_end_of_cycle", customerId: organizationId, planId: "telemetry_payg" });
    delete process.env.BILLING_ENABLED;
  });

  it("resumes a canceled plan only when there's a plan", async () => {
    process.env.BILLING_ENABLED = "true";
    mocks.getOrCreate.mockResolvedValue(customer([]));
    expect(await resumeTelemetryPlan(organizationId)).toBe(false);
    expect(mocks.update).not.toHaveBeenCalledWith(expect.objectContaining({ cancelAction: "uncancel" }));
    mocks.getOrCreate.mockResolvedValue(customer([{ planId: "telemetry_payg", status: "active" }]));
    expect(await resumeTelemetryPlan(organizationId)).toBe(true);
    expect(mocks.update).toHaveBeenCalledWith({ cancelAction: "uncancel", customerId: organizationId, planId: "telemetry_payg" });
    delete process.env.BILLING_ENABLED;
  });
});

describe("cardless trial override", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");

  it("keeps the plan's own trial for workspaces that never had one", () => {
    expect(cardlessTrialOverride(null, now)).toBeUndefined();
  });

  it("gives the days left of the cardless trial, and none after it ends", () => {
    expect(cardlessTrialOverride(new Date("2026-12-15T09:00:00.000Z"), now))
      .toEqual({ cardRequired: true, durationLength: 5, durationType: "day" });
    expect(cardlessTrialOverride(new Date("2026-12-10T11:00:00.000Z"), now)).toBeNull();
  });
});
