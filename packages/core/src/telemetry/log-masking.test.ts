import { gzipSync } from "node:zlib";
import type { AnyValue, AnyValueMap } from "@opentelemetry/api-logs";
import { ProtobufLogsSerializer } from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { describe, expect, it } from "vitest";
import {
  compileLogMasking,
  isSensitiveKey,
  type LogMaskingConfig,
  logMaskingConfigSchema,
  LogMaskingError,
  maskOtlpLogsBody,
  maskOtlpLogsJson,
  maskOtlpLogsJsonInTurns,
  patternProblem,
} from "./log-masking.js";
import { OtlpProtobufError, rewriteOtlpLogsProtobuf } from "./otlp-logs-protobuf.js";

function masker(config: Partial<LogMaskingConfig>) {
  const compiled = compileLogMasking({ detectors: [], rules: [], ...config });
  if (!compiled) throw new Error("expected a masker");
  return compiled;
}

const ruleId = "7d0c3c43-8c39-4d8a-9a4c-0d6d1f0b8e11";

type Log = { attributes?: AnyValueMap; body: AnyValue };

// Encodes logs the way the OpenTelemetry JavaScript SDK sends them.
function protobufLogs(
  logs: Log[],
  resource: AnyValueMap = { "service.name": "checkout" },
  scopeAttributes?: AnyValueMap,
): Uint8Array {
  const exporter = new InMemoryLogRecordExporter();
  const provider = new LoggerProvider({
    processors: [new SimpleLogRecordProcessor({ exporter })],
    resource: resourceFromAttributes(resource as Record<string, string>),
  });
  const logger = provider.getLogger("test-scope", "1.0.0", scopeAttributes ? { attributes: scopeAttributes } : undefined);
  for (const log of logs) logger.emit({ attributes: log.attributes, body: log.body, observedTimestamp: 1_700_000_000_001, timestamp: 1_700_000_000_000 });
  const encoded = ProtobufLogsSerializer.serializeRequest(exporter.getFinishedLogRecords());
  if (!encoded) throw new Error("serialize failed");
  return encoded;
}

describe("detectors", () => {
  it("masks email addresses", () => {
    expect(masker({ detectors: ["email"] }).text("sent to jane.doe+x@mail.example.co.uk today"))
      .toBe("sent to [EMAIL] today");
  });

  it("masks card numbers that pass the Luhn check and keeps other numbers", () => {
    const mask = masker({ detectors: ["credit_card"] });
    expect(mask.text("card 4242 4242 4242 4242 ok")).toBe("card [CARD] ok");
    expect(mask.text("card 4242-4242-4242-4242")).toBe("card [CARD]");
    // Thirteen digits, the shortest card number.
    expect(mask.text("card 4222222222222")).toBe("card [CARD]");
    expect(mask.text("order 4242424242424241")).toBe("order 4242424242424241");
    expect(mask.text("ts 1700000000000")).toBe("ts 1700000000000");
    // Passes the Luhn check but no card starts with 17.
    expect(mask.text("ts 1700000000004")).toBe("ts 1700000000004");
    // JCB.
    expect(mask.text("card 3530111333300000")).toBe("card [CARD]");
    // Digit groups around the card are kept.
    expect(mask.text("card 4242 4242 4242 4242 123")).toBe("card [CARD] 123");
    expect(mask.text("ref 12 4242-4242-4242-4242")).toBe("ref 12 [CARD]");
  });

  it("masks IPv4 and IPv6 addresses but not times or scope operators", () => {
    const mask = masker({ detectors: ["ip_address"] });
    expect(mask.text("from 203.0.113.9 via 2001:db8::1")).toBe("from [IP] via [IP]");
    expect(mask.text("loopback ::1 and fe80::1ff:fe23:4567:890a")).toBe("loopback [IP] and [IP]");
    expect(mask.text("at 12:30:45 in Foo::bar, v1.2.3")).toBe("at 12:30:45 in Foo::bar, v1.2.3");
    expect(mask.text("999.1.1.1")).toBe("999.1.1.1");
  });

  it("masks JWTs", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    expect(masker({ detectors: ["jwt"] }).text(`token=${jwt};`)).toBe("token=[JWT];");
    // A JWT with empty claims, {}.
    expect(masker({ detectors: ["jwt"] }).text("t eyJhbGciOiJIUzI1NiJ9.e30.abc")).toBe("t [JWT]");
  });

  it("masks API keys, keeps the auth scheme, and masks private key blocks", () => {
    const mask = masker({ detectors: ["secret_token"] });
    expect(mask.text("key AKIAIOSFODNN7EXAMPLE used")).toBe("key [SECRET] used");
    expect(mask.text(`gh ${"ghp_"}${"a".repeat(36)}`)).toBe("gh [SECRET]");
    expect(mask.text(`stripe ${"sk_live_"}${"Z".repeat(24)}`)).toBe("stripe [SECRET]");
    expect(mask.text("Authorization: Bearer abc.def-ghi_jkl")).toBe("Authorization: Bearer [SECRET]");
    expect(mask.text("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- done"))
      .toBe("[SECRET] done");
  });

  it("masks values of password and secret fields in text", () => {
    const mask = masker({ detectors: ["sensitive_key"] });
    expect(mask.text("login password=hunter2 user=bob")).toBe("login password=[REDACTED] user=bob");
    expect(mask.text("/cb?code=1&client_secret=abc123&x=1")).toBe("/cb?code=1&client_secret=[REDACTED]&x=1");
    expect(mask.text('{"user":"bob","apiKey":"a b \\"c\\""}')).toBe('{"user":"bob","apiKey":"[REDACTED]"}');
    expect(mask.text("tokens_used: 12")).toBe("tokens_used: 12");
    for (const key of ["passwd", "PWD", "clientSecret", "refresh-token", "apikey", "api.key", "API_KEY", "Authorization", "setCookie", "private-key", "privateKey", "credentials", "credential", "accessKey", "access_key"]) {
      expect(mask.text(`a ${key}=abc123 b`)).toBe(`a ${key}=[REDACTED] b`);
    }
  });

  it("recognizes sensitive attribute keys by their parts", () => {
    expect(isSensitiveKey("http.request.header.authorization")).toBe(true);
    expect(isSensitiveKey("db.password")).toBe(true);
    expect(isSensitiveKey("refreshToken")).toBe(true);
    expect(isSensitiveKey("x-api-key")).toBe(true);
    expect(isSensitiveKey("gen_ai.usage.input_tokens")).toBe(false);
    expect(isSensitiveKey("session.id")).toBe(false);
  });

  it("keeps linear time on adversarial input", () => {
    const mask = masker({ detectors: ["email", "credit_card", "ip_address", "jwt", "secret_token", "sensitive_key"] });
    const inputs = ["a.".repeat(100_000) + "@", "1 ".repeat(100_000), ":".repeat(200_000), "password".repeat(25_000)];
    for (const input of inputs) {
      const started = performance.now();
      mask.text(input);
      expect(performance.now() - started).toBeLessThan(2_000);
    }
  });
});

describe("custom rules", () => {
  it("replaces pattern matches with the rule's replacement", () => {
    const mask = masker({
      rules: [{ id: ruleId, kind: "pattern", name: "Customer IDs", pattern: "cus_[A-Za-z0-9]{8}", replacement: "[CUSTOMER]" }],
    });
    expect(mask.text("charged cus_AbCd1234 twice")).toBe("charged [CUSTOMER] twice");
  });

  it("treats $ in a replacement as text", () => {
    const mask = masker({ rules: [{ id: ruleId, kind: "pattern", name: "x", pattern: "secret", replacement: "$1$$" }] });
    expect(mask.text("a secret")).toBe("a $1$$");
  });

  it("matches attribute keys without case and with * wildcards", () => {
    const mask = masker({
      rules: [
        { id: ruleId, key: "user.ssn", kind: "attribute", name: "SSN", replacement: "[SSN]" },
        { id: "0b8a0a9e-3d9b-4a36-9a43-2f3b8e0fd3c1", key: "http.request.header.*", kind: "attribute", name: "Headers", replacement: "[HEADER]" },
      ],
    });
    expect(mask.attribute("User.SSN")).toEqual({ replacement: "[SSN]", scope: "value" });
    expect(mask.attribute("http.request.header.x-trace")).toEqual({ replacement: "[HEADER]", scope: "value" });
    expect(mask.attribute("http.response.header.x")).toBeUndefined();
  });

  it("refuses patterns RE2 can't run or that match empty text", () => {
    expect(patternProblem("(?<=a)b")).toMatch(/Invalid pattern/u);
    expect(patternProblem("a*")).toBe("The pattern matches empty text");
    expect(patternProblem("(a+)+b")).toBeNull();
    const parsed = logMaskingConfigSchema.safeParse({
      detectors: ["email", "email"],
      rules: [{ id: ruleId, kind: "pattern", name: "Bad", pattern: "(" }],
    });
    expect(parsed.success).toBe(false);
    const good = logMaskingConfigSchema.parse({ detectors: ["email", "email"], rules: [] });
    expect(good.detectors).toEqual(["email"]);
  });

  it("is off when nothing is turned on", () => {
    expect(compileLogMasking({ detectors: [], rules: [] })).toBeNull();
  });
});

describe("OTLP JSON", () => {
  it("masks bodies, log and resource attributes, nested values, and snake_case names", () => {
    const mask = masker({
      detectors: ["email", "sensitive_key"],
      rules: [{ id: ruleId, key: "user.id", kind: "attribute", name: "User", replacement: "[USER]" }],
    });
    const payload = {
      resourceLogs: [{
        resource: { attributes: [{ key: "owner", value: { stringValue: "ops@example.com" } }] },
        scopeLogs: [{
          logRecords: [{
            attributes: [
              { key: "user.id", value: { intValue: "42" } },
              { key: "db.password", value: { stringValue: "hunter2" } },
              { key: "count", value: { intValue: "3" } },
            ],
            body: {
              kvlistValue: {
                values: [
                  { key: "to", value: { arrayValue: { values: [{ stringValue: "a@example.com" }, { intValue: "1" }] } } },
                  { key: "auth", value: { kvlistValue: { values: [{ key: "token", value: { stringValue: "t0k3n" } }] } } },
                ],
              },
            },
          }],
        }],
      }],
      resource_logs: [],
    };
    maskOtlpLogsJson(payload, mask);
    const record = payload.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
    expect(payload.resourceLogs[0]!.resource.attributes[0]!.value).toEqual({ stringValue: "[EMAIL]" });
    expect(record.attributes).toEqual([
      { key: "user.id", value: { stringValue: "[USER]" } },
      { key: "db.password", value: { stringValue: "[REDACTED]" } },
      { key: "count", value: { intValue: "3" } },
    ]);
    expect(JSON.stringify(record.body)).toBe(JSON.stringify({
      kvlistValue: {
        values: [
          { key: "to", value: { arrayValue: { values: [{ stringValue: "[EMAIL]" }, { intValue: "1" }] } } },
          { key: "auth", value: { kvlistValue: { values: [{ key: "token", value: { stringValue: "[REDACTED]" } }] } } },
        ],
      },
    }));

    const snake = { resource_logs: [{ scope_logs: [{ log_records: [{ body: { string_value: "x@example.com" } }] }] }] };
    maskOtlpLogsJson(snake, mask);
    expect(snake.resource_logs[0]!.scope_logs[0]!.log_records[0]!.body).toEqual({ string_value: "[EMAIL]" });

    const both = {
      resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "a@example.com" } }] }] }],
      resource_logs: [{
        scope_logs: [{
          log_records: [{ body: { string_value: "b@example.com" } }],
          scope: { attributes: [{ key: "owner", value: { stringValue: "c@example.com" } }] },
        }],
      }],
    };
    expect(JSON.stringify(maskOtlpLogsJson(both, mask))).not.toMatch(/@example\.com/u);
  });

  // How often other work ran while a payload was masked. A turn of 0 ms ends
  // after every step, so the count does not depend on this machine's speed.
  async function turnsWhileMasking(payload: unknown, mask: ReturnType<typeof masker>): Promise<number> {
    let done = false;
    let turns = 0;
    const observe = () => {
      if (done) return;
      turns += 1;
      setImmediate(observe);
    };
    setImmediate(observe);
    try {
      await maskOtlpLogsJsonInTurns(payload, mask, 0);
    } finally {
      done = true;
    }
    return turns;
  }

  it("lets other work run between records", async () => {
    const logRecords = Array.from({ length: 5 }, (_, index) => ({ body: { stringValue: `to user${index}@example.com` } }));

    expect(await turnsWhileMasking({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] }, masker({ detectors: ["email"] }))).toBeGreaterThanOrEqual(5);

    expect(logRecords.map((record) => record.body.stringValue)).toEqual(Array.from({ length: 5 }, () => "to [EMAIL]"));
  });

  // Lambda log lines reach 1 MiB, and masking one can take a second.
  it("lets other work run inside one large body or attribute", async () => {
    const mask = masker({ detectors: ["sensitive_key", "email"] });
    const line = 'path="/items" password="hunter2" to=a@example.com ';
    const masked = 'path="/items" password="[REDACTED]" to=[EMAIL] ';
    const record = {
      attributes: [{ key: "payload", value: { stringValue: line.repeat(50) } }],
      body: { stringValue: line.repeat(50) },
    };

    expect(await turnsWhileMasking({ resourceLogs: [{ scopeLogs: [{ logRecords: [record] }] }] }, mask)).toBeGreaterThanOrEqual(200);

    expect(record.body.stringValue).toBe(masked.repeat(50));
    expect(record.attributes[0]!.value.stringValue).toBe(masked.repeat(50));
  });

  it("lets other work run inside a large list under a masked key", async () => {
    const values = Array.from({ length: 200 }, (_, index) => ({ intValue: String(index) }));
    const attributes = [{ key: "password", value: { arrayValue: { values } } }];

    expect(await turnsWhileMasking({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes }] }] }] }, masker({ detectors: ["sensitive_key"] })))
      .toBeGreaterThanOrEqual(200);
  });

  it("masks bytes values that hold text, and replaces them under a masked key", () => {
    const mask = masker({ detectors: ["email", "sensitive_key"] });
    const base64 = (text: string) => Buffer.from(text).toString("base64");
    const binary = Buffer.from([0xff, 0x00, 0x01]).toString("base64");
    const payload = {
      resourceLogs: [{
        scopeLogs: [{
          logRecords: [{
            attributes: [
              { key: "note", value: { bytesValue: base64("to a@example.com") } },
              { key: "blob", value: { bytesValue: binary } },
              { key: "api.token", value: { bytes_value: binary } },
            ],
          }],
        }],
      }],
    };
    maskOtlpLogsJson(payload, mask);
    expect(payload.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes).toEqual([
      { key: "note", value: { bytesValue: base64("to [EMAIL]") } },
      { key: "blob", value: { bytesValue: binary } },
      { key: "api.token", value: { bytes_value: base64("[REDACTED]") } },
    ]);
  });
});

describe("OTLP protobuf", () => {
  const mask = masker({
    detectors: ["email", "sensitive_key"],
    rules: [{ id: ruleId, key: "user.id", kind: "attribute", name: "User", replacement: "[USER]" }],
  });

  it("produces the bytes the SDK would send for the masked logs", () => {
    const raw = protobufLogs([
      {
        attributes: { "count": 3, "db.password": "hunter2", "note": "café ✓ ops@example.com", "user.id": 42 },
        body: "signup from jane@example.com",
      },
      { body: { auth: { token: "t0k3n" }, to: ["a@example.com", 1] } },
      { body: "nothing to mask" },
    ], { "owner": "ops@example.com", "service.name": "checkout" }, { "scope.owner": "lib@example.com" });
    const expected = protobufLogs([
      {
        attributes: { "count": 3, "db.password": "[REDACTED]", "note": "café ✓ [EMAIL]", "user.id": "[USER]" },
        body: "signup from [EMAIL]",
      },
      { body: { auth: { token: "[REDACTED]" }, to: ["[EMAIL]", 1] } },
      { body: "nothing to mask" },
    ], { "owner": "[EMAIL]", "service.name": "checkout" }, { "scope.owner": "[EMAIL]" });
    for (const text of ["jane@example.com", "lib@example.com", "hunter2", "t0k3n", "nothing to mask"]) expect(Buffer.from(raw).includes(text)).toBe(true);
    const masked = Buffer.from(rewriteOtlpLogsProtobuf(raw, mask));
    expect(masked.includes("jane@example.com")).toBe(false);
    expect(masked.equals(Buffer.from(expected))).toBe(true);
  });

  it("masks bytes values that hold text, and replaces them under a masked key", () => {
    const binary = Uint8Array.from([0xff, 0x00, 0x01]);
    const raw = protobufLogs([{ attributes: { "api.token": binary, "blob": binary, "note": Buffer.from("to a@example.com") }, body: "x" }]);
    const expected = protobufLogs([{
      attributes: { "api.token": Buffer.from("[REDACTED]"), "blob": binary, "note": Buffer.from("to [EMAIL]") },
      body: "x",
    }]);
    expect(Buffer.from(rewriteOtlpLogsProtobuf(raw, mask)).equals(Buffer.from(expected))).toBe(true);
  });

  it("refuses strings that are not valid UTF-8", () => {
    // LogsData > ResourceLogs > ScopeLogs > LogRecord > body AnyValue > string_value 0xff.
    const anyValue = Uint8Array.from([0x0a, 0x01, 0xff]);
    const logRecord = Uint8Array.from([0x2a, anyValue.length, ...anyValue]);
    const scopeLogs = Uint8Array.from([0x12, logRecord.length, ...logRecord]);
    const resourceLogs = Uint8Array.from([0x12, scopeLogs.length, ...scopeLogs]);
    const request = Uint8Array.from([0x0a, resourceLogs.length, ...resourceLogs]);
    expect(() => rewriteOtlpLogsProtobuf(request, mask)).toThrow(OtlpProtobufError);
  });

  it("returns the same buffer when nothing matches", () => {
    const raw = protobufLogs([{ attributes: { n: 1 }, body: "plain" }]);
    expect(rewriteOtlpLogsProtobuf(raw, mask)).toBe(raw);
  });

  it("refuses malformed protobuf", () => {
    expect(() => rewriteOtlpLogsProtobuf(Uint8Array.from([0x0a, 0x10, 0x01]), mask)).toThrow(OtlpProtobufError);
  });
});

describe("maskOtlpLogsBody", () => {
  const mask = masker({ detectors: ["email"] });

  it("masks gzip protobuf and returns it uncompressed", async () => {
    const raw = protobufLogs([{ body: "hi a@example.com" }]);
    const result = await maskOtlpLogsBody(
      { body: gzipSync(raw), contentEncoding: "gzip", contentType: "application/x-protobuf" },
      mask,
      1024 * 1024,
    );
    expect(Buffer.from(result.body as Uint8Array).equals(Buffer.from(protobufLogs([{ body: "hi [EMAIL]" }])))).toBe(true);
  });

  it("masks JSON strings", async () => {
    const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "a@example.com" } }] }] }] });
    const result = await maskOtlpLogsBody({ body, contentType: "application/json; charset=utf-8" }, mask, 1024);
    expect(JSON.parse(result.body as string)).toEqual({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "[EMAIL]" } }] }] }] });
  });

  it("refuses bodies it cannot mask", async () => {
    await expect(maskOtlpLogsBody({ body: "{", contentType: "application/json" }, mask, 1024)).rejects.toThrow(LogMaskingError);
    await expect(maskOtlpLogsBody({ body: "x", contentType: "text/plain" }, mask, 1024)).rejects.toThrow(LogMaskingError);
    await expect(maskOtlpLogsBody({ body: "x", contentEncoding: "br", contentType: "application/json" }, mask, 1024))
      .rejects.toThrow(LogMaskingError);
    const big = gzipSync(Buffer.alloc(4096));
    await expect(maskOtlpLogsBody({ body: big, contentEncoding: "gzip", contentType: "application/x-protobuf" }, mask, 1024))
      .rejects.toMatchObject({ status: 413 });
    await expect(maskOtlpLogsBody({ body: Buffer.from("not gzip"), contentEncoding: "gzip", contentType: "application/json" }, mask, 1024))
      .rejects.toMatchObject({ status: 400 });
    const badUtf8 = Buffer.concat([Buffer.from('{"resourceLogs":[],"x":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    await expect(maskOtlpLogsBody({ body: badUtf8, contentType: "application/json" }, mask, 1024)).rejects.toThrow(LogMaskingError);
  });
});

describe("password fields in text", () => {
  const mask = masker({ detectors: ["sensitive_key"] });

  it("masks the whole value after the field name", () => {
    expect(mask.text("url=http://x/cb?password=abc&ok=1")).toBe("url=http://x/cb?password=[REDACTED]&ok=1");
    expect(mask.text("Authorization: Bearer abc.def rest")).toBe("Authorization: [REDACTED] rest");
    expect(mask.text("db_password: 'it''s' ok")).toBe("db_password: '[REDACTED]' ok");
    expect(mask.text("password='' user=bob")).toBe("password='[REDACTED]' user=bob");
    expect(mask.text("refreshToken=xyz")).toBe("refreshToken=[REDACTED]");
    expect(mask.text("error: password incorrect")).toBe("error: password incorrect");
    expect(mask.text('cut off password="abc def')).toBe('cut off password="[REDACTED]');
  });

  it("stays linear on many unclosed quotes and a long unclosed value", () => {
    const started = performance.now();
    mask.text('password="'.repeat(50_000));
    expect(mask.text(`password="${"x".repeat(50_000)}`)).toBe('password="[REDACTED]');
    mask.text(`password='${"''".repeat(50_000)}`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
