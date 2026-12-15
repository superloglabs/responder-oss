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

You are setting it up end to end: account, instrumentation, dashboards, alerts, and deploy. Don't stop to ask the person what to set up; set up everything below and say what you are doing as you go.

## 1. Connect to Superlog

If your environment already has a key in \`SUPERLOG_INGEST_KEY\`, as Freebuff gives you, skip the sign-up below:

- A key starting with \`slk_\` that Freebuff gave you is a workspace API key, not an ingest key. Freebuff sets up workspaces in the EU region only. Keep it in your shell as \`SUPERLOG_API_KEY\`, use \`apiBase\` ${euOrigin}/api/v1, and create an ingest key with it:

      curl -s -X POST ${euOrigin}/api/v1/ingest-keys \\
        -H "authorization: Bearer $SUPERLOG_API_KEY" \\
        -H 'content-type: application/json' -d '{"name":"local development"}'

  The response's \`environment\` holds the OTLP settings with the new ingest key; write it as in item 4 below. Create one more ingest key per deploy environment the same way. The API key stops working after 24 hours; ingest keys keep working. A Freebuff workspace emails every member about alerts, synthetic checks, and error issues, so skip the Slack paragraph in section 4 (Build dashboards and alerts) unless the person asks for Slack.
- A key starting with \`sl_ingest_\` is an ingest key. It sends to the region it was created in: ${euOrigin}/api/ingest for keys from ${euOrigin}, ${usOrigin}/api/ingest for keys from ${usOrigin}. When you can't tell, use the EU endpoint; if it answers 401, the key is from the US region. Set \`OTEL_EXPORTER_OTLP_ENDPOINT\` to that endpoint, \`OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf\`, and \`OTEL_EXPORTER_OTLP_HEADERS=x-api-key=<the key>\`. Dashboards and alerts need an API key, so still run the setup session below for one, in the same region.

Otherwise, the person signs up in their browser; you get the keys by polling. Superlog has two regions, and the region the session is created in decides every later URL: creating the session gives you \`url\` and \`pollUrl\`, and the 200 poll response gives you \`apiBase\` and the \`environment\` with the ingest endpoint. Use those and never build them yourself. Use the EU region unless the person says US.

1. Create a setup session in their region:

       # EU (default)
       curl -s -X POST ${euOrigin}/api/agent-setup/sessions \\
         -H 'content-type: application/json' -d '{"client":"<your name, such as Claude Code>"}'

       # US
       curl -s -X POST ${usOrigin}/api/agent-setup/sessions \\
         -H 'content-type: application/json' -d '{"client":"<your name, such as Claude Code>"}'

   The response has \`url\`, \`code\`, \`pollUrl\`, \`pollToken\`, and \`interval\`.
2. Open \`url\` in their browser (\`open\`, \`xdg-open\`, or \`start\`) and print it. Tell them the \`code\`; the page asks them to check it before sending you the keys. There they sign up, name the workspace, and start the free trial.
3. Keep working on step 2 while they do. Every \`interval\` seconds, poll:

       curl -s "$pollUrl" -H "authorization: Bearer $pollToken"

   202 means keep polling. 200 returns \`environment\` (the OTLP settings with an ingest key), \`apiKey\`, and \`apiBase\`, once. 410 means the session expired or was cancelled: start again.
4. Write \`environment\` into the app's untracked env file (such as \`.env.local\`, in \`.gitignore\`) and the variable names, without values, into the example env file.
5. Check \`apiKey\` before using it. When it is null, \`apiKeyError\` says why (the person signed out before you collected the keys): keep the ingest key you got, and create a new session for the API key you need for dashboards and alerts. Otherwise keep \`apiKey\` in your shell as \`SUPERLOG_API_KEY\`, never in a file in the repository. Call the API with \`authorization: Bearer $SUPERLOG_API_KEY\`; the full reference is \`$apiBase/openapi.json\`.

${telemetrySetupSteps("api")}

## Stacks

The stack sections show the EU ingest endpoint; use the endpoint from your session's \`environment\` instead.

${telemetrySetupStacks.map((stack) => `- **${stack}**: ${telemetrySetupStackSummaries[stack]}`).join("\n")}

${stacks}
`;
}
