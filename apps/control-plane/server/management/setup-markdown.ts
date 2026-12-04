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

The person signs up in their browser; you get the keys by polling. Use the EU region (${euOrigin}) unless the person says US (${usOrigin}).

1. Create a setup session:

       curl -s -X POST ${euOrigin}/api/agent-setup/sessions \\
         -H 'content-type: application/json' -d '{"client":"<your name, such as Claude Code>"}'

   The response has \`url\`, \`code\`, \`pollUrl\`, \`pollToken\`, and \`interval\`.
2. Open \`url\` in their browser (\`open\`, \`xdg-open\`, or \`start\`) and print it. Tell them the \`code\`; the page asks them to check it before sending you the keys. There they sign up, name the workspace, and start the free trial.
3. Keep working on step 2 while they do. Every \`interval\` seconds, poll:

       curl -s "$pollUrl" -H "authorization: Bearer $pollToken"

   202 means keep polling. 200 returns \`environment\` (the OTLP settings with an ingest key), \`apiKey\`, and \`apiBase\`, once. 410 means the session expired or was cancelled: start again.
4. Write \`environment\` into the app's untracked env file (such as \`.env.local\`, in \`.gitignore\`) and the variable names, without values, into the example env file. Keep \`apiKey\` in your shell as \`SUPERLOG_API_KEY\`, never in a file in the repository. Call the API with \`authorization: Bearer $SUPERLOG_API_KEY\`; the full reference is \`$apiBase/openapi.json\`.

${telemetrySetupSteps("api")}

## Stacks

${telemetrySetupStacks.map((stack) => `- **${stack}**: ${telemetrySetupStackSummaries[stack]}`).join("\n")}

${stacks}
`;
}
