import { describe, expect, it } from "vitest";
import { cardlessEndsAtLabel, telemetryNeedsCard, telemetryTrialState, trialEndsLabel } from "./telemetry-trial-state";

describe("telemetry trial page", () => {
  it("asks a per-GB workspace to start its trial", () => {
    expect(telemetryTrialState({ body: { active: false, canStart: true }, status: 200 }, "")).toEqual({
      canStart: true,
      kind: "needs-trial",
    });
  });

  it("tells members who can't start the trial to ask an owner or admin", () => {
    expect(telemetryTrialState({ body: { active: false, canStart: false }, status: 200 }, "")).toEqual({
      canStart: false,
      kind: "needs-trial",
    });
  });

  it("asks a workspace in its cardless trial to add a card before it ends", () => {
    expect(telemetryTrialState({
      body: { active: true, canStart: true, cardlessEndsAt: "2026-12-15T12:00:00.000Z", trialEndsAt: null },
      status: 200,
    }, "")).toEqual({ canStart: true, cardlessEndsAt: "2026-12-15T12:00:00.000Z", ended: false, kind: "cardless" });
    expect(cardlessEndsAtLabel("2026-12-15T12:00:00.000Z")).toBe("Dec 15");
    // After the week, telemetry is refused until a card is added.
    expect(telemetryTrialState({
      body: { active: false, canStart: true, cardlessEndsAt: "2026-12-15T12:00:00.000Z", trialEndsAt: null },
      status: 200,
    }, "")).toEqual({ canStart: true, cardlessEndsAt: "2026-12-15T12:00:00.000Z", ended: true, kind: "cardless" });
    // Right after checkout, before billing has heard of the new plan.
    expect(telemetryTrialState({
      body: { active: true, cardlessEndsAt: "2026-12-15T12:00:00.000Z" },
      status: 200,
    }, "?status=started")).toEqual({ kind: "active", trialEndsAt: null });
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
    // Local noon, so the day is Dec 11 in every time zone.
    expect(trialEndsLabel(new Date(2026, 11, 11, 12).toISOString())).toBe("Your trial ends on Dec 11. After that, telemetry is billed per GB.");
    expect(trialEndsLabel(null)).toBe("Telemetry from this workspace is being received.");
  });

  it("asks for a card in Add telemetry only while ingest refuses the workspace", () => {
    expect(telemetryNeedsCard({ canStart: true, kind: "needs-trial" })).toBe(true);
    expect(telemetryNeedsCard({ canStart: false, kind: "needs-trial" })).toBe(true);
    expect(telemetryNeedsCard({ canStart: true, cardlessEndsAt: "2026-12-15T12:00:00.000Z", ended: true, kind: "cardless" })).toBe(true);
    expect(telemetryNeedsCard({ canStart: true, cardlessEndsAt: "2026-12-15T12:00:00.000Z", ended: false, kind: "cardless" })).toBe(false);
    expect(telemetryNeedsCard({ kind: "active", trialEndsAt: null })).toBe(false);
    expect(telemetryNeedsCard({ kind: "not-billed" })).toBe(false);
    expect(telemetryNeedsCard({ kind: "error", message: "Unable to load billing" })).toBe(false);
  });
});
