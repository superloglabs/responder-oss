import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { Manifest } from "@openai/agents/sandbox";
import {
  VercelSandboxClient,
  VercelSandboxSession,
  type VercelSandboxSessionState,
} from "@openai/agents-extensions/sandbox/vercel";
import { decryptCredentials } from "@responder/core/credentials/encryption";
import { sandboxWorkspaceRoot, type VercelSandboxConfig } from "@responder/core/sandbox-config";
import {
  daytonaSecretPlaceholderPrefix,
  subscriptionSecretHosts,
} from "@responder/core/automations/chatgpt-subscription";
import {
  defaultSandboxAllowedDomains,
  sandboxAllowedDomains,
  type SandboxNetwork,
} from "@responder/core/sandbox-network";
import { Sandbox, type Command, type CommandFinished } from "@vercel/sandbox";
import { reportWorkerException, type WorkerErrorContext } from "./monitoring.js";
import { miseVersionsHost, sandboxSnapshotResources, vercelSandboxPath } from "./sandbox-snapshot.js";
import type { SandboxSecretMount } from "./sandbox-session.js";

type VercelSandboxSessionArguments = ConstructorParameters<typeof VercelSandboxSession>[0];
type NetworkPolicy = Parameters<Sandbox["updateNetworkPolicy"]>[0];
type VercelCommandParams = Parameters<Sandbox["runCommand"]>[0];
type NetworkPolicyRule = Exclude<
  Exclude<NetworkPolicy, string>["allow"],
  string[] | undefined
>[string][number];

// Longer than the longest run. Vercel stops a sandbox the worker lost.
const vercelSandboxTimeoutMs = 2 * 60 * 60 * 1_000;
// Matches how long Daytona keeps a paused sandbox.
const pausedSnapshotLifetimeMs = 24 * 60 * 60 * 1_000;
const vercelCreateAttempts = 3;
const vercelCreateRetryDelayMs = 5_000;
// Vercel's file API writes about 1 MB/s per request, so a file is sent as
// parts in parallel. Sixteen 4 MB parts keep about 64 MB in memory per upload.
const uploadPartBytes = 4 * 1024 * 1024;
const uploadConcurrency = 16;
// Enough waits to outlast the sandbox even when each one drops early.
const commandWaitAttempts = 50;
const commandWaitRetryDelayMs = 2_000;

// The firewall can only match a whole header, so each place a credential
// usually goes needs its own rule. A placeholder anywhere else reaches the
// host unchanged and the request is rejected.
const authorizationSchemes = ["", "Bearer ", "Bot ", "Token ", "bearer ", "token "];
const credentialHeaders = [
  "api-key",
  "dd-api-key",
  "dd-application-key",
  "private-token",
  "x-api-key",
  "x-api-token",
  "x-auth-token",
  "x-goog-api-key",
  "x-token",
];

export function createVercelSandboxClient(
  config: VercelSandboxConfig,
  options: { pauseOnExit: boolean },
): VercelSandboxClient {
  return new VercelSandboxClient({
    ...config.vercel,
    // Capturing a snapshot on close only helps a sandbox that is resumed.
    workspacePersistence: options.pauseOnExit ? "snapshot" : "tar",
  });
}

function vercelErrorStatus(error: unknown): unknown {
  return typeof error === "object" && error !== null && "response" in error
    ? (error.response as { status?: unknown } | undefined)?.status
    : undefined;
}

function isRetryableVercelError(error: unknown): boolean {
  const status = vercelErrorStatus(error);
  return typeof status !== "number" || status === 429 || status >= 500;
}

// Vercel deletes a paused turn's snapshot when it expires and answers a start
// from it with 410 Gone. The next turn then starts in a fresh sandbox.
export class PausedSandboxExpiredError extends Error {
  override name = "PausedSandboxExpiredError";
}

const droppedConnectionCodes = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

// A wait that ended without the command's result: the stream ended early,
// the connection closed, or Vercel answered with a server error.
function isDroppedVercelWait(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "StreamError") return true;
  if ("response" in error) return isRetryableVercelError(error);
  const cause = error.cause as { code?: unknown } | undefined;
  return error.message === "terminated" ||
    error.message === "fetch failed" ||
    droppedConnectionCodes.has(String((error as { code?: unknown }).code)) ||
    droppedConnectionCodes.has(String(cause?.code));
}

function defaultSleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

// A waited command streams its result over the request that started it. When
// the command runs for minutes without output, that stream can end without
// the result. So the command runs detached, the worker waits on it with a
// separate request, and a wait that drops is started again.
export async function runVercelCommand(
  sandbox: Pick<Sandbox, "runCommand">,
  params: VercelCommandParams,
  sleep: (delayMs: number) => Promise<void> = defaultSleep,
): Promise<CommandFinished> {
  const command = await sandbox.runCommand({ ...params, detached: true }) as Command;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await command.wait(params.signal ? { signal: params.signal } : undefined);
    } catch (error) {
      if (
        attempt >= commandWaitAttempts ||
        params.signal?.aborted ||
        !isDroppedVercelWait(error)
      ) {
        throw error;
      }
      console.error(JSON.stringify({
        attempt,
        cmdId: command.cmdId,
        error: error instanceof Error ? error.message : String(error),
        event: "vercel_command_wait_retry",
      }));
      await sleep(commandWaitRetryDelayMs);
    }
  }
}

// The SDK session runs every command as one waited request. This sends its
// commands through runVercelCommand instead.
function reattachCommands(sandbox: Sandbox): void {
  const runCommand = sandbox.runCommand.bind(sandbox);
  const start = { runCommand } as Pick<Sandbox, "runCommand">;
  Object.defineProperty(sandbox, "runCommand", {
    value: (
      commandOrParams: string | VercelCommandParams,
      args?: string[],
      options?: { signal?: AbortSignal; timeoutMs?: number },
    ) => {
      const params: VercelCommandParams = typeof commandOrParams === "string"
        ? { args, cmd: commandOrParams, signal: options?.signal, timeoutMs: options?.timeoutMs }
        : commandOrParams;
      return params.detached ? runCommand(params) : runVercelCommand(start, params);
    },
  });
}

// Starts the sandbox here rather than through the SDK client, which cannot
// choose a region or a starting snapshot. The session runs on what it returns.
async function startVercelSession(
  config: VercelSandboxConfig,
  state: VercelSandboxSessionState,
  snapshotId: string,
): Promise<VercelSandboxSession> {
  const sandbox = await Sandbox.create({
    ...config.vercel,
    persistent: false,
    region: config.region,
    resources: { vcpus: config.vcpus ?? sandboxSnapshotResources.cpu },
    source: { snapshotId, type: "snapshot" },
    timeout: vercelSandboxTimeoutMs,
  });
  try {
    // The SDK client was written for the older sandbox shape.
    Object.defineProperty(sandbox, "sandboxId", { value: sandbox.name });
    reattachCommands(sandbox);
    const session = new VercelSandboxSession({
      credentials: config.vercel,
      sandbox: sandbox as unknown as VercelSandboxSessionArguments["sandbox"],
      state: {
        ...state,
        ...config.vercel,
        authenticationMode: "explicit",
        // Set on every start, so a resumed session gets the current value.
        environment: { ...state.environment, PATH: vercelSandboxPath },
        sandboxId: sandbox.name,
        snapshotExpirationMs: pausedSnapshotLifetimeMs,
        snapshotId,
        snapshotSandboxId: undefined,
        snapshotSupported: true,
        timeoutMs: vercelSandboxTimeoutMs,
      },
    });
    await session.prepareWorkspaceRoot();
    return session;
  } catch (error) {
    await sandbox.stop().catch(() => undefined);
    throw error;
  }
}

export async function createVercelSandboxSession(
  config: VercelSandboxConfig,
  persistence: VercelSandboxSessionState["workspacePersistence"],
  signal?: AbortSignal,
  sleep: (delayMs: number) => Promise<void> = defaultSleep,
): Promise<VercelSandboxSession> {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      const session = await startVercelSession(config, {
        environment: {},
        manifest: new Manifest({ root: sandboxWorkspaceRoot }),
        sandboxId: "",
        workspacePersistence: persistence,
      }, config.sandboxSnapshotName);
      if (signal?.aborted) {
        await session.close().catch(() => undefined);
        signal.throwIfAborted();
      }
      return session;
    } catch (error) {
      if (attempt >= vercelCreateAttempts || signal?.aborted || !isRetryableVercelError(error)) {
        throw error;
      }
      console.error(JSON.stringify({
        attempt,
        errorName: error instanceof Error ? error.name : typeof error,
        event: "vercel_sandbox_create_retry",
      }));
      await sleep(vercelCreateRetryDelayMs);
    }
  }
}

export function vercelSecretPlaceholder(): string {
  // Daytona's format, so redaction and the subscription checks cover both.
  return `${daytonaSecretPlaceholderPrefix}${randomBytes(24).toString("hex")}`;
}

function secretValue(secret: SandboxSecretMount): string {
  if (secret.value) return secret.value;
  if (!secret.encryptedValue) {
    throw new Error(
      `Workspace secret ${secret.environmentVariable} must be saved again before it can be used`,
    );
  }
  return decryptCredentials<{ value: string }>(secret.encryptedValue).value;
}

// On the domains Superlog allows by default, a request that carries a
// credential the sandbox did not get from a mounted secret has every
// credential header emptied, so code in the sandbox cannot act as an account
// of its own there. Requests without credentials are left alone, which keeps
// public downloads working. Domains a workspace adds are left as they are.
const clearedCredentialHeaders = ["authorization", "cookie", "proxy-authorization", ...credentialHeaders];
const clearedCredentials = Object.fromEntries(clearedCredentialHeaders.map((header) => [header, ""]));
const credentialClearingDomains = new Set([
  ...defaultSandboxAllowedDomains.flatMap((domain) =>
    domain.startsWith("*.") ? [domain, domain.slice(2)] : [domain]
  ),
  miseVersionsHost,
  ...subscriptionSecretHosts,
]);

function credentialClearingRules(): NetworkPolicyRule[] {
  return clearedCredentialHeaders.map((header) => ({
    match: { headers: [{ key: { exact: header } }] },
    transform: [{ headers: clearedCredentials }],
  }) as NetworkPolicyRule);
}

// On a domain where credentials are cleared, the swap also clears every other
// credential header on the request.
function secretRules(placeholder: string, value: string, clearOthers: boolean): NetworkPolicyRule[] {
  const rule = (header: string, sent: string, replacement: string) => ({
    match: { headers: [{ key: { exact: header }, value: { exact: sent } }] },
    transform: [{ headers: { ...(clearOthers ? clearedCredentials : {}), [header]: replacement } }],
  }) as NetworkPolicyRule;
  return [
    ...authorizationSchemes.map((scheme) =>
      rule("authorization", `${scheme}${placeholder}`, `${scheme}${value}`)
    ),
    ...credentialHeaders.map((header) => rule(header, placeholder, value)),
  ];
}

// A request forwarded here goes nowhere: the name never resolves, so the
// firewall answers 502.
const refusedRequestUrl = "https://egress-refused.invalid";

// On Superlog's host a sandbox reaches only the model and context brokers,
// and only with its own run's token, which then replaces every other
// credential on the request. Anything else is refused.
function applicationRules(network: SandboxNetwork): NetworkPolicyRule[] {
  const token = network.brokerToken;
  if (!token) return [];
  const brokerPath = { regex: network.application.brokerPathPattern };
  const credentials = { ...clearedCredentials, authorization: `Bearer ${token}`, "x-api-key": token };
  return [["authorization", `Bearer ${token}`], ["x-api-key", token]].map(([header, value]) => ({
    match: { headers: [{ key: { exact: header }, value: { exact: value } }], path: brokerPath },
    transform: [{ headers: credentials }],
  }) as NetworkPolicyRule);
}

// Each sandbox sees only placeholders, and the firewall swaps a placeholder
// for its value on requests to the secret's allowed hosts. Outbound access is
// limited to the workspace's list of domains and mise's version list, or open
// when the workspace has turned the restriction off. Real values
// stay out of the session state, which is saved to the database, so this is
// applied after every start. The firewall applies the first rule a request
// matches, so a secret's swap comes before the rules that clear or refuse.
export function secretNetworkPolicy(
  secrets: ReadonlyArray<{ allowedHosts: string[]; placeholder: string; value: string }>,
  network: SandboxNetwork | null = null,
): NetworkPolicy {
  const allow: Record<string, NetworkPolicyRule[]> = {};
  if (network) {
    for (const domain of [...sandboxAllowedDomains(network, secrets), miseVersionsHost]) {
      allow[domain] = [];
      // Vercel's `*.example.com` leaves out example.com itself, which
      // Daytona's includes.
      if (domain.startsWith("*.")) allow[domain.slice(2)] = [];
    }
  } else {
    allow["*"] = [];
  }
  for (const secret of secrets) {
    for (const host of secret.allowedHosts) {
      for (const domain of host.startsWith("*.") ? [host, host.slice(2)] : [host]) {
        // A secret never opens Superlog's host, where only the brokers are
        // reachable.
        if (domain === network?.application.host) continue;
        (allow[domain] ??= []).push(
          ...secretRules(secret.placeholder, secret.value, Boolean(network) && credentialClearingDomains.has(domain)),
        );
      }
    }
  }
  if (network) {
    for (const [domain, rules] of Object.entries(allow)) {
      if (domain === network.application.host) {
        allow[domain] = [...applicationRules(network), { forwardURL: refusedRequestUrl } as NetworkPolicyRule];
      } else if (credentialClearingDomains.has(domain)) {
        rules.push(...credentialClearingRules());
      }
    }
  }
  return { allow } as NetworkPolicy;
}

export async function applyVercelSandboxSecrets(
  session: VercelSandboxSession,
  config: VercelSandboxConfig,
  secrets: SandboxSecretMount[],
  network: SandboxNetwork | null = null,
): Promise<void> {
  const environment = session.state.environment;
  const mounted = Object.entries(environment)
    .filter(([, value]) => value.startsWith(daytonaSecretPlaceholderPrefix));
  if (secrets.length === 0 && mounted.length === 0 && !network) return;

  const placeholders = secrets.map((secret) => ({
    allowedHosts: secret.allowedHosts ?? [],
    environmentVariable: secret.environmentVariable,
    placeholder: secret.placeholder ?? vercelSecretPlaceholder(),
    value: secretValue(secret),
  }));
  const sandbox = await Sandbox.get({ ...config.vercel, name: session.state.sandboxId });
  await sandbox.updateNetworkPolicy(secretNetworkPolicy(placeholders, network));
  for (const [name] of mounted) delete environment[name];
  for (const secret of placeholders) {
    environment[secret.environmentVariable] = secret.placeholder;
  }
}

// Captures the snapshot the next turn resumes from, which also stops the
// sandbox. Closing the session afterwards does not capture another.
export async function captureVercelSandboxSnapshot(
  session: VercelSandboxSession,
  config: VercelSandboxConfig,
): Promise<void> {
  const sandbox = await Sandbox.get({ ...config.vercel, name: session.state.sandboxId });
  const snapshot = await sandbox.snapshot({ expiration: pausedSnapshotLifetimeMs });
  session.state.snapshotId = snapshot.snapshotId;
  session.state.snapshotSandboxId = session.state.sandboxId;
}

export async function resumeVercelSandbox(
  client: VercelSandboxClient,
  persistedState: Record<string, unknown>,
  config: VercelSandboxConfig,
): Promise<VercelSandboxSession> {
  const state = await client.deserializeSessionState(persistedState);
  if (!resumedSameVercelSandbox(persistedState) || !state.snapshotId) {
    throw new Error("The paused sandbox has no snapshot");
  }
  try {
    return await startVercelSession(config, state, state.snapshotId);
  } catch (error) {
    if (vercelErrorStatus(error) === 410) {
      throw new PausedSandboxExpiredError("The paused sandbox's snapshot has expired", { cause: error });
    }
    throw error;
  }
}

// A sandbox resumes from the snapshot its pause captured, under a new ID.
export function resumedSameVercelSandbox(persistedState: Record<string, unknown>): boolean {
  return Boolean(persistedState.snapshotId) &&
    persistedState.snapshotSandboxId === persistedState.sandboxId;
}

export async function closeVercelSandbox(
  session: VercelSandboxSession,
  context: Omit<WorkerErrorContext, "operation" | "sandboxId">,
  reportException: typeof reportWorkerException = reportWorkerException,
): Promise<void> {
  const sandboxId = session.state.sandboxId;
  try {
    await session.close();
  } catch (error) {
    console.error(JSON.stringify({
      error: error instanceof Error ? error.message : String(error),
      event: "vercel_sandbox_cleanup_failed",
      sandboxId,
      ...context,
    }));
    await reportException(error, { operation: "sandbox_cleanup", sandboxId, ...context });
  }
}

function sandboxForSession(session: VercelSandboxSession): Promise<Sandbox> {
  const { projectId, sandboxId, teamId, token } = session.state;
  if (!projectId || !teamId || !token) {
    throw new Error("Vercel credentials are unavailable for file transfer");
  }
  return Sandbox.get({ name: sandboxId, projectId, teamId, token });
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

async function runChecked(sandbox: Sandbox, command: string): Promise<void> {
  const result = await runVercelCommand(sandbox, { args: ["-c", command], cmd: "/bin/sh" });
  if (result.exitCode !== 0) throw new Error("Unable to write a file to the Vercel sandbox");
}

// Written in parts, because Vercel's file API holds each write in memory and
// a repository archive can reach several gigabytes. The parts are written at
// the same time and joined in order in the sandbox.
export async function uploadVercelSandboxFile(
  session: VercelSandboxSession,
  localPath: string,
  remotePath: string,
  options: { concurrency?: number; partBytes?: number } = {},
): Promise<void> {
  const partBytes = options.partBytes ?? uploadPartBytes;
  const concurrency = options.concurrency ?? uploadConcurrency;
  if (!Number.isSafeInteger(partBytes) || partBytes <= 0 || !Number.isSafeInteger(concurrency) || concurrency <= 0) {
    throw new RangeError("Upload part size and concurrency must be positive integers");
  }
  const sandbox = await sandboxForSession(session);
  const partsPath = `${remotePath}.parts`;
  const quotedPath = shellQuote(remotePath);
  const quotedParts = shellQuote(partsPath);
  const file = await open(localPath, "r");
  try {
    const { size } = await file.stat();
    const partCount = Math.ceil(size / partBytes);
    await runChecked(sandbox, `rm -rf ${quotedParts} && mkdir -p ${quotedParts}`);
    let next = 0;
    let failed = false;
    const writeParts = async () => {
      while (!failed && next < partCount) {
        const index = next;
        next += 1;
        const length = Math.min(partBytes, size - index * partBytes);
        const content = Buffer.allocUnsafe(length);
        const { bytesRead } = await file.read(content, 0, length, index * partBytes);
        if (bytesRead !== length) throw new Error("The file changed while it was uploaded");
        await sandbox.writeFiles([{ content, path: `${partsPath}/${index}` }]);
      }
    };
    const writers = await Promise.allSettled(
      Array.from({ length: Math.min(concurrency, partCount) }, () => writeParts().catch((error: unknown) => {
        failed = true;
        throw error;
      })),
    );
    const failure = writers.find((writer) => writer.status === "rejected");
    if (failure) throw failure.reason;
    await runChecked(sandbox, [
      "set -eu",
      `: > ${quotedPath}`,
      "i=0",
      `while [ "$i" -lt ${partCount} ]; do`,
      `  cat ${quotedParts}/"$i" >> ${quotedPath}`,
      `  rm -f ${quotedParts}/"$i"`,
      "  i=$((i + 1))",
      "done",
      `rmdir ${quotedParts}`,
    ].join("\n"));
  } catch (error) {
    await runVercelCommand(sandbox, {
      args: ["-c", `rm -rf ${quotedParts} ${quotedPath}`],
      cmd: "/bin/sh",
    }).then((result) => {
      if (result.exitCode !== 0) throw new Error(`exit code ${result.exitCode}`);
    }).catch((cleanupError: unknown) => {
      console.error(JSON.stringify({
        error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        event: "vercel_sandbox_upload_cleanup_failed",
        path: remotePath,
      }));
    });
    throw error;
  } finally {
    await file.close();
  }
}

export async function downloadVercelSandboxFile(
  session: VercelSandboxSession,
  remotePath: string,
): Promise<Uint8Array> {
  const sandbox = await sandboxForSession(session);
  const content = await sandbox.readFileToBuffer({ path: remotePath });
  if (!content) throw new Error(`Sandbox path not found: ${remotePath}`);
  return Uint8Array.from(content);
}
