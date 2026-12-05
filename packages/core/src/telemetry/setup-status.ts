import type { ClickHouseClient } from "@clickhouse/client";
import { listServices, resolveRange, type TimeRange } from "./query.js";
import { timedRead } from "./reads.js";

// What each service sent over a short window, and what its setup is missing:
// a signal that never arrived, logs that carry no trace ID, error logs without
// exception details, and resource attributes left unset. An agent that has
// just installed OpenTelemetry in a project reads it to confirm the install.

// The most services one check reports, by volume.
export const SETUP_STATUS_SERVICE_LIMIT = 50;
// The most services each signal's query returns. It is well above the
// report's limit, so a service among the busiest by logs and spans together
// is not missing from either list.
const SIGNAL_SERVICE_LIMIT = 1000;
// How long each raw-table query may run.
const SETUP_STATUS_QUERY_SECONDS = 10;

const ERROR_LOG = "(SeverityNumber >= 17 OR upper(SeverityText) IN ('ERROR', 'FATAL', 'CRITICAL', 'ALERT', 'EMERGENCY'))";
const EXCEPTION_LOG =
  "(LogAttributes['exception.type'] != '' OR LogAttributes['exception.message'] != '' OR LogAttributes['exception.stacktrace'] != '')";
const ERROR_STATUS = "('Error', 'STATUS_CODE_ERROR')";

// Resource attributes a service should set. The logs and spans queries count
// the records that carry one; metric records aren't checked. The key
// deployment.environment, which deployment.environment.name replaced, still
// counts.
const expectedResourceAttributes = [
  { column: "with_service_version", count: "serviceVersion", key: "service.version", sql: "ResourceAttributes['service.version'] != ''" },
  {
    column: "with_deployment_environment",
    count: "deploymentEnvironment",
    key: "deployment.environment.name",
    sql: "(ResourceAttributes['deployment.environment.name'] != '' OR ResourceAttributes['deployment.environment'] != '')",
  },
] as const;

type AttributeCounts = { deploymentEnvironment: number; records: number; serviceVersion: number };

export type SetupStatusService = {
  errorLogs: number;
  errorLogsWithoutException: number;
  errorSpans: number;
  logs: number;
  logsWithTrace: number;
  metrics: boolean;
  missingResourceAttributes: string[];
  name: string;
  problems: string[];
  spans: number;
  spansWithException: number;
};

type Row = Record<string, unknown>;

const number = (value: unknown) => Number(value) || 0;

// The expected attributes that some of the service's records lack, such as
// one instance that is configured differently.
export function missingResourceAttributes(counts: AttributeCounts): string[] {
  return expectedResourceAttributes
    .filter(({ count }) => counts[count] < counts.records)
    .map(({ key }) => key);
}

// What a service's setup still needs, each as one instruction.
export function setupProblems(service: Omit<SetupStatusService, "problems">): string[] {
  const problems: string[] = [];
  if (service.name.startsWith("unknown_service")) {
    problems.push("service.name is not set, so the SDK reports a default name. Set the service.name resource attribute or OTEL_SERVICE_NAME.");
  }
  if (service.spans === 0) {
    problems.push("No spans arrived. Start the traces SDK with automatic instrumentation for the service's framework and clients, and export to /v1/traces.");
  }
  if (service.logs === 0) {
    problems.push("No log records arrived. Connect the service's logger to the OpenTelemetry logs SDK with an OTLP log exporter; console output alone is not exported.");
  }
  if (!service.metrics) {
    problems.push("No metrics arrived. SDKs export metrics once a minute, so check again a minute after the service started. If they still don't arrive, add a meter provider with a periodic OTLP metric reader, and record at least the runtime or HTTP server metrics.");
  }
  if (service.spans > 0 && service.logs >= 20 && service.logsWithTrace / service.logs < 0.5) {
    const unlinked = Math.round(((service.logs - service.logsWithTrace) / service.logs) * 100);
    problems.push(`${unlinked}% of log records carry no trace ID. Use the logger instrumentation or log bridge that reads the active span, so records written inside a request carry its trace and span IDs.`);
  }
  if (service.errorLogs > 0 && service.errorLogsWithoutException / service.errorLogs >= 0.5) {
    problems.push(`${service.errorLogsWithoutException} of ${service.errorLogs} error logs have no exception.type, exception.message or exception.stacktrace, so they group into issues by message only. Pass the caught error object to the logger.`);
  }
  if (service.missingResourceAttributes.length > 0) {
    problems.push(`Resource attributes not set on all of the service's logs and spans: ${service.missingResourceAttributes.join(", ")}.`);
  }
  return problems;
}

export function summarizeSetupStatus(input: {
  logs: Row[];
  metricServices: string[];
  spans: Row[];
}): SetupStatusService[] {
  const services = new Map<string, Omit<SetupStatusService, "problems" | "missingResourceAttributes"> & { attributes: AttributeCounts }>();
  const entry = (name: string) => {
    let found = services.get(name);
    if (!found) {
      found = {
        errorLogs: 0,
        errorLogsWithoutException: 0,
        errorSpans: 0,
        logs: 0,
        logsWithTrace: 0,
        attributes: { deploymentEnvironment: 0, records: 0, serviceVersion: 0 },
        metrics: false,
        name,
        spans: 0,
        spansWithException: 0,
      };
      services.set(name, found);
    }
    return found;
  };
  for (const row of input.logs) {
    const service = entry(String(row.service ?? ""));
    service.logs = number(row.logs);
    service.logsWithTrace = number(row.logs_with_trace);
    service.errorLogs = number(row.error_logs);
    service.errorLogsWithoutException = number(row.error_logs_without_exception);
    addAttributeCounts(service.attributes, row, service.logs);
  }
  for (const row of input.spans) {
    const service = entry(String(row.service ?? ""));
    service.spans = number(row.spans);
    service.errorSpans = number(row.error_spans);
    service.spansWithException = number(row.spans_with_exception);
    addAttributeCounts(service.attributes, row, service.spans);
  }
  for (const name of input.metricServices) entry(name).metrics = true;
  return [...services.values()]
    .map(({ attributes, ...service }) => {
      const summary = { ...service, missingResourceAttributes: missingResourceAttributes(attributes) };
      return { ...summary, problems: setupProblems(summary) };
    })
    .sort((a, b) => b.logs + b.spans - (a.logs + a.spans) || a.name.localeCompare(b.name))
    .slice(0, SETUP_STATUS_SERVICE_LIMIT);
}

function addAttributeCounts(counts: AttributeCounts, row: Row, records: number): void {
  counts.records += records;
  for (const { column, count } of expectedResourceAttributes) counts[count] += number(row[column]);
}

const attributeCountColumns = expectedResourceAttributes
  .map(({ column, sql }) => `countIf(${sql}) AS ${column}`)
  .join(",\n        ");

export async function telemetrySetupStatus(
  ch: ClickHouseClient,
  organizationId: string,
  range: Required<TimeRange>,
  service?: string,
): Promise<SetupStatusService[]> {
  const { sinceSql, untilSql, sinceExpr, untilExpr } = resolveRange(range);
  const params = { organizationId, service: service ?? "", since: sinceSql, until: untilSql };
  const window = [
    "SuperlogProjectId = {organizationId:String}",
    `Timestamp >= ${sinceExpr}`,
    `Timestamp <= ${untilExpr}`,
    service ? "ServiceName = {service:String}" : "ServiceName != ''",
  ].join(" AND ");
  const query = async (sql: string) => {
    const result = await ch.query({
      clickhouse_settings: { max_execution_time: SETUP_STATUS_QUERY_SECONDS },
      format: "JSONEachRow",
      query: sql,
      query_params: params,
    });
    return (await result.json()) as Row[];
  };
  // Logs and spans are read one after the other; metric discovery then reads
  // the metric tables in parallel.
  return timedRead(async () => {
    const logs = await query(`
      SELECT
        ServiceName AS service,
        count() AS logs,
        countIf(TraceId != '') AS logs_with_trace,
        countIf(${ERROR_LOG}) AS error_logs,
        countIf(${ERROR_LOG} AND NOT ${EXCEPTION_LOG}) AS error_logs_without_exception,
        ${attributeCountColumns}
      FROM otel_logs
      WHERE ${window}
        AND TimestampTime >= (${sinceExpr}) - INTERVAL 1 SECOND
        AND TimestampTime <= ${untilExpr}
      GROUP BY service
      ORDER BY logs DESC
      LIMIT ${SIGNAL_SERVICE_LIMIT}
    `);
    const spans = await query(`
      SELECT
        ServiceName AS service,
        count() AS spans,
        countIf(StatusCode IN ${ERROR_STATUS}) AS error_spans,
        countIf(has(Events.Name, 'exception')) AS spans_with_exception,
        ${attributeCountColumns}
      FROM otel_traces
      WHERE ${window}
      GROUP BY service
      ORDER BY spans DESC
      LIMIT ${SIGNAL_SERVICE_LIMIT}
    `);
    const metricServices = await listServices(
      ch,
      organizationId,
      range,
      "metrics",
      service ? { service } : { limit: SIGNAL_SERVICE_LIMIT },
    );
    return summarizeSetupStatus({ logs, metricServices, spans });
  }, "The setup check did not finish in time. Retry with a shorter range, or for one service.");
}
