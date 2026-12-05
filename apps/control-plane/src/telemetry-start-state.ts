import { trialStartedOnReturn } from "./oauth-authorization";

// Where the web agent sign-up resumes after a reload. The page marks its step
// and its workspace in the URL once the workspace exists, and checkout returns
// with trial=started and the workspace; a step resumes only while that
// workspace is still the active one, so a workspace switched in another tab
// never gets the trial or a key meant for this one.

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
  if (step === "name" || !activeOrganizationId || params.get("workspace") !== activeOrganizationId) {
    return { billingEnabled: true, organizationId: null, step: "name" };
  }
  return { billingEnabled: params.get("billing") !== "off", organizationId: activeOrganizationId, step };
}

export function startStepSearch(step: StartStep, billingEnabled: boolean, organizationId: string): string {
  if (step === "name") return "";
  const params = new URLSearchParams({ step });
  if (step === "prompt" && !billingEnabled) params.set("billing", "off");
  params.set("workspace", organizationId);
  return `?${params.toString()}`;
}
