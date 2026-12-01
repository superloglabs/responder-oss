import { ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import { describe, expect, it, vi } from "vitest";

const sdkMocks = vi.hoisted(() => ({ init: vi.fn().mockReturnValue({}) }));
vi.mock("@superlog/browser", () => sdkMocks);

import {
  dropAnonymousCodeErrors,
  ignoredErrors,
  ignoredUrls,
  SentryTraceHeaderPropagator,
  startBrowserTelemetry,
} from "./browser-telemetry";

const setter = { set: (carrier: Record<string, string>, key: string, value: string) => { carrier[key] = value; } };

describe("browser telemetry", () => {
  it("adds a sentry-trace header so the API continues the browser's trace", () => {
    const propagator = new SentryTraceHeaderPropagator();
    const carrier: Record<string, string> = {};
    const context = trace.setSpanContext(ROOT_CONTEXT, {
      spanId: "b7ad6b7169203331",
      traceFlags: TraceFlags.SAMPLED,
      traceId: "0af7651916cd43dd8448eb211c80319c",
    });

    propagator.inject(context, carrier, setter);
    propagator.inject(ROOT_CONTEXT, carrier, setter);

    expect(carrier).toEqual({ "sentry-trace": "0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-1" });
    expect(propagator.fields()).toEqual(["sentry-trace"]);
  });

  it("traces only the application's own requests", () => {
    const ignored = ignoredUrls("https://superlog.sh");
    const isIgnored = (url: string) => ignored.some((pattern) => pattern.test(url));

    expect(isIgnored("https://superlog.sh/api/issues")).toBe(false);
    expect(isIgnored("https://eu.i.posthog.com/e/")).toBe(true);
    expect(isIgnored("https://superlog.sh.example.com/api")).toBe(true);
  });

  it("ignores errors from wallet scripts the browser injects", () => {
    const isIgnored = (message: string) => ignoredErrors.some((pattern) => pattern.test(message));

    expect(isIgnored("undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')")).toBe(true);
    expect(isIgnored("Cannot read properties of undefined (reading 'selectedAddress')")).toBe(false);
    expect(isIgnored("undefined is not an object (evaluating 'window.ethereumConfig.x')")).toBe(false);
  });

  it("ignores EIP-1193 provider errors that wallet extensions reject promises with", () => {
    const isIgnored = (message: string) => ignoredErrors.some((pattern) => pattern.test(message));

    expect(isIgnored('{"code":4001,"message":"wallet must has at least one account"}')).toBe(true);
    expect(isIgnored('{"code":4100,"message":"The requested method and/or account has not been authorized"}')).toBe(true);
    expect(isIgnored('{"code":40010,"message":"not a provider error"}')).toBe(false);
    expect(isIgnored('{"code":-32603,"message":"Internal error"}')).toBe(false);
    expect(isIgnored("Request failed with status 4001")).toBe(false);
  });

  it("drops errors raised only by code without a script URL, as extensions inject in Firefox", () => {
    const event = (stacktrace?: string) => ({
      attributes: {},
      handled: false,
      mechanism: "onerror",
      message: "can't redefine non-configurable property Symbol.hasInstance",
      stacktrace,
      type: "TypeError",
    });
    const injected = event(
      "TypeError: can't redefine non-configurable property Symbol.hasInstance\nT@<anonymous code>:1:3540\n@<anonymous code>:1:5823\n@<anonymous code>:1:6860\n",
    );
    const ownCode = event(
      "TypeError: can't redefine non-configurable property Symbol.hasInstance\nT@<anonymous code>:1:3540\nrender@https://superlog.sh/assets/index-D1tcNzxr.js:12:345\n",
    );
    const chromium = event(
      "TypeError: x is not a function\n    at render (https://superlog.sh/assets/index-D1tcNzxr.js:12:345)\n    at Array.map (<anonymous>)",
    );

    expect(dropAnonymousCodeErrors(injected)).toBeNull();
    expect(dropAnonymousCodeErrors(ownCode)).toBe(ownCode);
    expect(dropAnonymousCodeErrors(chromium)).toBe(chromium);
    expect(dropAnonymousCodeErrors(event())).toEqual(event());
  });

  it("starts error and page-load capture with traces off at a zero sample rate", () => {
    const started = startBrowserTelemetry({
      endpoint: "https://superlog.sh/api/ingest",
      environment: "production",
      ingestKey: "sl_ingest_key",
      origin: "https://superlog.sh",
      release: "web-1",
      sampleRate: 0,
    });

    expect(started).toBe(true);
    expect(sdkMocks.init).toHaveBeenCalledWith(expect.objectContaining({
      beforeSend: dropAnonymousCodeErrors,
      endpoint: "https://superlog.sh/api/ingest",
      ignoreErrors: ignoredErrors,
      ingestKey: "sl_ingest_key",
      service: "responder-web",
      tracesSampleRate: 0,
    }));
  });
});
