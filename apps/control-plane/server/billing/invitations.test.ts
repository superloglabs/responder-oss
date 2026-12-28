import { APIError } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AutomationBillingSummary } from "../../../../packages/core/src/billing/autumn.js";
import type { ExtensionSeats } from "../extensions.js";
import {
  assertWorkspaceCanInvite,
  TEAM_PLAN_REQUIRED,
  workspaceSeats,
} from "./invitations.js";

const signalTeam = { planId: "signal_max", name: "Team", price: 200, included: 100 };

function dependencies(options: {
  includesTeammates: boolean;
  automations: boolean;
  extension?: ExtensionSeats;
  unlimitedSeats?: boolean;
}) {
  return {
    getSummary: vi.fn(async () => ({
      includesTeammates: options.includesTeammates,
    }) as AutomationBillingSummary),
    hasAutomationsPlan: vi.fn(async () => options.automations),
    extensionSeats: vi.fn(async () => options.extension ?? { includesTeammates: null, offer: null }),
    hasUnlimitedSeats: vi.fn(async () => options.unlimitedSeats ?? false),
  };
}

describe("workspaceSeats", () => {
  it("offers the extension's Team to a workspace on its one-seat plan", async () => {
    const pro = { includesTeammates: false, offer: signalTeam };
    for (const workspace of [
      dependencies({ includesTeammates: true, automations: false, extension: pro }),
      dependencies({ includesTeammates: false, automations: true, extension: pro }),
    ]) {
      expect(await workspaceSeats("organization-1", workspace)).toEqual({
        needsTeamPlan: true,
        extensionOffer: signalTeam,
      });
    }
  });

  it("lets any plan with teammates invite", async () => {
    expect(await workspaceSeats("organization-1", dependencies({
      includesTeammates: false,
      automations: true,
      extension: { includesTeammates: true, offer: null },
    }))).toEqual({ needsTeamPlan: false, extensionOffer: null });
    // An automation Team plan bought while it was sold.
    expect(await workspaceSeats("organization-1", dependencies({
      includesTeammates: true,
      automations: true,
      extension: { includesTeammates: false, offer: signalTeam },
    }))).toEqual({ needsTeamPlan: false, extensionOffer: null });
  });

  it("does not limit a workspace without the extension, whatever its automation plan", async () => {
    const workspace = dependencies({ includesTeammates: false, automations: true });
    expect(await workspaceSeats("organization-1", workspace)).toEqual({
      needsTeamPlan: false,
      extensionOffer: null,
    });
    expect(workspace.getSummary).not.toHaveBeenCalled();
  });

  it("never limits a workspace given unlimited seats", async () => {
    const workspace = dependencies({
      includesTeammates: false,
      automations: true,
      extension: { includesTeammates: false, offer: signalTeam },
      unlimitedSeats: true,
    });
    expect(await workspaceSeats("organization-1", workspace)).toEqual({
      needsTeamPlan: false,
      extensionOffer: null,
    });
    expect(workspace.extensionSeats).not.toHaveBeenCalled();
  });
});

describe("assertWorkspaceCanInvite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("allows an invitation from a workspace on a free or Pro automation plan", async () => {
    await expect(assertWorkspaceCanInvite(
      "organization-1",
      dependencies({ includesTeammates: false, automations: true }),
    )).resolves.toBeUndefined();
  });

  it("refuses an invitation from a workspace on the extension's one-seat plan", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const refusal = await assertWorkspaceCanInvite(
      "organization-1",
      dependencies({
        includesTeammates: true,
        automations: false,
        extension: { includesTeammates: false, offer: signalTeam },
      }),
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(APIError);
    expect(refusal).toMatchObject({ body: { code: TEAM_PLAN_REQUIRED }, status: "FORBIDDEN" });
  });

  it("allows the invitation when the extension cannot answer", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const workspace = dependencies({ includesTeammates: false, automations: true });
    workspace.extensionSeats.mockRejectedValue(new Error("Extension unavailable"));

    await expect(assertWorkspaceCanInvite("organization-1", workspace)).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledOnce();
  });

  it("allows the invitation when billing cannot be read", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const workspace = dependencies({
      includesTeammates: false,
      automations: true,
      extension: { includesTeammates: false, offer: signalTeam },
    });
    workspace.getSummary.mockRejectedValue(new Error("Autumn unavailable"));

    await expect(assertWorkspaceCanInvite("organization-1", workspace)).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledOnce();
  });
});
