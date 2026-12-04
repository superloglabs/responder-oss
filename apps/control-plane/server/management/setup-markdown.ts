import {
  telemetrySetupGuide,
  telemetrySetupStackGuide,
  telemetrySetupStacks,
  telemetrySetupStackSummaries,
} from "./telemetry-setup-guide.js";

// The public page coding agents read to set up Superlog, served as
// /setup.md. It is generated from the same guide the MCP tools return, so
// the two can't drift: run `pnpm setup-md:generate` after changing the guide.

const euOrigin = "https://superlog.sh";
const usOrigin = "https://us.superlog.sh";

// Stack headings in the guide are level one; on this page they sit under
// "Install by stack".
// "Install by stack". Lines inside fenced code, such as shell comments, stay
// as they are.
function nested(markdown: string): string {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (line.trimStart().startsWith("```")) fenced = !fenced;
      return !fenced && /^#+ /u.test(line) ? `#${line}` : line;
    })
    .join("\n");
}

export function setupMarkdown(): string {
  const endpoint = `${euOrigin}/api/ingest`;
  const stacks = telemetrySetupStacks
    .map((stack) => nested(nested(telemetrySetupStackGuide(stack, endpoint))).trim())
    .join("\n\n");
  return `# Superlog setup for coding agents

Superlog stores a project's logs, traces, and metrics, groups its errors into issues, and runs dashboards and alerts over them. Applications send telemetry with the standard OpenTelemetry SDKs over OTLP/HTTP.

This page is for coding agents that set up Superlog in a project. Examples use the EU region (${euOrigin}); workspaces in the US region use ${usOrigin} in every URL instead.

## Ways to start

- **The Superlog MCP server.** Connect it, then run its \`setup\` prompt (in Claude Code, \`/mcp__superlog__setup\`). It signs the person up in the browser, creates ingest keys, checks that data arrives, and builds dashboards and alerts.

      claude mcp add --transport http superlog ${euOrigin}/api/mcp
      # US region: ${usOrigin}/api/mcp

- **An ingest key.** The web sign-up at ${euOrigin}/telemetry/start ends with a prompt that holds an ingest key. With the MCP connected, create_ingest_key returns one too. A key can only send telemetry to its workspace.

## OTLP settings

Server SDKs read these standard variables and add /v1/traces, /v1/logs, and /v1/metrics to the endpoint themselves:

    OTEL_EXPORTER_OTLP_ENDPOINT=${euOrigin}/api/ingest   # US region: ${usOrigin}/api/ingest
    OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
    OTEL_EXPORTER_OTLP_HEADERS=x-api-key=<ingest key>

Put the key in the app's environment or secret manager, never in a committed file. Browser and mobile apps embed a separate key in the bundle; that is expected, like a Sentry DSN.

## Without the MCP

The guide below names MCP tools. Without the MCP:

- Skip the steps that need it: telemetry sources, check_telemetry_setup, Slack, dashboards, and alerts. Connect the MCP later for those.
- Verify by reading the exporter's HTTP responses: 2xx means Superlog accepted the data, 401 a wrong or revoked key, 402 a workspace whose trial has not started, and a connection error a wrong endpoint. No requests at all means the SDK never started or never flushed.
- Ask the person to open Logs, Traces, and Metrics in Superlog and confirm that every service appears.

${nested(telemetrySetupGuide(endpoint)).trim()}

## Install by stack

${telemetrySetupStacks.map((stack) => `- **${stack}**: ${telemetrySetupStackSummaries[stack]}`).join("\n")}

${stacks}
`;
}
