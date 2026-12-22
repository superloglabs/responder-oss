import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { z } from "zod";
import {
  attribute,
  attributes,
  firstString,
  millisToNanos,
  type OtlpKeyValue,
  type OtlpLogRecord,
  type OtlpLogsRequest,
} from "./otlp-json.js";
import { fieldsSeverity, jsonLogFields, levelSeverity, type LogSeverity } from "../structured-log.js";

// Amazon Data Firehose delivers to an HTTP endpoint as a JSON envelope of
// base64 records, with the ingest key in X-Amz-Firehose-Access-Key, and
// expects a JSON answer that repeats the request ID.
// https://docs.aws.amazon.com/firehose/latest/dev/httpdeliveryrequestresponse.html

export const firehoseRequestSchema = z.object({
  records: z.array(z.object({ data: z.string() })).max(10_000),
  requestId: z.string().min(1).max(200),
  timestamp: z.number().optional(),
});

export type FirehoseRequest = z.infer<typeof firehoseRequestSchema>;

export function firehoseAnswer(requestId: string, errorMessage?: string, now: number = Date.now()) {
  return { requestId, timestamp: now, ...(errorMessage ? { errorMessage } : {}) };
}

// The account and region in X-Amz-Firehose-Source-Arn, when it is a delivery
// stream ARN.
export function firehoseSource(arn: string | null | undefined): { accountId: string; region: string } | null {
  const match = /^arn:aws[a-z-]*:firehose:([a-z0-9-]+):(\d{12}):deliverystream\//u.exec(arn ?? "");
  return match?.[1] && match[2] ? { accountId: match[2], region: match[1] } : null;
}

function readVarint(bytes: Uint8Array, offset: number): { next: number; value: number } {
  let value = 0;
  let shift = 0;
  let position = offset;
  while (position < bytes.length) {
    const byte = bytes[position]!;
    position += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { next: position, value };
    shift += 7;
    if (shift > 35) break;
  }
  throw new Error("Invalid length prefix in a metric stream record");
}

// A CloudWatch metric stream in the OpenTelemetry 1.0 format writes each
// record as length-prefixed ExportMetricsServiceRequest messages. Protobuf
// merges concatenated messages by appending their repeated fields, so the
// messages without their prefixes join into one request.
// https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-metric-streams-formats-opentelemetry-100.html
// More messages than a metric stream puts in one delivery. Firehose buffers 1
// to 64 MiB, and every message carries at least one metric.
const maxMetricStreamMessages = 100_000;

export function metricStreamRequest(request: FirehoseRequest): Uint8Array<ArrayBuffer> {
  const records = request.records.map((record) => Buffer.from(record.data, "base64"));
  const output = Buffer.allocUnsafe(records.reduce((total, bytes) => total + bytes.length, 0));
  let length = 0;
  let messages = 0;
  for (const bytes of records) {
    let offset = 0;
    while (offset < bytes.length) {
      const { next, value } = readVarint(bytes, offset);
      if (next + value > bytes.length) throw new Error("Truncated message in a metric stream record");
      messages += 1;
      if (messages > maxMetricStreamMessages) throw new Error("Too many messages in the metric stream records");
      length += bytes.copy(output, length, next, next + value);
      offset = next + value;
    }
  }
  return new Uint8Array(output.buffer, output.byteOffset, length) as Uint8Array<ArrayBuffer>;
}

const cloudWatchLogsSchema = z.object({
  // One PutLogEvents batch holds at most 10,000 events.
  logEvents: z.array(z.object({ id: z.string().optional(), message: z.string(), timestamp: z.number() })).max(10_000).default([]),
  logGroup: z.string().default(""),
  logStream: z.string().default(""),
  messageType: z.string(),
  owner: z.string().default(""),
  subscriptionFilters: z.array(z.string()).default([]),
});

// The level of a structured log line, or a level word at its start.
export function logSeverity(message: string): LogSeverity | undefined {
  return severityOf(message, jsonLogFields(message, null));
}

const leadingLevel = /^(?:\S+\s+){0,3}?\[?(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL)\]?\b/u;
// A time, then fields between dashes or bars, as Python's logging is often
// set up to write: `2026-10-15 10:00:00,123 - app - ERROR - boom`.
// A field is a few words, none of which starts with a dash, so there is one
// way to split a line into fields.
const delimitedLevel =
  /^\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[\d.,]*(?:Z|[+-]\d{2}:?\d{2})?\]?(?:\s+[-|]\s+[^\s|-][^\s|]*(?: [^\s|-][^\s|]*){0,4}){0,3}?\s+[-|]\s+\[?(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL)\]?\s*[-|:]/u;
// Text a service prints rather than logs, whose words are not its own level:
// a numbered source line, a Markdown table row, or a Markdown list item.
const quotedText = /^(?:\d{1,7}\t|\|\s|[-*]\s)/u;

function severityOf(message: string, fields: Record<string, unknown> | null): LogSeverity | undefined {
  if (fields) return fieldsSeverity(fields);
  const line = message.trimStart();
  if (quotedText.test(line)) return undefined;
  return levelSeverity(delimitedLevel.exec(line)?.[1] ?? leadingLevel.exec(line)?.[1]);
}

// A JSON log line keeps its message as the body and its fields as
// attributes, as the console logs sent over OTLP do. Other lines stay as
// written.
export function logLine(message: string): { attributes: OtlpKeyValue[]; body: string; severity?: { number: number; text: string } } {
  const fields = jsonLogFields(message, null);
  if (!fields) return { attributes: [], body: message, severity: severityOf(message, fields) };
  return {
    attributes: attributes(...Object.entries(fields).map(([key, value]) => attribute(key, value))),
    body: firstString(fields.msg, fields.message, fields.event) || message,
    severity: severityOf(message, fields),
  };
}

// The line Lambda writes when an invocation ends names how it failed, if it
// did. A timeout, or a process that ran out of memory, leaves no other error.
const lambdaReport = /^REPORT RequestId: \S+\t.*\tStatus: (error|timeout)\b(?:\tError Type: ([\w.]+))?/u;

// The line goes in as the stack: error issues group a log without one by its
// whole body, and the body's duration and memory differ each time.
function lambdaFailure(message: string, functionName: string): OtlpKeyValue[] | null {
  if (!message.startsWith("REPORT ")) return null;
  const match = lambdaReport.exec(message);
  if (!match) return null;
  const timedOut = match[1] === "timeout";
  const seconds = Math.round(Number(/\tDuration: ([\d.]+) ms/u.exec(message)?.[1] ?? 0) / 1000);
  return attributes(
    attribute("exception.type", match[2] ?? (timedOut ? "LambdaTimeout" : "LambdaError")),
    attribute("exception.message", timedOut
      ? `${functionName} timed out${seconds > 0 ? ` after ${seconds} seconds` : ""}`
      : `${functionName} stopped before it finished`),
    attribute("exception.stacktrace", message.trimEnd()),
  );
}

const tracebackStart = "Traceback (most recent call last):";
const tracebackFrame = /^\s*File ".+", line \d+/u;
const chainedTraceback = /^(?:During handling of the above exception|The above exception was the direct cause)/u;
// The line that ends a traceback: `Type` or `Type: message`. A type starts
// with a capital letter after its modules. Some logs lose their indentation,
// so a line of code could otherwise be read as one.
const tracebackEnd = /^(?:[A-Za-z_]\w*\.)*[A-Z]\w*(?:: .*)?$/u;
const recordTime = /^\[?\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}/u;
const maxTracebackLines = 500;
const maxTracebackGapMs = 1_000;
const maxTracebackChars = 32_000;
const errorSeverity = levelSeverity("error")!;
const warningSeverityNumber = 13;

type LogEvent = CloudWatchLogsMessage["logEvents"][number];

// How many events, from the one that starts a Python traceback, belong to it.
// Lambda writes each line as its own event, so a traceback is read up to its
// exception, and on through the tracebacks chained to it. Zero when no stack
// frame follows, or when it does not end within the events.
function tracebackLength(events: LogEvent[], start: number): number {
  let length = 0;
  let frames = 0;
  let open = true;
  for (let index = start + 1; index < events.length && index - start < maxTracebackLines; index += 1) {
    const line = events[index]!.message.trimEnd();
    if (recordTime.test(line) || events[index]!.timestamp - events[index - 1]!.timestamp > maxTracebackGapMs) break;
    if (line === tracebackStart) {
      // Another traceback, which is part of this one only when chained to it.
      if (open || !chainedTraceback.test(lastText(events, index))) break;
      open = true;
    } else if (open && tracebackFrame.test(line)) {
      frames += 1;
    } else if (open && tracebackEnd.test(line)) {
      length = index - start + 1;
      // A logger that writes the traceback twice starts the second copy at
      // the end of the first one's exception.
      open = line.endsWith(tracebackStart);
    } else if (!open && line && !chainedTraceback.test(line)) {
      break;
    }
  }
  return frames > 0 ? length : 0;
}

// The nearest line before this one that is not blank.
function lastText(events: LogEvent[], index: number): string {
  let previous = index - 1;
  while (previous > 0 && !events[previous]!.message.trim()) previous -= 1;
  return events[previous]!.message;
}

// The exception the last of a log's tracebacks ends with, and the stack.
function tracebackException(lines: string[]): OtlpKeyValue[] {
  const start = lines.findLastIndex((line) => line.endsWith(tracebackStart));
  const end = lines.slice(start + 1).find((line) => tracebackEnd.test(line)) ?? lines.findLast((line) => tracebackEnd.test(line));
  if (!end) return [];
  const separator = end.indexOf(": ");
  return attributes(
    attribute("exception.type", separator < 0 ? end : end.slice(0, separator)),
    attribute("exception.message", separator < 0 ? "" : end.slice(separator + 2)),
    attribute("exception.stacktrace", lines.join("\n").slice(-maxTracebackChars)),
  );
}

type JoinedEvent = { attributes: OtlpKeyValue[]; body: string; event: LogEvent; severity?: LogSeverity };

// The logs of one log stream's events, in order. A Python traceback becomes
// one log with its exception, together with the warning or error it was
// logged with, instead of a log for each line.
function joinedEvents(events: LogEvent[], service: string): JoinedEvent[] {
  const logs: JoinedEvent[] = [];
  // The previous event, when a traceback after it can be its own.
  let record: JoinedEvent | null = null;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.message.startsWith(tracebackStart)) {
      const lines = event.message.trimEnd().split("\n").map((line) => line.trimEnd());
      const length = lines.length > 1 ? 1 : tracebackLength(events, index);
      if (length > 0) {
        for (const next of events.slice(index + 1, index + length)) lines.push(next.message.trimEnd());
        const owner: JoinedEvent | null = record && event.timestamp - record.event.timestamp <= maxTracebackGapMs ? record : null;
        const text = [...(owner ? [owner.body.trimEnd()] : []), ...lines].join("\n");
        const body = text.length > maxTracebackChars ? `${text.slice(0, maxTracebackChars)}…` : text;
        const exception = tracebackException(lines);
        if (owner) {
          owner.attributes.push(...exception);
          owner.body = body;
        } else {
          logs.push({ attributes: exception, body, event, severity: errorSeverity });
        }
        record = null;
        index += length - 1;
        continue;
      }
    }
    const failure = lambdaFailure(event.message, service);
    const log: JoinedEvent = failure
      ? { attributes: failure, body: event.message, event, severity: errorSeverity }
      : { ...logLine(event.message), event };
    logs.push(log);
    record = !failure && recordTime.test(event.message) && (log.severity?.number ?? 0) >= warningSeverityNumber ? log : null;
  }
  return logs;
}

// CloudFormation names a resource {stack}-{logical ID}-{random}, and CDK ends
// the logical ID with an eight-digit hash. The stack and the construct are the
// readable part.
function withoutGeneratedSuffix(name: string): string {
  return /^(.+-.+?)[0-9A-F]{8}-[A-Za-z0-9]{12}$/u.exec(name)?.[1] ?? name;
}

// A service name for a log stream: the container of an ECS task
// (prefix/container/task-id), the database for RDS, the cluster for Container
// Insights, the function for Lambda, otherwise the group's last path segment.
export function logGroupService(logGroup: string, logStream = ""): string {
  const container = /^[^/]+\/([^/]+)\/[0-9a-f]{32}$/u.exec(logStream)?.[1];
  if (container) return container;
  const named = /^\/aws\/(?:rds\/(?:instance|cluster)|ecs\/containerinsights)\/([^/]+)\//u.exec(logGroup)?.[1];
  const segments = logGroup.split("/").filter(Boolean);
  return withoutGeneratedSuffix(named || segments.at(-1) || logGroup) || "aws";
}

export type CloudWatchLogsMessage = z.infer<typeof cloudWatchLogsSchema>;

const gunzipAsync = promisify(gunzip);

// A CloudWatch Logs subscription record holds one PutLogEvents batch, which is
// at most 1 MiB of events. Records are inflated off the event loop and only up
// to these sizes, so a small, highly compressed record cannot take the
// process's memory.
export const cloudWatchLogsRecordLimits = {
  maxRecordBytes: 8 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
};

// CloudWatch Logs subscriptions write each record as gzip-compressed JSON
// with the events of one log stream. Control messages carry no events and are
// left out, with records that cannot be read, or that are larger than the
// limits, counted as skipped.
// https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/SubscriptionFilters.html
export async function decodeCloudWatchLogsRecords(
  request: FirehoseRequest,
  limits: { maxRecordBytes: number; maxTotalBytes: number } = cloudWatchLogsRecordLimits,
): Promise<{ messages: CloudWatchLogsMessage[]; skipped: number }> {
  const messages: CloudWatchLogsMessage[] = [];
  let remaining = limits.maxTotalBytes;
  let skipped = 0;
  for (const record of request.records) {
    let parsed: CloudWatchLogsMessage;
    try {
      const limit = Math.min(limits.maxRecordBytes, remaining);
      if (limit <= 0) throw new Error("The request's records are too large");
      // The record's limit is taken from the budget before it is read, and
      // only the unused part comes back, so records that fail still use it.
      remaining -= limit;
      const bytes = Buffer.from(record.data, "base64");
      const text = bytes[0] === 0x1f && bytes[1] === 0x8b
        ? await gunzipAsync(bytes, { maxOutputLength: limit })
        : bytes;
      if (text.length > limit) throw new Error("The record is too large");
      remaining += limit - text.length;
      parsed = cloudWatchLogsSchema.parse(JSON.parse(text.toString("utf8")));
    } catch {
      skipped += 1;
      continue;
    }
    if (parsed.messageType !== "DATA_MESSAGE" || parsed.logEvents.length === 0) continue;
    messages.push(parsed);
  }
  return { messages, skipped };
}

// OTLP logs for decoded messages. The account is each message's owner, or
// the source's; the region is the source's. Other work runs between messages:
// a batch can hold tens of thousands of events.
export async function cloudWatchLogsMessagesToOtlp(
  messages: CloudWatchLogsMessage[],
  source: { accountId: string; region: string } | null,
  now: number = Date.now(),
): Promise<{ payload: OtlpLogsRequest; records: number }> {
  const payload: OtlpLogsRequest = { resourceLogs: [] };
  let records = 0;
  for (const parsed of messages) {
    const service = logGroupService(parsed.logGroup, parsed.logStream);
    const logRecords: OtlpLogRecord[] = joinedEvents(parsed.logEvents, service).map((log) => ({
      attributes: [...attributes(attribute("aws.log.event.id", log.event.id)), ...log.attributes],
      body: { stringValue: log.body },
      observedTimeUnixNano: millisToNanos(now),
      severityNumber: log.severity?.number ?? 0,
      severityText: log.severity?.text ?? "",
      timeUnixNano: millisToNanos(log.event.timestamp),
    }));
    records += logRecords.length;
    payload.resourceLogs.push({
      resource: {
        attributes: attributes(
          attribute("service.name", service),
          attribute("telemetry.source", "aws"),
          attribute("cloud.provider", "aws"),
          attribute("cloud.account.id", parsed.owner || source?.accountId),
          attribute("cloud.region", source?.region),
          attribute("aws.log.group.names", parsed.logGroup),
          attribute("aws.log.stream.names", parsed.logStream),
        ),
      },
      scopeLogs: [{ logRecords, scope: { name: "aws.cloudwatch_logs" } }],
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { payload, records };
}

export async function cloudWatchLogsToOtlp(
  request: FirehoseRequest,
  source: { accountId: string; region: string } | null,
  now: number = Date.now(),
): Promise<{ payload: OtlpLogsRequest; records: number; skipped: number }> {
  const { messages, skipped } = await decodeCloudWatchLogsRecords(request);
  return { ...(await cloudWatchLogsMessagesToOtlp(messages, source, now)), skipped };
}
