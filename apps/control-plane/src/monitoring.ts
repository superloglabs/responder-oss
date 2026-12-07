import { createDeferredMonitoring } from "./deferred-monitoring";

// Sentry and browser telemetry are large, so they load after the first render
// instead of with the page. What happens before then waits in this queue.
export const monitoring = createDeferredMonitoring(() =>
  import("./browser-monitoring").then(({ startBrowserMonitoring }) => startBrowserMonitoring()),
);

function monitoringConfigured(): boolean {
  const env = import.meta.env;
  return Boolean(
    env.VITE_SENTRY_DSN?.trim() ||
      (env.VITE_SUPERLOG_INGEST_ENDPOINT?.trim() && env.VITE_SUPERLOG_INGEST_KEY?.trim()),
  );
}

// Starts loading monitoring without waiting for it. Until it loads, uncaught
// errors and rejections are held; after that, the SDKs' own handlers see them.
export function startMonitoring(): void {
  if (!monitoringConfigured()) return;
  const onError = (event: ErrorEvent) => monitoring.captureGlobalError(event.error ?? event.message);
  const onRejection = (event: PromiseRejectionEvent) => monitoring.captureGlobalError(event.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  void monitoring.start().finally(() => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  });
}
