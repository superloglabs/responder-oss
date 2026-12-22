import { describe, expect, it } from "vitest";
import { pythonException, type RailwayLogLine, railwayLogBlocks, railwayLogsToOtlp, railwaySeverity } from "./railway-logs.js";

function line(message: string, timestamp: string, overrides: Partial<RailwayLogLine> = {}): RailwayLogLine {
  return {
    attributes: [{ key: "level", value: overrides.severity ?? "error" }],
    message,
    severity: "error",
    tags: { deploymentId: "dep-1", deploymentInstanceId: "replica-1", serviceId: "svc-api" },
    timestamp,
    ...overrides,
  };
}

describe("railwaySeverity", () => {
  it("keeps Railway's level", () => {
    expect(railwaySeverity({ message: "ready", severity: "info" })).toEqual({ number: 9, text: "INFO" });
    expect(railwaySeverity({ message: "slow", severity: "warn" })).toEqual({ number: 13, text: "WARN" });
    expect(railwaySeverity({ message: "boom", severity: "error" })).toEqual({ number: 17, text: "ERROR" });
  });

  it("lowers a stderr line that names a lower level", () => {
    expect(railwaySeverity({ message: 'INFO:     10.0.0.1:0 - "GET /health HTTP/1.1" 200 OK', severity: "error" }).text).toBe("INFO");
    expect(railwaySeverity({ message: "[2026-11-13 10:00:00,120] WARNING slow query", severity: "error" }).text).toBe("WARN");
    expect(railwaySeverity({ message: 'time=2026-11-13T10:00:00Z level=debug msg="cache hit"', severity: "error" }).text).toBe("DEBUG");
  });

  it("reads Postgres's own level after its timestamp and process ID", () => {
    expect(railwaySeverity({ message: "2026-11-19 13:01:27.463 UTC [130] LOG:  checkpoint complete: wrote 4 buffers", severity: "error" }).text)
      .toBe("INFO");
    expect(railwaySeverity({ message: "2026-11-19 13:01:27.031 UTC [130] LOG:  checkpoint starting: time", severity: "error" }).text)
      .toBe("INFO");
    expect(railwaySeverity({ message: "2026-11-19 13:05:00.100 UTC [88] postgres@railway NOTICE:  relation exists, skipping", severity: "error" }).text)
      .toBe("INFO");
    expect(railwaySeverity({ message: "2026-11-19 13:05:00.100 UTC [88] WARNING:  there is no transaction in progress", severity: "error" }).text)
      .toBe("WARN");
    expect(railwaySeverity({ message: "2026-11-19 13:05:00 UTC [88] DEBUG1:  autovacuum", severity: "error" }).text)
      .toBe("DEBUG");
  });

  it("keeps Postgres errors as errors", () => {
    expect(railwaySeverity({ message: '2026-11-19 13:05:00.100 UTC [88] ERROR:  duplicate key value violates unique constraint "users_pkey"', severity: "error" }).text)
      .toBe("ERROR");
    expect(railwaySeverity({ message: "2026-11-19 13:05:00.100 UTC [88] FATAL:  password authentication failed for user \"app\"", severity: "error" }).text)
      .toBe("ERROR");
  });

  it("keeps an error whose text only mentions a level", () => {
    expect(railwaySeverity({ message: "Information about the failed payment", severity: "error" }).text).toBe("ERROR");
    expect(railwaySeverity({ message: "ERROR: payment failed", severity: "error" }).text).toBe("ERROR");
  });

  it("reads the level a program writes after its name", () => {
    expect(railwaySeverity({ message: "s6-rc: info: service web: starting", severity: "error" }).text).toBe("INFO");
    expect(railwaySeverity({ message: "/package/admin/s6-overlay/libexec/preinit: info: /run permissions ok", severity: "error" }).text)
      .toBe("INFO");
    expect(railwaySeverity({ message: "s6-rc: warning: service runner is marked as essential", severity: "error" }).text).toBe("WARN");
    expect(railwaySeverity({ message: "KeyError: info: missing", severity: "error" }).text).toBe("ERROR");
  });
});

describe("pythonException", () => {
  it("reads the exception after the last traceback, not the lines after it", () => {
    expect(pythonException([
      "2026-11-30 12:00:04,718 ERROR app: Failed to sync invoices",
      "Traceback (most recent call last):",
      '  File "/app/client.py", line 45, in list_invoices',
      "    response = await fetch()",
      "PaymentApiError: The payment API rejected the request.",
      "The server responded with: {'ok': False}",
    ])).toEqual({ message: "The payment API rejected the request.", type: "PaymentApiError" });
  });

  it("is null without a traceback or an exception line", () => {
    expect(pythonException(["2026-11-30 12:00:04,718 ERROR app: Failed to sync invoices"])).toBeNull();
    expect(pythonException(["Traceback (most recent call last):", '  File "/app/client.py", line 45, in list_invoices'])).toBeNull();
  });
});

describe("railwayLogBlocks", () => {
  it("joins a Node stack trace into one log", () => {
    const blocks = railwayLogBlocks([
      line("    at charge (/app/dist/payments.js:10:5)", "2026-11-13T10:00:00.000000200Z"),
      line("TypeError: Cannot read properties of undefined (reading 'id')", "2026-11-13T10:00:00.000000100Z"),
      line("    at async handler (/app/dist/server.js:42:3)", "2026-11-13T10:00:00.000000300Z"),
      line("next request", "2026-11-13T10:00:01.000000000Z", { severity: "info" }),
    ]);
    expect(blocks.map((block) => block.lines)).toEqual([
      [
        "TypeError: Cannot read properties of undefined (reading 'id')",
        "    at charge (/app/dist/payments.js:10:5)",
        "    at async handler (/app/dist/server.js:42:3)",
      ],
      ["next request"],
    ]);
  });

  it("joins a chained Python traceback, ending at each exception line", () => {
    const messages = [
      "Traceback (most recent call last):",
      '  File "/app/main.py", line 3, in <module>',
      "    charge()",
      "KeyError: 'id'",
      "",
      "During handling of the above exception, another exception occurred:",
      "",
      "Traceback (most recent call last):",
      '  File "/app/main.py", line 5, in <module>',
      "RuntimeError: payment failed",
      "Worker restarted",
    ];
    const blocks = railwayLogBlocks(messages.map((message, index) =>
      line(message, `2026-11-13T10:00:00.${String(index * 1000).padStart(9, "0")}Z`)));
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.lines).toEqual(messages.slice(0, 10));
    expect(blocks[1]!.lines).toEqual(["Worker restarted"]);
  });

  it("joins a Python logging record with its message lines and traceback", () => {
    const messages = [
      "2026-11-30 12:00:04,718 ERROR billing.sync: Failed to sync invoices (error: The payment API rejected the request.",
      "The server responded with: {'ok': False, 'error': 'expired_key'}); Retrying...",
      "Traceback (most recent call last):",
      '  File "/app/.venv/lib/python3.12/site-packages/payments/client.py", line 45, in list_invoices',
      "    response = await self.api_call(\"invoices.list\")",
      "payments.errors.PaymentApiError: The payment API rejected the request. (url: https://payments.example/v1/invoices)",
      "The server responded with: {'ok': False, 'error': 'expired_key'}",
      "2026-11-30 12:00:09,239 WARNING billing.sync: retrying in 5s",
    ];
    const blocks = railwayLogBlocks(messages.map((message, index) =>
      line(message, `2026-11-30T12:00:05.${String(index * 5000).padStart(9, "0")}Z`)));
    expect(blocks.map((block) => [block.severity.text, block.lines])).toEqual([
      ["ERROR", messages.slice(0, 7)],
      ["WARN", messages.slice(7)],
    ]);
    const [request] = railwayLogsToOtlp(blocks, { environmentId: "env", services: {} });
    expect(request!.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes).toEqual(expect.arrayContaining([
      { key: "exception.type", value: { stringValue: "payments.errors.PaymentApiError" } },
      { key: "exception.message", value: { stringValue: "The payment API rejected the request. (url: https://payments.example/v1/invoices)" } },
    ]));
  });

  it("keeps a record's lines together when Railway stamps them out of order", () => {
    // Railway stamps one write's lines in chunks whose stamps interleave, so
    // a record's exception and frames can be stamped before its traceback's
    // start. Lines are joined in stamp order, whatever order they come in.
    const header = "2026-11-30 12:02:52,010 ERROR reports.export: Export failed";
    const exception = "ExportError: the storage bucket is read-only";
    const innerFrame = '  File "/app/reports/storage.py", line 351, in write_file';
    const start = "Traceback (most recent call last):";
    const outerFrame = '  File "/app/reports/export.py", line 108, in export_report';
    const next = "2026-11-30 12:02:52,028 ERROR reports.export: Export failed";
    const blocks = railwayLogBlocks([
      line(start, "2026-11-30T12:02:52.000002600Z"),
      line(next, "2026-11-30T12:02:52.000004000Z"),
      line(exception, "2026-11-30T12:02:52.000001300Z"),
      line(header, "2026-11-30T12:02:52.000001000Z"),
      line(outerFrame, "2026-11-30T12:02:52.000002700Z"),
      line(innerFrame, "2026-11-30T12:02:52.000001400Z"),
    ]);
    expect(blocks.map((block) => block.lines)).toEqual([
      [header, exception, innerFrame, start, outerFrame],
      [next],
    ]);
  });

  it("keeps a line with its own lower level out of an error record", () => {
    const blocks = railwayLogBlocks([
      line("2026-11-30 12:00:00,000 ERROR app: sync failed", "2026-11-30T12:00:00.000000100Z"),
      line("The server responded with: 401", "2026-11-30T12:00:00.000000200Z"),
      line("worker restarted", "2026-11-30T12:00:00.000000300Z", { severity: "info" }),
    ]);
    expect(blocks.map((block) => [block.severity.text, block.lines.length])).toEqual([["ERROR", 2], ["INFO", 1]]);
  });

  it("keeps an indented line with its own lower level out of an error block", () => {
    const blocks = railwayLogBlocks([
      line("TypeError: boom", "2026-11-30T12:00:00.000000100Z"),
      line("    at charge (/app/dist/payments.js:10:5)", "2026-11-30T12:00:00.000000200Z"),
      line("    queue drained", "2026-11-30T12:00:00.000000300Z", { severity: "info" }),
    ]);
    expect(blocks.map((block) => [block.severity.text, block.lines.length])).toEqual([["ERROR", 2], ["INFO", 1]]);
  });

  it("starts a record at any level, and not at an exception that names a level", () => {
    const blocks = railwayLogBlocks([
      line("2026-11-30 12:00:00,000 ERROR app: sync failed", "2026-11-30T12:00:00.000000100Z"),
      line("KeyError: info: missing", "2026-11-30T12:00:00.000000200Z"),
      line("app: error: cannot open socket", "2026-11-30T12:00:00.000000300Z"),
      line("panic: runtime error: index out of range", "2026-11-30T12:00:00.000000400Z"),
    ]);
    expect(blocks.map((block) => block.lines)).toEqual([
      ["2026-11-30 12:00:00,000 ERROR app: sync failed", "KeyError: info: missing"],
      ["app: error: cannot open socket"],
      ["panic: runtime error: index out of range"],
    ]);
  });

  it("does not take a level-prefixed record for a traceback's exception", () => {
    const blocks = railwayLogBlocks([
      line("Traceback (most recent call last):", "2026-11-30T12:00:00.000000100Z"),
      line('  File "/app/main.py", line 3, in <module>', "2026-11-30T12:00:00.000000200Z"),
      line('INFO:     10.0.0.1:0 - "GET /health HTTP/1.1" 200 OK', "2026-11-30T12:00:00.000000300Z"),
    ]);
    expect(blocks.map((block) => block.lines.length)).toEqual([2, 1]);
  });

  it("keeps a record below error level to its traceback, so a later error stays its own", () => {
    const blocks = railwayLogBlocks([
      line("2026-11-30 12:00:00,000 WARNING app: retrying", "2026-11-30T12:00:00.000000100Z"),
      line("Traceback (most recent call last):", "2026-11-30T12:00:00.000000200Z"),
      line('  File "/app/main.py", line 3, in <module>', "2026-11-30T12:00:00.000000300Z"),
      line("TimeoutError: timed out", "2026-11-30T12:00:00.000000400Z"),
      line("Error: payment failed", "2026-11-30T12:00:00.000000500Z"),
    ]);
    expect(blocks.map((block) => [block.severity.text, block.lines.length])).toEqual([["WARN", 4], ["ERROR", 1]]);
  });

  it("ends a traceback at an exception that reads like a record's level", () => {
    const blocks = railwayLogBlocks([
      line("Traceback (most recent call last):", "2026-11-30T12:00:00.000000100Z"),
      line('  File "/app/main.py", line 3, in <module>', "2026-11-30T12:00:00.000000200Z"),
      line("Error: invalid input", "2026-11-30T12:00:00.000000300Z"),
      // The traceback has ended, so a later exception line is not its end.
      line("RuntimeError: worker stopped", "2026-11-30T12:00:00.000000400Z"),
    ]);
    expect(blocks.map((block) => block.lines.length)).toEqual([3, 1]);
  });

  it("joins a Postgres error's detail, hint, and statement lines", () => {
    const blocks = railwayLogBlocks([
      line('2026-11-19 13:05:00.100 UTC [88] ERROR:  duplicate key value violates unique constraint "users_pkey"', "2026-11-19T13:05:00.100000100Z"),
      line("2026-11-19 13:05:00.100 UTC [88] DETAIL:  Key (id)=(7) already exists.", "2026-11-19T13:05:00.100000200Z"),
      line("2026-11-19 13:05:00.100 UTC [88] STATEMENT:  INSERT INTO users (id) VALUES (7)", "2026-11-19T13:05:00.100000300Z"),
      line("2026-11-19 13:05:01.000 UTC [130] LOG:  checkpoint starting: time", "2026-11-19T13:05:01.000000000Z"),
    ]);
    expect(blocks.map((block) => [block.severity.text, block.lines.length])).toEqual([["ERROR", 3], ["INFO", 1]]);
  });

  it("joins a Postgres detail line to the error of the same process when processes interleave", () => {
    const blocks = railwayLogBlocks([
      line('2026-11-19 13:05:00.100 UTC [88] ERROR:  duplicate key value violates unique constraint "users_pkey"', "2026-11-19T13:05:00.100000100Z"),
      line("2026-11-19 13:05:00.100 UTC [130] LOG:  checkpoint starting: time", "2026-11-19T13:05:00.100000150Z"),
      line("2026-11-19 13:05:00.100 UTC [88] DETAIL:  Key (id)=(7) already exists.", "2026-11-19T13:05:00.100000200Z"),
      line("2026-11-19 13:05:00.100 UTC [88] STATEMENT:  INSERT INTO users (id)", "2026-11-19T13:05:00.100000300Z"),
      line("\tVALUES (7)", "2026-11-19T13:05:00.100000400Z"),
    ]);
    expect(blocks.map((block) => [block.severity.text, block.lines])).toEqual([
      ["ERROR", [
        '2026-11-19 13:05:00.100 UTC [88] ERROR:  duplicate key value violates unique constraint "users_pkey"',
        "2026-11-19 13:05:00.100 UTC [88] DETAIL:  Key (id)=(7) already exists.",
        "2026-11-19 13:05:00.100 UTC [88] STATEMENT:  INSERT INTO users (id)",
        "\tVALUES (7)",
      ]],
      ["INFO", ["2026-11-19 13:05:00.100 UTC [130] LOG:  checkpoint starting: time"]],
    ]);
  });

  it("leaves out Railway's own build logs", () => {
    // Railway's builder writes into the environment's logs with a build ID
    // as both service and deployment, and no replica.
    const build = { deploymentId: "4c83fd3e-81a3-58f5-b877-149e98c07d99", serviceId: "4c83fd3e-81a3-58f5-b877-149e98c07d99" };
    const blocks = railwayLogBlocks([
      line("CDI setup error /etc/buildkit/cdi: failed to monitor for changes: no such file or directory", "2026-11-19T13:00:00Z", { tags: build }),
      line("2026/11/19 13:01:19 traces export: rpc error: code = DeadlineExceeded desc = context deadline exceeded", "2026-11-19T13:01:19Z", { tags: build }),
      line("Error: payment failed", "2026-11-19T13:02:00Z"),
    ]);
    expect(blocks.map((block) => block.lines)).toEqual([["Error: payment failed"]]);
  });

  it("keeps lines from different replicas apart", () => {
    const blocks = railwayLogBlocks([
      line("Error: one", "2026-11-13T10:00:00.000000100Z"),
      line("    at a (/app/a.js:1:1)", "2026-11-13T10:00:00.000000200Z", {
        tags: { deploymentInstanceId: "replica-2", serviceId: "svc-api" },
      }),
    ]);
    expect(blocks.map((block) => block.lines.length)).toEqual([1, 1]);
  });

  it("does not join a line written long after the last one", () => {
    const blocks = railwayLogBlocks([
      line("Error: one", "2026-11-13T10:00:00Z"),
      line("    indented later", "2026-11-13T10:00:05Z"),
    ]);
    expect(blocks).toHaveLength(2);
  });
});

describe("railwayLogsToOtlp", () => {
  it("groups logs by service with Railway resource attributes", () => {
    const blocks = railwayLogBlocks([
      line("TypeError: boom", "2026-11-13T10:00:00.000000100Z"),
      line("    at charge (/app/dist/payments.js:10:5)", "2026-11-13T10:00:00.000000200Z"),
      line("ready", "2026-11-13T10:00:02Z", {
        attributes: [{ key: "level", value: "info" }, { key: "requestId", value: "req-1" }],
        severity: "info",
        tags: { deploymentId: "dep-2", deploymentInstanceId: "replica-9", serviceId: "svc-worker" },
      }),
    ]);
    const [request] = railwayLogsToOtlp(blocks, {
      environmentId: "env-prod",
      environmentName: "production",
      projectId: "project-1",
      projectName: "shop",
      services: { "svc-api": "api" },
    }, { now: new Date("2026-11-13T10:01:00Z") });

    expect(request!.resourceLogs).toHaveLength(2);
    const [api, worker] = request!.resourceLogs;
    expect(api!.resource.attributes).toEqual(expect.arrayContaining([
      { key: "service.name", value: { stringValue: "api" } },
      { key: "telemetry.source", value: { stringValue: "railway" } },
      { key: "deployment.environment.name", value: { stringValue: "production" } },
      { key: "railway.project_name", value: { stringValue: "shop" } },
    ]));
    const record = api!.scopeLogs[0]!.logRecords[0]!;
    expect(record).toMatchObject({
      body: { stringValue: "TypeError: boom\n    at charge (/app/dist/payments.js:10:5)" },
      severityNumber: 17,
      severityText: "ERROR",
      timeUnixNano: "1794564000000000100",
    });
    expect(record.attributes).toEqual(expect.arrayContaining([
      { key: "exception.type", value: { stringValue: "TypeError" } },
      { key: "exception.message", value: { stringValue: "boom" } },
      { key: "railway.deployment_id", value: { stringValue: "dep-1" } },
    ]));
    // A service whose name is not known yet keeps its ID.
    expect(worker!.resource.attributes).toContainEqual({ key: "service.name", value: { stringValue: "svc-worker" } });
    expect(worker!.scopeLogs[0]!.logRecords[0]!.attributes).toContainEqual({ key: "requestId", value: { stringValue: "req-1" } });
  });

  it("splits large reads into batches", () => {
    const blocks = railwayLogBlocks(Array.from({ length: 5 }, (_, index) =>
      line(`line ${index}`, `2026-11-13T10:00:0${index}Z`, { severity: "info" })));
    expect(railwayLogsToOtlp(blocks, { environmentId: "env", services: {} }, { batch: 2 })).toHaveLength(3);
  });
});
