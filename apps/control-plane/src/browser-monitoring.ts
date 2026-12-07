import * as Sentry from "@sentry/react";
import { captureException, setAttributes, setUser } from "@superlog/browser/api";
import { reactErrorHandler } from "@superlog/react";
import { sentrySampleRate } from "@responder/core/observability/sentry";
import { startBrowserTelemetry } from "./browser-telemetry";
import type { LoadedMonitoring } from "./deferred-monitoring";

export interface BrowserMonitoringConfig {
  dsn?: string;
  environment?: string;
  release?: string;
  tracesSampleRate?: string;
}

const defaultConfig: BrowserMonitoringConfig = {
  dsn: import.meta.env.VITE_SENTRY_DSN,
  environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE,
  release: import.meta.env.VITE_SENTRY_RELEASE,
  tracesSampleRate: import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE,
};

export function initializeBrowserMonitoring(
  config: BrowserMonitoringConfig = defaultConfig,
): boolean {
  const dsn = config.dsn?.trim();
  if (!dsn) return false;
  if (Sentry.isInitialized()) return true;

  const tracesSampleRate = sentrySampleRate(config.tracesSampleRate);
  Sentry.init({
    dsn,
    environment: config.environment?.trim() || undefined,
    integrations:
      tracesSampleRate > 0 ? [Sentry.browserTracingIntegration()] : [],
    release: config.release?.trim() || undefined,
    sendDefaultPii: false,
    tracesSampleRate,
  });
  return true;
}

export interface BrowserTelemetryEnvironment {
  environment?: string;
  ingestEndpoint?: string;
  ingestKey?: string;
  release?: string;
  tracesSampleRate?: string;
}

const defaultTelemetryConfig: BrowserTelemetryEnvironment = {
  environment: defaultConfig.environment,
  ingestEndpoint: import.meta.env.VITE_SUPERLOG_INGEST_ENDPOINT,
  ingestKey: import.meta.env.VITE_SUPERLOG_INGEST_KEY,
  release: defaultConfig.release,
  tracesSampleRate: import.meta.env.VITE_OTEL_TRACES_SAMPLE_RATE,
};

// Browser telemetry starts on page load for every visitor, signed in or not,
// when an ingest endpoint and key are configured. It starts before the app
// renders, as Sentry does, so errors in the first render are sent.
export function initializeBrowserTelemetry(
  config: BrowserTelemetryEnvironment = defaultTelemetryConfig,
): boolean {
  const endpoint = config.ingestEndpoint?.trim();
  const ingestKey = config.ingestKey?.trim();
  if (!endpoint || !ingestKey) return false;
  let started: boolean;
  try {
    started = startBrowserTelemetry({
      endpoint,
      environment: config.environment?.trim() || undefined,
      ingestKey,
      origin: window.location.origin,
      release: config.release?.trim() || undefined,
      sampleRate: sentrySampleRate(config.tracesSampleRate),
    });
  } catch {
    // The app renders without telemetry rather than not at all.
    return false;
  }
  if (started) applyTelemetryIdentity();
  return started;
}

let identity: { organizationId?: string | null; organizationName?: string | null; userId?: string; userName?: string } = {};

function applyTelemetryIdentity() {
  setUser(identity.userId ? { id: identity.userId, name: identity.userName } : null);
  setAttributes({
    "organization.id": identity.organizationId || undefined,
    "organization.name": identity.organizationId ? identity.organizationName || undefined : undefined,
  });
}

export function setBrowserMonitoringIdentity(
  userId?: string,
  organizationId?: string | null,
  userName?: string,
  organizationName?: string | null,
) {
  Sentry.setUser(userId ? { id: userId, username: userName } : null);
  Sentry.setTag("organization_id", organizationId ?? "");
  Sentry.setTag("organization_name", organizationId ? organizationName ?? "" : "");
  identity = { organizationId, organizationName, userId, userName };
  applyTelemetryIdentity();
}

// Starts Sentry and browser telemetry. The page loads this module as a
// separate chunk without waiting for it (see monitoring.ts) and hands it what
// happened before it loaded.
export function startBrowserMonitoring(
  config: BrowserMonitoringConfig = defaultConfig,
  telemetryConfig: BrowserTelemetryEnvironment = defaultTelemetryConfig,
): LoadedMonitoring {
  initializeBrowserMonitoring(config);
  initializeBrowserTelemetry(telemetryConfig);
  const reactError = reactErrorHandler();
  return {
    captureBoundaryError(error, componentStack) {
      if (!Sentry.isInitialized()) return undefined;
      return Sentry.captureException(
        error,
        componentStack ? { contexts: { react: { componentStack } } } : undefined,
      );
    },
    captureGlobalError(error, mechanism) {
      if (Sentry.isInitialized()) Sentry.captureException(error);
      captureException(error, { handled: false, mechanism });
    },
    reportReactError(_kind, error, info) {
      reactError(error, { componentStack: info.componentStack ?? undefined });
    },
    setIdentity(identity) {
      setBrowserMonitoringIdentity(
        identity.userId,
        identity.organizationId,
        identity.userName,
        identity.organizationName,
      );
    },
  };
}
