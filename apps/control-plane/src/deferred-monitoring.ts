// Sentry and browser telemetry load after the first render, so the page draws
// without waiting for them. Until they load, errors and the signed-in identity
// wait here; once loaded, they are sent in order.

export interface MonitoringIdentity {
  organizationId?: string | null;
  organizationName?: string | null;
  userId?: string;
  userName?: string;
}

export interface ReactErrorInfo {
  componentStack?: string | null;
}

export type ReactErrorKind = "caught" | "recoverable";

export interface LoadedMonitoring {
  // An error the application's error boundary caught. Returns the Sentry
  // event id when Sentry recorded it.
  captureBoundaryError(error: unknown, componentStack?: string | null): string | undefined;
  // An uncaught error or rejection from before monitoring loaded, which its
  // own global handlers did not see.
  captureGlobalError(error: unknown): void;
  // React's root error callbacks, including hydration mismatches.
  reportReactError(kind: ReactErrorKind, error: unknown, info: ReactErrorInfo): void;
  setIdentity(identity: MonitoringIdentity): void;
}

export function createDeferredMonitoring(
  load: () => Promise<LoadedMonitoring>,
  options: { maximumPending?: number } = {},
) {
  const maximumPending = options.maximumPending ?? 50;
  let loaded: LoadedMonitoring | null = null;
  let failed = false;
  let starting: Promise<void> | undefined;
  let identity: MonitoringIdentity | undefined;
  const pending: Array<(monitoring: LoadedMonitoring) => void> = [];

  function run(task: (monitoring: LoadedMonitoring) => void) {
    if (loaded) task(loaded);
    else if (!failed && pending.length < maximumPending) pending.push(task);
  }

  return {
    captureBoundaryError(
      error: unknown,
      componentStack?: string | null,
      onEventId?: (eventId: string | undefined) => void,
    ) {
      run((monitoring) => {
        const eventId = monitoring.captureBoundaryError(error, componentStack);
        onEventId?.(eventId);
      });
    },
    captureGlobalError(error: unknown) {
      run((monitoring) => monitoring.captureGlobalError(error));
    },
    reportReactError(kind: ReactErrorKind, error: unknown, info: ReactErrorInfo) {
      run((monitoring) => monitoring.reportReactError(kind, error, info));
    },
    setIdentity(next: MonitoringIdentity) {
      identity = next;
      loaded?.setIdentity(next);
    },
    start(): Promise<void> {
      starting ??= load().then(
        (monitoring) => {
          loaded = monitoring;
          if (identity) monitoring.setIdentity(identity);
          for (const task of pending.splice(0)) task(monitoring);
        },
        () => {
          // The page works without monitoring; what was held is dropped.
          failed = true;
          pending.length = 0;
        },
      );
      return starting;
    },
  };
}
