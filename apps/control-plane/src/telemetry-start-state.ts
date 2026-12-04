import { trialStartedOnReturn } from "./oauth-authorization";

// Where the web agent sign-up resumes after a reload. The page marks its step
// in the URL once the workspace exists, and checkout returns with
// trial=started; both need the new workspace to still be the active one.

export type StartStep = "name" | "trial" | "prompt";

export function startStepFromUrl(
  search: string,
  activeOrganizationId: string | null,
): { billingEnabled: boolean; organizationId: string | null; step: StartStep } {
  const params = new URLSearchParams(search);
  const marked = params.get("step");
  const step: StartStep = trialStartedOnReturn(search) || marked === "prompt"
    ? "prompt"
    : marked === "trial" ? "trial" : "name";
  if (step === "name" || !activeOrganizationId) return { billingEnabled: true, organizationId: null, step: "name" };
  return { billingEnabled: params.get("billing") !== "off", organizationId: activeOrganizationId, step };
}

export function startStepSearch(step: StartStep, billingEnabled: boolean): string {
  if (step === "name") return "";
  return step === "prompt" && !billingEnabled ? "?step=prompt&billing=off" : `?step=${step}`;
}
