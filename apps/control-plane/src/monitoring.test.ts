import { describe, expect, it, vi } from "vitest";
import { createDeferredMonitoring, type LoadedMonitoring } from "./deferred-monitoring";
import { startMonitoring } from "./monitoring";

function loadedMonitoring(): LoadedMonitoring {
  return {
    captureBoundaryError: vi.fn(),
    captureGlobalError: vi.fn(),
    reportReactError: vi.fn(),
    setIdentity: vi.fn(),
  };
}

function errorEvent(error: unknown): Event {
  return Object.assign(new Event("error"), { error, message: "message" });
}

function rejectionEvent(reason: unknown): Event {
  return Object.assign(new Event("unhandledrejection"), { reason });
}

describe("startMonitoring", () => {
  it("holds uncaught errors and rejections from before monitoring loads", async () => {
    const loaded = loadedMonitoring();
    let finishLoading: (monitoring: LoadedMonitoring) => void = () => undefined;
    const monitoring = createDeferredMonitoring(() => new Promise((resolve) => (finishLoading = resolve)));
    const target = new EventTarget();
    const error = new Error("early");
    const reason = new Error("rejected");

    const started = startMonitoring({ configured: true, monitoring, target });
    target.dispatchEvent(errorEvent(error));
    target.dispatchEvent(rejectionEvent(reason));
    finishLoading(loaded);
    await started;

    expect(vi.mocked(loaded.captureGlobalError).mock.calls).toEqual([
      [error, "onerror"],
      [reason, "onunhandledrejection"],
    ]);
  });

  it("stops listening once monitoring has loaded, since its SDKs handle errors themselves", async () => {
    const loaded = loadedMonitoring();
    const monitoring = createDeferredMonitoring(async () => loaded);
    const target = new EventTarget();

    await startMonitoring({ configured: true, monitoring, target });
    target.dispatchEvent(errorEvent(new Error("late")));

    expect(loaded.captureGlobalError).not.toHaveBeenCalled();
  });

  it("does nothing when neither Sentry nor browser telemetry is configured", async () => {
    const load = vi.fn(async () => loadedMonitoring());
    const monitoring = createDeferredMonitoring(load);

    await startMonitoring({ configured: false, monitoring, target: new EventTarget() });

    expect(load).not.toHaveBeenCalled();
  });
});
