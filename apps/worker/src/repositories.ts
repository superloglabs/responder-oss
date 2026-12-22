import { Daytona } from "@daytona/sdk";
import { sandboxWorkspaceRoot } from "@responder/core/sandbox-config";
import { isVercelSandboxSession, type SandboxSession } from "./sandbox-session.js";
import { downloadVercelSandboxFile, uploadVercelSandboxFile } from "./vercel-sandbox.js";
import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { z } from "zod";
import {
  getRuntimeRepositories,
  type RuntimeRepository,
} from "@responder/core/db/investigations";
import { getAutomationRuntimeRepositories } from "@responder/core/db/automations";
import {
  createGitHubInstallationToken,
  githubAppHeaders,
} from "@responder/core/integrations/github";
const defaultMaxArchiveBytes = 5 * 1024 * 1024 * 1024;
const repositoryDownloadTimeoutMs = 10 * 60_000;
const repositoryUploadTimeoutSeconds = 30 * 60;
const repositoryFileDownloadTimeoutSeconds = 30 * 60;
const workspaceRoot = sandboxWorkspaceRoot;
const execFileAsync = promisify(execFile);

class RepositoryArchiveLimitError extends Error {
  constructor(limit: number) {
    super(
      `GitHub repository archive exceeds the ${formatByteLimit(limit)} limit`,
    );
    this.name = "RepositoryArchiveLimitError";
  }
}

function formatByteLimit(bytes: number): string {
  const gibibyte = 1024 * 1024 * 1024;
  const mebibyte = 1024 * 1024;
  if (bytes % gibibyte === 0) return `${bytes / gibibyte} GB`;
  if (bytes % mebibyte === 0) return `${bytes / mebibyte} MB`;
  return `${bytes} byte${bytes === 1 ? "" : "s"}`;
}

function repositoryArchiveLimit(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  const configured = environment.RESPONDER_REPOSITORY_ARCHIVE_MAX_BYTES;
  if (!configured) return defaultMaxArchiveBytes;
  if (!/^\d+$/.test(configured)) {
    throw new Error(
      "RESPONDER_REPOSITORY_ARCHIVE_MAX_BYTES must be a positive integer",
    );
  }
  const limit = Number(configured);
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error(
      "RESPONDER_REPOSITORY_ARCHIVE_MAX_BYTES must be a positive safe integer",
    );
  }
  return limit;
}

async function writeStreamWithLimit(
  source: Readable,
  archivePath: string,
  limit: number,
): Promise<void> {
  let byteLength = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      byteLength += chunk.byteLength;
      if (byteLength > limit) {
        callback(new RepositoryArchiveLimitError(limit));
        return;
      }
      callback(null, chunk);
    },
  });
  await pipeline(
    source,
    limiter,
    createWriteStream(archivePath, { flags: "wx" }),
  );
}

export interface CheckedOutRepository {
  branch: string;
  path: string;
  repository: string;
  sha: string;
  workspaceBaseSha: string;
}

const checkedOutRepositoriesSchema = z.object({
  repositories: z.array(z.object({
    branch: z.string(),
    path: z.string(),
    repository: z.string(),
    sha: z.string(),
    workspaceBaseSha: z.string(),
  })),
});

export async function loadCheckedOutRepositories(
  session: SandboxSession,
): Promise<CheckedOutRepository[]> {
  const manifestPath = `${workspaceRoot}/.responder/repositories.json`;
  if (!(await session.pathExists(manifestPath))) return [];
  const contents = await session.readFile({
    path: manifestPath,
    maxBytes: 1_000_000,
  });
  return checkedOutRepositoriesSchema.parse(
    JSON.parse(new TextDecoder().decode(contents)),
  ).repositories;
}

// Records the checkouts that later turns and tools load.
export async function saveCheckedOutRepositories(
  session: SandboxSession,
  repositories: CheckedOutRepository[],
): Promise<void> {
  await session.materializeEntry({
    entry: {
      type: "file",
      content: `${JSON.stringify({ repositories }, null, 2)}\n`,
    },
    path: `${workspaceRoot}/.responder/repositories.json`,
  });
}

export interface RuntimeRepositoryReference {
  branch: string;
  sha: string;
}

export interface RepositoryCheckoutDependencies {
  createInstallationToken: (installationId: number) => Promise<string>;
  downloadWithGit?: (
    repository: RuntimeRepository,
    accessToken: string,
    ref: string,
    archivePath: string,
    archiveLimitBytes: number,
  ) => Promise<{ sha: string }>;
  fetch: typeof fetch;
  getRepositories: (versionId: string) => Promise<RuntimeRepository[]>;
  maxArchiveBytes?: number;
  temporaryDirectory?: string;
  uploadArchive?: (
    session: SandboxSession,
    localPath: string,
    remotePath: string,
  ) => Promise<void>;
}

const defaultDependencies: RepositoryCheckoutDependencies = {
  createInstallationToken: createGitHubInstallationToken,
  fetch,
  getRepositories: getRuntimeRepositories,
};

async function writeRepositoryArchiveWithLimit(
  repositoryDirectory: string,
  archivePath: string,
  archiveLimitBytes: number,
): Promise<void> {
  // macOS tar otherwise adds AppleDouble "._" files and extended attribute
  // headers, which GNU tar in the sandbox warns about.
  const archiveProcess = spawn(
    "tar",
    [
      "-czf",
      "-",
      "--no-xattrs",
      "--exclude=.git",
      "--exclude=*/.git",
      "-C",
      repositoryDirectory,
      ".",
    ],
    {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: repositoryDownloadTimeoutMs,
    },
  );
  const completed = new Promise<void>((resolve, reject) => {
    archiveProcess.once("error", reject);
    archiveProcess.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `Tar exited with ${signal ? `signal ${signal}` : `code ${code ?? "unknown"}`}`,
        ),
      );
    });
  });
  const writeArchive = writeStreamWithLimit(
    archiveProcess.stdout,
    archivePath,
    archiveLimitBytes,
  );

  try {
    await Promise.all([completed, writeArchive]);
  } catch (error) {
    archiveProcess.stdout.destroy();
    if (archiveProcess.exitCode === null && archiveProcess.signalCode === null) {
      archiveProcess.kill("SIGKILL");
    }
    await Promise.allSettled([completed, writeArchive]);
    throw error;
  }
}

// Git runs on the worker, and a repository's .gitmodules chooses where its
// submodules come from. Git gets only its path and an empty home, so it sees
// none of the worker's settings, and every URL except GitHub's goes through a
// proxy that never resolves, so a submodule cannot make the worker connect to
// another host.
export function repositoryGitEnvironment(accessToken: string, home: string): NodeJS.ProcessEnv {
  const config = [
    ["http.https://github.com/.extraHeader", `Authorization: Basic ${Buffer.from(
      `x-access-token:${accessToken}`,
    ).toString("base64")}`],
    ["url.https://github.com/.insteadOf", "git@github.com:"],
    ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
    ["http.proxy", "http://egress-refused.invalid:9"],
    ["http.https://github.com/.proxy", ""],
  ];
  return {
    GIT_ALLOW_PROTOCOL: "https",
    GIT_CONFIG_COUNT: String(config.length),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    HOME: home,
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...Object.fromEntries(config.flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ])),
  };
}

async function downloadRepositorySnapshotWithGit(
  repository: RuntimeRepository,
  accessToken: string,
  ref: string,
  archivePath: string,
  archiveLimitBytes: number,
): Promise<{ sha: string }> {
  const temporaryRoot = dirname(archivePath);
  const gitDirectory = join(temporaryRoot, "repository.git");
  const checkoutDirectory = join(temporaryRoot, "repository");
  const gitEnvironment = repositoryGitEnvironment(accessToken, temporaryRoot);
  const repositoryUrl = `https://github.com/${repository.fullName}.git`;

  try {
    await mkdir(gitDirectory);
    await execFileAsync("git", ["-C", gitDirectory, "init", "--bare", "--quiet"], {
      env: gitEnvironment,
      timeout: 30_000,
    });
    await execFileAsync(
      "git",
      [
        "-C",
        gitDirectory,
        "remote",
        "add",
        "origin",
        repositoryUrl,
      ],
      { env: gitEnvironment, timeout: 30_000 },
    );
    await execFileAsync(
      "git",
      [
        "-C",
        gitDirectory,
        "fetch",
        "--quiet",
        "--depth=1",
        "origin",
        ref,
      ],
      { env: gitEnvironment, timeout: repositoryDownloadTimeoutMs },
    );
    const { stdout } = await execFileAsync(
      "git",
      ["-C", gitDirectory, "rev-parse", "FETCH_HEAD"],
      { env: gitEnvironment, timeout: 30_000 },
    );
    const sha = stdout.trim();
    if (!/^[a-f0-9]{40}$/i.test(sha)) {
      throw new Error("Git returned an invalid repository commit");
    }

    await execFileAsync(
      "git",
      [
        "-C",
        gitDirectory,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        checkoutDirectory,
        sha,
      ],
      {
        env: gitEnvironment,
        timeout: repositoryDownloadTimeoutMs,
      },
    );
    await updateSubmodulesBestEffort(
      repository,
      checkoutDirectory,
      gitEnvironment,
    );
    await writeRepositoryArchiveWithLimit(
      checkoutDirectory,
      archivePath,
      archiveLimitBytes,
    );
    return { sha };
  } catch (error) {
    if (error instanceof RepositoryArchiveLimitError) throw error;
    throw new Error(
      `Unable to download ${repository.fullName}@${ref} using Git fallback`,
      { cause: error },
    );
  }
}

// A repository can contain a submodule Git cannot check out: a gitlink with no
// .gitmodules entry, or a submodule repository that was deleted or that the
// installation cannot read. Git stops at the first one, so a single broken
// submodule would fail every run on the repository. The parent checkout is
// enough to run, so this tries the full recursive update, then only the first
// level, and otherwise continues with whatever Git checked out.
async function updateSubmodulesBestEffort(
  repository: RuntimeRepository,
  checkoutDirectory: string,
  gitEnvironment: NodeJS.ProcessEnv,
): Promise<void> {
  const attempts = [
    ["submodule", "update", "--init", "--recursive", "--depth=1"],
    ["submodule", "update", "--init", "--depth=1"],
  ];
  for (const [index, args] of attempts.entries()) {
    try {
      await execFileAsync("git", ["-C", checkoutDirectory, ...args], {
        env: gitEnvironment,
        timeout: repositoryDownloadTimeoutMs,
      });
      return;
    } catch (error) {
      // A timeout or a killed Git is not a broken submodule, and retrying
      // would wait out the timeout again, so it fails the download.
      const { killed, signal } = error as { killed?: boolean; signal?: string | null };
      if (killed || signal) throw error;
      console.warn(JSON.stringify({
        attempt: index === 0 ? "recursive" : "first_level",
        error: error instanceof Error ? error.message : String(error),
        event: "repository_submodule_update_failed",
        repository: repository.fullName,
      }));
    }
  }
}

async function uploadRepositoryArchive(
  session: SandboxSession,
  localPath: string,
  remotePath: string,
): Promise<void> {
  if (isVercelSandboxSession(session)) {
    await uploadVercelSandboxFile(session, localPath, remotePath);
    return;
  }
  const { apiKey, apiUrl, sandboxId, target } = session.state;
  if (!apiKey) throw new Error("Daytona API key is unavailable for file upload");

  const client = new Daytona({ apiKey, apiUrl, target });
  try {
    const sandbox = await client.get(sandboxId);
    await sandbox.fs.uploadFileStream(localPath, remotePath, {
      timeout: repositoryUploadTimeoutSeconds,
    });
  } finally {
    await client[Symbol.asyncDispose]().catch(() => undefined);
  }
}

/**
 * Download repository content through the provider's file API (Daytona's
 * filesystem API or Vercel's file read). The sandbox editor's readFile
 * implementation streams a file through a command output buffer, which is
 * unsuitable for arbitrarily-sized repository files.
 */
export async function downloadRepositoryFile(
  session: SandboxSession,
  remotePath: string,
): Promise<Uint8Array> {
  if (isVercelSandboxSession(session)) {
    return downloadVercelSandboxFile(session, remotePath);
  }
  const { apiKey, apiUrl, sandboxId, target } = session.state;
  if (!apiKey) throw new Error("Daytona API key is unavailable for file download");

  const client = new Daytona({ apiKey, apiUrl, target });
  try {
    const sandbox = await client.get(sandboxId);
    return Uint8Array.from(
      await sandbox.fs.downloadFile(
        remotePath,
        repositoryFileDownloadTimeoutSeconds,
      ),
    );
  } finally {
    await client[Symbol.asyncDispose]().catch(() => undefined);
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function safeRepositoryParts(fullName: string): [string, string] {
  const parts = fullName.split("/");
  if (
    parts.length !== 2 ||
    parts.some(
      (part) =>
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) ||
        part === "." ||
        part === "..",
    )
  ) {
    throw new Error(`Invalid GitHub repository name: ${fullName}`);
  }
  return [parts[0]!, parts[1]!];
}

export function repositoryWorkspacePath(fullName: string): string {
  const [owner, repository] = safeRepositoryParts(fullName);
  return `${workspaceRoot}/repositories/${owner}/${repository}`;
}

function execSucceeded(output: string): boolean {
  return /(?:^|\n)Process exited with code 0(?:\n|$)/u.test(output);
}

async function runSandboxCommand(
  session: SandboxSession,
  command: string,
  label: string,
): Promise<string> {
  const output = await session.execCommand({
    cmd: command,
    maxOutputTokens: 2_000,
    workdir: workspaceRoot,
  });
  if (execSucceeded(output)) {
    return output.split("\nOutput:\n", 2)[1]?.trim() ?? "";
  }

  const detail = output.split("\nOutput:\n", 2)[1]?.trim();
  throw new Error(
    `Repository sandbox failed to ${label}${detail ? `: ${detail}` : ""}`,
  );
}

async function writeResponseWithLimit(
  response: Response,
  archivePath: string,
  limit: number,
): Promise<void> {
  const declaredLengthHeader = response.headers.get("content-length");
  const declaredLength = Number(declaredLengthHeader);
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    throw new RepositoryArchiveLimitError(limit);
  }
  if (!response.body) throw new Error("GitHub returned an empty archive");
  await writeStreamWithLimit(
    Readable.from(response.body as AsyncIterable<Uint8Array>),
    archivePath,
    limit,
  );
}

function shouldUseGitFallback(response: Response): boolean {
  return (
    response.status === 429 ||
    response.status >= 500 ||
    (response.status === 403 &&
      (response.headers.has("retry-after") ||
        response.headers.get("x-ratelimit-remaining") === "0"))
  );
}

async function repositoryUsesSubmodules(
  repository: RuntimeRepository,
  sha: string,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  let response: Response;
  try {
    response = await fetchImpl(
      `https://api.github.com/repos/${repository.fullName}/contents/.gitmodules?ref=${sha}`,
      {
        headers: githubAppHeaders(accessToken),
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch {
    return true;
  }
  await response.body?.cancel();
  if (response.ok) return true;
  if (response.status === 404) return false;
  if (shouldUseGitFallback(response)) return true;
  throw new Error(`Unable to inspect ${repository.fullName}@${sha} for submodules`);
}

async function downloadExactSnapshotWithGit(
  repository: RuntimeRepository,
  accessToken: string,
  sha: string,
  archivePath: string,
  archiveLimitBytes: number,
  downloadWithGit: NonNullable<
    RepositoryCheckoutDependencies["downloadWithGit"]
  >,
): Promise<{ sha: string }> {
  const fallback = await downloadWithGit(
    repository,
    accessToken,
    sha,
    archivePath,
    archiveLimitBytes,
  );
  if (fallback.sha !== sha) {
    throw new Error(`Git returned an unexpected commit for ${repository.fullName}`);
  }
  return fallback;
}

async function fetchRepositorySnapshot(
  repository: RuntimeRepository,
  accessToken: string,
  fetchImpl: typeof fetch,
  archivePath: string,
  archiveLimitBytes: number,
  downloadWithGit: NonNullable<
    RepositoryCheckoutDependencies["downloadWithGit"]
  >,
  reference?: RuntimeRepositoryReference,
): Promise<{ sha: string }> {
  const headers = githubAppHeaders(accessToken);
  if (reference && !/^[a-f0-9]{40}$/i.test(reference.sha)) {
    throw new Error(`Invalid commit for ${repository.fullName}`);
  }
  let sha: string;
  if (reference) {
    sha = reference.sha;
  } else {
    const branch = encodeURIComponent(repository.defaultBranch);
    let commitResponse: Response;
    try {
      commitResponse = await fetchImpl(
        `https://api.github.com/repos/${repository.fullName}/commits/${branch}`,
        { headers, signal: AbortSignal.timeout(30_000) },
      );
    } catch {
      return downloadWithGit(
        repository,
        accessToken,
        repository.defaultBranch,
        archivePath,
        archiveLimitBytes,
      );
    }
    if (!commitResponse.ok) {
      if (shouldUseGitFallback(commitResponse)) {
        await commitResponse.body?.cancel();
        return downloadWithGit(
          repository,
          accessToken,
          repository.defaultBranch,
          archivePath,
          archiveLimitBytes,
        );
      }
      throw new Error(
        `Unable to resolve ${repository.fullName}@${repository.defaultBranch}`,
      );
    }
    const commit = (await commitResponse.json()) as { sha?: unknown };
    if (typeof commit.sha !== "string" || !/^[a-f0-9]{40}$/i.test(commit.sha)) {
      throw new Error(
        `GitHub returned an invalid commit for ${repository.fullName}`,
      );
    }
    sha = commit.sha;
  }

  if (
    await repositoryUsesSubmodules(
      repository,
      sha,
      accessToken,
      fetchImpl,
    )
  ) {
    return downloadExactSnapshotWithGit(
      repository,
      accessToken,
      sha,
      archivePath,
      archiveLimitBytes,
      downloadWithGit,
    );
  }

  let archiveResponse: Response;
  try {
    archiveResponse = await fetchImpl(
      `https://api.github.com/repos/${repository.fullName}/tarball/${sha}`,
      { headers, signal: AbortSignal.timeout(repositoryDownloadTimeoutMs) },
    );
  } catch {
    return downloadExactSnapshotWithGit(
      repository,
      accessToken,
      sha,
      archivePath,
      archiveLimitBytes,
      downloadWithGit,
    );
  }
  if (!archiveResponse.ok) {
    if (shouldUseGitFallback(archiveResponse)) {
      await archiveResponse.body?.cancel();
      return downloadExactSnapshotWithGit(
        repository,
        accessToken,
        sha,
        archivePath,
        archiveLimitBytes,
        downloadWithGit,
      );
    }
    throw new Error(`Unable to download ${repository.fullName}@${sha}`);
  }
  try {
    await writeResponseWithLimit(
      archiveResponse,
      archivePath,
      archiveLimitBytes,
    );
  } catch (error) {
    if (error instanceof RepositoryArchiveLimitError) throw error;
    await rm(archivePath, { force: true });
    return downloadExactSnapshotWithGit(
      repository,
      accessToken,
      sha,
      archivePath,
      archiveLimitBytes,
      downloadWithGit,
    );
  }
  return { sha };
}

// Brings another commit of a checked-out repository into its sandbox checkout
// as a commit on localRef, without history, so the agent can diff against it.
// The GitHub token stays in the worker.
export async function importRuntimeRepositoryCommit(
  session: SandboxSession,
  input: {
    checkout: CheckedOutRepository;
    localRef: string;
    ref: string;
    repository: RuntimeRepository;
    sha: string;
    token: string;
  },
  dependencies: Pick<
    RepositoryCheckoutDependencies,
    "downloadWithGit" | "fetch" | "maxArchiveBytes" | "temporaryDirectory" | "uploadArchive"
  > = defaultDependencies,
): Promise<string> {
  if (!/^[a-f0-9]{40}$/i.test(input.sha)) {
    throw new Error(`Invalid commit for ${input.repository.fullName}`);
  }
  const [owner, name] = safeRepositoryParts(input.repository.fullName);
  const temporaryRoot = await mkdtemp(join(
    dependencies.temporaryDirectory ?? process.env.RESPONDER_REPOSITORY_TEMP_DIR ?? tmpdir(),
    "responder-repository-",
  ));
  const localArchivePath = join(temporaryRoot, "repository.tar.gz");
  try {
    await fetchRepositorySnapshot(
      input.repository,
      input.token,
      dependencies.fetch,
      localArchivePath,
      dependencies.maxArchiveBytes ?? repositoryArchiveLimit(),
      dependencies.downloadWithGit ?? downloadRepositorySnapshotWithGit,
      { branch: input.ref, sha: input.sha },
    );
    const archivePath =
      `${workspaceRoot}/.responder/archives/${owner}-${name}-${input.sha}-ref.tar.gz`;
    await (dependencies.uploadArchive ?? uploadRepositoryArchive)(
      session,
      localArchivePath,
      archivePath,
    );
    const repository = shellQuote(input.checkout.path);
    const output = await runSandboxCommand(
      session,
      [
        "set -eu",
        "files=$(mktemp -d)",
        'index="$files.index"',
        `trap 'rm -rf "$files" "$index"' EXIT`,
        [
          `tar -xzf ${shellQuote(archivePath)}`,
          "--no-same-owner --no-same-permissions --strip-components=1",
          '-C "$files"',
        ].join(" "),
        `rm -f ${shellQuote(archivePath)}`,
        `GIT_INDEX_FILE="$index" git -C ${repository} --work-tree="$files" add -A`,
        `tree=$(GIT_INDEX_FILE="$index" git -C ${repository} write-tree)`,
        `commit=$(git -C ${repository} commit-tree "$tree" -m ${shellQuote(`GitHub ${input.ref} at ${input.sha}`)})`,
        `git -C ${repository} update-ref ${shellQuote(input.localRef)} "$commit"`,
        'echo "$commit"',
      ].join("\n"),
      `import ${input.repository.fullName}@${input.ref}`,
    );
    const commit = output.split("\n").at(-1)?.trim() ?? "";
    if (!/^[a-f0-9]{40}$/i.test(commit)) {
      throw new Error(`Repository sandbox returned an invalid commit for ${input.repository.fullName}`);
    }
    return commit;
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

export async function checkoutRuntimeRepositories(
  session: SandboxSession,
  versionId: string,
  dependencies: RepositoryCheckoutDependencies = defaultDependencies,
): Promise<CheckedOutRepository[]> {
  return checkoutRuntimeRepositoriesWithRefs(
    session,
    versionId,
    new Map(),
    dependencies,
  );
}

export async function checkoutAutomationRuntimeRepositories(
  session: SandboxSession,
  automationVersionId: string,
  dependencies: RepositoryCheckoutDependencies = {
    ...defaultDependencies,
    getRepositories: getAutomationRuntimeRepositories,
  },
): Promise<CheckedOutRepository[]> {
  return checkoutRuntimeRepositoriesWithRefs(
    session,
    automationVersionId,
    new Map(),
    dependencies,
  );
}

export async function checkoutRuntimeRepository(
  session: SandboxSession,
  versionId: string,
  repositoryFullName: string,
  dependencies: RepositoryCheckoutDependencies = defaultDependencies,
): Promise<CheckedOutRepository> {
  return checkoutRuntimeRepositoryWithRef(
    session,
    versionId,
    repositoryFullName,
    undefined,
    dependencies,
  );
}

export async function checkoutRuntimeRepositoryAtRef(
  session: SandboxSession,
  versionId: string,
  repositoryFullName: string,
  reference: RuntimeRepositoryReference,
  dependencies: RepositoryCheckoutDependencies = defaultDependencies,
): Promise<CheckedOutRepository> {
  return checkoutRuntimeRepositoryWithRef(
    session,
    versionId,
    repositoryFullName,
    reference,
    dependencies,
  );
}

export async function checkoutAutomationRuntimeRepositoryAtRef(
  session: SandboxSession,
  automationVersionId: string,
  repositoryFullName: string,
  reference: RuntimeRepositoryReference,
  dependencies: RepositoryCheckoutDependencies = {
    ...defaultDependencies,
    getRepositories: getAutomationRuntimeRepositories,
  },
): Promise<CheckedOutRepository> {
  return checkoutRuntimeRepositoryWithRef(
    session,
    automationVersionId,
    repositoryFullName,
    reference,
    dependencies,
  );
}

async function checkoutRuntimeRepositoryWithRef(
  session: SandboxSession,
  versionId: string,
  repositoryFullName: string,
  reference: RuntimeRepositoryReference | undefined,
  dependencies: RepositoryCheckoutDependencies,
): Promise<CheckedOutRepository> {
  const repositories = await dependencies.getRepositories(versionId);
  const repository = repositories.find(
    (candidate) => candidate.fullName === repositoryFullName,
  );
  if (!repository) {
    throw new Error(
      `Repository ${repositoryFullName} is not attached to this Agent version`,
    );
  }
  const checkedOut = await checkoutRuntimeRepositoriesWithRefs(
    session,
    versionId,
    reference ? new Map([[repositoryFullName, reference]]) : new Map(),
    {
      ...dependencies,
      getRepositories: async () => [repository],
    },
  );
  if (!checkedOut[0]) {
    throw new Error(`Unable to check out ${repositoryFullName}`);
  }
  return checkedOut[0];
}

export async function refreshRuntimeRepositories(
  session: SandboxSession,
  versionId: string,
  dependencies: RepositoryCheckoutDependencies = defaultDependencies,
): Promise<CheckedOutRepository[]> {
  await runSandboxCommand(
    session,
    [
      "set -eu",
      `rm -rf ${shellQuote(`${workspaceRoot}/repositories`)}`,
      `mkdir -p ${shellQuote(`${workspaceRoot}/repositories`)}`,
      `rm -f ${shellQuote(`${workspaceRoot}/.responder/repositories.json`)}`,
    ].join("\n"),
    "refresh configured repositories",
  );
  const repositories = await checkoutRuntimeRepositories(
    session,
    versionId,
    dependencies,
  );
  if (repositories.length === 0) {
    await session.materializeEntry({
      entry: {
        type: "file",
        content: `${JSON.stringify({ repositories: [] }, null, 2)}\n`,
      },
      path: `${workspaceRoot}/.responder/repositories.json`,
    });
  }
  return repositories;
}

export async function checkoutRuntimeRepositoriesAtRefs(
  session: SandboxSession,
  versionId: string,
  references: ReadonlyMap<string, RuntimeRepositoryReference>,
  dependencies: RepositoryCheckoutDependencies = defaultDependencies,
): Promise<CheckedOutRepository[]> {
  return checkoutRuntimeRepositoriesWithRefs(
    session,
    versionId,
    references,
    dependencies,
  );
}

async function checkoutRuntimeRepositoriesWithRefs(
  session: SandboxSession,
  versionId: string,
  references: ReadonlyMap<string, RuntimeRepositoryReference>,
  dependencies: RepositoryCheckoutDependencies,
): Promise<CheckedOutRepository[]> {
  const repositories = await dependencies.getRepositories(versionId);
  if (repositories.length === 0) return [];

  const archiveLimitBytes =
    dependencies.maxArchiveBytes ?? repositoryArchiveLimit();
  const temporaryDirectory =
    dependencies.temporaryDirectory ??
    process.env.RESPONDER_REPOSITORY_TEMP_DIR ??
    tmpdir();
  const uploadArchive = dependencies.uploadArchive ?? uploadRepositoryArchive;
  const tokens = new Map<number, string>();
  const checkedOut: CheckedOutRepository[] = [];
  for (const repository of repositories) {
    let token = tokens.get(repository.installationId);
    if (!token) {
      token = await dependencies.createInstallationToken(
        repository.installationId,
      );
      tokens.set(repository.installationId, token);
    }

    const [owner, name] = safeRepositoryParts(repository.fullName);
    const destination = repositoryWorkspacePath(repository.fullName);
    const temporaryRoot = await mkdtemp(
      join(temporaryDirectory, "responder-repository-"),
    );
    const localArchivePath = join(temporaryRoot, "repository.tar.gz");
    try {
      const snapshot = await fetchRepositorySnapshot(
        repository,
        token,
        dependencies.fetch,
        localArchivePath,
        archiveLimitBytes,
        dependencies.downloadWithGit ?? downloadRepositorySnapshotWithGit,
        references.get(repository.fullName),
      );
      const archivePath =
        `${workspaceRoot}/.responder/archives/${owner}-${name}-${snapshot.sha}.tar.gz`;

      await uploadArchive(session, localArchivePath, archivePath);
      const extractOutput = await runSandboxCommand(
        session,
        [
          "set -eu",
          `rm -rf ${shellQuote(destination)}`,
          `mkdir -p ${shellQuote(destination)}`,
          [
            `tar -xzf ${shellQuote(archivePath)}`,
            "--no-same-owner --no-same-permissions --strip-components=1",
            `-C ${shellQuote(destination)}`,
          ].join(" "),
          `rm -f ${shellQuote(archivePath)}`,
          `git -C ${shellQuote(destination)} init -q`,
          `git -C ${shellQuote(destination)} config user.name 'Responder Agent'`,
          `git -C ${shellQuote(destination)} config user.email 'agent@responder.invalid'`,
          `git -C ${shellQuote(destination)} add -A`,
          `git -C ${shellQuote(destination)} commit -q --allow-empty -m 'Responder workspace baseline'`,
          `git -C ${shellQuote(destination)} rev-parse HEAD`,
        ].join("\n"),
        `extract ${repository.fullName}`,
      );
      // The commit is the last line; tar or git may print warnings before it.
      const workspaceBaseSha = extractOutput.split("\n").at(-1)?.trim() ?? "";
      if (!/^[a-f0-9]{40}$/i.test(workspaceBaseSha)) {
        throw new Error(
          `Repository sandbox returned an invalid baseline for ${repository.fullName}`,
        );
      }

      checkedOut.push({
        branch:
          references.get(repository.fullName)?.branch ?? repository.defaultBranch,
        path: destination,
        repository: repository.fullName,
        sha: snapshot.sha,
        workspaceBaseSha,
      });
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  }

  await saveCheckedOutRepositories(session, checkedOut);
  return checkedOut;
}
