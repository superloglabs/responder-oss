import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import ipaddr from "ipaddr.js";
import { RE2JS } from "re2js";
import { z } from "zod";
import { type OtlpValueRewriter, rewriteOtlpLogsProtobuf } from "./otlp-logs-protobuf.js";

// Log masking: a workspace's rules replace sensitive values in the logs it
// sends before they reach the collector, so the original values are never
// stored. Rules apply to log bodies, log attributes, and resource and
// instrumentation scope attributes, including values nested in maps and arrays. Every pattern runs on RE2
// (re2js), which matches in linear time, so a workspace's own patterns cannot
// stall ingest.
//
// Built-in detectors are turned on per workspace. Custom rules are either a
// text pattern, whose matches are replaced, or an attribute key, whose whole
// value is replaced.

export const defaultMaskReplacement = "[REDACTED]";

export const logMaskingDetectorIds = [
  "email",
  "credit_card",
  "ip_address",
  "jwt",
  "secret_token",
  "sensitive_key",
] as const;

export type LogMaskingDetectorId = (typeof logMaskingDetectorIds)[number];

export const logMaskingDetectors: Record<LogMaskingDetectorId, {
  description: string;
  name: string;
  replacement: string;
}> = {
  credit_card: {
    description: "Visa, Mastercard, Amex, Discover, JCB, Diners and UnionPay card numbers, with or without spaces or dashes.",
    name: "Card numbers",
    replacement: "[CARD]",
  },
  email: {
    description: "Email addresses.",
    name: "Email addresses",
    replacement: "[EMAIL]",
  },
  ip_address: {
    description: "IPv4 and IPv6 addresses.",
    name: "IP addresses",
    replacement: "[IP]",
  },
  jwt: {
    description: "JSON Web Tokens.",
    name: "JWTs",
    replacement: "[JWT]",
  },
  secret_token: {
    description:
      "Bearer and Basic credentials, private key blocks, and API keys from AWS, GitHub, Slack, Stripe, OpenAI, Anthropic and Google.",
    name: "API keys and tokens",
    replacement: "[SECRET]",
  },
  sensitive_key: {
    description:
      "Text values of attributes and fields named like password, secret, token, api_key, authorization or cookie, including password=… in log text.",
    name: "Password and secret fields",
    replacement: "[REDACTED]",
  },
};

export const maxLogMaskingRules = 50;

const ruleName = z.string().trim().min(1, "Name the rule").max(80);
const replacement = z.string().max(100).default(defaultMaskReplacement);

const patternRuleSchema = z.object({
  id: z.uuid(),
  kind: z.literal("pattern"),
  name: ruleName,
  pattern: z.string().min(1, "Enter a pattern").max(500),
  replacement,
});

const attributeRuleSchema = z.object({
  id: z.uuid(),
  kind: z.literal("attribute"),
  // An attribute key, matched without regard to case. `*` matches any run of
  // characters, so `http.request.header.*` covers every request header.
  key: z.string().trim().min(1, "Enter an attribute key").max(256),
  name: ruleName,
  replacement,
});

export const logMaskingRuleSchema = z.discriminatedUnion("kind", [patternRuleSchema, attributeRuleSchema]);

export type LogMaskingRule = z.infer<typeof logMaskingRuleSchema>;

export const logMaskingConfigSchema = z.object({
  detectors: z.array(z.enum(logMaskingDetectorIds)).max(logMaskingDetectorIds.length)
    .transform((ids) => [...new Set(ids)]),
  rules: z.array(logMaskingRuleSchema).max(maxLogMaskingRules, `Use at most ${maxLogMaskingRules} rules`),
}).superRefine((config, context) => {
  const ids = new Set<string>();
  config.rules.forEach((rule, index) => {
    if (ids.has(rule.id)) context.addIssue({ code: "custom", message: `${rule.name}: A rule with this ID already exists`, path: ["rules", index, "id"] });
    ids.add(rule.id);
    if (rule.kind !== "pattern") return;
    const problem = patternProblem(rule.pattern);
    if (problem) context.addIssue({ code: "custom", message: `${rule.name}: ${problem}`, path: ["rules", index, "pattern"] });
  });
});

export type LogMaskingConfig = z.infer<typeof logMaskingConfigSchema>;

export const emptyLogMaskingConfig: LogMaskingConfig = { detectors: [], rules: [] };

// Why a custom pattern cannot be used, or null when it can. Patterns use RE2
// syntax, which has no lookaround or backreferences.
export function patternProblem(pattern: string): string | null {
  try {
    const compiled = RE2JS.compile(pattern);
    if (compiled.matches("")) return "The pattern matches empty text";
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Invalid pattern (${message.replace(/^error parsing regexp: /u, "")})`;
  }
}

export type LogMasker = OtlpValueRewriter & {
  // `text` in steps short enough to run other work between.
  textSteps: (value: string) => Steps<string>;
};

// Work done one step at a time, so a caller can let other work run in between.
type Steps<T = void> = Generator<void, T, undefined>;

function finish<T>(steps: Steps<T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

type TextRule = {
  // A cheap test that skips the pattern when the text cannot match.
  applies?: (text: string) => boolean;
  pattern: RE2JS;
  // The text that replaces a match, or null to keep it. A replacement can
  // reach past the match, up to `end`.
  replace: (match: RE2Match, text: string) => string | { end: number; text: string } | null;
};

type RE2Match = { end: number; group: (index: number) => string | null; start: number };

// One match per step. A log line can be 1 MiB, with thousands of matches.
function* replaceMatches(text: string, rule: TextRule): Steps<string> {
  if (rule.applies && !rule.applies(text)) return text;
  const matcher = rule.pattern.matcher(text);
  let out = "";
  let copiedUntil = 0;
  let replaced = false;
  while (matcher.find()) {
    yield;
    const match: RE2Match = { end: matcher.end(), group: (index) => matcher.group(index), start: matcher.start() };
    // Inside text an earlier replacement already covered.
    if (match.start < copiedUntil) continue;
    const next = rule.replace(match, text);
    if (next === null) continue;
    out += text.slice(copiedUntil, match.start) + (typeof next === "string" ? next : next.text);
    copiedUntil = typeof next === "string" ? match.end : next.end;
    replaced = true;
  }
  return replaced ? out + text.slice(copiedUntil) : text;
}

// Thirteen digits, the fewest in a card number, with or without separators.
const hasCardDigits = /\d(?:[ -]?\d){12}/u;

// Issuer prefixes of Visa, Mastercard, Amex, Diners, JCB, Discover and
// UnionPay, so millisecond timestamps and other long numbers that happen to
// pass the Luhn check stay.
const cardPrefix = /^(?:4|5[1-5]|2[2-7]|3[47]|3[0689]|35|6[025])/u;

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index--) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

// Where a card number inside a run of digit groups text[start, end) may
// start and end. The run may carry groups that are not part of the card, as
// in "4111 1111 1111 1111 123", so a card may also start after or end before
// any space or dash. Wider bounds come first.
function groupBounds(text: string, start: number, end: number): { ends: number[]; starts: number[] } {
  const starts = [start];
  const ends = [end];
  for (let index = start + 1; index < end; index++) {
    if (text[index] === " " || text[index] === "-") starts.push(index + 1);
  }
  for (let index = end - 1; index > start; index--) {
    if (text[index] === " " || text[index] === "-") ends.push(index);
  }
  return { ends, starts };
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /[\w]/u.test(character);
}

// Names of attributes and fields whose text values are secrets. A name
// matches when one of its parts, split at dots, dashes, underscores and
// camelCase, is one of these words, so `gen_ai.usage.input_tokens` does not.
const sensitiveKeyPart =
  "password|passwd|pwd|secret|token|apikey|api[._-]key|authorization|cookie|set[._-]cookie|private[._-]key|credentials?|access[._-]key";
const sensitiveKeyPattern = new RegExp(`(?:^|[._\\-\\s])(?:${sensitiveKeyPart})(?:$|[._\\-\\s])`, "u");

// Text without any of these words has no sensitive key. This check costs far
// less than reading every key in the text.
const sensitiveWord = /password|passwd|pwd|secret|token|api[._-]?key|authorization|cookie|private[._-]?key|credential|access[._-]?key/iu;

export function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/gu, "$1_$2").toLowerCase();
  return sensitiveKeyPattern.test(normalized);
}

function detectorRules(id: LogMaskingDetectorId): TextRule[] {
  const mask = logMaskingDetectors[id].replacement;
  switch (id) {
    case "email":
      return [{
        applies: (text) => text.includes("@"),
        pattern: RE2JS.compile("[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}"),
        replace: () => mask,
      }];
    case "credit_card":
      return [{
        applies: (text) => hasCardDigits.test(text),
        pattern: RE2JS.compile("\\b\\d(?:[ -]?\\d){12,18}\\b"),
        replace: (match, text) => {
          // The run may carry trailing digit groups that are not part of the
          // card, as in "4111 1111 1111 1111 123", so shorter runs ending at
          // a separator are tried too.
          const bounds = groupBounds(text, match.start, match.end);
          for (const start of bounds.starts) {
            for (const end of bounds.ends) {
              if (end <= start) continue;
              const digits = text.slice(start, end).replace(/\D/gu, "");
              if (digits.length >= 13 && digits.length <= 19 && cardPrefix.test(digits) && luhn(digits)) {
                return { end, text: text.slice(match.start, start) + mask };
              }
            }
          }
          return null;
        },
      }];
    case "ip_address":
      return [
        {
          applies: (text) => text.includes("."),
          pattern: RE2JS.compile("\\b(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\b"),
          replace: () => mask,
        },
        {
          applies: (text) => text.includes(":"),
          pattern: RE2JS.compile("(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}"),
          replace: (match, text) => {
            // Skips scope operators such as Foo::bar and times such as 12:30:45.
            if (isWordCharacter(text[match.start - 1]) || isWordCharacter(text[match.end])) return null;
            const candidate = text.slice(match.start, match.end);
            return ipaddr.IPv6.isValid(candidate) ? mask : null;
          },
        },
      ];
    case "jwt":
      return [{
        applies: (text) => text.includes("eyJ"),
        pattern: RE2JS.compile("\\beyJ[A-Za-z0-9_-]{5,}\\.[A-Za-z0-9_-]{2,}\\.[A-Za-z0-9_-]*"),
        replace: () => mask,
      }];
    case "secret_token":
      return [
        {
          pattern: RE2JS.compile("(?s)-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----"),
          applies: (text) => text.includes("PRIVATE KEY-----"),
          replace: () => mask,
        },
        {
          pattern: RE2JS.compile([
            "\\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\\b",
            "\\bgh[pousr]_[A-Za-z0-9]{36,255}\\b",
            "\\bgithub_pat_[A-Za-z0-9_]{22,255}\\b",
            "\\bxox[abposr]-[A-Za-z0-9-]{10,250}",
            "\\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,247}\\b",
            "\\bwhsec_[A-Za-z0-9+/=]{20,}",
            "\\bsk-(?:proj-|ant-[a-z0-9]+-)?[A-Za-z0-9_-]{20,}",
            "\\bAIza[0-9A-Za-z_-]{35}\\b",
          ].join("|")),
          replace: () => mask,
        },
        {
          // Keeps the scheme so the log still says how the request
          // authenticated.
          applies: (text) => /bearer|basic/iu.test(text),
          pattern: RE2JS.compile("(?i)\\b(?:bearer|basic)\\s+[A-Za-z0-9._~+/-]{8,}=*"),
          replace: (match, text) => {
            const value = text.slice(match.start, match.end);
            return `${value.slice(0, value.search(/\s/u))} ${mask}`;
          },
        },
      ];
    case "sensitive_key":
      return [{
        // password=…, password: …, "password": "…" and ?password=… in text.
        // The value runs to the closing quote when quoted, else to the next
        // space or separator.
        applies: (text) => (text.includes("=") || text.includes(":")) && sensitiveWord.test(text),
        pattern: RE2JS.compile("([A-Za-z_][\\w.-]*)[\"']?\\s*[:=]\\s*"),
        replace: (match, text) => {
          const key = match.group(1);
          if (!key || !isSensitiveKey(key)) return null;
          const end = valueEnd(text, match.end);
          if (end === match.end) return null;
          const quote = text[match.end];
          const quoted = quote === "\"" || quote === "'";
          const closed = quoted && end - match.end >= 2 && text[end - 1] === quote;
          return {
            end,
            text: quoted
              ? `${text.slice(match.start, match.end + 1)}${mask}${closed ? quote : ""}`
              : `${text.slice(match.start, match.end)}${mask}`,
          };
        },
      }];
  }
}

const authorizationScheme = /^(?:bearer|basic|token|digest)$/iu;

// Where a field's value that starts at `start` ends.
function valueEnd(text: string, start: number): number {
  const quote = text[start];
  if (quote === "\"" || quote === "'") {
    for (let index = start + 1; index < text.length; index++) {
      if (text[index] === "\\") index++;
      else if (text[index] === quote) {
        // A doubled quote inside a value, as in 'it''s', is part of it.
        if (index > start + 1 && text[index + 1] === quote) index++;
        else return index + 1;
      }
    }
    // An unclosed quote masks the rest of the text.
    return text.length;
  }
  let end = start;
  while (end < text.length && !/[\s"'&,;]/u.test(text[end]!)) end++;
  // Authorization: Bearer <token> masks the token as well.
  if (authorizationScheme.test(text.slice(start, end)) && text[end] === " ") {
    end++;
    while (end < text.length && !/[\s"'&,;]/u.test(text[end]!)) end++;
  }
  return end;
}

function keyMatcher(key: string): (candidate: string) => boolean {
  const lower = key.toLowerCase();
  if (!lower.includes("*")) return (candidate) => candidate.toLowerCase() === lower;
  const parts = lower.split("*");
  return (candidate) => {
    const value = candidate.toLowerCase();
    if (!value.startsWith(parts[0]!) || !value.endsWith(parts.at(-1)!)) return false;
    let position = parts[0]!.length;
    const end = value.length - parts.at(-1)!.length;
    for (const part of parts.slice(1, -1)) {
      const found = value.indexOf(part, position);
      if (found === -1 || found + part.length > end) return false;
      position = found + part.length;
    }
    return position <= end;
  };
}

// The masker for a workspace's rules, or null when it has none.
export function compileLogMasking(config: LogMaskingConfig): LogMasker | null {
  if (config.detectors.length === 0 && config.rules.length === 0) return null;
  const textRules: TextRule[] = [];
  // Detectors with more specific patterns run first, so a JWT is not first
  // cut up by the email or key rules.
  const order: LogMaskingDetectorId[] = ["secret_token", "jwt", "sensitive_key", "email", "credit_card", "ip_address"];
  for (const id of order) if (config.detectors.includes(id)) textRules.push(...detectorRules(id));
  const attributeRules: Array<{ matches: (key: string) => boolean; replacement: string }> = [];
  for (const rule of config.rules) {
    if (rule.kind === "attribute") {
      attributeRules.push({ matches: keyMatcher(rule.key), replacement: rule.replacement });
    } else {
      textRules.push({ pattern: RE2JS.compile(rule.pattern), replace: () => rule.replacement });
    }
  }
  const sensitiveKeys = config.detectors.includes("sensitive_key");
  function* textSteps(value: string): Steps<string> {
    let masked = value;
    for (const rule of textRules) {
      masked = yield* replaceMatches(masked, rule);
      yield;
    }
    return masked;
  }
  return {
    attribute: (key) => {
      for (const rule of attributeRules) {
        if (rule.matches(key)) return { replacement: rule.replacement, scope: "value" };
      }
      if (sensitiveKeys && isSensitiveKey(key)) {
        return { replacement: logMaskingDetectors.sensitive_key.replacement, scope: "text" };
      }
      return undefined;
    },
    text: (value) => finish(textSteps(value)),
    textSteps,
  };
}

// OTLP JSON accepts both lowerCamelCase and the proto's snake_case names, so
// both are masked.
function fields(record: Record<string, unknown>, camel: string, snake: string): unknown[] {
  return camel === snake ? [record[camel]] : [record[camel], record[snake]];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function records(record: Record<string, unknown>, camel: string, snake: string): Record<string, unknown>[] {
  return fields(record, camel, snake).map(asRecord).filter((value) => value !== null);
}

function items(record: Record<string, unknown>, camel: string, snake: string): unknown[] {
  return fields(record, camel, snake).flatMap(asArray);
}

class NestingError extends Error {}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

// The steps of a text replaced whole.
function constantSteps(replacement: string): LogMasker["textSteps"] {
  // eslint-disable-next-line require-yield
  return function* () { return replacement; };
}

// A bytes value, base64 in OTLP JSON, masked like a string when it holds
// UTF-8 text. Under a masked key it is replaced whole.
function* maskJsonBytes(value: string, text: LogMasker["textSteps"], whole: boolean): Steps<string> {
  if (whole) return Buffer.from(yield* text("")).toString("base64");
  let decoded: string;
  try {
    decoded = strictUtf8.decode(Buffer.from(value, "base64"));
  } catch {
    return value;
  }
  const next = yield* text(decoded);
  return next === decoded ? value : Buffer.from(next).toString("base64");
}

function* maskJsonAnyValue(value: unknown, masker: LogMasker, text: LogMasker["textSteps"], depth: number, whole = false): Steps {
  if (depth > 64) throw new NestingError("Values are nested too deeply");
  const record = asRecord(value);
  if (!record) return;
  for (const key of ["stringValue", "string_value"]) {
    if (typeof record[key] === "string") record[key] = yield* text(record[key]);
  }
  for (const key of ["bytesValue", "bytes_value"]) {
    if (typeof record[key] === "string") record[key] = yield* maskJsonBytes(record[key], text, whole);
  }
  for (const array of records(record, "arrayValue", "array_value")) {
    for (const item of asArray(array.values)) {
      yield* maskJsonAnyValue(item, masker, text, depth + 1, whole);
      yield;
    }
  }
  for (const list of records(record, "kvlistValue", "kvlist_value")) yield* maskJsonKeyValues(list.values, masker, text, depth + 1, whole);
}

function* maskJsonKeyValues(values: unknown, masker: LogMasker, text: LogMasker["textSteps"], depth: number, whole = false): Steps {
  for (const item of asArray(values)) {
    const keyValue = asRecord(item);
    if (!keyValue) continue;
    const found = typeof keyValue.key === "string" ? masker.attribute(keyValue.key) : undefined;
    if (found?.scope === "value") {
      if (keyValue.value !== undefined) keyValue.value = { stringValue: found.replacement };
    } else if (found) {
      yield* maskJsonAnyValue(keyValue.value, masker, constantSteps(found.replacement), depth + 1, true);
    } else {
      yield* maskJsonAnyValue(keyValue.value, masker, text, depth + 1, whole);
    }
    yield;
  }
}

// Masks an OTLP logs request in its JSON form, in place, one step at a
// time.
function* maskOtlpLogsJsonSteps(payload: unknown, masker: LogMasker): Steps {
  const text = masker.textSteps;
  const request = asRecord(payload) ?? {};
  for (const resourceLogs of items(request, "resourceLogs", "resource_logs").map(asRecord)) {
    if (!resourceLogs) continue;
    for (const resource of records(resourceLogs, "resource", "resource")) yield* maskJsonKeyValues(resource.attributes, masker, text, 1);
    for (const scopeLogs of items(resourceLogs, "scopeLogs", "scope_logs").map(asRecord)) {
      if (!scopeLogs) continue;
      for (const scope of records(scopeLogs, "scope", "scope")) yield* maskJsonKeyValues(scope.attributes, masker, text, 1);
      for (const log of items(scopeLogs, "logRecords", "log_records").map(asRecord)) {
        if (!log) continue;
        yield* maskJsonAnyValue(log.body, masker, text, 1);
        yield* maskJsonKeyValues(log.attributes, masker, text, 1);
        yield;
      }
    }
  }
}

// Masks an OTLP logs request in its JSON form, in place.
export function maskOtlpLogsJson<T>(payload: T, masker: LogMasker): T {
  finish(maskOtlpLogsJsonSteps(payload, masker));
  return payload;
}

// How long masking holds the event loop before other work runs. A Firehose
// batch holds tens of thousands of records of up to 1 MiB each, and masking
// them takes seconds. In one turn that made health checks and other requests
// time out, and new database connections fail. Turns are timed, not counted
// in records, because a few large records take as long as thousands of small
// ones.
export const maskingTurnMs = 10;

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

// As maskOtlpLogsJson, but lets other work run between turns of about
// `turnMs`.
export async function maskOtlpLogsJsonInTurns<T>(payload: T, masker: LogMasker, turnMs = maskingTurnMs): Promise<T> {
  const steps = maskOtlpLogsJsonSteps(payload, masker);
  let turnEnds = performance.now() + turnMs;
  while (!steps.next().done) {
    if (performance.now() < turnEnds) continue;
    await nextTurn();
    turnEnds = performance.now() + turnMs;
  }
  return payload;
}

// A request body that could not be masked. The request is refused rather
// than stored unmasked: 413 when it is too large once decompressed, 400
// otherwise.
export class LogMaskingError extends Error {
  constructor(message: string, readonly status: 400 | 413 = 400) {
    super(message);
  }
}

const gunzipAsync = promisify(gunzip);

// Masks an OTLP logs request body as received: JSON or protobuf, plain or
// gzip. The result is uncompressed; `maxBytes` caps the uncompressed size,
// and `receivedBytes` is the size of the request as received, uncompressed.
export async function maskOtlpLogsBody(
  input: { body: ArrayBuffer | Uint8Array | string; contentEncoding?: string | null; contentType: string },
  masker: LogMasker,
  maxBytes: number,
): Promise<{ body: Uint8Array | string; contentType: string; receivedBytes: number }> {
  const encoding = input.contentEncoding?.trim().toLowerCase() || "identity";
  if (encoding !== "identity" && encoding !== "gzip") throw new LogMaskingError(`Unsupported content encoding ${encoding}`);
  let bytes: Uint8Array | string = typeof input.body === "string"
    ? input.body
    : input.body instanceof Uint8Array ? input.body : new Uint8Array(input.body);
  if (encoding === "gzip") {
    try {
      bytes = new Uint8Array(await gunzipAsync(typeof bytes === "string" ? Buffer.from(bytes) : bytes, { maxOutputLength: maxBytes }));
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ERR_BUFFER_TOO_LARGE") {
        throw new LogMaskingError(`The request body is larger than ${maxBytes} bytes`, 413);
      }
      throw new LogMaskingError("Could not decompress the request body");
    }
  }
  const mediaType = input.contentType.split(";")[0]!.trim().toLowerCase();
  const receivedBytes = typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.byteLength;
  if (receivedBytes > maxBytes) throw new LogMaskingError(`The request body is larger than ${maxBytes} bytes`, 413);
  try {
    if (mediaType === "application/json") {
      const text = typeof bytes === "string" ? bytes : strictUtf8.decode(bytes);
      return { body: JSON.stringify(await maskOtlpLogsJsonInTurns(JSON.parse(text) as unknown, masker)), contentType: input.contentType, receivedBytes };
    }
    if (mediaType === "application/x-protobuf" || mediaType === "application/protobuf") {
      const buffer = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
      return { body: rewriteOtlpLogsProtobuf(buffer, masker), contentType: input.contentType, receivedBytes };
    }
  } catch (error) {
    throw new LogMaskingError(error instanceof Error ? `Invalid OTLP logs: ${error.message}` : "Invalid OTLP logs");
  }
  throw new LogMaskingError(`Unsupported content type ${mediaType}`);
}
