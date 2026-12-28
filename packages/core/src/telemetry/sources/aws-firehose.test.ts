import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { groupErrorCandidates } from "../error-issues.js";
import {
  cloudWatchLogsMessagesToOtlp,
  cloudWatchLogsToOtlp,
  decodeCloudWatchLogsRecords,
  firehoseAnswer,
  firehoseSource,
  logGroupService,
  logSeverity,
  metricStreamRequest,
} from "./aws-firehose.js";
import type { OtlpAnyValue } from "./otlp-json.js";

function framed(...messages: number[][]): string {
  return Buffer.concat(messages.map((message) => Buffer.from([message.length, ...message]))).toString("base64");
}

function cloudWatchRecord(payload: Record<string, unknown>): { data: string } {
  return { data: gzipSync(JSON.stringify(payload)).toString("base64") };
}

describe("metricStreamRequest", () => {
  it("joins the length-prefixed messages of every record", () => {
    const request = { records: [{ data: framed([10, 1, 7], [10, 0]) }, { data: framed([10, 2, 8, 9]) }], requestId: "r" };

    expect([...metricStreamRequest(request)]).toEqual([10, 1, 7, 10, 0, 10, 2, 8, 9]);
  });

  it("reads multi-byte length prefixes and rejects truncated messages", () => {
    const long = new Array(200).fill(1);
    const data = Buffer.from([0xc8, 0x01, ...long]).toString("base64");
    expect(metricStreamRequest({ records: [{ data }], requestId: "r" })).toHaveLength(200);

    const truncated = Buffer.from([5, 1, 2]).toString("base64");
    expect(() => metricStreamRequest({ records: [{ data: truncated }], requestId: "r" })).toThrow("Truncated");
  });

  it("refuses a request with more messages than a metric stream sends", () => {
    const data = Buffer.alloc(100_001).toString("base64");

    expect(() => metricStreamRequest({ records: [{ data }], requestId: "r" })).toThrow("Too many messages");
  });
});

describe("cloudWatchLogsToOtlp", () => {
  it("turns a subscription record into logs for its log group", async () => {
    const request = {
      records: [
        cloudWatchRecord({
          logEvents: [
            { id: "1", message: '{"level":"error","msg":"boom"}', timestamp: 1_760_000_000_000 },
            { id: "2", message: "INFO started", timestamp: 1_760_000_000_500 },
          ],
          logGroup: "/aws/lambda/checkout",
          logStream: "2026/10/15/[$LATEST]abc",
          messageType: "DATA_MESSAGE",
          owner: "123456789012",
          subscriptionFilters: ["superlog"],
        }),
        cloudWatchRecord({ logEvents: [], logGroup: "", logStream: "", messageType: "CONTROL_MESSAGE", owner: "" }),
        { data: Buffer.from("not json").toString("base64") },
      ],
      requestId: "r",
    };

    const result = await cloudWatchLogsToOtlp(request, { accountId: "123456789012", region: "eu-west-1" }, 1_760_000_001_000);

    expect(result.records).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.payload.resourceLogs).toHaveLength(1);
    const resource = result.payload.resourceLogs[0]!;
    expect(resource.resource.attributes).toEqual(expect.arrayContaining([
      { key: "service.name", value: { stringValue: "checkout" } },
      { key: "cloud.account.id", value: { stringValue: "123456789012" } },
      { key: "cloud.region", value: { stringValue: "eu-west-1" } },
      { key: "aws.log.group.names", value: { stringValue: "/aws/lambda/checkout" } },
    ]));
    const [first, second] = resource.scopeLogs[0]!.logRecords;
    expect(first).toMatchObject({ body: { stringValue: "boom" }, severityText: "ERROR", timeUnixNano: "1760000000000000000" });
    expect(first!.attributes).toEqual(expect.arrayContaining([{ key: "level", value: { stringValue: "error" } }]));
    expect(second).toMatchObject({ body: { stringValue: "INFO started" }, severityText: "INFO" });
  });

  it("names an ECS container's logs after the container and lifts JSON fields", async () => {
    const request = {
      records: [
        cloudWatchRecord({
          logEvents: [{ id: "1", message: '{"cell":"us","event":"cell_webhook_forwarded","status":202}', timestamp: 1_760_000_000_000 }],
          logGroup: "ResponderParis-ApiLogs3D05D88B-d72MaarPZDKM",
          logStream: "api/api/24475fbb3413474eaadac9cb3445ceab",
          messageType: "DATA_MESSAGE",
          owner: "123456789012",
        }),
      ],
      requestId: "r",
    };

    const resource = (await cloudWatchLogsToOtlp(request, null)).payload.resourceLogs[0]!;

    expect(resource.resource.attributes).toEqual(expect.arrayContaining([{ key: "service.name", value: { stringValue: "api" } }]));
    const [record] = resource.scopeLogs[0]!.logRecords;
    expect(record).toMatchObject({ body: { stringValue: "cell_webhook_forwarded" }, severityText: "" });
    expect(record!.attributes).toEqual(expect.arrayContaining([
      { key: "cell", value: { stringValue: "us" } },
      { key: "status", value: { intValue: "202" } },
    ]));
  });
});

// The logs for one Lambda log stream that writes each line as an event.
async function lambdaLogs(lines: Array<string | [message: string, atMs: number]>) {
  const { payload } = await cloudWatchLogsMessagesToOtlp([{
    logEvents: lines.map((line, index) => {
      const [message, at] = typeof line === "string" ? [line, 0] : line;
      return { id: String(index), message: `${message}\n`, timestamp: 1_760_000_000_000 + at };
    }),
    logGroup: "/aws/lambda/reviews",
    logStream: "2026/10/15/[$LATEST]abc",
    messageType: "DATA_MESSAGE",
    owner: "123456789012",
    subscriptionFilters: [],
  }], null, 1_760_000_001_000);
  const text = (value: OtlpAnyValue | undefined) => (value && "stringValue" in value ? value.stringValue : "");
  return payload.resourceLogs[0]!.scopeLogs[0]!.logRecords.map((record) => ({
    attributes: Object.fromEntries((record.attributes ?? []).map((item) => [item.key, text(item.value)])) as Record<string, string>,
    body: text(record.body),
    severity: record.severityText,
  }));
}

// The error issues the logs become.
function issues(logs: Awaited<ReturnType<typeof lambdaLogs>>) {
  return groupErrorCandidates(logs.filter((log) => log.severity === "ERROR").map((log, index) => ({
    attrs: log.attributes,
    body: log.body,
    candidate_id: String(index),
    discovered_ms: "1760000000000",
    exception_message: log.attributes["exception.message"] ?? "",
    exception_stacktrace: log.attributes["exception.stacktrace"] ?? "",
    exception_type: log.attributes["exception.type"] ?? "",
    kind: "log" as const,
    project_id: "workspace",
    resource_attrs: {},
    seen_ms: "1760000000000",
    service: "reviews",
    severity: log.severity!,
    severity_number: 17,
    span_id: "",
    span_name: "",
    trace_id: "",
  })));
}

const traceback = [
  "Traceback (most recent call last):",
  // Lambda keeps no indentation here.
  'File "/var/task/app/runner.py", line 12, in run',
  "raise",
  'File "/var/task/app/orders.py", line 40, in load',
  "order = orders[",
  "^^^^^^^",
  "KeyError: 'order_id'",
];

describe("Python tracebacks and Lambda failures", () => {
  it("joins a traceback written one line at a time to the error it was logged with", async () => {
    const logs = await lambdaLogs([
      "2026-10-15 10:00:00 - app - INFO - [a1] - runner.py:9 - Started",
      "2026-10-15 10:00:00 - app - ERROR - [a1] - runner.py:14 - Run failed",
      ...traceback,
      "2026-10-15 10:00:00 - app - INFO - [a1] - runner.py:20 - Finished",
    ]);

    expect(logs.map((log) => log.severity)).toEqual(["INFO", "ERROR", "INFO"]);
    expect(logs[1]!.body).toBe(["2026-10-15 10:00:00 - app - ERROR - [a1] - runner.py:14 - Run failed", ...traceback].join("\n"));
    expect(logs[1]!.attributes).toMatchObject({
      "aws.log.event.id": "1",
      "exception.message": "'order_id'",
      "exception.stacktrace": traceback.join("\n"),
      "exception.type": "KeyError",
    });
    expect(issues(logs)[0]).toMatchObject({ exceptionType: "KeyError", title: "KeyError: 'order_id'" });
    expect(issues(logs)[0]!.topFrame).toContain("orders.py");
  });

  it("reads a traceback that a logger writes twice as one", async () => {
    const [log, ...rest] = await lambdaLogs([
      "2026-10-15 10:00:00 - app - ERROR - Run failed",
      ...traceback.slice(0, -1),
      `KeyError: 'order_id' | exc_info=(<class 'KeyError'>, <traceback object at 0x7f00>) | exc_text=${traceback[0]}`,
      ...traceback.slice(1),
    ]);

    expect(rest).toEqual([]);
    expect(log!.attributes).toMatchObject({ "exception.message": "'order_id'", "exception.type": "KeyError" });
  });

  it("keeps the exception when the second copy is cut off", async () => {
    const logs = await lambdaLogs([...traceback.slice(0, -1), `KeyError: 'order_id' | exc_text=${traceback[0]}`, traceback[1]!]);

    expect(logs[0]!.attributes["exception.type"]).toBe("KeyError");
    expect(logs[0]!.severity).toBe("ERROR");
  });

  it("joins chained tracebacks and names the last exception", async () => {
    const logs = await lambdaLogs([
      ...traceback,
      "",
      "During handling of the above exception, another exception occurred:",
      "",
      "Traceback (most recent call last):",
      'File "/var/task/app/runner.py", line 14, in run',
      "raise RetryError(error)",
      "tenacity.RetryError: gave up",
      "RequestFinished",
    ]);

    expect(logs).toHaveLength(2);
    expect(logs[0]!.attributes).toMatchObject({ "exception.message": "gave up", "exception.type": "tenacity.RetryError" });
  });

  it("makes a traceback of its own an error, and keeps a warning's level", async () => {
    const [afterInfo, afterWarning, late] = await Promise.all([
      lambdaLogs(["2026-10-15 10:00:00 - app - INFO - Started", ...traceback]),
      lambdaLogs(["2026-10-15 10:00:00 - app - WARNING - Retrying", ...traceback]),
      lambdaLogs(["2026-10-15 10:00:00 - app - WARNING - Slow", ...traceback.map((line): [string, number] => [line, 5_000])]),
    ]);

    expect(afterInfo.map((log) => log.severity)).toEqual(["INFO", "ERROR"]);
    expect(afterWarning.map((log) => log.severity)).toEqual(["WARN"]);
    expect(late.map((log) => log.severity)).toEqual(["WARN", "ERROR"]);
  });

  it("reads a traceback written as one event", async () => {
    const logs = await lambdaLogs([traceback.join("\n")]);

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ attributes: { "exception.type": "KeyError" }, severity: "ERROR" });
  });

  it("leaves a traceback alone when the delivery ends before its exception", async () => {
    const lines = ["2026-10-15 10:00:00 - app - ERROR - Run failed", ...traceback.slice(0, -1)];
    const logs = await lambdaLogs(lines);

    expect(logs.map((log) => log.body.trimEnd())).toEqual(lines);
    expect(logs.map((log) => log.severity)).toEqual(["ERROR", ...traceback.slice(0, -1).map(() => "")]);
    expect(logs.every((log) => !("exception.type" in log.attributes))).toBe(true);
  });

  it("keeps two failures with the same traceback as two errors", async () => {
    const logs = await lambdaLogs([...traceback, ...traceback]);

    expect(logs.map((log) => log.severity)).toEqual(["ERROR", "ERROR"]);
    expect(issues(logs)).toMatchObject([{ eventCount: 2 }]);
  });

  it("leaves lines alone when no stack follows the heading", async () => {
    const logs = await lambdaLogs(["Traceback (most recent call last):", "KeyError: 'order_id'", "Traceback (most recent call last):"]);

    expect(logs.map((log) => log.severity)).toEqual(["", "", ""]);
  });

  it("makes a failed Lambda invocation an error, grouped by how it failed", async () => {
    const report = (id: string, status: string) =>
      `REPORT RequestId: ${id}\tDuration: 1800000.00 ms\tBilled Duration: 1800000 ms\tMemory Size: 512 MB\tMax Memory Used: 1${id.length} MB\t${status}`;
    const logs = await lambdaLogs([
      report("a-1", "Status: timeout"),
      report("b-22", "Status: timeout"),
      report("c-3", "Status: error\tError Type: Runtime.OutOfMemory"),
      report("d-4", "Init Duration: 90.00 ms"),
    ]);

    expect(logs.map((log) => log.severity)).toEqual(["ERROR", "ERROR", "ERROR", ""]);
    expect(issues(logs).map((issue) => [issue.exceptionType, issue.eventCount, issue.message])).toEqual([
      ["LambdaTimeout", 2, "reviews timed out after 1800 seconds"],
      ["Runtime.OutOfMemory", 1, "reviews stopped before it finished"],
    ]);
  });
});

describe("Firehose helpers", () => {
  it("reads the account and region from the delivery stream ARN", () => {
    expect(firehoseSource("arn:aws:firehose:us-east-1:123456789012:deliverystream/superlog-ab-logs")).toEqual({
      accountId: "123456789012",
      region: "us-east-1",
    });
    expect(firehoseSource("arn:aws:s3:::bucket")).toBeNull();
    expect(firehoseSource(undefined)).toBeNull();
  });

  it("answers with the request ID", () => {
    expect(firehoseAnswer("r-1", undefined, 5)).toEqual({ requestId: "r-1", timestamp: 5 });
    expect(firehoseAnswer("r-1", "nope", 5)).toEqual({ errorMessage: "nope", requestId: "r-1", timestamp: 5 });
  });

  it("finds levels and service names", () => {
    expect(logSeverity("2026-10-15T10:00:00Z [WARN] slow")?.text).toBe("WARN");
    expect(logSeverity('{"severity":"critical"}')?.text).toBe("FATAL");
    expect(logSeverity('{"level":50,"msg":"boom"}')?.text).toBe("ERROR");
    expect(logSeverity('{"msg":"ERROR in message"}')).toBeUndefined();
    expect(logSeverity(`{"level":"error","pad":"${"x".repeat(70_000)}"}`)?.text).toBe("ERROR");
    expect(logSeverity("START RequestId: 1")).toBeUndefined();
    expect(logSeverity("2026-10-15 10:00:00,123 - app - ERROR - [a1] - run.py:4 - boom")?.text).toBe("ERROR");
    expect(logSeverity("2026-10-15 10:00:00 - my application - Thread-1 (worker) - ERROR - boom")?.text).toBe("ERROR");
    expect(logSeverity("2026-10-15 10:00:00 | WARNING  | app.run:4 - slow")?.text).toBe("WARN");
    expect(logSeverity("2026-10-15 10:00:00 - app - INFO - last ERROR - none")?.text).toBe("INFO");
    expect(logSeverity("2026-10-15T10:00:00.000Z\ta-1\tERROR\tboom")?.text).toBe("ERROR");
    expect(logSeverity("[ERROR] boom")?.text).toBe("ERROR");
    // Text the service prints, such as source code or a report.
    expect(logSeverity("117\t    // CRITICAL: check this")).toBeUndefined();
    expect(logSeverity("| CRITICAL | src/auth.ts | 12 |")).toBeUndefined();
    expect(logSeverity("- [no-secrets] CRITICAL: never log a key")).toBeUndefined();
    expect(logGroupService("/ecs/payments-api")).toBe("payments-api");
    expect(logGroupService("/ecs/payments-api", "ecs/web/0123456789abcdef0123456789abcdef")).toBe("web");
    expect(logGroupService("/aws/rds/instance/orders-db/postgresql")).toBe("orders-db");
    expect(logGroupService("/aws/ecs/containerinsights/ResponderParis-ClusterEB0386A7-EatE0wgcbXoE/performance")).toBe("ResponderParis-Cluster");
    expect(logGroupService("ResponderParis-ApiLogs3D05D88B-d72MaarPZDKM")).toBe("ResponderParis-ApiLogs");
    expect(logGroupService("")).toBe("aws");
  });
});

describe("decodeCloudWatchLogsRecords", () => {
  function message(text: string) {
    return {
      logEvents: [{ id: "1", message: text, timestamp: 1_760_000_000_000 }],
      logGroup: "/aws/lambda/checkout",
      logStream: "stream",
      messageType: "DATA_MESSAGE",
      owner: "123456789012",
    };
  }

  it("skips a record that decompresses past the record limit", async () => {
    const request = { records: [cloudWatchRecord(message("x".repeat(4096))), cloudWatchRecord(message("small"))], requestId: "r" };

    const result = await decodeCloudWatchLogsRecords(request, { maxRecordBytes: 1024, maxTotalBytes: 1024 * 1024 });

    expect(result.skipped).toBe(1);
    expect(result.messages.map((decoded) => decoded.logEvents[0]!.message)).toEqual(["small"]);
  });

  it("skips records once the request's decompressed total is used up", async () => {
    const record = cloudWatchRecord(message("y".repeat(600)));
    const request = { records: [record, record, record], requestId: "r" };

    const result = await decodeCloudWatchLogsRecords(request, { maxRecordBytes: 1024, maxTotalBytes: 1600 });

    expect(result.messages).toHaveLength(2);
    expect(result.skipped).toBe(1);
  });

  it("skips a record with more events than one CloudWatch Logs batch holds", async () => {
    const events = Array.from({ length: 10_001 }, (_, index) => ({ id: String(index), message: "m", timestamp: 1 }));
    const record = cloudWatchRecord({ ...message("unused"), logEvents: events });

    expect(await decodeCloudWatchLogsRecords({ records: [record], requestId: "r" })).toEqual({ messages: [], skipped: 1 });
  });

  it("counts a record refused for its size against the request's total", async () => {
    const large = cloudWatchRecord(message("x".repeat(4096)));
    const small = cloudWatchRecord(message("small"));

    const result = await decodeCloudWatchLogsRecords({ records: [large, large, small], requestId: "r" }, { maxRecordBytes: 1024, maxTotalBytes: 2048 });

    expect(result).toEqual({ messages: [], skipped: 3 });
  });

  it("limits each record to 8 MiB decompressed by default", async () => {
    const large = cloudWatchRecord(message("z".repeat(9 * 1024 * 1024)));

    const result = await decodeCloudWatchLogsRecords({ records: [large], requestId: "r" });

    expect(result).toEqual({ messages: [], skipped: 1 });
  });
});

describe("cloudWatchLogsMessagesToOtlp", () => {
  it("lets other work run between messages", async () => {
    let converted = 0;
    const messages = Array.from({ length: 3 }, (_, index) => ({
      logEvents: [{ id: String(index), message: "hello", timestamp: 1 }],
      get logGroup() { converted = index + 1; return "/ecs/app"; },
      logStream: "s",
      messageType: "DATA_MESSAGE",
      owner: "123456789012",
      subscriptionFilters: [],
    }));
    let convertedWhenOtherWorkRan: number | null = null;
    setImmediate(() => { convertedWhenOtherWorkRan = converted; });

    const result = await cloudWatchLogsMessagesToOtlp(messages, null, 1);

    expect(convertedWhenOtherWorkRan).toBe(1);
    expect(result.records).toBe(3);
    expect(result.payload.resourceLogs).toHaveLength(3);
  });
});
