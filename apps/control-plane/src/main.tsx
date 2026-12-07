import "./replace-blocked-storage";
import "@fontsource-variable/inter";
import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Application } from "./application";
import { ApplicationErrorBoundary } from "./components/application-error-boundary";
import { consentPreferences, setConsentLandingSearch } from "./consent-preferences";
import { monitoring, startMonitoring } from "./monitoring";
import "./styles.css";
import "./design-system/design-system.css";
import "./design-system/design-library.css";

startMonitoring();
// Ad click ids arrive in the landing URL; they are stored only after consent.
setConsentLandingSearch(window.location.search);

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");

const application = (
  <StrictMode>
    <ApplicationErrorBoundary>
      <BrowserRouter>
        <Application />
      </BrowserRouter>
    </ApplicationErrorBoundary>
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

// The cookie banner loads once the page has rendered and the browser is idle.
const loadConsentManager = () => void consentPreferences.load();
if ("requestIdleCallback" in window) window.requestIdleCallback(loadConsentManager, { timeout: 2000 });
else setTimeout(loadConsentManager, 0);
