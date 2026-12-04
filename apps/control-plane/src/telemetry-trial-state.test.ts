import { describe, expect, it } from "vitest";
import { telemetryTrialState, trialEndsLabel } from "./telemetry-trial-state";

describe("telemetry trial page", () => {
  it("asks a per-GB workspace to start its trial", () => {
    expect(telemetryTrialState({ body: { active: false }, status: 200 }, "")).toEqual({ kind: "needs-trial" });
  });

  it("shows the running trial, including right after checkout", () => {
    expect(telemetryTrialState({ body: { active: true, trialEndsAt: "2026-12-11T00:00:00.000Z" }, status: 200 }, "")).toEqual({
      kind: "active",
      trialEndsAt: "2026-12-11T00:00:00.000Z",
    });
    expect(telemetryTrialState({ body: { active: false }, status: 200 }, "?status=started")).toEqual({
      kind: "active",
      trialEndsAt: null,
    });
  });

  it("tells workspaces that are not billed per GB and shows errors", () => {
    expect(telemetryTrialState({ body: { error: "Not found" }, status: 404 }, "")).toEqual({ kind: "not-billed" });
    expect(telemetryTrialState({ body: { error: "Unable to load billing" }, status: 502 }, "")).toEqual({
      kind: "error",
      message: "Unable to load billing",
    });
  });

  it("says when the trial ends", () => {
    expect(trialEndsLabel("2026-12-11T12:00:00.000Z")).toBe("Your trial ends on Dec 11. After that, telemetry is billed per GB.");
    expect(trialEndsLabel(null)).toBe("Telemetry from this workspace is being received.");
  });
});
