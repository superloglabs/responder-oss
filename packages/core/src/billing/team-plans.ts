// A workspace with more than one person, counting invitations that can
// still be accepted, is offered only plans that include teammates. A
// workspace already on a one-seat plan keeps it listed, so its current plan
// still shows.
export function plansForWorkspace<Plan extends { id: string; includesTeammates: boolean }>(
  plans: readonly Plan[],
  people: number,
  currentPlanId: string | null,
): Plan[] {
  if (!needsTeamPlans(people)) return [...plans];
  return plans.filter((plan) => plan.includesTeammates || plan.id === currentPlanId);
}

// Whether the workspace has more people than a one-seat plan allows.
export function needsTeamPlans(people: number): boolean {
  return people > 1;
}
