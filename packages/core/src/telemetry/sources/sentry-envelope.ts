import { debugIdsAttribute } from "../symbolicate.js";
import {
  attribute,
  attributes,
  firstString,
  hexId,
  objectOrEmpty,
  type OtlpKeyValue,
  type OtlpLogRecord,
  type OtlpLogsRequest,
  type OtlpSpan,
  type OtlpTracesRequest,
  rfc3339ToNanos,
  stringOrEmpty,
} from "./otlp-json.js";

// Sentry SDKs send envelopes, so an application can send to Superlog through
// the Sentry SDK it already has, by adding a Superlog DSN.
// https://develop.sentry.dev/sdk/data-model/envelopes/
//
// Error and message events become logs, with the exception in the
// exception.* attributes, so they become error issues. Transactions and spans
// become spans, and Sentry logs become logs. Other items, such as sessions,
// replays, profiles, and attachments, are dropped.
//
// A Superlog DSN carries the ingest key as its public key, written in hex,
// since the JavaScript SDK accepts only letters, digits, and underscores
// there. An optional path segment before the project ID names the service:
// https://<hex key>@<host>/api/ingest/sentry/<service>/1

export class SentryEnvelopeError extends Error {}

export type SentryEnvelopeItem = { header: Record<string, unknown>; payload: Buffer };
export type SentryEnvelope = { header: Record<string, unknown>; items: SentryEnvelopeItem[] };

export type SentryOtlp = {
  // Items of types that are not stored, or that could not be read.
  dropped: number;
  logs: OtlpLogsRequest;
  traces: OtlpTracesRequest;
};

const ingestKeyPrefix = "sl_ingest_";
// More items than an SDK puts in one envelope.
const maxItems = 1_000;
const scope = { name: "superlog.sentry" };

// The DSN's public key for an ingest key.
export function sentryPublicKey(token: string): string {
  return Buffer.from(token, "utf8").toString("hex");
}

// The ingest key a DSN's public key stands for. A key that is not hex is
// taken as it is.
export function ingestKeyFromSentryKey(key: string): string {
  if (/^(?:[0-9a-f]{2})+$/iu.test(key)) {
    const decoded = Buffer.from(key, "hex").toString("utf8");
    if (decoded.startsWith(ingestKeyPrefix)) return decoded;
  }
  return key;
}

// A service named in a DSN's path.
export const sentryServicePattern = /^[A-Za-z0-9._-]{1,100}$/u;

export function sentryDsn(ingestOrigin: string, token: string, service?: string): string {
  if (service !== undefined && !sentryServicePattern.test(service)) {
    throw new Error("A DSN's service name has 1 to 100 letters, digits, dots, underscores, or hyphens");
  }
  const origin = new URL(ingestOrigin);
  const path = service ? `/api/ingest/sentry/${encodeURIComponent(service)}/1` : "/api/ingest/sentry/1";
  return `${origin.protocol}//${sentryPublicKey(token)}@${origin.host}${path}`;
}

// The key in an X-Sentry-Auth header, `Sentry sentry_key=..., ...`.
export function sentryKeyFromAuthHeader(value: string | null | undefined): string | null {
  return value ? /(?:^|[\s,])sentry_key=([^,\s]+)/u.exec(value)?.[1] ?? null : null;
}

export function parseSentryEnvelope(body: Buffer): SentryEnvelope {
  let offset = 0;
  const line = (): Buffer => {
    const newline = body.indexOf(10, offset);
    const end = newline === -1 ? body.length : newline;
    const out = body.subarray(offset, end);
    offset = end + 1;
    return out;
  };
  const json = (bytes: Buffer, what: string): Record<string, unknown> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new SentryEnvelopeError(`The ${what} is not JSON`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SentryEnvelopeError(`The ${what} is not a JSON object`);
    return parsed as Record<string, unknown>;
  };
  if (body.length === 0) throw new SentryEnvelopeError("The envelope is empty");
  const header = json(line(), "envelope header");
  const items: SentryEnvelopeItem[] = [];
  while (offset < body.length) {
    const headerLine = line();
    if (headerLine.toString("utf8").trim() === "") continue;
    const itemHeader = json(headerLine, "item header");
    const length = itemHeader.length;
    let payload: Buffer;
    if (typeof length === "number" && Number.isInteger(length) && length >= 0) {
      if (offset + length > body.length) throw new SentryEnvelopeError("An item is shorter than its length");
      payload = body.subarray(offset, offset + length);
      offset += length;
      if (body[offset] === 10) offset += 1;
    } else {
      payload = offset < body.length ? line() : Buffer.alloc(0);
    }
    items.push({ header: itemHeader, payload });
    if (items.length > maxItems) throw new SentryEnvelopeError("The envelope has too many items");
  }
  return { header, items };
}

type Resource = {
  environment: string;
  host: string;
  release: string;
  sdkName: string;
  sdkVersion: string;
  service: string;
};

// `name@version` releases, as Sentry suggests, name the service.
function releaseParts(release: string): { name: string; version: string } | null {
  const match = /^(@?[^@\s]+)@([^@\s]+)$/u.exec(release);
  return match ? { name: match[1]!, version: match[2]! } : null;
}

// The service, from the first of: a service.name or service tag or
// attribute, the DSN's service, a mobile app's name, the release's name, or
// the SDK, such as sentry-javascript-node.
function serviceName(input: { appName?: unknown; defaultService?: string; release: string; sdkName: string; values: Record<string, unknown> }): string {
  return firstString(
    input.values["service.name"],
    input.values.service,
    input.defaultService,
    input.appName,
    releaseParts(input.release)?.name,
  ) || `sentry-${input.sdkName.replace(/^sentry\./u, "").replaceAll(".", "-") || "unknown"}`;
}

function resourceAttributes(resource: Resource): OtlpKeyValue[] {
  return attributes(
    attribute("service.name", resource.service),
    attribute("service.version", releaseParts(resource.release)?.version ?? resource.release),
    attribute("deployment.environment.name", resource.environment),
    attribute("telemetry.source", "sentry"),
    attribute("telemetry.sdk.name", resource.sdkName),
    attribute("telemetry.sdk.version", resource.sdkVersion),
    attribute("host.name", resource.host),
  );
}

// Sentry writes times as seconds since the epoch, or as RFC 3339 text that
// may leave out the zone, which is then UTC. Null when there is no time.
export function sentryTimeToNanos(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return String(BigInt(Math.round(value * 1_000_000)) * 1_000n);
  }
  if (typeof value === "string") {
    if (/^\d+(?:\.\d+)?$/u.test(value)) return sentryTimeToNanos(Number(value));
    const nanos = rfc3339ToNanos(/(?:Z|[+-]\d{2}:\d{2})$/u.test(value) ? value : `${value}Z`);
    return nanos === "0" ? null : nanos;
  }
  return null;
}

type Level = { number: number; text: string };
const errorLevel: Level = { number: 17, text: "ERROR" };
const infoLevel: Level = { number: 9, text: "INFO" };
const levels = new Map<string, Level>([
  ["debug", { number: 5, text: "DEBUG" }],
  ["error", errorLevel],
  ["fatal", { number: 21, text: "FATAL" }],
  ["info", infoLevel],
  ["log", infoLevel],
  ["trace", { number: 1, text: "TRACE" }],
  ["warn", { number: 13, text: "WARN" }],
  ["warning", { number: 13, text: "WARN" }],
]);

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// Tags are an object, or a list of [key, value] pairs.
function tagsOf(value: unknown): Record<string, string> {
  const pairs = Array.isArray(value)
    ? value.filter((pair): pair is [unknown, unknown] => Array.isArray(pair) && pair.length === 2)
    : Object.entries(objectOrEmpty(value));
  const tags: Record<string, string> = {};
  for (const [key, tag] of pairs) {
    if (typeof key === "string" && key && (typeof tag === "string" || typeof tag === "number" || typeof tag === "boolean")) {
      tags[key] = String(tag);
    }
  }
  return tags;
}

function tagAttributes(tags: Record<string, string>): OtlpKeyValue[] {
  return attributes(...Object.entries(tags).map(([key, value]) => attribute(`sentry.tag.${key}`, value)));
}

// The exception that was raised. Chained exceptions are listed oldest first.
function primaryException(event: Record<string, unknown>): Record<string, unknown> | null {
  const exception = event.exception;
  const values = Array.isArray(exception) ? exception : arrayOf(objectOrEmpty(exception).values);
  const found = values.map(objectOrEmpty).filter((value) => value.type || value.value);
  return found.at(-1) ?? null;
}

function eventMessage(event: Record<string, unknown>): string {
  const logentry = objectOrEmpty(event.logentry);
  const message = event.message;
  return firstString(
    logentry.formatted,
    logentry.message,
    message,
    objectOrEmpty(message).formatted,
    objectOrEmpty(message).message,
  );
}

function frameNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

// The exception's frames as a stack trace the fingerprinter reads: a Python
// traceback for Python, and V8 frames, innermost first, for every other
// platform. Sentry lists frames outermost first.
export function sentryStacktrace(exception: Record<string, unknown>, platform: string): string {
  const frames = arrayOf(objectOrEmpty(exception.stacktrace).frames).map(objectOrEmpty);
  if (frames.length === 0) return "";
  const type = stringOrEmpty(exception.type);
  const value = stringOrEmpty(exception.value);
  const headline = type && value ? `${type}: ${value}` : type || value;
  const located = frames.map((frame) => ({
    column: frameNumber(frame.colno),
    context: stringOrEmpty(frame.context_line).trim(),
    fn: stringOrEmpty(frame.function),
    line: frameNumber(frame.lineno) ?? 0,
    path: firstString(frame.abs_path, frame.filename, frame.module) || "<unknown>",
  }));
  if (platform === "python") {
    return [
      "Traceback (most recent call last):",
      ...located.flatMap((frame) => [
        `  File "${frame.path}", line ${frame.line}, in ${frame.fn || "<module>"}`,
        ...(frame.context ? [`    ${frame.context}`] : []),
      ]),
      headline,
    ].join("\n");
  }
  return [
    headline,
    ...located.reverse().map((frame) => {
      const location = `${frame.path}:${frame.line}${frame.column === null ? "" : `:${frame.column}`}`;
      return `    at ${frame.fn || "<anonymous>"} (${location})`;
    }),
  ].join("\n");
}

// The debug ID of each file in the event's stack by URL, which symbolication
// reads.
function debugIds(event: Record<string, unknown>): string | null {
  const ids: Record<string, string> = {};
  for (const image of arrayOf(objectOrEmpty(event.debug_meta).images).map(objectOrEmpty)) {
    const file = stringOrEmpty(image.code_file);
    const id = stringOrEmpty(image.debug_id);
    if (image.type === "sourcemap" && file && /^[0-9a-f-]{36}$/iu.test(id)) ids[file] = id.toLowerCase();
  }
  return Object.keys(ids).length > 0 ? JSON.stringify(ids) : null;
}

type Context = { defaultService?: string; envelopeHeader: Record<string, unknown>; nowNanos: string };

function eventResource(event: Record<string, unknown>, context: Context): Resource {
  const sdk = objectOrEmpty(event.sdk);
  const release = stringOrEmpty(event.release);
  const sdkName = stringOrEmpty(sdk.name);
  return {
    environment: stringOrEmpty(event.environment),
    host: stringOrEmpty(event.server_name),
    release,
    sdkName,
    sdkVersion: stringOrEmpty(sdk.version),
    service: serviceName({
      appName: objectOrEmpty(objectOrEmpty(event.contexts).app).app_name,
      defaultService: context.defaultService,
      release,
      sdkName,
      values: tagsOf(event.tags),
    }),
  };
}

function eventRecord(event: Record<string, unknown>, context: Context): OtlpLogRecord {
  const tags = tagsOf(event.tags);
  const trace = objectOrEmpty(objectOrEmpty(event.contexts).trace);
  const exception = primaryException(event);
  const mechanism = objectOrEmpty(exception?.mechanism);
  const request = objectOrEmpty(event.request);
  const level = levels.get(stringOrEmpty(event.level).toLowerCase()) ?? errorLevel;
  const type = stringOrEmpty(exception?.type);
  const value = stringOrEmpty(exception?.value);
  const body = eventMessage(event) || (type && value ? `${type}: ${value}` : type || value) || "Sentry event";
  const time = sentryTimeToNanos(event.timestamp) ?? context.nowNanos;
  return {
    attributes: attributes(
      attribute("exception.type", type),
      attribute("exception.message", value),
      attribute("exception.stacktrace", exception ? sentryStacktrace(exception, stringOrEmpty(event.platform)) : ""),
      attribute("exception.handled", mechanism.handled),
      attribute("exception.mechanism", mechanism.type),
      attribute("sentry.event_id", event.event_id),
      attribute("sentry.logger", event.logger),
      attribute("sentry.platform", event.platform),
      attribute("sentry.transaction", event.transaction),
      attribute("user.id", objectOrEmpty(event.user).id),
      attribute("url.full", request.url),
      attribute("http.request.method", request.method),
      attribute(debugIdsAttribute, debugIds(event)),
      ...tagAttributes(tags),
    ),
    body: { stringValue: body },
    observedTimeUnixNano: context.nowNanos,
    severityNumber: level.number,
    severityText: level.text,
    ...(hexId(trace.span_id, 16) ? { spanId: hexId(trace.span_id, 16) } : {}),
    timeUnixNano: time,
    ...(hexId(trace.trace_id, 32) ? { traceId: hexId(trace.trace_id, 32) } : {}),
  };
}

const otelKinds: Record<string, number> = { CLIENT: 3, CONSUMER: 5, INTERNAL: 1, PRODUCER: 4, SERVER: 2 };

// The span's kind from the OpenTelemetry kind Sentry kept, or else its
// operation.
function spanKind(otelKind: unknown, op: string): number {
  const named = otelKinds[String(otelKind ?? "").toUpperCase()];
  if (named) return named;
  if (op.startsWith("http.server")) return 2;
  if (op.startsWith("http.client") || op.startsWith("db") || op.startsWith("cache")) return 3;
  if (op.startsWith("queue.publish")) return 4;
  if (op.startsWith("queue.process")) return 5;
  return 1;
}

function sentrySpan(input: {
  data: Record<string, unknown>;
  end: unknown;
  extra?: OtlpKeyValue[];
  name: string;
  op: string;
  parentSpanId: string | undefined;
  spanId: string | undefined;
  start: unknown;
  status: string;
  traceId: string | undefined;
}): OtlpSpan | null {
  if (!input.spanId || !input.traceId) return null;
  const end = sentryTimeToNanos(input.end);
  const start = sentryTimeToNanos(input.start) ?? end ?? "0";
  return {
    attributes: attributes(
      attribute("sentry.op", input.op),
      ...Object.entries(input.data).filter(([key]) => key !== "otel.kind").map(([key, value]) => attribute(key, value)),
      ...(input.extra ?? []),
    ),
    endTimeUnixNano: end ?? start,
    kind: spanKind(input.data["otel.kind"], input.op),
    name: input.name || input.op || "span",
    ...(input.parentSpanId ? { parentSpanId: input.parentSpanId } : {}),
    spanId: input.spanId,
    startTimeUnixNano: start,
    status: !input.status || input.status === "ok" ? { code: 0 } : { code: 2, message: input.status },
    traceId: input.traceId,
  };
}

// A transaction is its root span and the spans in it.
function transactionSpans(event: Record<string, unknown>): OtlpSpan[] {
  const trace = objectOrEmpty(objectOrEmpty(event.contexts).trace);
  const traceId = hexId(trace.trace_id, 32);
  const rootId = hexId(trace.span_id, 16);
  const root = sentrySpan({
    data: objectOrEmpty(trace.data),
    end: event.timestamp,
    extra: attributes(
      attribute("sentry.transaction", event.transaction),
      attribute("sentry.event_id", event.event_id),
      attribute("user.id", objectOrEmpty(event.user).id),
      ...tagAttributes(tagsOf(event.tags)),
    ),
    name: firstString(event.transaction, trace.description, trace.op),
    op: stringOrEmpty(trace.op),
    parentSpanId: hexId(trace.parent_span_id, 16),
    spanId: rootId,
    start: event.start_timestamp,
    status: stringOrEmpty(trace.status),
    traceId,
  });
  if (!root) return [];
  const children = arrayOf(event.spans).map(objectOrEmpty).map((span) => sentrySpan({
    data: objectOrEmpty(span.data),
    end: span.timestamp,
    extra: tagAttributes(tagsOf(span.tags)),
    name: firstString(span.description, span.op),
    op: stringOrEmpty(span.op),
    parentSpanId: hexId(span.parent_span_id, 16) ?? rootId,
    spanId: hexId(span.span_id, 16),
    start: span.start_timestamp,
    status: stringOrEmpty(span.status),
    traceId: hexId(span.trace_id, 32) ?? traceId,
  }));
  return [root, ...children.filter((span): span is OtlpSpan => span !== null)];
}

// Attributes of Sentry logs and streamed spans: {"key": {"type", "value"}}.
function typedValues(value: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(objectOrEmpty(value)).map(([key, item]) => {
    const typed = objectOrEmpty(item);
    return [key, "value" in typed ? typed.value : item];
  }));
}

const resourceValueKeys = new Set([
  "sentry.environment",
  "sentry.release",
  "sentry.sdk.name",
  "sentry.sdk.version",
  "server.address",
  "service.name",
]);

// The resource of an item without an event, from its attributes and the
// envelope header's SDK and trace context.
function itemResource(values: Record<string, unknown>, context: Context): Resource {
  const sdk = objectOrEmpty(context.envelopeHeader.sdk);
  const trace = objectOrEmpty(context.envelopeHeader.trace);
  const release = firstString(values["sentry.release"], trace.release);
  const sdkName = firstString(values["sentry.sdk.name"], sdk.name);
  return {
    environment: firstString(values["sentry.environment"], trace.environment),
    host: stringOrEmpty(values["server.address"]),
    release,
    sdkName,
    sdkVersion: firstString(values["sentry.sdk.version"], sdk.version),
    service: serviceName({ defaultService: context.defaultService, release, sdkName, values }),
  };
}

function otherAttributes(values: Record<string, unknown>): OtlpKeyValue[] {
  return attributes(...Object.entries(values).filter(([key]) => !resourceValueKeys.has(key)).map(([key, value]) => attribute(key, value)));
}

function sentryLogRecord(log: Record<string, unknown>, context: Context): { record: OtlpLogRecord; resource: Resource } {
  const values = typedValues(log.attributes);
  const level = levels.get(stringOrEmpty(log.level).toLowerCase()) ?? infoLevel;
  const severityNumber = typeof log.severity_number === "number" && log.severity_number >= 1 && log.severity_number <= 24
    ? log.severity_number
    : level.number;
  const time = sentryTimeToNanos(log.timestamp) ?? context.nowNanos;
  return {
    record: {
      attributes: otherAttributes(values),
      body: { stringValue: typeof log.body === "string" ? log.body : JSON.stringify(log.body ?? "") },
      observedTimeUnixNano: context.nowNanos,
      severityNumber,
      severityText: level.text,
      ...(hexId(log.span_id, 16) ? { spanId: hexId(log.span_id, 16) } : {}),
      timeUnixNano: time,
      ...(hexId(log.trace_id, 32) ? { traceId: hexId(log.trace_id, 32) } : {}),
    },
    resource: itemResource(values, context),
  };
}

// A span item holds one span, or, from SDKs that stream spans, a list of
// spans with typed attributes.
function spanItemSpans(payload: Record<string, unknown>, context: Context): Array<{ resource: Resource; span: OtlpSpan }> {
  if (Array.isArray(payload.items)) {
    return payload.items.map(objectOrEmpty).flatMap((item) => {
      const values = typedValues(item.attributes);
      const span = sentrySpan({
        data: Object.fromEntries(Object.entries(values).filter(([key]) => !resourceValueKeys.has(key))),
        end: item.end_timestamp,
        name: firstString(item.name, values["sentry.op"]),
        op: stringOrEmpty(values["sentry.op"]),
        parentSpanId: hexId(item.parent_span_id, 16),
        spanId: hexId(item.span_id, 16),
        start: item.start_timestamp,
        status: stringOrEmpty(item.status),
        traceId: hexId(item.trace_id, 32),
      });
      return span ? [{ resource: itemResource(values, context), span }] : [];
    });
  }
  const span = sentrySpan({
    data: objectOrEmpty(payload.data),
    end: payload.timestamp,
    extra: tagAttributes(tagsOf(payload.tags)),
    name: firstString(payload.description, payload.op),
    op: stringOrEmpty(payload.op),
    parentSpanId: hexId(payload.parent_span_id, 16),
    spanId: hexId(payload.span_id, 16),
    start: payload.start_timestamp,
    status: stringOrEmpty(payload.status),
    traceId: hexId(payload.trace_id, 32),
  });
  return span ? [{ resource: itemResource({}, context), span }] : [];
}

function payloadObject(item: SentryEnvelopeItem): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(item.payload.toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// Groups records under one resource each.
class Grouped<T> {
  private readonly groups = new Map<string, { attributes: OtlpKeyValue[]; items: T[] }>();

  add(resource: Resource, item: T): void {
    const resourceAttrs = resourceAttributes(resource);
    const key = JSON.stringify(resourceAttrs);
    const group = this.groups.get(key) ?? { attributes: resourceAttrs, items: [] };
    group.items.push(item);
    this.groups.set(key, group);
  }

  entries(): Array<{ attributes: OtlpKeyValue[]; items: T[] }> {
    return [...this.groups.values()];
  }
}

export function sentryEnvelopeToOtlp(
  envelope: SentryEnvelope,
  options: { defaultService?: string; nowMs: number },
): SentryOtlp {
  const context: Context = {
    defaultService: options.defaultService,
    envelopeHeader: envelope.header,
    nowNanos: String(BigInt(Math.trunc(options.nowMs)) * 1_000_000n),
  };
  const logs = new Grouped<OtlpLogRecord>();
  const spans = new Grouped<OtlpSpan>();
  let dropped = 0;
  for (const item of envelope.items) {
    const type = stringOrEmpty(item.header.type);
    if (type !== "event" && type !== "transaction" && type !== "log" && type !== "span") {
      dropped += 1;
      continue;
    }
    const payload = payloadObject(item);
    if (!payload) {
      dropped += 1;
      continue;
    }
    if (type === "event") {
      logs.add(eventResource(payload, context), eventRecord(payload, context));
    } else if (type === "transaction") {
      const resource = eventResource(payload, context);
      for (const span of transactionSpans(payload)) spans.add(resource, span);
    } else if (type === "log") {
      for (const log of arrayOf(payload.items).map(objectOrEmpty)) {
        const { record, resource } = sentryLogRecord(log, context);
        logs.add(resource, record);
      }
    } else {
      for (const { resource, span } of spanItemSpans(payload, context)) spans.add(resource, span);
    }
  }
  return {
    dropped,
    logs: {
      resourceLogs: logs.entries().map((group) => ({
        resource: { attributes: group.attributes },
        scopeLogs: [{ logRecords: group.items, scope }],
      })),
    },
    traces: {
      resourceSpans: spans.entries().map((group) => ({
        resource: { attributes: group.attributes },
        scopeSpans: [{ scope, spans: group.items }],
      })),
    },
  };
}
