import { describe, expect, it } from "vitest";
import { missingResourceAttributes, setupProblems, summarizeSetupStatus } from "./setup-status.js";

const complete = {
  errorLogs: 0,
  errorLogsWithoutException: 0,
  errorSpans: 0,
  logs: 100,
  logsWithTrace: 90,
  metrics: true,
  missingResourceAttributes: [],
  name: "checkout-api",
  spans: 400,
  spansWithException: 0,
};

describe("summarizeSetupStatus", () => {
  it("joins each service's logs, spans, and metrics", () => {
    const services = summarizeSetupStatus({
      logs: [{
        error_logs: 4,
        error_logs_without_exception: 1,
        logs: 100,
        logs_with_trace: 90,
        resource: { "deployment.environment.name": "production", "service.version": "abc123" },
        service: "checkout-api",
      }],
      metricServices: ["checkout-api", "worker"],
      spans: [{ error_spans: 2, resource: {}, service: "checkout-api", spans: 400, spans_with_exception: 2 }],
    });

    expect(services).toEqual([
      {
        ...complete,
        errorLogs: 4,
        errorLogsWithoutException: 1,
        errorSpans: 2,
        problems: [],
        spansWithException: 2,
      },
      expect.objectContaining({ logs: 0, metrics: true, name: "worker", spans: 0 }),
    ]);
  });
});

describe("missingResourceAttributes", () => {
  it("accepts the older deployment.environment key", () => {
    expect(missingResourceAttributes({ "deployment.environment": "production" })).toEqual(["service.version"]);
  });
});

describe("setupProblems", () => {
  it("finds nothing wrong with a complete setup", () => {
    expect(setupProblems(complete)).toEqual([]);
  });

  it("names each missing signal", () => {
    expect(setupProblems({ ...complete, logs: 0, logsWithTrace: 0, metrics: false, spans: 0 })).toEqual([
      expect.stringContaining("No spans"),
      expect.stringContaining("No log records"),
      expect.stringContaining("No metrics"),
    ]);
  });

  it("flags logs without trace IDs and error logs without exceptions", () => {
    expect(setupProblems({ ...complete, errorLogs: 10, errorLogsWithoutException: 8, logsWithTrace: 10 })).toEqual([
      expect.stringContaining("90% of log records carry no trace ID"),
      expect.stringContaining("8 of 10 error logs"),
    ]);
  });

  it("flags a default service name and unset resource attributes", () => {
    expect(setupProblems({ ...complete, missingResourceAttributes: ["service.version"], name: "unknown_service:node" })).toEqual([
      expect.stringContaining("service.name is not set"),
      "Resource attributes not set: service.version.",
    ]);
  });
});
