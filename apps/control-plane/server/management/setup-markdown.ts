import {
  telemetrySetupMotivation,
  telemetrySetupStackGuide,
  telemetrySetupSteps,
  telemetrySetupStacks,
  telemetrySetupStackSummaries,
} from "./telemetry-setup-guide.js";

// The public page coding agents read to set up Superlog, served as
// /setup.md. It is generated from the same guide the MCP tools return, so
// the two can't drift: run `pnpm setup-md:generate` after changing the guide.

const euOrigin = "https://superlog.sh";
const usOrigin = "https://us.superlog.sh";

// Stack headings in the guide are level one; on this page they sit under
// "Stacks". Lines inside fenced code, such as shell comments, stay as they
// are.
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
  return `# Set up Superlog

${telemetrySetupMotivation}

You are setting it up end to end: OpenTelemetry instrumentation, the Superlog MCP, dashboards, alerts, and deploy. Don't stop to ask the person what to set up; set up everything below and say what you are doing as you go.

## 1. Connect to Superlog

Superlog has two regions: EU (${euOrigin}, default) and US (${usOrigin}). Use the EU region unless the person says US. Freebuff always sets up workspaces in the EU region.

### Hook up OpenTelemetry with your ingest key

If your environment already has \`SUPERLOG_INGEST_KEY\` (as Freebuff gives you), or the prompt gave you an ingest key starting with \`sl_ingest_\`, use it right away to instrument the app with OpenTelemetry (steps 2, 3, and the Stacks section below):

    OTEL_EXPORTER_OTLP_ENDPOINT=${euOrigin}/api/ingest
    OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
    OTEL_EXPORTER_OTLP_HEADERS=x-api-key=<the key>

- For a key from ${usOrigin}, use \`${usOrigin}/api/ingest\` instead. When you can't tell which region a key belongs to, start with the EU endpoint; if ingest answers 401, switch to US.
- Write those variables into the app's untracked env file (such as \`.env.local\`, in \`.gitignore\`) and the variable names, without values, into the example env file. Never commit a key or repeat it in chat.
- This key is an ingest key only: it sends logs, traces, and metrics to Superlog and has no management API access. Do not try to call a Superlog REST API with it.

If you do not have an ingest key yet, connect the Superlog MCP below first, then call \`create_ingest_key\` with \`name: "local development"\` and write the returned \`OTEL_EXPORTER_OTLP_*\` variables into the app's untracked env file.

### Connect the Superlog MCP (required for full setup)

An ingest key only ships telemetry into Superlog. Without the Superlog MCP, you cannot verify what arrived, create per-environment or source-map keys, build dashboards and alerts, connect cloud platforms, or read real production logs, traces, metrics, and error issues when fixing bugs later. Always insist on connecting the Superlog MCP so the workspace is usable from coding agents.

Pick the MCP server URL for the workspace's region: \`${euOrigin}/api/mcp\` (EU — default, and always for Freebuff) or \`${usOrigin}/api/mcp\` (US). The examples below use the EU URL; replace \`${euOrigin}/api/mcp\` with \`${usOrigin}/api/mcp\` for the US region.

- **Claude Code:** \`claude mcp add --transport http superlog ${euOrigin}/api/mcp\` — then run \`/mcp\`, choose \`superlog\`, and sign in in the browser.
- **Codex:** \`codex mcp add superlog --url ${euOrigin}/api/mcp\` — Codex opens the browser to sign in.
- **Cursor:** add \`{"mcpServers":{"superlog":{"url":"${euOrigin}/api/mcp"}}}\` to \`~/.cursor/mcp.json\` or \`.cursor/mcp.json\`, then choose Connect next to \`superlog\` in Settings → MCP.
- **VS Code:** add \`{"servers":{"superlog":{"type":"http","url":"${euOrigin}/api/mcp"}}}\` to \`.vscode/mcp.json\`, then start the server and sign in.
- **Other MCP clients:** add the region's \`/api/mcp\` URL above as a remote Streamable HTTP MCP server with OAuth sign-in.

Signing in through the MCP opens Superlog in the browser (where a new user signs up, names a workspace, and starts the free trial; a Freebuff user signs in with the email they used in Freebuff and picks their workspace). Pass \`goal\` and \`context\` on every MCP tool call.

If your current environment cannot connect an MCP server during this run, still finish instrumenting every service with OpenTelemetry (steps 2, 3, and Stacks), run the project's build and tests, and clearly instruct the person in step 7 to connect the Superlog MCP right away using the command above so they can verify telemetry, set up dashboards and alerts, and let their coding agent debug production issues.

A Freebuff workspace already emails every member about alerts, synthetic checks, and error issues, so skip the Slack paragraph in step 4 unless the person wants Slack too.

${telemetrySetupSteps("inline")}

## Stacks

The stack sections show the EU ingest endpoint; use the endpoint for your workspace's region instead.

${telemetrySetupStacks.map((stack) => `- **${stack}**: ${telemetrySetupStackSummaries[stack]}`).join("\n")}

${stacks}
`;
}
