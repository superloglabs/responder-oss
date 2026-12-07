// Sentry and browser telemetry load as a separate chunk, so the first render
// does not wait for them. Until they load, errors and the signed-in identity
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

export type GlobalErrorMechanism = "onerror" | "onunhandledrejection";

export interface LoadedMonitoring {
  // An error the application's error boundary caught. Returns the Sentry
  // event id when Sentry recorded it.
  captureBoundaryError(error: unknown, componentStack?: string | null): string | undefined;
  // An uncaught error or rejection from before monitoring loaded, which its
  // own global handlers did not see.
  captureGlobalError(error: unknown, mechanism: GlobalErrorMechanism): void;
  // React's root error callbacks, including hydration mismatches.
  reportReactError(kind: ReactErrorKind, error: unknown, info: ReactErrorInfo): void;
  setIdentity(identity: MonitoringIdentity): void;
}

function attempt(task: () => void): void {
  try {
    task();
  } catch {
    // Reporting is best effort.
  }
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
    captureGlobalError(error: unknown, mechanism: GlobalErrorMechanism) {
      run((monitoring) => monitoring.captureGlobalError(error, mechanism));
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
          // One failing report must not drop the ones after it.
          const current = identity;
          if (current) attempt(() => monitoring.setIdentity(current));
          for (const task of pending.splice(0)) attempt(() => task(monitoring));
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
