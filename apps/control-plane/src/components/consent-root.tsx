import { createRoot } from "react-dom/client";
import { ConsentManager } from "./consent-manager";
import { ReportingErrorBoundary } from "./reporting-error-boundary";

// The consent manager renders in a React root of its own, so the page does
// not wait for it and the prerendered pages do not include it. If it fails to
// render, the page carries on without the banner and the error is reported.
export function mountConsentManager(landingSearch: string): void {
  const container = document.createElement("div");
  container.id = "consent-root";
  document.body.append(container);
  createRoot(container).render(
    <ReportingErrorBoundary fallback={() => null}>
      <ConsentManager landingSearch={landingSearch} />
    </ReportingErrorBoundary>,
  );
}
