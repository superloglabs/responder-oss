import { parseError, type ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it } from "vitest";
import {
  missingResourceAttributes,
  SETUP_STATUS_SERVICE_LIMIT,
  setupProblems,
  summarizeSetupStatus,
  telemetrySetupStatus,
} from "./setup-status.js";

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
        service: "checkout-api",
        with_deployment_environment: 100,
        with_service_version: 100,
      }],
      metricServices: ["checkout-api", "worker"],
      spans: [{
        error_spans: 2, service: "checkout-api", spans: 400, spans_with_exception: 2,
        with_deployment_environment: 400, with_service_version: 400,
      }],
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
  it("names an attribute that some of the records lack", () => {
    expect(missingResourceAttributes({ deploymentEnvironment: 10, records: 10, serviceVersion: 7 })).toEqual(["service.version"]);
    expect(missingResourceAttributes({ deploymentEnvironment: 10, records: 10, serviceVersion: 10 })).toEqual([]);
  });
});

describe("summarizeSetupStatus limits", () => {
  it("keeps the busiest services, busiest first", () => {
    const logs = Array.from({ length: SETUP_STATUS_SERVICE_LIMIT + 5 }, (_, index) => ({
      logs: index + 1, logs_with_trace: 0, service: `service-${String(index).padStart(2, "0")}`,
      with_deployment_environment: 0, with_service_version: 0,
    }));

    const services = summarizeSetupStatus({ logs, metricServices: [], spans: [] });

    expect(services).toHaveLength(SETUP_STATUS_SERVICE_LIMIT);
    expect(services[0]!.name).toBe(`service-${SETUP_STATUS_SERVICE_LIMIT + 4}`);
    expect(services.map((service) => service.logs)).toEqual([...services.map((service) => service.logs)].sort((a, b) => b - a));
  });

  it("reports an attribute missing when one instance's records lack it", () => {
    const [service] = summarizeSetupStatus({
      logs: [{ logs: 10, service: "api", with_deployment_environment: 10, with_service_version: 10 }],
      metricServices: ["api"],
      spans: [{ service: "api", spans: 30, with_deployment_environment: 30, with_service_version: 20 }],
    });

    expect(service!.missingResourceAttributes).toEqual(["service.version"]);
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
      expect.stringContaining("service.version"),
    ]);
  });

  it("checks trace links only from 20 logs, and flags fewer than half linked", () => {
    expect(setupProblems({ ...complete, logs: 19, logsWithTrace: 0 })).toEqual([]);
    expect(setupProblems({ ...complete, logs: 20, logsWithTrace: 10 })).toEqual([]);
    expect(setupProblems({ ...complete, logs: 20, logsWithTrace: 9 })).toEqual([expect.stringContaining("55% of log records")]);
  });

  it("flags error logs from half without exceptions", () => {
    expect(setupProblems({ ...complete, errorLogs: 10, errorLogsWithoutException: 4 })).toEqual([]);
    expect(setupProblems({ ...complete, errorLogs: 10, errorLogsWithoutException: 5 })).toEqual([expect.stringContaining("5 of 10 error logs")]);
  });
});

describe("telemetrySetupStatus", () => {
  function fakeClient(rows: (query: string) => unknown[]) {
    const queries: Array<{ params: Record<string, unknown>; query: string }> = [];
    const client = {
      query: async ({ query, query_params }: { query: string; query_params: Record<string, unknown> }) => {
        queries.push({ params: query_params, query });
        return { json: async () => rows(query) };
      },
    } as unknown as ClickHouseClient;
    return { client, queries };
  }
  const range = { since: "2026-12-04T10:00:00.000Z", until: "2026-12-04T10:15:00.000Z" };

  it("reads logs and spans for many services and checks metrics for the one asked about", async () => {
    const { client, queries } = fakeClient((query) => {
      if (query.includes("FROM otel_logs")) return [{ logs: 5, service: "zz-api", with_deployment_environment: 5, with_service_version: 5 }];
      if (query.includes("FROM otel_traces")) return [{ service: "zz-api", spans: 9, with_deployment_environment: 9, with_service_version: 9 }];
      if (query.includes("otel_metrics_sum")) return [{ service: "zz-api" }];
      return [];
    });

    const services = await telemetrySetupStatus(client, "org-1", range, "zz-api");

    expect(services).toEqual([expect.objectContaining({ logs: 5, metrics: true, name: "zz-api", spans: 9 })]);
    const signals = queries.filter((entry) => /FROM otel_(logs|traces)\b/u.test(entry.query));
    expect(signals).toHaveLength(2);
    for (const entry of signals) {
      expect(entry.query).toContain("LIMIT 1000");
      expect(entry.query).not.toContain("any(ResourceAttributes)");
      expect(entry.params.service).toBe("zz-api");
    }
    const metrics = queries.filter((entry) => entry.query.includes("otel_metrics_"));
    expect(metrics.length).toBeGreaterThan(0);
    for (const entry of metrics) expect(entry.params.service).toBe("zz-api");
  });

  it("asks for a later retry when a metrics table can't be read", async () => {
    const client = {
      query: async ({ query }: { query: string }) => {
        if (query.includes("otel_metrics_histogram")) {
          throw parseError(
            "Code: 33. DB::Exception: Cannot read all data. Bytes read: 0. Bytes expected: 8: (while reading prefix of column ResourceAttributes.key_superlog.project_id). (CANNOT_READ_ALL_DATA) (version 26.8.21.10 (official build))",
          );
        }
        return { json: async () => [] };
      },
    } as unknown as ClickHouseClient;

    await expect(telemetrySetupStatus(client, "org-1", range)).rejects.toMatchObject({
      code: "telemetry_storage_unavailable",
      name: "TelemetryReadError",
    });
  });
});
