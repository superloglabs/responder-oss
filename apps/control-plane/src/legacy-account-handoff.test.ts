import { describe, expect, it } from "vitest";
import { explicitSignupIntent, legacySessionRoutingIntent } from "./legacy-account-handoff.js";

describe("legacy session routing intent", () => {
  it("clears the marker only for an explicit account creation", () => {
    expect(
      legacySessionRoutingIntent({ explicitSignup: true, newSocialUser: true }),
    ).toEqual({ clearMarker: true, lookupMarker: false, trackSocialSignup: true });
  });

  it("checks the marker for a first-time social sign in", () => {
    expect(
      legacySessionRoutingIntent({ explicitSignup: false, newSocialUser: true }),
    ).toEqual({ clearMarker: false, lookupMarker: true, trackSocialSignup: true });
  });

  it("checks the marker without signup tracking for a returning user", () => {
    expect(
      legacySessionRoutingIntent({ explicitSignup: false, newSocialUser: false }),
    ).toEqual({ clearMarker: false, lookupMarker: true, trackSocialSignup: false });
  });
});

describe("explicit signup intent", () => {
  it("accepts email signup intent without an OAuth token", () => {
    expect(explicitSignupIntent("email", null)).toBe(true);
  });

  it("accepts social signup intent only for the matching OAuth attempt", () => {
    expect(explicitSignupIntent("social:attempt-1", "attempt-1")).toBe(true);
    expect(explicitSignupIntent("social:attempt-1", "attempt-2")).toBe(false);
    expect(explicitSignupIntent("social:attempt-1", null)).toBe(false);
  });
});
