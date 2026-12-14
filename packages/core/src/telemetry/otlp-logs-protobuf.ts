// Rewrites the strings in an OTLP ExportLogsServiceRequest encoded as
// protobuf, without a protobuf library or the OTLP schema. Only the fields on
// the path to log bodies and attributes are decoded; every other field,
// including ones added to OTLP later, is copied byte for byte.
//
// The fields followed (opentelemetry/proto/logs/v1 and common/v1):
//   ExportLogsServiceRequest.resource_logs = 1
//   ResourceLogs.resource = 1, ResourceLogs.scope_logs = 2
//   Resource.attributes = 1
//   ScopeLogs.scope = 1, ScopeLogs.log_records = 2
//   InstrumentationScope.attributes = 3
//   LogRecord.body = 5, LogRecord.attributes = 6
//   KeyValue.key = 1, KeyValue.value = 2
//   AnyValue.string_value = 1, array_value = 5, kvlist_value = 6
//   ArrayValue.values = 1, KeyValueList.values = 1

export type OtlpValueRewriter = {
  // How to replace an attribute's value, or undefined to mask it like any
  // other value. Called for every key, including keys nested in map values.
  // "value" replaces the whole value, whatever its type, with a string;
  // "text" replaces each string in it and keeps numbers and booleans.
  attribute: (key: string) => { replacement: string; scope: "text" | "value" } | undefined;
  // The new text of a string value, or the same text to keep it.
  text: (value: string) => string;
};

// Maps and arrays nested deeper than this are refused rather than walked.
const maxDepth = 64;

// Strings must be valid UTF-8, as protobuf requires, so a malformed one is
// refused instead of being masked in a lossy copy.
const utf8 = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

export class OtlpProtobufError extends Error {}

function readVarint(buffer: Uint8Array, offset: number): { next: number; value: number } {
  let value = 0;
  let shift = 0;
  let position = offset;
  for (;;) {
    if (position >= buffer.length) throw new OtlpProtobufError("Truncated varint");
    const byte = buffer[position++]!;
    // Lengths and tags fit in 53 bits; wider varints are only skipped.
    if (shift < 53) value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { next: position, value };
    shift += 7;
    if (shift > 63) throw new OtlpProtobufError("Varint is too long");
  }
}

function varint(value: number): Uint8Array {
  const bytes: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
  return Uint8Array.from(bytes);
}

type Field = {
  // The whole field, tag included.
  end: number;
  fieldNumber: number;
  // The payload of a length-delimited field.
  payloadEnd: number;
  payloadStart: number;
  start: number;
  wireType: number;
};

function* fields(buffer: Uint8Array): Generator<Field> {
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    const tag = readVarint(buffer, offset);
    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value % 8;
    if (fieldNumber === 0) throw new OtlpProtobufError("Invalid field number");
    let payloadStart = tag.next;
    let payloadEnd: number;
    switch (wireType) {
      case 0:
        payloadEnd = readVarint(buffer, payloadStart).next;
        break;
      case 1:
        payloadEnd = payloadStart + 8;
        break;
      case 2: {
        const length = readVarint(buffer, payloadStart);
        payloadStart = length.next;
        payloadEnd = payloadStart + length.value;
        break;
      }
      case 5:
        payloadEnd = payloadStart + 4;
        break;
      default:
        throw new OtlpProtobufError(`Unsupported wire type ${wireType}`);
    }
    if (payloadEnd > buffer.length) throw new OtlpProtobufError("Truncated field");
    offset = payloadEnd;
    yield { end: payloadEnd, fieldNumber, payloadEnd, payloadStart, start, wireType };
  }
}

type Handler = (payload: Uint8Array, depth: number) => Uint8Array;

// Copies a message, passing the payloads of the given length-delimited fields
// through their handlers. Returns the same buffer when nothing changed.
function rewriteMessage(buffer: Uint8Array, handlers: Record<number, Handler>, depth: number): Uint8Array {
  if (depth > maxDepth) throw new OtlpProtobufError("Values are nested too deeply");
  const parts: Uint8Array[] = [];
  let copiedUntil = 0;
  let changed = false;
  for (const field of fields(buffer)) {
    const handler = field.wireType === 2 ? handlers[field.fieldNumber] : undefined;
    if (!handler) continue;
    const payload = buffer.subarray(field.payloadStart, field.payloadEnd);
    const rewritten = handler(payload, depth + 1);
    if (rewritten === payload) continue;
    changed = true;
    parts.push(buffer.subarray(copiedUntil, field.start));
    parts.push(varint(field.fieldNumber * 8 + 2), varint(rewritten.length), rewritten);
    copiedUntil = field.end;
  }
  if (!changed) return buffer;
  parts.push(buffer.subarray(copiedUntil));
  return concat(parts);
}

function concat(parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function stringAnyValue(value: string): Uint8Array {
  const text = utf8Encoder.encode(value);
  return concat([varint(1 * 8 + 2), varint(text.length), text]);
}

function decodeString(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new OtlpProtobufError("A string is not valid UTF-8");
  }
}

function textOf(bytes: Uint8Array): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

function keyOf(keyValue: Uint8Array): string {
  let key = "";
  for (const field of fields(keyValue)) {
    if (field.fieldNumber === 1 && field.wireType === 2) {
      key = decodeString(keyValue.subarray(field.payloadStart, field.payloadEnd));
    }
  }
  return key;
}

export function rewriteOtlpLogsProtobuf(buffer: Uint8Array, rewriter: OtlpValueRewriter): Uint8Array {
  // Strings inside a value whose key is masked by "text" are all replaced,
  // and so are bytes. Otherwise bytes that hold UTF-8 text are masked like a
  // string, and other bytes are kept.
  const anyValueWith = (mask: (value: string) => string, whole: boolean): Handler => {
    const keyValue = keyValueWith(mask, whole);
    const handler: Handler = (payload, depth) => rewriteMessage(payload, {
      1: (text) => {
        const value = decodeString(text);
        const next = mask(value);
        return next === value ? text : utf8Encoder.encode(next);
      },
      5: (array, arrayDepth) => rewriteMessage(array, { 1: handler }, arrayDepth),
      6: (list, listDepth) => rewriteMessage(list, { 1: keyValue }, listDepth),
      7: (bytes) => {
        if (whole) return utf8Encoder.encode(mask(""));
        const value = textOf(bytes);
        if (value === null) return bytes;
        const next = mask(value);
        return next === value ? bytes : utf8Encoder.encode(next);
      },
    }, depth);
    return handler;
  };
  function keyValueWith(mask: (value: string) => string, whole: boolean): Handler {
    return (payload, depth) => {
      const found = rewriter.attribute(keyOf(payload));
      if (found?.scope === "value") return rewriteMessage(payload, { 2: () => stringAnyValue(found.replacement) }, depth);
      const value = found ? anyValueWith(() => found.replacement, true) : anyValueWith(mask, whole);
      return rewriteMessage(payload, { 2: value }, depth);
    };
  }
  const anyValue = anyValueWith(rewriter.text, false);
  const keyValue = keyValueWith(rewriter.text, false);
  const logRecord: Handler = (payload, depth) => rewriteMessage(payload, { 5: anyValue, 6: keyValue }, depth);
  const scope: Handler = (payload, depth) => rewriteMessage(payload, { 3: keyValue }, depth);
  const scopeLogs: Handler = (payload, depth) => rewriteMessage(payload, { 1: scope, 2: logRecord }, depth);
  const resource: Handler = (payload, depth) => rewriteMessage(payload, { 1: keyValue }, depth);
  const resourceLogs: Handler = (payload, depth) => rewriteMessage(payload, { 1: resource, 2: scopeLogs }, depth);
  return rewriteMessage(buffer, { 1: resourceLogs }, 0);
}
