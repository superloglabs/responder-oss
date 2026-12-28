import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BILLING_REQUESTS_PER_MINUTE,
  BILLING_SUMMARY_TTL_MS,
  billingRoutes,
} from "./routes.js";

const mocks = vi.hoisted(() => ({
  billingIsEnabled: vi.fn(() => true),
  cancelAutomationPlan: vi.fn(),
  createBillingPortal: vi.fn(),
  createPayAsYouGoCheckout: vi.fn(),
  extensionSeats: vi.fn(),
  getAutomationBillingSummary: vi.fn(),
  getBillingSummary: vi.fn(),
  getUsageBreakdown: vi.fn(),
  getUsageHistory: vi.fn(),
  organizationHasCapability: vi.fn(),
  organizationUsesUsageBilling: vi.fn(),
  resumeAutomationPlan: vi.fn(),
  tenant: vi.fn(),
  workspaceBillingAccount: vi.fn(),
}));

vi.mock("../tenant.js", () => ({ getActiveTenant: mocks.tenant }));
vi.mock("../../../../packages/core/src/billing/autumn.js", () => ({
  billingIsEnabled: mocks.billingIsEnabled,
  cancelAutomationPlan: mocks.cancelAutomationPlan,
  createBillingPortal: mocks.createBillingPortal,
  createPayAsYouGoCheckout: mocks.createPayAsYouGoCheckout,
  getAutomationBillingSummary: mocks.getAutomationBillingSummary,
  getBillingSummary: mocks.getBillingSummary,
  resumeAutomationPlan: mocks.resumeAutomationPlan,
}));
vi.mock("../../../../packages/core/src/billing/workspace-account.js", () => ({
  workspaceBillingAccount: mocks.workspaceBillingAccount,
}));
vi.mock("../../../../packages/core/src/billing/usage-billing.js", () => ({
  organizationUsesUsageBilling: mocks.organizationUsesUsageBilling,
  usagePeriodStart: vi.fn(),
}));
vi.mock("../../../../packages/core/src/db/organization-capabilities.js", () => ({
  organizationHasCapability: mocks.organizationHasCapability,
}));
vi.mock("../extensions.js", () => ({ extensionSeats: mocks.extensionSeats }));
vi.mock("../../../../packages/core/src/db/usage-breakdown.js", () => ({
  getUsageBreakdown: mocks.getUsageBreakdown,
}));
vi.mock("../../../../packages/core/src/db/usage-history.js", async (original) => ({
  ...(await original<typeof import("../../../../packages/core/src/db/usage-history.js")>()),
  getUsageHistory: mocks.getUsageHistory,
}));
vi.mock("../../../../packages/core/src/billing/usage-charges.js", () => ({
  sandboxTimeIsBilled: () => false,
}));

const app = new Hono().route("/api/billing", billingRoutes);
mocks.organizationHasCapability.mockResolvedValue(false);
mocks.organizationUsesUsageBilling.mockResolvedValue(false);
mocks.extensionSeats.mockResolvedValue({ includesTeammates: null, offer: null });
const summary = { enabled: true, usage: 3 };

// Cache and rate-limit state outlive a test, so each test uses its own workspace.
let workspaceCount = 0;
function signIn(role = "admin") {
  workspaceCount += 1;
  const id = `workspace-${workspaceCount}`;
  mocks.tenant.mockResolvedValue({
    ok: true,
    organizationId: id,
    role,
    user: { email: "rob@example.com", id: `user-${workspaceCount}`, name: "Rob" },
  });
}

describe("billing routes", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mocks.organizationHasCapability.mockResolvedValue(false);
    mocks.organizationUsesUsageBilling.mockResolvedValue(false);
    mocks.extensionSeats.mockResolvedValue({ includesTeammates: null, offer: null });
  });

  it("reports whether the workspace needs Team to invite", async () => {
    const offer = { included: 100, name: "Team", planId: "signal_max", price: 200 };
    signIn();
    mocks.extensionSeats.mockResolvedValue({ includesTeammates: false, offer });
    expect(await (await app.request("/api/billing/seats")).json()).toEqual({
      needsTeamPlan: true,
      extensionOffer: offer,
    });

    signIn();
    mocks.organizationHasCapability.mockResolvedValue(true);
    expect(await (await app.request("/api/billing/seats")).json()).toEqual({
      needsTeamPlan: false,
      extensionOffer: null,
    });
  });

  it("lets a workspace the extension has no answer for invite", async () => {
    signIn();
    expect(await (await app.request("/api/billing/seats")).json()).toEqual({
      needsTeamPlan: false,
      extensionOffer: null,
    });
    expect(mocks.getAutomationBillingSummary).not.toHaveBeenCalled();
  });

  it("lets an Automations Team plan invite without usage billing", async () => {
    signIn();
    mocks.extensionSeats.mockResolvedValue({ includesTeammates: false, offer: null });
    mocks.organizationHasCapability.mockImplementation(async (_id: string, capability: string) => capability === "automations");
    mocks.getAutomationBillingSummary.mockResolvedValue({ includesTeammates: true });
    expect(await (await app.request("/api/billing/seats")).json()).toEqual({
      needsTeamPlan: false,
      extensionOffer: null,
    });
  });

  it("shows the invite form when seats cannot be read", async () => {
    signIn();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.extensionSeats.mockRejectedValue(new Error("Signal unavailable"));
    expect(await (await app.request("/api/billing/seats")).json()).toEqual({
      needsTeamPlan: false,
      extensionOffer: null,
    });
  });

  it("loads the summary once for concurrent requests from a workspace", async () => {
    signIn();
    mocks.getBillingSummary.mockResolvedValue(summary);

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => app.request("/api/billing")),
    );

    expect(responses.map((response) => response.status)).toEqual(Array(20).fill(200));
    expect(await responses[0]?.json()).toEqual({
      ...summary,
      automations: null,
      usageBased: false,
    });
    expect(mocks.getBillingSummary).toHaveBeenCalledTimes(1);
  });

  it("keeps sharing a load that takes longer than the cache window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    signIn();
    let finish: (value: typeof summary) => void = () => undefined;
    mocks.getBillingSummary.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    const first = app.request("/api/billing");
    await vi.waitFor(() => expect(mocks.getBillingSummary).toHaveBeenCalledTimes(1));
    vi.advanceTimersByTime(BILLING_SUMMARY_TTL_MS + 1_000);
    const second = app.request("/api/billing");
    finish(summary);

    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(mocks.getBillingSummary).toHaveBeenCalledTimes(1);
  });

  it("loads again after the summary has been ready for the cache window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    signIn();
    mocks.getBillingSummary.mockResolvedValue(summary);

    await app.request("/api/billing");
    vi.advanceTimersByTime(BILLING_SUMMARY_TTL_MS);
    await app.request("/api/billing");

    expect(mocks.getBillingSummary).toHaveBeenCalledTimes(2);
  });

  it("loads again after a checkout or portal session starts", async () => {
    signIn();
    mocks.getBillingSummary.mockResolvedValue(summary);
    mocks.createPayAsYouGoCheckout.mockResolvedValue("https://checkout.example.com");
    mocks.createBillingPortal.mockResolvedValue("https://portal.example.com");

    await app.request("/api/billing");
    await app.request("/api/billing/checkout", { method: "POST" });
    await app.request("/api/billing");
    await app.request("/api/billing/portal", { method: "POST" });
    await app.request("/api/billing");

    expect(mocks.getBillingSummary).toHaveBeenCalledTimes(3);
  });

  it("loads again after a failed summary", async () => {
    signIn();
    mocks.getBillingSummary
      .mockRejectedValueOnce(new Error("Autumn is down"))
      .mockResolvedValueOnce(summary);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect((await app.request("/api/billing")).status).toBe(502);
    expect((await app.request("/api/billing")).status).toBe(200);
    expect(mocks.getBillingSummary).toHaveBeenCalledTimes(2);
  });

  it("loads again after the automation plan changes", async () => {
    signIn();
    mocks.getBillingSummary.mockResolvedValue(summary);
    mocks.organizationHasCapability.mockResolvedValue(true);

    await app.request("/api/billing");
    const change = await app.request("/api/billing/automations/plan", {
      body: JSON.stringify({ planId: "free" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    await app.request("/api/billing");

    expect(change.status).toBe(200);
    expect(mocks.getBillingSummary).toHaveBeenCalledTimes(2);
  });

  describe("plan and payment changes", () => {
    const changes = [
      ["/api/billing/checkout", undefined],
      ["/api/billing/automations/plan", { planId: "free" }],
      ["/api/billing/automations/plan", { planId: "resume" }],
      ["/api/billing/portal", undefined],
    ] as const;

    function request(path: string, body: unknown) {
      return app.request(path, {
        ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
        method: "POST",
      });
    }

    it.each(changes)("refuses %s from a member", async (path, body) => {
      signIn("member");
      mocks.organizationHasCapability.mockResolvedValue(true);

      const response = await request(path, body);

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "Only workspace owners and admins can change billing" });
      expect(mocks.createPayAsYouGoCheckout).not.toHaveBeenCalled();
      expect(mocks.cancelAutomationPlan).not.toHaveBeenCalled();
      expect(mocks.resumeAutomationPlan).not.toHaveBeenCalled();
      expect(mocks.createBillingPortal).not.toHaveBeenCalled();
    });

    it.each(["owner", "admin", "member,admin"])("lets a workspace %s cancel or keep the plan", async (role) => {
      signIn(role);
      mocks.organizationHasCapability.mockResolvedValue(true);

      expect((await request("/api/billing/automations/plan", { planId: "free" })).status).toBe(200);
      expect((await request("/api/billing/automations/plan", { planId: "resume" })).status).toBe(200);
      expect(mocks.cancelAutomationPlan).toHaveBeenCalledOnce();
      expect(mocks.resumeAutomationPlan).toHaveBeenCalledOnce();
    });

    it.each(["responder_plan_pro", "responder_plan_team"])("does not sell %s", async (planId) => {
      signIn();
      mocks.organizationHasCapability.mockResolvedValue(true);
      mocks.organizationUsesUsageBilling.mockResolvedValue(true);

      const response = await request("/api/billing/automations/plan", { planId });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Automation plans are no longer sold" });
    });

    it("still shows billing, seats, and usage to a member", async () => {
      signIn("member");
      mocks.getBillingSummary.mockResolvedValue(summary);
      mocks.organizationHasCapability.mockResolvedValue(true);
      mocks.getUsageHistory.mockResolvedValue({ days: [] });
      mocks.getUsageBreakdown.mockResolvedValue({ inferenceMicros: 0, sandboxMicros: 0 });

      for (const path of ["/api/billing", "/api/billing/seats", "/api/billing/usage"]) {
        expect((await app.request(path)).status, path).toBe(200);
      }
    });
  });

  it("limits how often a member can call billing", async () => {
    signIn();
    mocks.getBillingSummary.mockResolvedValue(summary);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    for (let count = 0; count < BILLING_REQUESTS_PER_MINUTE; count += 1) {
      expect((await app.request("/api/billing")).status).toBe(200);
    }
    const limited = await app.request("/api/billing");
    await app.request("/api/billing");
    await app.request("/api/billing");

    // One log line per window, however many requests are refused.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toEqual({ error: "Too many requests" });
  });

  it("returns the workspace's usage history for the requested range", async () => {
    signIn();
    mocks.organizationHasCapability.mockResolvedValue(true);
    const history = { days: ["2026-10-09"], points: [], sources: {} };
    mocks.getUsageHistory.mockResolvedValue(history);

    const response = await app.request("/api/billing/usage?days=7");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(history);
    expect(mocks.getUsageHistory).toHaveBeenCalledWith({
      days: 7,
      organizationId: `workspace-${workspaceCount}`,
    });
  });

  it("hides usage history from workspaces without automations or usage billing", async () => {
    signIn();

    const response = await app.request("/api/billing/usage");

    expect(response.status).toBe(404);
    expect(mocks.getUsageHistory).not.toHaveBeenCalled();
  });

  it("rejects requests without a workspace session", async () => {
    mocks.tenant.mockResolvedValue({ error: "Unauthorized", ok: false, status: 401 });

    expect((await app.request("/api/billing")).status).toBe(401);
    expect(mocks.getBillingSummary).not.toHaveBeenCalled();
  });

  it("returns the card and invoices all plans share", async () => {
    signIn("member");
    const account = { card: { brand: "visa", last4: "4242" }, email: "rob@example.com", invoices: [] };
    mocks.workspaceBillingAccount.mockResolvedValue(account);

    const response = await app.request("/api/billing/account");

    expect(await response.json()).toEqual({ account, billingEnabled: true, canManage: false });
    expect(mocks.workspaceBillingAccount).toHaveBeenCalledWith(`workspace-${workspaceCount}`, { email: "rob@example.com", name: "Rob" });
  });

  it("has no account while billing is off, and says so when billing can't be read", async () => {
    signIn();
    mocks.billingIsEnabled.mockReturnValueOnce(false);
    expect(await (await app.request("/api/billing/account")).json()).toEqual({ account: null, billingEnabled: false, canManage: true });

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.workspaceBillingAccount.mockRejectedValue(new Error("down"));
    expect((await app.request("/api/billing/account")).status).toBe(502);
  });
});
