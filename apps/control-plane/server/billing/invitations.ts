import { APIError } from "better-auth/api";
import {
  getAutomationBillingSummary,
  type AutomationBillingSummary,
} from "../../../../packages/core/src/billing/autumn.js";
import { organizationUsesUsageBilling } from "../../../../packages/core/src/billing/usage-billing.js";
import { organizationHasCapability } from "../../../../packages/core/src/db/organization-capabilities.js";
import {
  extensionSeats,
  type ExtensionSeats,
  type ExtensionTeamPlanOffer,
} from "../extensions.js";

// The error code of an invitation refused for the plan, so the app can offer
// Team instead.
export const TEAM_PLAN_REQUIRED = "TEAM_PLAN_REQUIRED";

export interface WorkspaceSeats {
  needsTeamPlan: boolean;
  // The extension's Team plan, which is the only one with teammates on sale.
  extensionOffer: ExtensionTeamPlanOffer | null;
}

export interface WorkspaceSeatsDependencies {
  getSummary: (organizationId: string) => Promise<Pick<AutomationBillingSummary, "includesTeammates">>;
  // Whether the workspace can have an Automations plan.
  hasAutomationsPlan: (organizationId: string) => Promise<boolean>;
  extensionSeats: (organizationId: string) => Promise<ExtensionSeats>;
  hasUnlimitedSeats: (organizationId: string) => Promise<boolean>;
}

const defaultDependencies: WorkspaceSeatsDependencies = {
  getSummary: getAutomationBillingSummary,
  hasAutomationsPlan: async (organizationId) =>
    await organizationUsesUsageBilling(organizationId) ||
    await organizationHasCapability(organizationId, "automations"),
  extensionSeats: (organizationId) => extensionSeats(organizationId),
  hasUnlimitedSeats: (organizationId) => organizationHasCapability(organizationId, "unlimited_seats"),
};

const unlimited: WorkspaceSeats = { needsTeamPlan: false, extensionOffer: null };

// Whether a workspace needs a Team plan to invite teammates. Only the
// extension's plan, such as Signal's, limits seats: a workspace that does not
// use the extension invites anyone. An automation Team plan bought while it
// was sold still includes teammates. Workspaces given unlimited seats by hand
// are never limited. Throws when a plan cannot be read.
export async function workspaceSeats(
  organizationId: string,
  dependencies: WorkspaceSeatsDependencies = defaultDependencies,
): Promise<WorkspaceSeats> {
  if (await dependencies.hasUnlimitedSeats(organizationId)) return unlimited;
  const extension = await dependencies.extensionSeats(organizationId);
  if (extension.includesTeammates !== false) return unlimited;
  if (
    await dependencies.hasAutomationsPlan(organizationId) &&
    (await dependencies.getSummary(organizationId)).includesTeammates
  ) return unlimited;
  return { needsTeamPlan: true, extensionOffer: extension.offer };
}

// Runs before an invitation is created. Members who already joined stay, and
// invitations already sent can still be accepted. A billing failure does not
// stop the invitation.
export async function assertWorkspaceCanInvite(
  organizationId: string,
  dependencies: WorkspaceSeatsDependencies = defaultDependencies,
): Promise<void> {
  let seats: WorkspaceSeats;
  try {
    seats = await workspaceSeats(organizationId, dependencies);
  } catch (error) {
    console.error(
      JSON.stringify({
        errorCode: error instanceof Error ? error.constructor.name : "unknown",
        event: "invitation_plan_check_failed",
        organizationId,
      }),
    );
    return;
  }
  if (!seats.needsTeamPlan) return;
  console.info(
    JSON.stringify({ event: "invitation_team_plan_required", organizationId }),
  );
  throw new APIError("FORBIDDEN", {
    code: TEAM_PLAN_REQUIRED,
    message: "Inviting teammates needs the Team plan.",
  });
}
