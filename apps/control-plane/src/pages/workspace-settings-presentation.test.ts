import { describe, expect, it } from "vitest";
import { extensionTeamPlanDescription } from "./workspace-settings-presentation";

describe("extensionTeamPlanDescription", () => {
  it("describes the Team plan the extension offers", () => {
    expect(extensionTeamPlanDescription({ included: 100, name: "Team", planId: "signal_max", price: 200 })).toBe(
      "Your plan includes one seat. Team includes unlimited seats, for $200 / month.",
    );
  });

  it("names no price before the offer is known", () => {
    expect(extensionTeamPlanDescription(null)).toBe(
      "Your plan includes one seat. The Team plan includes unlimited seats.",
    );
  });
});
