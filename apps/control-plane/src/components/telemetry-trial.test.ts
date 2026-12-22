import { describe, expect, it } from "vitest";
import { TELEMETRY_PRICE_PER_GB, TELEMETRY_TRIAL_DAYS } from "../../../../packages/core/src/billing/telemetry-billing";
import { telemetryPricePerGb, telemetryPricePerGbDollars, telemetryTrialDays } from "./telemetry-trial";

describe("telemetry trial copy", () => {
  it("shows the price and trial length that billing charges", () => {
    expect(telemetryPricePerGbDollars).toBe(TELEMETRY_PRICE_PER_GB);
    expect(telemetryTrialDays).toBe(TELEMETRY_TRIAL_DAYS);
    expect(telemetryPricePerGb).toBe("$0.04");
  });
});
