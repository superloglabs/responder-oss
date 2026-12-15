import "./replace-blocked-storage";
import "@fontsource-variable/inter";
import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Application } from "./application";
import { ApplicationError } from "./components/application-error";
import { ReportingErrorBoundary } from "./components/reporting-error-boundary";
import { setConsentLandingSearch } from "./consent-preferences";
import { monitoring, startMonitoring } from "./monitoring";
import "./styles.css";
import "./design-system/design-system.css";
import "./design-system/design-library.css";

void startMonitoring();
// Ad click ids arrive in the landing URL; they are stored only after consent.
setConsentLandingSearch(window.location.search);

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");

const application = (
  <StrictMode>
    <ReportingErrorBoundary fallback={(eventId) => <ApplicationError eventId={eventId} />}>
      <BrowserRouter>
        <Application />
      </BrowserRouter>
    </ReportingErrorBoundary>
  </StrictMode>
);

// Errors React recovers from, such as hydration mismatches, and errors the
// boundary catches go to browser telemetry once it starts.
const rootOptions = {
  onCaughtError: (error: unknown, info: { componentStack?: string }) =>
    monitoring.reportReactError("caught", error, info),
  onRecoverableError: (error: unknown, info: { componentStack?: string }) =>
    monitoring.reportReactError("recoverable", error, info),
};

if (root.hasChildNodes()) {
  hydrateRoot(root, application, rootOptions);
} else {
  createRoot(root, rootOptions).render(application);
}
