import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ captureBoundaryError: vi.fn() }));
vi.mock("../monitoring", () => ({ monitoring: { captureBoundaryError: mocks.captureBoundaryError } }));

import { ReportingErrorBoundary } from "./reporting-error-boundary";

describe("ReportingErrorBoundary", () => {
  it("treats any thrown value as a failure, including falsy ones", () => {
    // React calls it with whatever was thrown; the result never depends on it.
    const derive = ReportingErrorBoundary.getDerivedStateFromError as (thrown: unknown) => unknown;
    for (const thrown of [0, "", false, null, undefined, new Error("x")]) {
      expect(derive(thrown)).toEqual({ failed: true });
    }
  });

  it("reports the error with its component stack and shows the reference once Sentry has it", () => {
    const boundary = new ReportingErrorBoundary({ children: null, fallback: () => null });
    const setState = vi.spyOn(boundary, "setState").mockImplementation(() => undefined);
    const error = new Error("render failed");

    boundary.componentDidCatch(error, { componentStack: "at Page" });
    const onEventId = mocks.captureBoundaryError.mock.calls[0][2] as (eventId?: string) => void;
    onEventId("event-1");

    expect(mocks.captureBoundaryError).toHaveBeenCalledWith(error, "at Page", expect.any(Function));
    expect(setState).toHaveBeenCalledWith({ eventId: "event-1" });
  });
});
