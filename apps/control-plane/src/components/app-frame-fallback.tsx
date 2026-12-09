import { useLocation } from "react-router-dom";
import { onboardingStepAtPath } from "../pages/onboarding-presentation";
import { OnboardingLoading } from "./onboarding-frame";
import { AppFrameSkeleton } from "./screen-skeletons";
import "./workspace.css";

// The workspace frame, or guided setup's card, while the session or a
// product screen's code loads.
export function AppFrameFallback() {
  const { pathname } = useLocation();
  const onboardingStep = onboardingStepAtPath(pathname);
  return onboardingStep ? (
    <OnboardingLoading step={onboardingStep} />
  ) : (
    <AppFrameSkeleton />
  );
}
