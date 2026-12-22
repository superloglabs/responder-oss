import { describe, expect, it } from "vitest";
import { fingerprint, fingerprintLog } from "../fingerprint.js";
import type { OtlpKeyValue } from "./otlp-json.js";
import {
  ingestKeyFromSentryKey,
  parseSentryEnvelope,
  sentryDsn,
  sentryEnvelopeToOtlp,
  sentryKeyFromAuthHeader,
  sentryPublicKey,
  sentryStacktrace,
  sentryTimeToNanos,
} from "./sentry-envelope.js";

const token = "sl_ingest_Ab-c_12";
const nowMs = 1_765_000_000_000;
const traceId = "0af7651916cd43dd8448eb211c80319c";

function envelope(header: Record<string, unknown>, ...items: Array<[Record<string, unknown>, unknown]>): Buffer {
  const lines = [JSON.stringify(header)];
  for (const [itemHeader, payload] of items) {
    lines.push(JSON.stringify(itemHeader), typeof payload === "string" ? payload : JSON.stringify(payload));
  }
  return Buffer.from(`${lines.join("\n")}\n`);
}

function values(list: OtlpKeyValue[]): Record<string, unknown> {
  return Object.fromEntries(list.map(({ key, value }) => [key, Object.values(value)[0]]));
}

const nodeError = {
  contexts: { trace: { span_id: "b7ad6b7169203331", trace_id: traceId } },
  environment: "production",
  event_id: "9ec79c33ec9942ab8353589fcb2e04dc",
  exception: {
    values: [
      { type: "Error", value: "connect ECONNREFUSED" },
      {
        mechanism: { handled: false, type: "onunhandledrejection" },
        stacktrace: {
          frames: [
            { abs_path: "/app/node_modules/express/lib/router.js", colno: 5, function: "handle", lineno: 284 },
            { abs_path: "/app/src/orders.ts", colno: 11, function: "loadOrder", lineno: 42 },
          ],
        },
        type: "OrderError",
        value: "Could not load order",
      },
    ],
  },
  level: "error",
  platform: "node",
  release: "checkout@1.4.2",
  sdk: { name: "sentry.javascript.node", version: "10.69.0" },
  server_name: "web-1",
  tags: { region: "eu" },
  timestamp: 1_765_000_000.25,
  user: { email: "someone@example.com", id: "user-7" },
};

describe("Sentry envelopes", () => {
  it("reads items with and without a length, and blank lines between them", () => {
    const attachment = "line one\nline two";
    const body = Buffer.concat([
      Buffer.from(`{"event_id":"abc"}\n`),
      Buffer.from(`{"type":"attachment","length":${Buffer.byteLength(attachment)}}\n${attachment}\n\n`),
      Buffer.from(`{"type":"event"}\n{"message":"hi"}`),
    ]);

    const parsed = parseSentryEnvelope(body);

    expect(parsed.header).toEqual({ event_id: "abc" });
    expect(parsed.items.map((item) => [item.header.type, item.payload.toString()])).toEqual([
      ["attachment", attachment],
      ["event", `{"message":"hi"}`],
    ]);
  });

  it("refuses an empty envelope, a header that is not JSON, and an item past the end", () => {
    expect(() => parseSentryEnvelope(Buffer.alloc(0))).toThrow("empty");
    expect(() => parseSentryEnvelope(Buffer.from("nope\n"))).toThrow("not JSON");
    expect(() => parseSentryEnvelope(Buffer.from(`{}\n{"type":"event","length":99}\n{}`))).toThrow("shorter");
  });

  it("turns an error event into an error log with the raised exception", () => {
    const otlp = sentryEnvelopeToOtlp(
      parseSentryEnvelope(envelope({ event_id: nodeError.event_id }, [{ type: "event" }, nodeError])),
      { nowMs },
    );

    expect(otlp.traces.resourceSpans).toEqual([]);
    const [resourceLogs] = otlp.logs.resourceLogs;
    expect(values(resourceLogs!.resource.attributes)).toEqual({
      "deployment.environment.name": "production",
      "host.name": "web-1",
      "service.name": "checkout",
      "service.version": "1.4.2",
      "telemetry.sdk.name": "sentry.javascript.node",
      "telemetry.sdk.version": "10.69.0",
      "telemetry.source": "sentry",
    });
    const record = resourceLogs!.scopeLogs[0]!.logRecords[0]!;
    expect(record).toMatchObject({
      body: { stringValue: "OrderError: Could not load order" },
      severityNumber: 17,
      severityText: "ERROR",
      spanId: "b7ad6b7169203331",
      timeUnixNano: "1765000000250000000",
      traceId,
    });
    const attrs = values(record.attributes);
    expect(attrs).toMatchObject({
      "exception.handled": false,
      "exception.mechanism": "onunhandledrejection",
      "exception.message": "Could not load order",
      "exception.type": "OrderError",
      "sentry.event_id": nodeError.event_id,
      "sentry.tag.region": "eu",
      "user.id": "user-7",
    });
    expect(attrs["exception.stacktrace"]).toBe([
      "OrderError: Could not load order",
      "    at loadOrder (/app/src/orders.ts:42:11)",
      "    at handle (/app/node_modules/express/lib/router.js:284:5)",
    ].join("\n"));
    expect(JSON.stringify(record)).not.toContain("someone@example.com");
  });

  it("writes stacks the fingerprinter reads, for JavaScript and Python", () => {
    const js = sentryStacktrace(nodeError.exception.values[1]!, "node");
    expect(fingerprint({ message: "Could not load order", stacktrace: js, type: "OrderError" }).normalizedFrames)
      .toContain("loadOrder@app/src/orders.ts");

    const python = sentryStacktrace({
      stacktrace: {
        frames: [
          { abs_path: "/srv/app/main.py", context_line: "    run()", function: "<module>", lineno: 3 },
          { abs_path: "/srv/app/jobs.py", function: "run", lineno: 17 },
        ],
      },
      type: "KeyError",
      value: "'order'",
    }, "python");
    expect(python).toBe([
      "Traceback (most recent call last):",
      '  File "/srv/app/main.py", line 3, in <module>',
      "    run()",
      '  File "/srv/app/jobs.py", line 17, in run',
      "KeyError: 'order'",
    ].join("\n"));
    expect(fingerprintLog({ body: "", exceptionType: "KeyError", message: "'order'", service: "jobs", severity: "ERROR", stacktrace: python }).normalizedFrames)
      .toContain("run@app/jobs.py");
  });

  it("keeps a message event's level and text, and the browser files' debug IDs", () => {
    const otlp = sentryEnvelopeToOtlp(parseSentryEnvelope(envelope({}, [{ type: "event" }, {
      debug_meta: { images: [{ code_file: "https://shop.example/assets/app-1a2b.js", debug_id: "3B7A1C2D-1111-4222-8333-944455556666", type: "sourcemap" }] },
      level: "warning",
      logentry: { formatted: "Cart is stale", message: "Cart is %s" },
      platform: "javascript",
      sdk: { name: "sentry.javascript.react" },
    }])), { defaultService: "storefront", nowMs });

    const resource = values(otlp.logs.resourceLogs[0]!.resource.attributes);
    expect(resource["service.name"]).toBe("storefront");
    const record = otlp.logs.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
    expect(record).toMatchObject({ body: { stringValue: "Cart is stale" }, severityNumber: 13, severityText: "WARN", timeUnixNano: `${nowMs}000000` });
    expect(values(record.attributes)["app.debug_ids"]).toBe(JSON.stringify({ "https://shop.example/assets/app-1a2b.js": "3b7a1c2d-1111-4222-8333-944455556666" }));
  });

  it("names the service from a tag first, then the DSN, the release, and the SDK", () => {
    const service = (event: Record<string, unknown>, defaultService?: string) => values(
      sentryEnvelopeToOtlp(parseSentryEnvelope(envelope({}, [{ type: "event" }, event])), { defaultService, nowMs })
        .logs.resourceLogs[0]!.resource.attributes,
    )["service.name"];

    expect(service({ release: "checkout@1.0.0", tags: { service: "billing" } }, "dsn-service")).toBe("billing");
    expect(service({ release: "checkout@1.0.0" }, "dsn-service")).toBe("dsn-service");
    expect(service({ release: "@acme/checkout@1.0.0" })).toBe("@acme/checkout");
    expect(service({ release: "4f1c2e9", sdk: { name: "sentry.python.django" } })).toBe("sentry-python-django");
  });

  it("turns a transaction into its root span and child spans", () => {
    const otlp = sentryEnvelopeToOtlp(parseSentryEnvelope(envelope({}, [{ type: "transaction" }, {
      contexts: {
        trace: {
          data: { "http.response.status_code": 500, "otel.kind": "SERVER", "url.path": "/orders/7" },
          op: "http.server",
          span_id: "1111111111111111",
          status: "internal_error",
          trace_id: traceId,
        },
      },
      release: "checkout@1.4.2",
      spans: [
        { data: { "db.system": "postgresql" }, description: "SELECT * FROM orders", op: "db", span_id: "2222222222222222", start_timestamp: 1_765_000_000.1, timestamp: 1_765_000_000.2 },
        { description: "no id", op: "function" },
      ],
      start_timestamp: 1_765_000_000,
      timestamp: 1_765_000_000.5,
      transaction: "GET /orders/:id",
      type: "transaction",
    }])), { nowMs });

    expect(otlp.logs.resourceLogs).toEqual([]);
    const [root, query, ...rest] = otlp.traces.resourceSpans[0]!.scopeSpans[0]!.spans;
    expect(rest).toEqual([]);
    expect(root).toMatchObject({
      endTimeUnixNano: "1765000000500000000",
      kind: 2,
      name: "GET /orders/:id",
      spanId: "1111111111111111",
      startTimeUnixNano: "1765000000000000000",
      status: { code: 2, message: "internal_error" },
      traceId,
    });
    expect(root!.parentSpanId).toBeUndefined();
    expect(values(root!.attributes)).toMatchObject({ "http.response.status_code": "500", "sentry.op": "http.server", "url.path": "/orders/7" });
    expect(values(root!.attributes)["otel.kind"]).toBeUndefined();
    expect(query).toMatchObject({
      kind: 3,
      name: "SELECT * FROM orders",
      parentSpanId: "1111111111111111",
      spanId: "2222222222222222",
      status: { code: 0 },
      traceId,
    });
  });

  it("turns Sentry logs and streamed spans into logs and spans", () => {
    const otlp = sentryEnvelopeToOtlp(parseSentryEnvelope(envelope(
      { sdk: { name: "sentry.javascript.node", version: "10.69.0" }, trace: { environment: "staging", release: "api@2.0.0" } },
      [{ content_type: "application/vnd.sentry.items.log+json", item_count: 1, type: "log" }, {
        items: [{
          attributes: { "order.id": { type: "integer", value: 7 }, "sentry.release": { type: "string", value: "api@2.0.1" } },
          body: "Order failed",
          level: "error",
          severity_number: 17,
          timestamp: 1_765_000_001.5,
          trace_id: traceId,
        }],
      }],
      [{ content_type: "application/vnd.sentry.items.span.v2+json", type: "span" }, {
        items: [{
          attributes: { "sentry.op": { type: "string", value: "http.client" }, "url.full": { type: "string", value: "https://api.example/v1" } },
          end_timestamp: 1_765_000_002,
          name: "GET https://api.example/v1",
          span_id: "3333333333333333",
          start_timestamp: 1_765_000_001,
          status: "error",
          trace_id: traceId,
        }],
      }],
    )), { nowMs });

    const log = otlp.logs.resourceLogs[0]!;
    expect(values(log.resource.attributes)).toMatchObject({ "deployment.environment.name": "staging", "service.name": "api", "service.version": "2.0.1" });
    expect(log.scopeLogs[0]!.logRecords[0]).toMatchObject({
      body: { stringValue: "Order failed" },
      severityNumber: 17,
      timeUnixNano: "1765000001500000000",
      traceId,
    });
    expect(values(log.scopeLogs[0]!.logRecords[0]!.attributes)).toEqual({ "order.id": "7" });

    const spans = otlp.traces.resourceSpans[0]!;
    expect(values(spans.resource.attributes)["service.version"]).toBe("2.0.0");
    expect(spans.scopeSpans[0]!.spans[0]).toMatchObject({ kind: 3, name: "GET https://api.example/v1", status: { code: 2, message: "error" } });
  });

  it("drops items it does not store or cannot read", () => {
    const otlp = sentryEnvelopeToOtlp(parseSentryEnvelope(envelope({},
      [{ type: "session" }, { status: "ok" }],
      [{ type: "client_report" }, { discarded_events: [] }],
      [{ type: "event" }, "not json"],
    )), { nowMs });

    expect(otlp.dropped).toBe(3);
    expect(otlp.logs.resourceLogs).toEqual([]);
  });

  it("reads Sentry times as seconds or as RFC 3339 text", () => {
    expect(sentryTimeToNanos(1_765_000_000.123456)).toBe("1765000000123456000");
    expect(sentryTimeToNanos("1765000000.5")).toBe("1765000000500000000");
    expect(sentryTimeToNanos("2025-12-06T05:46:40.5")).toBe("1765000000500000000");
    expect(sentryTimeToNanos("2025-12-06T05:46:40Z")).toBe("1765000000000000000");
    expect(sentryTimeToNanos(0)).toBe("0");
    expect(sentryTimeToNanos(undefined)).toBeNull();
    expect(sentryTimeToNanos("yesterday")).toBeNull();
  });

  it("falls back to error for an event level it does not know, including inherited names", () => {
    for (const level of ["constructor", "toString", "loud"]) {
      const record = sentryEnvelopeToOtlp(parseSentryEnvelope(envelope({}, [{ type: "event" }, { level, message: "x" }])), { nowMs })
        .logs.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
      expect([record.severityNumber, record.severityText]).toEqual([17, "ERROR"]);
    }
    const log = sentryEnvelopeToOtlp(parseSentryEnvelope(envelope({}, [{ type: "log" }, { items: [{ body: "x", level: "__proto__" }] }])), { nowMs })
      .logs.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
    expect([log.severityNumber, log.severityText]).toEqual([9, "INFO"]);
  });
});

describe("Superlog DSNs", () => {
  it("carries the ingest key in hex and names an optional service", () => {
    expect(sentryPublicKey(token)).toMatch(/^\w+$/u);
    expect(sentryDsn("https://superlog.sh", token)).toBe(`https://${sentryPublicKey(token)}@superlog.sh/api/ingest/sentry/1`);
    expect(sentryDsn("https://us.superlog.sh/", token, "checkout")).toBe(`https://${sentryPublicKey(token)}@us.superlog.sh/api/ingest/sentry/checkout/1`);
  });

  it("refuses a service name the ingest route would not accept", () => {
    expect(() => sentryDsn("https://superlog.sh", token, "check out")).toThrow("service");
    expect(() => sentryDsn("https://superlog.sh", token, "a/b")).toThrow("service");
  });

  it("reads the key back from hex, and takes any other key as it is", () => {
    expect(ingestKeyFromSentryKey(sentryPublicKey(token))).toBe(token);
    expect(ingestKeyFromSentryKey(token)).toBe(token);
    expect(ingestKeyFromSentryKey("abcdef")).toBe("abcdef");
  });

  it("reads the key from an X-Sentry-Auth header", () => {
    expect(sentryKeyFromAuthHeader("Sentry sentry_key=abc123, sentry_version=7, sentry_client=sentry.python/2.0")).toBe("abc123");
    expect(sentryKeyFromAuthHeader("Sentry sentry_version=7")).toBeNull();
    expect(sentryKeyFromAuthHeader(null)).toBeNull();
  });
});
