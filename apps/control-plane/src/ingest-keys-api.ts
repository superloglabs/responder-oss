import { apiErrorMessage } from "./agents-api";
import type { TelemetryIngestKeySummary } from "../../../packages/core/src/db/telemetry-ingest-keys";

export type { TelemetryIngestKeySummary };

const base = "/api/telemetry/ingest-keys";

// Null when this workspace or cell cannot receive telemetry.
export async function fetchIngestKeys(): Promise<TelemetryIngestKeySummary[] | null> {
  const response = await fetch(base);
  if (response.status === 404) return null;
  const body = (await response.json().catch(() => null)) as { keys: TelemetryIngestKeySummary[] } | null;
  if (!response.ok) throw new Error(apiErrorMessage(body, response.status));
  return body?.keys ?? [];
}

export async function createIngestKey(input: { name: string }): Promise<{
  key: TelemetryIngestKeySummary;
  token: string;
}> {
  const response = await fetch(base, {
    body: JSON.stringify(input),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const body = (await response.json().catch(() => null)) as { key: TelemetryIngestKeySummary; token: string } | null;
  if (!response.ok || !body) throw new Error(apiErrorMessage(body, response.status));
  return body;
}

export async function revokeIngestKey(keyId: string): Promise<void> {
  const response = await fetch(`${base}/${encodeURIComponent(keyId)}`, { method: "DELETE" });
  if (!response.ok) throw new Error(apiErrorMessage(await response.json().catch(() => null), response.status));
}

// Keys created from the OpenTelemetry setup page are named after when they were made,
// for example "Created Oct 15, 14:32".
export function defaultIngestKeyName(now = new Date(), timeZone?: string): string {
  const created = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "short",
    timeZone,
  }).format(now);
  return `Created ${created}`;
}

// When the key last sent telemetry, for the key list in settings.
export function ingestKeyUsage(key: Pick<TelemetryIngestKeySummary, "lastUsedAt">, now = new Date()): string {
  if (!key.lastUsedAt) return "Never used";
  const minutes = Math.floor((now.getTime() - new Date(key.lastUsedAt).getTime()) / 60_000);
  if (minutes < 2) return "Used just now";
  if (minutes < 60) return `Used ${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Used ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `Used ${days} ${days === 1 ? "day" : "days"} ago`;
}

// OpenTelemetry SDK settings for a key, exported so an app started from the
// same shell sees them. The SDK adds /v1/logs, /v1/traces and /v1/metrics to
// the endpoint.
export function otlpEnvironment(origin: string, token: string): string {
  return [
    `export OTEL_EXPORTER_OTLP_ENDPOINT=${origin.replace(/\/+$/u, "")}/api/ingest`,
    "export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf",
    `export OTEL_EXPORTER_OTLP_HEADERS=x-api-key=${token}`,
  ].join("\n");
}

// Shown in the prompt until the member creates a key on the page.
export const ingestKeyPlaceholder = "<ingest key>";

// A prompt for a coding agent that instruments the open project with the
// OpenTelemetry SDK and sends all three signals to this cell.
export function openTelemetryPrompt(origin: string, token: string = ingestKeyPlaceholder): string {
  return [
    "Instrument this project with OpenTelemetry so it sends logs, traces and metrics to Superlog.",
    "",
    "1. Use the official OpenTelemetry SDK for this project's language and runtime, with its automatic instrumentation for the frameworks and libraries the project uses.",
    "2. Export traces, metrics and logs over OTLP/HTTP with protobuf. Configure the exporters only through these environment variables, and add them to the project's example environment file:",
    "",
    otlpEnvironment(origin, token).replaceAll("export ", "   "),
    "",
    "3. Set the service.name and deployment.environment.name resource attributes.",
    "4. Connect the project's existing logger to the OpenTelemetry logs SDK so each log record carries its trace and span IDs. Keep writing logs to the console.",
    "5. Start the SDK before the application loads its other modules, and flush and shut it down when the process exits.",
    "6. Never commit the ingest key. Read it from the environment.",
    "",
    "Run the project's checks, then summarize what you changed and how to set the variables where the app is deployed.",
  ].join("\n");
}

// A prompt for a coding agent in a project that already exports OpenTelemetry
// somewhere else. Superlog becomes one more destination; nothing is replaced.
export function existingOpenTelemetryPrompt(origin: string, token: string = ingestKeyPlaceholder): string {
  return [
    "This project already uses OpenTelemetry. Add Superlog as one more destination for its logs, traces and metrics, and keep every existing exporter working.",
    "",
    "1. Find where OpenTelemetry is configured: SDK setup code, OTEL_* environment variables, or an OpenTelemetry Collector config.",
    "2. Add an OTLP/HTTP exporter with protobuf that sends all three signals to Superlog:",
    "",
    `   endpoint: ${origin.replace(/\/+$/u, "")}/api/ingest`,
    `   header:   x-api-key=${token}`,
    "",
    "   - With a Collector: add an otlphttp/superlog exporter and add it to the traces, metrics and logs pipelines.",
    "   - With SDKs only: add a second exporter next to the existing one in each service.",
    "3. Make sure every service sets the service.name and deployment.environment.name resource attributes.",
    "4. Read the key from a SUPERLOG_INGEST_KEY environment variable. Never commit it.",
    "",
    "Run the project's checks, then summarize what you changed and how to set the variable where the app is deployed.",
  ].join("\n");
}

// The prompt the web agent sign-up (/telemetry/start) ends with: the person
// pastes it into their coding agent, which follows this cell's setup.md with
// the new key. Dashboards and alerts need the MCP, so it says how to connect.
export function agentSetupPrompt(origin: string, token: string): string {
  const base = origin.replace(/\/+$/u, "");
  return [
    "Set up Superlog telemetry in this project.",
    `Follow ${base}/setup.md.`,
    "",
    "Put these in the app's environment, never in a committed file:",
    `OTEL_EXPORTER_OTLP_ENDPOINT=${base}/api/ingest`,
    "OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf",
    `OTEL_EXPORTER_OTLP_HEADERS=x-api-key=${token}`,
    "",
    "For dashboards and alerts, connect the Superlog MCP:",
    `claude mcp add --transport http superlog ${base}/api/mcp`,
  ].join("\n");
}

// The ingest key the web agent sign-up creates for the prompt.
export const agentSetupKeyName = "Coding agent setup";
