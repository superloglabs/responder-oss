import {
  daytonaSecretPlaceholderPrefix,
  parseSubscriptionAuth,
  runOnlyRefreshToken,
  subscriptionCliVersion,
} from "@responder/core/automations/chatgpt-subscription";
import { sandboxHome } from "@responder/core/sandbox-config";
import { setTimeout as sleep } from "node:timers/promises";
import { isVercelSandboxSession, type SandboxSession } from "./sandbox-session.js";
import {
  AutomationHarnessError,
  AutomationSubscriptionRefusalError,
  assertAutomationHarnessModelCompatibility,
  assertAutomationWorkspaceHasNoSymlinkRedirects,
  automationHarnessMaxOutputTokens,
  automationWorkspaceRoot,
  type AutomationHarnessInput,
  type AutomationHarnessResult,
  harnessInvocation,
  modelBrokerTokenEnvironmentVariable,
  prebuiltHarnessMarker,
  prebuiltHarnessRoot,
  resolveAutomationWorkspacePath,
  automationToolCallTimeoutMs,
  validateAutomationContextServers,
  validateAutomationToolServer,
  validateBrokerBaseUrl,
} from "./automation-harness.js";

// Runs on Responder or customer API keys go through the model broker, which
// has been checked with this release only. Subscription runs use
// subscriptionCliVersion.
export const codexCliVersion = "0.161.0";
const subscriptionHome = `${sandboxHome}/.responder-subscription-auth`;
// Native authentication stays in the trusted parent; all model tools use this
// OS-enforced profile. Never fall back to an unsandboxed subscription run.
export const subscriptionPermissionConfig = [
  'default_permissions="subscription"',
  'approval_policy="never"',
  `permissions.subscription.filesystem={ ":minimal"="read", "/opt/responder/codex"="read", "${automationWorkspaceRoot}"="write", ":tmpdir"="write", ":slash_tmp"="write", "${subscriptionHome}"="deny" }`,
  "permissions.subscription.network.enabled=true",
];

const codexMinimumNodeMajorVersion = 16;
const codexInstallRoot = `${automationWorkspaceRoot}/.responder/codex/${codexCliVersion}`;
const codexPrebuiltExecutable = `${prebuiltHarnessRoot}/codex/${codexCliVersion}/node_modules/.bin/codex`;
const subscriptionInstallRoot = `${prebuiltHarnessRoot}/codex/${subscriptionCliVersion}`;
const subscriptionExecutable = `${subscriptionInstallRoot}/node_modules/.bin/codex`;
const codexExecutable = `${codexInstallRoot}/node_modules/.bin/codex`;
const codexHome = `${automationWorkspaceRoot}/.responder/codex-home`;
const promptPath = `${automationWorkspaceRoot}/.responder/automation-prompt.txt`;
// The sandbox API writes only inside the workspace, so the cache is staged
// here as root and moved into its private directory before any tool runs.
const stagedSubscriptionAuthPath = `${automationWorkspaceRoot}/.responder/subscription-auth.json`;

function commandSucceeded(output: string): boolean {
  return /(?:^|\n)Process exited with code 0(?:\n|$)/u.test(output);
}

// The error of the turn.failed event that ended the run, if any.
function turnFailure(output: string): string | null {
  for (const line of output.split("\n").reverse()) {
    if (!line.includes("\"turn.failed\"")) continue;
    let event: { error?: { message?: unknown }; type?: unknown };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type !== "turn.failed") continue;
    return typeof event.error?.message === "string" ? event.error.message : null;
  }
  return null;
}

// The error Codex reported last, from a turn.failed or error event.
function codexError(output: string): string | null {
  for (const line of output.split("\n").reverse()) {
    if (!line.includes("\"turn.failed\"") && !line.includes("\"error\"")) continue;
    let event: { error?: { message?: unknown }; message?: unknown; type?: unknown };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const message = event.type === "turn.failed"
      ? event.error?.message
      : event.type === "error" ? event.message : undefined;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return null;
}

// Why a run failed: the error Codex reported, or else its exit code.
function harnessFailure(output: string): string {
  const exitCode = /(?:^|\n)Process exited with code (\d+)(?:\n|$)/u.exec(output)?.[1];
  const reason = codexError(output) ?? (exitCode ? `Codex exited with code ${exitCode}` : null);
  return reason ? `Codex automation harness failed: ${reason}` : "Codex automation harness failed";
}

// Codex checks the ChatGPT workspace of the login before the turn. ChatGPT
// answers 401 when it has revoked the access token, which happens when the
// account's plan or workspace changes. The token has not expired, so the
// stored login is refreshed after the run.
// Newer clients answer the 401 by refreshing the login, which a run cannot do
// with its run-only refresh token, and report that instead.
const loginRejectedFailures = [
  "workspace routing discovery unauthorized (401)",
  "Your access token could not be refreshed.",
];
const loginRejectedRefusal =
  "ChatGPT rejected the login of the connected subscription. This happens when the ChatGPT plan or workspace changes. If the next run fails the same way, reconnect ChatGPT in model settings.";

// Names the ChatGPT refusals the organization can fix itself.
function subscriptionRefusal(output: string, model: string): string | null {
  const failure = turnFailure(output) ?? codexError(output) ?? "";
  if (loginRejectedFailures.some((text) => failure.includes(text))) return loginRejectedRefusal;
  // A ChatGPT account serves fewer models than the included catalog.
  if (failure.includes("model is not supported when using Codex with a ChatGPT account"))
    return `${model} is not available with the connected ChatGPT subscription. Choose another model for this automation.`;
  if (failure.includes("auth error code: deactivated_workspace"))
    return "The ChatGPT workspace of the connected subscription is deactivated. Reconnect a ChatGPT account with an active plan.";
  const message = responseErrorMessage(failure);
  // The ChatGPT plan's Codex usage limit. Codex's message says how to add
  // credit and when the limit resets.
  const usageLimit = /hit your usage limit\.\s*(.*)$/su.exec(message);
  if (usageLimit)
    return `The connected ChatGPT subscription has reached its usage limit.${usageLimit[1] ? ` ${usageLimit[1].trim()}` : ""}`;
  // A ChatGPT Business or Enterprise workspace pays for Codex with credits,
  // and its owner can cap what members spend.
  if (message.includes("Your workspace is out of credits."))
    return "The ChatGPT workspace of the connected subscription is out of credits. Add credits in ChatGPT, or ask the workspace owner to add them.";
  if (/You hit your spend cap set (in your workspace|by the owner of your workspace)\./u.test(message))
    return "The connected ChatGPT subscription has reached the spend cap of its ChatGPT workspace. Raise the cap in ChatGPT, or ask the workspace owner to raise it.";
  return null;
}

// OpenAI ends a response with server_is_overloaded when the model is at
// capacity, and Codex ends the turn on it without retrying. The thread is
// resumed after each of these delays.
export const codexCapacityRetryDelaysMs = [30_000, 60_000];
const codexCapacityFailure = "Selected model is at capacity. Please try a different model.";
export const codexCapacityResumePrompt =
  "Your last model request failed because the model was at capacity. Continue the task from where you stopped. Do not repeat actions that already completed.";

const codexThreadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

// The thread Codex started, from its thread.started event.
function codexThreadId(output: string): string | null {
  for (const line of output.split("\n")) {
    if (!line.includes("\"thread.started\"")) continue;
    let event: { thread_id?: unknown; type?: unknown };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type !== "thread.started") continue;
    return typeof event.thread_id === "string" && codexThreadIdPattern.test(event.thread_id) ? event.thread_id : null;
  }
  return null;
}

function codexThreadIdValue(threadId: string): string {
  if (!codexThreadIdPattern.test(threadId)) throw new Error("Invalid Codex thread ID");
  return threadId;
}

// Codex may report a failed request as the response body serialized to JSON.
// Returns the error message inside such a body, or the failure as it is.
function responseErrorMessage(failure: string): string {
  try {
    const body: { error?: { message?: unknown } } = JSON.parse(failure);
    if (typeof body?.error?.message === "string") return body.error.message;
  } catch {
    // Not a serialized response body.
  }
  return failure;
}

// Whether Codex started any item, such as a message or a command, before the
// turn failed.
function turnDidWork(output: string): boolean {
  return output.split("\n").some((line) => {
    if (!line.includes("\"item.")) return false;
    try {
      const event: { item?: { type?: unknown }; type?: unknown } = JSON.parse(line);
      // Codex reports its own notices, such as a failed WebSocket attempt
      // before it retries over HTTPS, as error items. They are not work.
      return typeof event.type === "string" && event.type.startsWith("item.") && event.item?.type !== "error";
    } catch {
      return false;
    }
  });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function subscriptionRootCommand(command: string): string {
  return `if [ "$(id -u)" -eq 0 ]; then sh -c ${shellQuote(command)}; else sudo -n --preserve-env=PATH,${modelBrokerTokenEnvironmentVariable} -- sh -c ${shellQuote(command)}; fi`;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function buildCodexAutomationCommand(
  input: AutomationHarnessInput,
  executable = input.model.subscription ? subscriptionExecutable : codexExecutable,
  resumeThreadId?: string,
): string {
  assertAutomationHarnessModelCompatibility("codex", input.model);
  const workspacePath = resolveAutomationWorkspacePath(input.workspacePath);
  const brokerBaseUrl = validateBrokerBaseUrl(input.model.brokerBaseUrl);
  const contextServers = validateAutomationContextServers(input.contextServers);
  const toolServer = validateAutomationToolServer(input.toolServer, contextServers);
  // Not --ephemeral: Codex keeps the thread in its home so the run can resume
  // after a capacity failure.
  const args = [
    "exec",
    "--json",
    "--ignore-user-config",
    "--ignore-rules",
    "--strict-config",
    "--skip-git-repo-check",
    "--color",
    "never",
    ...(input.model.subscription
      ? subscriptionPermissionConfig.flatMap((value) => ["--config", value])
      : ["--dangerously-bypass-approvals-and-sandbox"]),
    "--model",
    input.model.model,
    "--cd",
    workspacePath,
    ...(input.model.subscription
      ? [
          "--config",
          'model_provider="openai"',
          "--config",
          'forced_login_method="chatgpt"',
          "--config",
          'cli_auth_credentials_store="file"',
        ]
      : [
          "--config",
          `model_provider=${tomlString("responder")}`,
          "--config",
          `model_providers.responder.name=${tomlString("Responder model broker")}`,
          "--config",
          `model_providers.responder.base_url=${tomlString(brokerBaseUrl)}`,
          "--config",
          `model_providers.responder.env_key=${tomlString(modelBrokerTokenEnvironmentVariable)}`,
          "--config",
          `model_providers.responder.wire_api=${tomlString("responses")}`,
        ]),
    // Reasoning summaries are shown on the run page.
    "--config",
    `model_reasoning_summary=${tomlString("auto")}`,
    "--config",
    `shell_environment_policy.inherit=${tomlString("core")}`,
    "--config",
    "shell_environment_policy.ignore_default_excludes=false",
    "--config",
    `shell_environment_policy.filters={ ${modelBrokerTokenEnvironmentVariable} = ${tomlString("exclude")} }`,
    "--config",
    "allow_login_shell=false",
    ...contextServers.flatMap((server) => [
      "--config",
      `mcp_servers.${server.name}.url=${tomlString(server.url)}`,
      "--config",
      `mcp_servers.${server.name}.bearer_token_env_var=${tomlString(modelBrokerTokenEnvironmentVariable)}`,
      // Nobody can answer an approval prompt in an unattended run, and the
      // broker already limits what each server can do.
      "--config",
      `mcp_servers.${server.name}.default_tools_approval_mode=${tomlString("approve")}`,
    ]),
    ...(toolServer
      ? [
          "--config",
          `mcp_servers.${toolServer.name}.command=${tomlString(toolServer.command)}`,
          "--config",
          `mcp_servers.${toolServer.name}.args=[${toolServer.args.map(tomlString).join(", ")}]`,
          "--config",
          `mcp_servers.${toolServer.name}.default_tools_approval_mode=${tomlString("approve")}`,
          // Opening a pull request can outlast Codex's default tool timeout.
          "--config",
          `mcp_servers.${toolServer.name}.tool_timeout_sec=${Math.ceil(automationToolCallTimeoutMs / 1_000)}`,
        ]
      : []),
    ...(resumeThreadId ? ["resume", codexThreadIdValue(resumeThreadId), codexCapacityResumePrompt] : ["-"]),
  ];

  return [
    "set -eu",
    `if [ -z "\${${modelBrokerTokenEnvironmentVariable}:-}" ]; then echo 'Model broker token is unavailable' >&2; exit 1; fi`,
    // A subscription run's home is removed when it ends. The broker's is in
    // the workspace, so each turn starts without the previous turn's thread.
    ...(resumeThreadId || input.model.subscription ? [] : [`rm -rf ${shellQuote(codexHome)}`]),
    `mkdir -p ${shellQuote(codexHome)}`,
    ...(input.model.subscription
      ? ["unset OPENAI_API_KEY CODEX_API_KEY CODEX_ACCESS_TOKEN"]
      : []),
    `trap ${shellQuote(`rm -f ${shellQuote(promptPath)}`)} EXIT`,
    harnessInvocation(
      `CODEX_HOME=${shellQuote(input.model.subscription ? subscriptionHome : codexHome)} ${shellQuote(executable)} ${args.map(shellQuote).join(" ")} < ${shellQuote(resumeThreadId ? "/dev/null" : promptPath)}`,
      input.eventsPath,
      !!resumeThreadId,
    ),
  ].join("\n");
}

// Returns the executable to run: the snapshot's prebuilt copy when it has the
// pinned version, otherwise a copy installed now.
export async function prepareCodexAutomationHarness(
  session: SandboxSession,
  subscription = false,
): Promise<string> {
  const version = subscription ? subscriptionCliVersion : codexCliVersion;
  const installRoot = subscription ? subscriptionInstallRoot : codexInstallRoot;
  const executable = subscription ? subscriptionExecutable : codexExecutable;
  const prebuiltExecutable = subscription ? subscriptionExecutable : codexPrebuiltExecutable;
  const expectedVersion = `codex-cli ${version}`;
  const command = [
    "set -eu",
    `unset ${modelBrokerTokenEnvironmentVariable}`,
    `if [ -x ${shellQuote(prebuiltExecutable)} ] && [ "$(${shellQuote(prebuiltExecutable)} --version)" = ${shellQuote(expectedVersion)} ]; then echo ${shellQuote(prebuiltHarnessMarker)}; exit 0; fi`,
    `mkdir -p ${shellQuote(installRoot)}`,
    `if [ -x ${shellQuote(executable)} ] && [ "$(${shellQuote(executable)} --version)" = ${shellQuote(expectedVersion)} ]; then exit 0; fi`,
    `node -e ${shellQuote(`if (Number(process.versions.node.split(".")[0]) < ${codexMinimumNodeMajorVersion}) process.exit(1)`)}`,
    `npm install --prefix ${shellQuote(installRoot)} --ignore-scripts --no-audit --no-fund --no-package-lock --no-save ${shellQuote(`@openai/codex@${version}`)}`,
    `[ "$(${shellQuote(executable)} --version)" = ${shellQuote(expectedVersion)} ]`,
  ].join("\n");
  const output = await session.execCommand({
    cmd: subscription ? subscriptionRootCommand(command) : command,
    maxOutputTokens: 2_000,
    workdir: automationWorkspaceRoot,
  });
  if (!commandSucceeded(output)) {
    throw new Error("Unable to prepare the pinned Codex automation harness");
  }
  return output.includes(prebuiltHarnessMarker) ? prebuiltExecutable : executable;
}

export async function runCodexAutomation(
  session: SandboxSession,
  input: AutomationHarnessInput,
  { capacityRetryDelaysMs = codexCapacityRetryDelaysMs }: { capacityRetryDelaysMs?: readonly number[] } = {},
): Promise<AutomationHarnessResult> {
  await assertAutomationWorkspaceHasNoSymlinkRedirects(
    session,
    input.workspacePath,
  );
  const executable = await prepareCodexAutomationHarness(session, !!input.model.subscription);
  await session.materializeEntry({
    entry: { type: "file", content: input.prompt },
    path: promptPath,
  });
  let output = "";
  let attempt = "";
  try {
    if (input.model.subscription) {
      const { tokens } = parseSubscriptionAuth(input.model.subscription.authJson);
      if (tokens.refresh_token !== runOnlyRefreshToken || !tokens.access_token.startsWith(daytonaSecretPlaceholderPrefix))
        throw new Error("Subscription runs require a run-only credential cache");
      const prepared = await session.execCommand({
        // The trusted launcher needs host root to create the nested user namespace.
        // Tools run with dropped capabilities and the native filesystem policy.
        cmd: subscriptionRootCommand(
          `set -eu; chmod 755 ${sandboxHome}; chown -R 0:0 ${automationWorkspaceRoot}; umask 077; test ! -L ${subscriptionHome}; mkdir -p ${subscriptionHome}; chmod 700 ${subscriptionHome}`,
        ),
        maxOutputTokens: 1000,
        workdir: automationWorkspaceRoot,
      });
      if (!commandSucceeded(prepared))
        throw new Error("Unable to prepare subscription credentials");
      if (isVercelSandboxSession(session)) {
        // The workspace is now root's, and Vercel writes files as its own user.
        const staged = await session.execCommand({
          cmd: subscriptionRootCommand(
            // The agent controlled the workspace in earlier turns. Removing the path
            // first, and refusing to write over anything that reappears, keeps a
            // planted link from redirecting root's write.
            `set -euC; umask 077; rm -f ${stagedSubscriptionAuthPath}; printf %s ${shellQuote(Buffer.from(input.model.subscription.authJson).toString("base64"))} | base64 -d > ${stagedSubscriptionAuthPath}`,
          ),
          maxOutputTokens: 1000,
          workdir: automationWorkspaceRoot,
        });
        if (!commandSucceeded(staged))
          throw new Error("Unable to prepare subscription credentials");
      } else {
        await session.materializeEntry({
          entry: { type: "file", content: input.model.subscription.authJson },
          path: stagedSubscriptionAuthPath,
          runAs: "root",
        });
      }
      const moved = await session.execCommand({
        cmd: subscriptionRootCommand(
          `set -eu; umask 077; test ! -L ${stagedSubscriptionAuthPath}; mv -f ${stagedSubscriptionAuthPath} ${subscriptionHome}/auth.json; chmod 600 ${subscriptionHome}/auth.json`,
        ),
        maxOutputTokens: 1000,
        workdir: automationWorkspaceRoot,
      });
      if (!commandSucceeded(moved))
        throw new Error("Unable to prepare subscription credentials");
    }
    const runCodex = (resumeThreadId?: string) =>
      session.execCommand({
        cmd: input.model.subscription
          ? subscriptionRootCommand(buildCodexAutomationCommand(input, executable, resumeThreadId))
          : buildCodexAutomationCommand(input, executable, resumeThreadId),
        maxOutputTokens: automationHarnessMaxOutputTokens,
        workdir: automationWorkspaceRoot,
      });
    attempt = output = await runCodex();
    for (const delayMs of capacityRetryDelaysMs) {
      if (commandSucceeded(attempt) || turnFailure(attempt) !== codexCapacityFailure) break;
      const threadId = codexThreadId(attempt);
      if (!threadId) break;
      await sleep(delayMs, undefined, input.signal ? { signal: input.signal } : {});
      // A resumed attempt prints only its own events.
      attempt = await runCodex(threadId);
      output += attempt;
    }
  } finally {
    if (input.model.subscription) {
      await session.execCommand({
        cmd: `if [ "$(id -u)" -eq 0 ]; then rm -rf ${subscriptionHome} ${stagedSubscriptionAuthPath}; else sudo -n rm -rf ${subscriptionHome} ${stagedSubscriptionAuthPath} && sudo -n chown -R "$(id -u):$(id -g)" ${automationWorkspaceRoot}; fi`,
        maxOutputTokens: 1000,
        workdir: automationWorkspaceRoot,
      });
    }
  }
  if (input.model.subscription) {
    const tokens = parseSubscriptionAuth(input.model.subscription.authJson).tokens;
    for (const secret of [tokens.access_token, tokens.id_token]) {
      output = output.replaceAll(secret, "[redacted]");
      attempt = attempt.replaceAll(secret, "[redacted]");
    }
  }
  // Checked after redaction so a failed run can keep its transcript. The
  // last attempt names the failure.
  if (!commandSucceeded(attempt)) {
    const refusal = input.model.subscription ? subscriptionRefusal(attempt, input.model.model) : null;
    if (refusal) {
      throw new AutomationSubscriptionRefusalError(refusal, output, {
        loginRejected: refusal === loginRejectedRefusal,
        workStarted: turnDidWork(output),
      });
    }
    throw new AutomationHarnessError(harnessFailure(attempt), output);
  }
  return { eventStream: output };
}
