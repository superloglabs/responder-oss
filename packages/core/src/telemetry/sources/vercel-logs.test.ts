import { describe, expect, it } from "vitest";
import { parseVercelLogs, vercelLogsToOtlp } from "./vercel-logs.js";

const record = {
  deploymentId: "dpl_1",
  environment: "production",
  host: "shop.vercel.app",
  id: "log_1",
  level: "error",
  message: "Payment failed",
  projectId: "prj_1",
  projectName: "shop",
  proxy: { clientIp: "203.0.113.4", method: "POST", path: "/api/pay", statusCode: 500, userAgent: ["curl/8"] },
  source: "lambda",
  spanId: "00F067AA0BA902B7",
  timestamp: 1_760_000_000_123,
  traceId: "4BF92F3577B34DA6A3CE929D0E0E4736",
};

describe("parseVercelLogs", () => {
  it("refuses a delivery with more records than a drain sends at once", () => {
    const body = "{}\n".repeat(50_001);

    expect(() => parseVercelLogs(body, "application/x-ndjson")).toThrow("Too many");
    expect(() => parseVercelLogs(`[${Array(50_001).fill("{}").join(",")}]`, "application/json")).toThrow("Too many");
    expect(parseVercelLogs(`${"{}\n\n".repeat(50_000)}`, "application/x-ndjson")).toHaveLength(50_000);
  });

  it("reads an array, one record, or NDJSON", () => {
    expect(parseVercelLogs(JSON.stringify([record, record]), "application/json")).toHaveLength(2);
    expect(parseVercelLogs(JSON.stringify(record), "application/json")).toHaveLength(1);
    expect(parseVercelLogs(`${JSON.stringify(record)}\n\n${JSON.stringify(record)}\n`, "application/x-ndjson")).toHaveLength(2);
    expect(parseVercelLogs("  ", "application/json")).toEqual([]);
  });

  it("rejects records that are not objects", () => {
    expect(() => parseVercelLogs("[1]", "application/json")).toThrow("Invalid Vercel log record");
  });
});

describe("vercelLogsToOtlp", () => {
  it("maps a record to an OTLP log with its project as the service", () => {
    const payload = vercelLogsToOtlp([record], "key-1");
    const resource = payload.resourceLogs[0]!;
    const log = resource.scopeLogs[0]!.logRecords[0]!;

    expect(resource.resource.attributes).toEqual(expect.arrayContaining([
      { key: "service.name", value: { stringValue: "shop" } },
      { key: "telemetry.source", value: { stringValue: "vercel" } },
      { key: "deployment.environment.name", value: { stringValue: "production" } },
      { key: "vercel.drain_key_id", value: { stringValue: "key-1" } },
    ]));
    expect(log).toMatchObject({
      body: { stringValue: "Payment failed" },
      severityNumber: 17,
      severityText: "ERROR",
      spanId: "00f067aa0ba902b7",
      timeUnixNano: "1760000000123000000",
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    });
    expect(log.attributes).toEqual(expect.arrayContaining([
      { key: "http.request.method", value: { stringValue: "POST" } },
      { key: "vercel.proxy.status_code", value: { intValue: "500" } },
      { key: "user_agent.original", value: { stringValue: "curl/8" } },
    ]));
  });

  it("groups records from the same project and host", () => {
    const other = { ...record, host: "admin.vercel.app", projectName: "admin" };
    const payload = vercelLogsToOtlp([record, other, record], "key-1");

    expect(payload.resourceLogs).toHaveLength(2);
    expect(payload.resourceLogs[0]!.scopeLogs[0]!.logRecords).toHaveLength(2);
  });

  describe("severity", () => {
    function severityOf(fields: Record<string, unknown>) {
      const log = vercelLogsToOtlp([{ ...record, ...fields }], "key-1").resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
      return [log.severityNumber, log.severityText];
    }

    it("takes the level a JSON line names over the stream's", () => {
      expect(severityOf({ level: "info", message: '{"level":"error","msg":"Could not post the alert"}' })).toEqual([17, "ERROR"]);
      expect(severityOf({ level: "info", message: ' {"severity":"WARNING","message":"slow"}\n' })).toEqual([13, "WARN"]);
      expect(severityOf({ level: "error", message: '{"level":"info","message":"started"}' })).toEqual([9, "INFO"]);
      expect(severityOf({ level: "info", message: '{"level":60,"msg":"crashed"}' })).toEqual([21, "FATAL"]);
      expect(severityOf({ level: "error", message: '{"level":30,"msg":"ok"}' })).toEqual([9, "INFO"]);
    });

    it("keeps the stream's level when the line names none it knows", () => {
      expect(severityOf({ level: "info", message: "level: error in plain text" })).toEqual([9, "INFO"]);
      expect(severityOf({ level: "error", message: '{"msg":"no level"}' })).toEqual([17, "ERROR"]);
      expect(severityOf({ level: "info", message: '{"level":"loud"}' })).toEqual([9, "INFO"]);
      expect(severityOf({ level: "info", message: '{"level":"__proto__"}' })).toEqual([9, "INFO"]);
      expect(severityOf({ level: "info", message: '{"level":"notice","severity":"ERROR"}' })).toEqual([17, "ERROR"]);
      expect(severityOf({ level: "info", message: '{"level":"error"' })).toEqual([9, "INFO"]);
      expect(severityOf({ level: "info", message: '["level","error"]' })).toEqual([9, "INFO"]);
      expect(severityOf({ level: "info", message: `{"level":"error","pad":"${"x".repeat(70_000)}"}` })).toEqual([9, "INFO"]);
      expect(severityOf({ level: undefined, message: { level: "error" } })).toEqual([0, ""]);
    });
  });
});
