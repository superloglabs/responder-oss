import { otlpEnvironment } from "./ingest-keys-api";

// What Telemetry setup says and gives for each place telemetry comes from.

export const telemetryOrigins = [
  { description: "Your coding agent replaces the Datadog agent and tracer with OpenTelemetry.", id: "datadog", title: "Datadog" },
  { description: "Keep the Sentry SDK and change its DSN.", id: "sentry", title: "Sentry" },
  { description: "Point your OpenTelemetry exporter or collector at Superlog.", id: "grafana", title: "Grafana" },
  { description: "Point your OpenTelemetry exporter or collector at Superlog.", id: "opentelemetry", title: "Another OpenTelemetry backend" },
  { description: "Stream from AWS, Google Cloud, Vercel, or Railway. No code changes.", id: "cloud", title: "My cloud platform" },
  { description: "Your coding agent adds OpenTelemetry to your services.", id: "nowhere", title: "Nowhere yet" },
] as const;

export type TelemetryOrigin = (typeof telemetryOrigins)[number]["id"];

export function telemetryOrigin(value: string | null | undefined): TelemetryOrigin | null {
  return telemetryOrigins.find((origin) => origin.id === value)?.id ?? null;
}

export const telemetrySteps = ["source", "trial", "send", "finish"] as const;
export type TelemetryStep = (typeof telemetrySteps)[number];

// The steps shown. A workspace that pays for Telemetry already, or a
// deployment without billing, has no trial to start.
export function shownTelemetrySteps(needsTrial: boolean): TelemetryStep[] {
  return telemetrySteps.filter((step) => step !== "trial" || needsTrial);
}

export const sendHeadings: Record<TelemetryOrigin, { description: string; title: string }> = {
  cloud: { description: "Choose a platform to stream from. You can add the others after.", title: "Connect your cloud platform" },
  datadog: { description: "Paste this prompt into your coding agent, in the repository you want to move.", title: "Move your services from Datadog" },
  grafana: { description: "Point OpenTelemetry at Superlog. Change your services or your collector, not both.", title: "Move your services from Grafana" },
  nowhere: { description: "Paste this prompt into your coding agent, in the repository you want to set up.", title: "Add OpenTelemetry to your services" },
  opentelemetry: { description: "Point OpenTelemetry at Superlog. Change your services or your collector, not both.", title: "Move your services to Superlog" },
  sentry: { description: "Keep the Sentry SDK and change its DSN. Errors, traces, and logs then go to Superlog.", title: "Move your app from Sentry" },
};

const trimmed = (origin: string) => origin.replace(/\/+$/u, "");

export function otlpVariables(origin: string, token: string): string {
  return otlpEnvironment(origin, token).replaceAll("export ", "");
}

// The prompt for a coding agent, for the sources moved by one.
export function movePrompt(from: "datadog" | "nowhere", origin: string, token: string): string {
  const intro = from === "datadog"
    ? [
        "Move this project's telemetry from Datadog to Superlog.",
        `Follow ${trimmed(origin)}/setup.md.`,
        "",
        "Replace the Datadog agent, tracer, and log shipping with OpenTelemetry.",
        "Keep the same service, environment, and version names.",
        "Send to both until I confirm the data matches. Then remove Datadog.",
      ]
    : ["Set up Superlog telemetry in this project.", `Follow ${trimmed(origin)}/setup.md.`];
  return [
    ...intro,
    "",
    "Put these in the app's environment, never in a committed file:",
    otlpVariables(origin, token),
  ].join("\n");
}

export function collectorConfig(origin: string, token: string): string {
  return [
    "exporters:",
    "  otlphttp/superlog:",
    `    endpoint: ${trimmed(origin)}/api/ingest`,
    "    headers:",
    `      x-api-key: ${token}`,
  ].join("\n");
}

// A DSN for the Sentry SDK. The ingest key is its public key, in hex: some
// SDKs accept only letters and digits there.
export function superlogDsn(origin: string, token: string): string {
  const url = new URL(origin);
  const key = Array.from(new TextEncoder().encode(token), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${url.protocol}//${key}@${url.host}/api/ingest/sentry/1`;
}

export function secondDsnPrompt(dsn: string): string {
  return [
    "Send this project's Sentry data to Superlog too, and keep Sentry running.",
    "",
    "Superlog accepts Sentry envelopes, but Sentry.init takes one DSN. Everywhere it is called, add a transport that sends every envelope to both DSNs.",
    "In JavaScript, use makeMultiplexedTransport from the Sentry SDK, with a matcher that always returns both. In other languages, wrap the SDK's own transport.",
    "Every error, trace, and log that goes to Sentry must also go to Superlog. Don't change what Sentry receives.",
    "",
    "Put this DSN in the app's environment as SUPERLOG_SENTRY_DSN:",
    dsn,
  ].join("\n");
}

const products: Partial<Record<TelemetryOrigin, { alerts: string; name: string }>> = {
  datadog: { alerts: "monitors", name: "Datadog" },
  grafana: { alerts: "alert rules", name: "Grafana" },
  sentry: { alerts: "alerts", name: "Sentry" },
};

function agentPrompt(origin: string, task: string): string {
  return [
    task,
    `Follow ${trimmed(origin)}/setup.md, step 4.`,
    "",
    "This needs the Superlog MCP. If it isn't connected, connect it first:",
    `claude mcp add --transport http superlog ${trimmed(origin)}/api/mcp`,
  ].join("\n");
}

export function dashboardStep(from: TelemetryOrigin | null, origin: string): { description: string; prompt: string } {
  // Sentry's own dashboards are about its issues, so there are few to move.
  const product = from && from !== "sentry" ? products[from] : undefined;
  return product
    ? {
        description: `Your coding agent rebuilds your ${product.name} dashboards from the data you now send.`,
        prompt: agentPrompt(origin, `Rebuild my ${product.name} dashboards in Superlog, from the telemetry this project now sends.`),
      }
    : {
        description: "Your coding agent builds a dashboard for each service from the data you now send.",
        prompt: agentPrompt(origin, "Build a Superlog dashboard for every service in this project."),
      };
}

export function alertStep(from: TelemetryOrigin | null, origin: string): { description: string; prompt: string } {
  const product = from ? products[from] : undefined;
  return product
    ? {
        description: `Your coding agent turns your ${product.name} ${product.alerts} into Superlog alerts.`,
        prompt: agentPrompt(origin, `Turn my ${product.name} ${product.alerts} into Superlog alerts, for the telemetry this project now sends.`),
      }
    : {
        description: "Your coding agent adds alerts for the faults someone should look at.",
        prompt: agentPrompt(origin, "Add Superlog alerts for every fault in this project a person or an agent should look at."),
      };
}
