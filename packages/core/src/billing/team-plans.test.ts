import { describe, expect, it } from "vitest";
import { needsTeamPlans, plansForWorkspace } from "./team-plans.js";

const plans = [
  { id: "pro", includesTeammates: false },
  { id: "team", includesTeammates: true },
] as const;

describe("plansForWorkspace", () => {
  it("offers every plan to a workspace of one", () => {
    expect(plansForWorkspace(plans, 1, null).map((plan) => plan.id)).toEqual(["pro", "team"]);
  });

  it("offers only plans with teammates to a workspace of more than one", () => {
    expect(plansForWorkspace(plans, 2, null).map((plan) => plan.id)).toEqual(["team"]);
  });

  it("keeps the one-seat plan a workspace is already on", () => {
    expect(plansForWorkspace(plans, 3, "pro").map((plan) => plan.id)).toEqual(["pro", "team"]);
  });
});

describe("needsTeamPlans", () => {
  it.each([[0, false], [1, false], [2, true]])("%i people need team plans: %s", (people, expected) => {
    expect(needsTeamPlans(people)).toBe(expected);
  });
});
