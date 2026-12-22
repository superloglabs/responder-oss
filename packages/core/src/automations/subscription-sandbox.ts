import { Daytona, type Sandbox as DaytonaSandbox } from "@daytona/sdk";
import { Sandbox as VercelSandbox } from "@vercel/sandbox";
import {
  daytonaClientOptions,
  isDaytonaNotFound,
  requireDaytonaClientConfig,
} from "../daytona-config.js";
import {
  prebuiltHarnessRoot,
  requireSandboxConfig,
  sandboxHomeFor,
  sandboxProvider,
  vercelSandboxPath,
  type VercelSandboxConfig,
} from "../sandbox-config.js";
import { runVercelCommand } from "../vercel-command.js";
import { subscriptionCliVersion } from "./chatgpt-subscription.js";

// A short-lived sandbox that runs the official ChatGPT client against one
// subscription login: sign-in, refresh, model discovery, and usage. It runs on
// the configured sandbox provider, so these operations need no other one.
export interface SubscriptionSandbox {
  readonly id: string;
  // Returns the exit code.
  run(command: string, timeoutSeconds: number): Promise<number>;
  // Starts a command and returns without waiting for it.
  start(command: string): Promise<void>;
  writeFile(path: string, content: string | Buffer): Promise<void>;
  // Throws when the file cannot be read.
  readFile(path: string): Promise<Buffer>;
  delete(): Promise<void>;
  // Releases the client without deleting the sandbox.
  close(): Promise<void>;
}

export class SubscriptionSandboxNotFoundError extends Error {
  constructor() {
    super("The subscription sandbox no longer exists");
  }
}

export function subscriptionSandboxRoot(
  name: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return `${sandboxHomeFor(environment)}/.responder-${name}`;
}

// Links the client to <root>/node_modules/.bin/codex: the snapshot's prebuilt
// copy when it has this version, otherwise a fresh install.
export function subscriptionClientSetup(root: string): string {
  const prebuilt = `${prebuiltHarnessRoot}/codex/${subscriptionCliVersion}/node_modules/.bin/codex`;
  return [
    "set -e",
    "umask 077",
    `mkdir -p ${root}/auth ${root}/node_modules/.bin`,
    `chmod 700 ${root}/auth`,
    `if [ -x ${prebuilt} ]; then ln -sf ${prebuilt} ${root}/node_modules/.bin/codex; ` +
      `else npm install --prefix ${root} --ignore-scripts --no-audit --no-fund --no-package-lock --no-save @openai/codex@${subscriptionCliVersion}; fi`,
  ].join("; ");
}

export async function createSubscriptionSandbox(
  input: { name: string; lifetimeMinutes: number },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<SubscriptionSandbox> {
  if (sandboxProvider(environment) === "vercel") {
    const config = requireSandboxConfig(environment) as VercelSandboxConfig;
    const sandbox = await VercelSandbox.create({
      ...config.vercel,
      persistent: false,
      region: config.region,
      source: { snapshotId: config.sandboxSnapshotName, type: "snapshot" },
      timeout: input.lifetimeMinutes * 60_000,
    });
    return vercelSubscriptionSandbox(sandbox);
  }
  const config = requireDaytonaClientConfig(environment);
  const client = new Daytona(daytonaClientOptions(config));
  try {
    const sandbox = await client.create({
      autoDeleteInterval: 0,
      autoStopInterval: input.lifetimeMinutes,
      ephemeral: true,
      name: `responder-${input.name}-${crypto.randomUUID()}`,
      snapshot: config.sandboxSnapshotName,
    }, { timeout: 60 });
    return daytonaSubscriptionSandbox(client, sandbox);
  } catch (error) {
    await client[Symbol.asyncDispose]().catch(() => undefined);
    throw error;
  }
}

// Throws SubscriptionSandboxNotFoundError when the sandbox is gone.
export async function connectSubscriptionSandbox(
  id: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<SubscriptionSandbox> {
  if (sandboxProvider(environment) === "vercel") {
    const config = requireSandboxConfig(environment) as VercelSandboxConfig;
    try {
      return vercelSubscriptionSandbox(await VercelSandbox.get({ ...config.vercel, name: id }));
    } catch (error) {
      if (isVercelNotFound(error)) throw new SubscriptionSandboxNotFoundError();
      throw error;
    }
  }
  const client = new Daytona(daytonaClientOptions(requireDaytonaClientConfig(environment)));
  try {
    return daytonaSubscriptionSandbox(client, await client.get(id));
  } catch (error) {
    await client[Symbol.asyncDispose]().catch(() => undefined);
    if (isDaytonaNotFound(error)) throw new SubscriptionSandboxNotFoundError();
    throw error;
  }
}

function isVercelNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "response" in error &&
    (error.response as { status?: unknown } | undefined)?.status === 404;
}

function vercelSubscriptionSandbox(sandbox: VercelSandbox): SubscriptionSandbox {
  const command = (script: string) => ({
    args: ["-c", script],
    cmd: "/bin/sh",
    env: { PATH: vercelSandboxPath },
  });
  return {
    id: sandbox.name,
    async run(script, timeoutSeconds) {
      const result = await runVercelCommand(sandbox, {
        ...command(script),
        signal: AbortSignal.timeout(timeoutSeconds * 1_000),
      });
      return result.exitCode;
    },
    async start(script) {
      await sandbox.runCommand({ ...command(script), detached: true });
    },
    async writeFile(path, content) {
      await sandbox.writeFiles([{ content, mode: 0o600, path }]);
    },
    async readFile(path) {
      const content = await sandbox.readFileToBuffer({ path });
      if (!content) throw new Error("The subscription sandbox file does not exist");
      return content;
    },
    async delete() {
      try {
        await sandbox.delete();
      } catch (error) {
        if (!isVercelNotFound(error)) throw error;
      }
    },
    async close() {},
  };
}

function daytonaSubscriptionSandbox(client: Daytona, sandbox: DaytonaSandbox): SubscriptionSandbox {
  let sessionStarted = false;
  return {
    id: sandbox.id,
    async run(script, timeoutSeconds) {
      return (await sandbox.process.executeCommand(script, undefined, undefined, timeoutSeconds)).exitCode;
    },
    async start(script) {
      if (!sessionStarted) {
        await sandbox.process.createSession("subscription");
        sessionStarted = true;
      }
      await sandbox.process.executeSessionCommand("subscription", { command: script, runAsync: true });
    },
    async writeFile(path, content) {
      await sandbox.fs.uploadFile(Buffer.from(content), path);
    },
    async readFile(path) {
      return sandbox.fs.downloadFile(path);
    },
    async delete() {
      try {
        await client.delete(sandbox);
      } catch (error) {
        if (!isDaytonaNotFound(error)) throw error;
      } finally {
        await client[Symbol.asyncDispose]().catch(() => undefined);
      }
    },
    async close() {
      await client[Symbol.asyncDispose]().catch(() => undefined);
    },
  };
}
