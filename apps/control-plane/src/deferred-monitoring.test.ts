import { describe, expect, it, vi } from "vitest";
import { createDeferredMonitoring, type LoadedMonitoring } from "./deferred-monitoring";

function loadedMonitoring(): LoadedMonitoring {
  return {
    captureBoundaryError: vi.fn().mockReturnValue("event-1"),
    captureGlobalError: vi.fn(),
    reportReactError: vi.fn(),
    setIdentity: vi.fn(),
  };
}

describe("deferred monitoring", () => {
  it("holds errors until monitoring loads, then sends them in order", async () => {
    const loaded = loadedMonitoring();
    const monitoring = createDeferredMonitoring(async () => loaded);
    const first = new Error("first");
    const second = new Error("second");

    monitoring.captureGlobalError(first, "onerror");
    monitoring.captureGlobalError(second, "onunhandledrejection");
    expect(loaded.captureGlobalError).not.toHaveBeenCalled();

    await monitoring.start();
    expect(vi.mocked(loaded.captureGlobalError).mock.calls).toEqual([
      [first, "onerror"],
      [second, "onunhandledrejection"],
    ]);

    const third = new Error("third");
    monitoring.captureGlobalError(third, "onerror");
    expect(loaded.captureGlobalError).toHaveBeenLastCalledWith(third, "onerror");
  });

  it("hands back the error's event id once it is sent", async () => {
    const loaded = loadedMonitoring();
    const monitoring = createDeferredMonitoring(async () => loaded);
    const onEventId = vi.fn();

    monitoring.captureBoundaryError(new Error("boom"), "at App", onEventId);
    await monitoring.start();

    expect(loaded.captureBoundaryError).toHaveBeenCalledWith(expect.any(Error), "at App");
    expect(onEventId).toHaveBeenCalledWith("event-1");
  });

  it("applies only the latest identity when it loads", async () => {
    const loaded = loadedMonitoring();
    const monitoring = createDeferredMonitoring(async () => loaded);

    monitoring.setIdentity({ userId: "user-1" });
    monitoring.setIdentity({ organizationId: "org-2", userId: "user-2" });
    await monitoring.start();

    expect(loaded.setIdentity).toHaveBeenCalledOnce();
    expect(loaded.setIdentity).toHaveBeenCalledWith({ organizationId: "org-2", userId: "user-2" });
  });

  it("forwards React errors with their kind", async () => {
    const loaded = loadedMonitoring();
    const monitoring = createDeferredMonitoring(async () => loaded);
    const error = new Error("mismatch");

    monitoring.reportReactError("recoverable", error, { componentStack: "at Page" });
    await monitoring.start();

    expect(loaded.reportReactError).toHaveBeenCalledWith("recoverable", error, { componentStack: "at Page" });
  });

  it("keeps a bounded number of errors while waiting", async () => {
    const loaded = loadedMonitoring();
    const monitoring = createDeferredMonitoring(async () => loaded, { maximumPending: 2 });

    monitoring.captureGlobalError(new Error("1"), "onerror");
    monitoring.captureGlobalError(new Error("2"), "onerror");
    monitoring.captureGlobalError(new Error("3"), "onerror");
    await monitoring.start();

    expect(loaded.captureGlobalError).toHaveBeenCalledTimes(2);
  });

  it("drops what it held when monitoring fails to load", async () => {
    const monitoring = createDeferredMonitoring(async () => {
      throw new Error("chunk failed");
    });
    monitoring.captureGlobalError(new Error("lost"), "onerror");

    await expect(monitoring.start()).resolves.toBeUndefined();
    expect(() => monitoring.captureGlobalError(new Error("after"), "onerror")).not.toThrow();
  });

  it("loads once however often it is started", async () => {
    const load = vi.fn(async () => loadedMonitoring());
    const monitoring = createDeferredMonitoring(load);

    await Promise.all([monitoring.start(), monitoring.start()]);

    expect(load).toHaveBeenCalledOnce();
  });

  it("sends the rest of what it held when one report throws", async () => {
    const loaded = loadedMonitoring();
    vi.mocked(loaded.setIdentity).mockImplementation(() => {
      throw new Error("identity failed");
    });
    vi.mocked(loaded.captureGlobalError).mockImplementationOnce(() => {
      throw new Error("report failed");
    });
    const monitoring = createDeferredMonitoring(async () => loaded);
    monitoring.setIdentity({ userId: "user-1" });
    monitoring.captureGlobalError(new Error("first"), "onerror");
    monitoring.captureGlobalError(new Error("second"), "onerror");

    await expect(monitoring.start()).resolves.toBeUndefined();
    expect(loaded.captureGlobalError).toHaveBeenCalledTimes(2);
  });
});
