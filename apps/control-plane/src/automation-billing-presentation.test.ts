import { describe, expect, it } from "vitest";
import {
  type AutomationBillingSummary,
  type BillingSummary,
  limitNote,
  planDates,
  planTerms,
  usageRows,
} from "./automation-billing-presentation";

const reset = Date.now() + 10 * 86_400_000;

function automations(overrides: Partial<AutomationBillingSummary> = {}): AutomationBillingSummary {
  return {
    allowance: 5,
    cancelsAtPeriodEnd: false,
    configured: true,
    creditOverageAllowed: false,
    enabled: true,
    machineHours: { granted: 2, nextResetAt: reset, overageAllowed: false, remaining: 1.5, usage: 0.5 },
    nextResetAt: null,
    paid: false,
    planId: "responder_plan_free",
    planName: "Free",
    planPrice: 0,
    plans: [
      { id: "responder_plan_team", included: 200, includesTeammates: true, machineHours: 500, name: "Team", price: 200 },
    ],
    remaining: 4,
    sandboxTimeBilled: false,
    scheduledPlanId: null,
    scheduledPlanName: null,
    usage: 1,
    ...overrides,
  };
}

function billing(overrides: Partial<BillingSummary> = {}): BillingSummary {
  return {
    automations: automations(),
    configured: true,
    enabled: true,
    included: 50,
    nextResetAt: null,
    overagePrice: 1.5,
    payAsYouGo: false,
    remaining: 50,
    usage: 0,
    usageBased: true,
    ...overrides,
  };
}

const runBilling = {
  modelName: "Example",
  planName: "Growth",
  planPrice: 99.5,
  runFeatureId: "runs",
  usage: [
    { featureId: "runs", included: 100, name: "Agent runs", nextResetAt: reset, overageCost: 3, price: 1, priceUnits: 1, unit: "runs", unlimited: false, usage: 103 },
    { featureId: "seats", included: 0, name: "Seats", nextResetAt: null, overageCost: 0, price: null, priceUnits: 1, unit: "seats", unlimited: true, usage: 4 },
  ],
};

describe("usageRows", () => {
  it("shows the credit and machine hours of a usage-billed workspace", () => {
    expect(usageRows(billing()).map(({ cost, label, text }) => [label, text, cost])).toEqual([
      ["Usage credit", "$1.00 of $5.00", null],
      ["Machine hours", "0.5 of 2 h", null],
    ]);
  });

  it("adds investigations, and the cost past the included ones, for other workspaces", () => {
    const rows = usageRows(billing({ automations: automations({ machineHours: null }), usage: 52, usageBased: false }));
    expect(rows.map(({ cost, label, text }) => [label, text, cost])).toEqual([
      ["Investigations", "52 of 50", "$3.00"],
      ["AI usage", "$1.00 of $5.00", null],
    ]);
  });

  it("lists each metered feature of a per-run plan", () => {
    const rows = usageRows(billing({ automations: automations({ runBilling }) }));
    expect(rows.map(({ cost, label, text }) => [label, text, cost])).toEqual([
      ["Runs", "103 of 100", "$3.00"],
      ["Seats", "4 · unlimited", null],
    ]);
  });

  it("shows no cost while a per-run plan is within what is included", () => {
    const usage = [{ ...runBilling.usage[0]!, overageCost: 0, usage: 40 }];
    const rows = usageRows(billing({ automations: automations({ runBilling: { ...runBilling, usage } }) }));
    expect(rows.map(({ cost, text }) => [text, cost])).toEqual([["40 of 100", null]]);
  });
});

describe("plan facts", () => {
  it("describes the free, paid, and per-run plans", () => {
    expect(planTerms(automations())).toBe("$5 of usage credit once and 2 machine hours a month");
    expect(planTerms(automations({ planId: "responder_plan_team" })))
      .toBe("$200 / month · unlimited seats, $200 of usage credit and 500 machine hours");
    expect(planTerms(automations({ runBilling }))).toBe("$99.50 / month, plus usage past what is included");
  });

  it("says when the plan resets, renews, ends, or changes", () => {
    expect(planDates(automations())).toMatch(/^Machine hours reset \w+ \d+/u);
    expect(planDates(automations({ nextResetAt: reset, paid: true }))).toMatch(/^Renews \w+ \d+/u);
    expect(planDates(automations({ cancelsAtPeriodEnd: true, nextResetAt: reset, paid: true }))).toMatch(/^Ends \w+ \d+/u);
    expect(planDates(automations({ cancelsAtPeriodEnd: true, machineHours: null }))).toBe("Ends after this billing period");
    expect(planDates(automations({ nextResetAt: reset, scheduledPlanName: "Pro" }))).toMatch(/^Changes to Pro on \w+ \d+/u);
  });

  it("says what happens when the included usage runs out", () => {
    expect(limitNote(automations())).toContain("your own API key");
    expect(limitNote(automations({ creditOverageAllowed: true }))).toMatch(/billed at the end.*machine hours run out, new runs wait/u);
    expect(limitNote(automations({ creditOverageAllowed: true, machineHours: null }))).toBe("Usage past what is included is billed at the end of the period.");
    expect(limitNote(automations({ machineHours: null, sandboxTimeBilled: true }))).toContain("new runs wait");
  });
});
