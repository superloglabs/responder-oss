import {
  requireDaytonaClientConfig,
  type DaytonaClientConfig,
} from "./daytona-config.js";

export type SandboxProvider = "daytona" | "vercel";

export interface VercelSandboxConfig {
  // Required, because Vercel otherwise runs sandboxes in the US.
  region: string;
  sandboxSnapshotName: string;
  // Set from the workspace's settings. Unset means 2 vCPUs, the size of the
  // snapshot this repository builds.
  vcpus?: number;
  vercel: { projectId: string; teamId: string; token: string };
}

export type SandboxConfig =
  | (DaytonaClientConfig & { vercel?: undefined })
  | VercelSandboxConfig;

// One provider per process. Switching is a restart with a different value, and
// runs paused on the other provider continue in a fresh sandbox.
export function sandboxProvider(
  environment: NodeJS.ProcessEnv = process.env,
): SandboxProvider {
  const provider = environment.SANDBOX_PROVIDER?.trim() || "daytona";
  if (provider !== "daytona" && provider !== "vercel") {
    throw new Error("SANDBOX_PROVIDER must be daytona or vercel");
  }
  return provider;
}

function requireEnvironmentValue(
  environment: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function requireSandboxConfig(
  environment: NodeJS.ProcessEnv = process.env,
): SandboxConfig {
  if (sandboxProvider(environment) === "daytona") {
    return requireDaytonaClientConfig(environment);
  }
  return {
    region: requireEnvironmentValue(environment, "VERCEL_SANDBOX_REGION"),
    // The Vercel base image lacks the agents' tools, so a snapshot is required.
    sandboxSnapshotName: requireEnvironmentValue(
      environment,
      "VERCEL_SANDBOX_SNAPSHOT_ID",
    ),
    vercel: {
      projectId: requireEnvironmentValue(environment, "VERCEL_PROJECT_ID"),
      teamId: requireEnvironmentValue(environment, "VERCEL_TEAM_ID"),
      token: requireEnvironmentValue(environment, "VERCEL_TOKEN"),
    },
  };
}

export function sandboxHomeFor(environment: NodeJS.ProcessEnv = process.env): string {
  return sandboxProvider(environment) === "vercel" ? "/home/vercel-sandbox" : "/home/daytona";
}

// Vercel requires the workspace to stay under /vercel/sandbox.
export const sandboxHome = sandboxHomeFor();
export const sandboxWorkspaceRoot = sandboxProvider() === "vercel"
  ? "/vercel/sandbox"
  : "/home/daytona/workspace";

// The PATH Vercel gives each command in its Node 24 image. Sessions replace
// PATH with mise's shims followed by this, so the snapshot build fails when
// Vercel changes it.
export const vercelSandboxDefaultPath = [
  "/vercel/runtimes/node24/bin",
  "/home/vercel-sandbox/.global/pnpm/bin",
  "/home/vercel-sandbox/.global/npm/bin",
  "/vercel/runtimes/node24/bin",
  "/vercel/bin",
  "/opt/git/bin",
  "/home/vercel-sandbox/.local/bin",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin",
].join(":");

// mise picks each runtime's version from the version files in a command's
// directory and its parents, installing a missing one on first use. Outside
// any version file a shim runs the next match on PATH, the image's own Node.js
// or Python.
export const miseShims = "/home/vercel-sandbox/.local/share/mise/shims";
export const vercelSandboxPath = `${miseShims}:${vercelSandboxDefaultPath}`;

// The sandbox snapshot installs the pinned harnesses here. A harness uses its
// prebuilt copy when the version matches and installs its own otherwise.
export const prebuiltHarnessRoot = "/opt/responder";
