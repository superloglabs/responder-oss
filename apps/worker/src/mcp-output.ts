import type { CallToolResultContent } from "@openai/agents";

// Redacts credentials from what a provider's MCP server returns and bounds
// its size before an agent sees it.
const SENSITIVE_KEY =
  /api.?key|authorization|credential|jwt|password|private.?key|secret|session|signature|token/i;
const REDACTED = "[redacted]";
// Credentials that can appear inside ordinary text, such as an upstream error
// that quotes a request: bearer tokens, JWTs, URL user info, and token query
// parameters.
const CREDENTIAL_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/giu, `$1${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu, REDACTED],
  [/(:\/\/)[^/@\s:]+:[^/@\s]+@/gu, `$1${REDACTED}@`],
  [/([?&](?:access_token|api_key|apikey|key|token)=)[^&\s"']+/giu, `$1${REDACTED}`],
];
const MAX_OUTPUT_LENGTH = 100_000;

export function sanitizedMcpString(value: string, secrets: readonly string[]): string {
  let sanitized = value;
  for (const secret of secrets) {
    if (secret.length > 0) sanitized = sanitized.replaceAll(secret, REDACTED);
  }
  for (const [pattern, replacement] of CREDENTIAL_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  try {
    const parsed = JSON.parse(sanitized) as unknown;
    if (parsed && typeof parsed === "object") {
      sanitized = JSON.stringify(sanitizeMcpOutput(parsed, secrets));
    }
  } catch {
    // Most text content is not serialized JSON.
  }
  return sanitized.length > MAX_OUTPUT_LENGTH
    ? `${sanitized.slice(0, MAX_OUTPUT_LENGTH)}\n[output truncated]`
    : sanitized;
}

export function sanitizeMcpOutput(
  value: unknown,
  secrets: readonly string[] = [],
): unknown {
  if (typeof value === "string") return sanitizedMcpString(value, secrets);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMcpOutput(item, secrets));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key)
          ? REDACTED
          : sanitizeMcpOutput(item, secrets),
      ]),
    );
  }
  return value;
}

function boundedRecord(
  value: Record<string, unknown>,
  secrets: readonly string[],
): Record<string, unknown> {
  const sanitized = sanitizeMcpOutput(value, secrets) as Record<
    string,
    unknown
  >;
  const encoded = JSON.stringify(sanitized);
  return encoded.length > MAX_OUTPUT_LENGTH
    ? {
        output: `${encoded.slice(0, MAX_OUTPUT_LENGTH)}\n[output truncated]`,
        truncated: true,
      }
    : sanitized;
}

export function sanitizeMcpResult(
  result: CallToolResultContent,
  secrets: readonly string[],
): CallToolResultContent {
  const sanitizedItems = result.map((item) =>
    sanitizeMcpOutput(item, secrets),
  ) as CallToolResultContent;
  const encodedItems = JSON.stringify(sanitizedItems);
  const content = (encodedItems.length > MAX_OUTPUT_LENGTH
    ? [
        {
          type: "text",
          text: `${encodedItems.slice(0, MAX_OUTPUT_LENGTH)}\n[output truncated]`,
        },
      ]
    : sanitizedItems) as CallToolResultContent;
  if (result._meta) content._meta = boundedRecord(result._meta, secrets);
  if (result.structuredContent) {
    content.structuredContent = boundedRecord(result.structuredContent, secrets);
  }
  if (result.isError !== undefined) content.isError = result.isError;
  return content;
}
