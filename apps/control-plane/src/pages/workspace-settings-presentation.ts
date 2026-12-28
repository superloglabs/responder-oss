import { formatPlanPrice } from "./onboarding-presentation";

// The server refuses an invitation with this code when the plan has one seat.
export const teamPlanRequiredCode = "TEAM_PLAN_REQUIRED";

// A Team plan sold by the extension, such as Signal's.
export interface ExtensionTeamPlan {
  planId: string;
  name: string;
  price: number;
  included: number;
}

export interface WorkspaceSeats {
  needsTeamPlan: boolean;
  extensionOffer: ExtensionTeamPlan | null;
}

// The plan is null until the server says which one to offer.
export function extensionTeamPlanDescription(plan: ExtensionTeamPlan | null): string {
  if (!plan) return "Your plan includes one seat. The Team plan includes unlimited seats.";
  return `Your plan includes one seat. ${plan.name} includes unlimited seats, for ${formatPlanPrice(plan.price)} / month.`;
}
