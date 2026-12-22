import { useLocation } from "react-router-dom";
import { onboardingStepAtPath } from "../pages/onboarding-presentation";
import { productChoicePath } from "../primary-navigation";
import { OnboardingLoading } from "./onboarding-frame";
import { AppFrameSkeleton } from "./screen-skeletons";

// The workspace frame, guided setup's card, or the choice's plain page, while
// the session or a product screen's code loads.
export function AppFrameFallback() {
  const { pathname } = useLocation();
  // The choice has no sidebar yet, so its page stays plain until it loads.
  if (pathname.replace(/\/+$/u, "") === productChoicePath) {
    return <main aria-busy="true" aria-label="Loading Superlog…" className="authPage" />;
  }
  const onboardingStep = onboardingStepAtPath(pathname);
  return onboardingStep ? (
    <OnboardingLoading step={onboardingStep} />
  ) : (
    <AppFrameSkeleton />
  );
}
