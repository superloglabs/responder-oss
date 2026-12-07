import { createDeferredMonitoring } from "./deferred-monitoring";

// Sentry and browser telemetry are large, so they load as a separate chunk
// that starts downloading with the page; the first render does not wait for
// it. What happens before it loads waits in this queue.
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
export function startMonitoring(
  options: {
    configured?: boolean;
    monitoring?: typeof monitoring;
    target?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  } = {},
): Promise<void> {
  const deferred = options.monitoring ?? monitoring;
  if (!(options.configured ?? monitoringConfigured())) return Promise.resolve();
  const target = options.target ?? window;
  const onError = (event: Event) => {
    const { error, message } = event as ErrorEvent;
    deferred.captureGlobalError(error ?? message, "onerror");
  };
  const onRejection = (event: Event) => {
    deferred.captureGlobalError((event as PromiseRejectionEvent).reason, "onunhandledrejection");
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return deferred.start().finally(() => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  });
}
