import type { DaytonaSandboxSession } from "@openai/agents-extensions/sandbox/daytona";
import type { SandboxSession } from "./sandbox-session.js";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkoutRuntimeRepository,
  checkoutRuntimeRepositoryAtRef,
  checkoutRuntimeRepositories,
  checkoutRuntimeRepositoriesAtRefs,
  importRuntimeRepositoryCommit,
  refreshRuntimeRepositories,
  repositoryGitEnvironment,
  repositoryWorkspacePath,
} from "./repositories.js";

const sha = "a".repeat(40);
const execFileAsync = promisify(execFile);

function fakeSession() {
  return {
    execCommand: vi.fn().mockResolvedValue(
      `Chunk ID: abc123\nWall time: 0.0100 seconds\nProcess exited with code 0\nOutput:\n${sha}`,
    ),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;
}

function uploadArchive() {
  return vi.fn().mockResolvedValue(undefined);
}

function missingGitmodules() {
  return new Response(null, { status: 404 });
}

describe("Daytona repository checkout", () => {
  it("downloads an exact pull request head without resolving the default branch", async () => {
    const session = fakeSession();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(
        new Response(new Uint8Array([31, 139, 8, 0]), { status: 200 }),
      );

    await expect(
      checkoutRuntimeRepositoriesAtRefs(
        session,
        "version-id",
        new Map([
          ["example-org/example-repo", { branch: "fix/review", sha }],
        ]),
        {
          createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
          fetch: fetchMock,
          getRepositories: vi.fn().mockResolvedValue([
            {
              defaultBranch: "main",
              fullName: "example-org/example-repo",
              installationId: 123,
              private: true,
            },
          ]),
          uploadArchive: uploadArchive(),
        },
      ),
    ).resolves.toEqual([
      expect.objectContaining({ branch: "fix/review", sha }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.github.com/repos/example-org/example-repo/tarball/${sha}`,
      expect.anything(),
    );
  });

  it("reads the workspace baseline after warnings from extracting the archive", async () => {
    const session = fakeSession();
    vi.mocked(session.execCommand).mockResolvedValue([
      "Chunk ID: abc123",
      "Process exited with code 0",
      "Output:",
      "tar: Ignoring unknown extended header keyword 'LIBARCHIVE.xattr.com.apple.provenance'",
      sha,
    ].join("\n"));
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ sha }))
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(new Response(new Uint8Array([31, 139, 8, 0]), { status: 200 }));

    await expect(checkoutRuntimeRepositories(session, "version-id", {
      createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
      fetch: fetchMock,
      getRepositories: vi.fn().mockResolvedValue([{
        defaultBranch: "main",
        fullName: "example-org/example-repo",
        installationId: 123,
        private: true,
      }]),
      uploadArchive: uploadArchive(),
    })).resolves.toEqual([expect.objectContaining({ workspaceBaseSha: sha })]);
  });

  it("imports another commit's files as a local ref without the token", async () => {
    const session = fakeSession();
    const upload = uploadArchive();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(new Response(new Uint8Array([31, 139, 8, 0]), { status: 200 }));
    const otherSha = "b".repeat(40);

    await expect(importRuntimeRepositoryCommit(session, {
      checkout: {
        branch: "main",
        path: "/home/daytona/workspace/repositories/example-org/example-repo",
        repository: "example-org/example-repo",
        sha,
        workspaceBaseSha: sha,
      },
      localRef: "refs/remotes/github/main",
      ref: "main",
      repository: { defaultBranch: "main", fullName: "example-org/example-repo", installationId: 123, private: true },
      sha: otherSha,
      token: "github-secret",
    }, { fetch: fetchMock, uploadArchive: upload })).resolves.toBe(sha);

    expect(fetchMock).toHaveBeenLastCalledWith(
      `https://api.github.com/repos/example-org/example-repo/tarball/${otherSha}`,
      expect.anything(),
    );
    const command = vi.mocked(session.execCommand).mock.calls[0]![0].cmd;
    expect(command).toContain("--work-tree=\"$files\" add -A");
    expect(command).toContain("update-ref 'refs/remotes/github/main' \"$commit\"");
    expect(JSON.stringify(vi.mocked(session.execCommand).mock.calls)).not.toContain("github-secret");
    expect(JSON.stringify(upload.mock.calls)).not.toContain("github-secret");
  });

  it("downloads selected repositories without placing the GitHub token in the sandbox", async () => {
    const session = fakeSession();
    const upload = uploadArchive();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha }), {
          headers: { "content-type": "application/json" },
          status: 200,
        }),
      )
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(
        new Response(new Uint8Array([31, 139, 8, 0]), { status: 200 }),
      );

    const checkedOut = await checkoutRuntimeRepositories(
      session,
      "version-id",
      {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        fetch: fetchMock,
        getRepositories: vi.fn().mockResolvedValue([
          {
            defaultBranch: "main",
            fullName: "example-org/example-repo",
            installationId: 123,
            private: true,
          },
        ]),
        uploadArchive: upload,
      },
    );

    expect(checkedOut).toEqual([
      {
        branch: "main",
        path: "/home/daytona/workspace/repositories/example-org/example-repo",
        repository: "example-org/example-repo",
        sha,
        workspaceBaseSha: sha,
      },
    ]);
    expect(session.materializeEntry).toHaveBeenCalledTimes(1);
    expect(session.execCommand).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(session.materializeEntry).mock.calls)).not.toContain(
      "github-secret",
    );
    expect(JSON.stringify(vi.mocked(session.execCommand).mock.calls)).not.toContain(
      "github-secret",
    );
    expect(JSON.stringify(upload.mock.calls)).not.toContain("github-secret");
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.github.com/repos/example-org/example-repo/tarball/${sha}`,
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: "Bearer github-secret",
        }),
      }),
    );
  });

  it("checks out only the repository assigned to a pull request", async () => {
    const session = fakeSession();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha }), { status: 200 }),
      )
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(
        new Response(new Uint8Array([31, 139, 8, 0]), { status: 200 }),
      );

    await expect(
      checkoutRuntimeRepository(
        session,
        "version-id",
        "example-org/api",
        {
          createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
          fetch: fetchMock,
          getRepositories: vi.fn().mockResolvedValue([
            {
              defaultBranch: "main",
              fullName: "example-org/web",
              installationId: 123,
              private: true,
            },
            {
              defaultBranch: "main",
              fullName: "example-org/api",
              installationId: 123,
              private: true,
            },
          ]),
          uploadArchive: uploadArchive(),
        },
      ),
    ).resolves.toEqual(expect.objectContaining({ repository: "example-org/api" }));

    expect(JSON.stringify(fetchMock.mock.calls)).toContain("example-org/api");
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("example-org/web");
  });

  it("checks out a remediation from its recorded repository base", async () => {
    const session = fakeSession();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(
        new Response(new Uint8Array([31, 139, 8, 0]), { status: 200 }),
      );

    await expect(
      checkoutRuntimeRepositoryAtRef(
        session,
        "version-id",
        "example-org/api",
        { branch: "main", sha },
        {
          createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
          fetch: fetchMock,
          getRepositories: vi.fn().mockResolvedValue([
            {
              defaultBranch: "main",
              fullName: "example-org/api",
              installationId: 123,
              private: true,
            },
          ]),
          uploadArchive: uploadArchive(),
        },
      ),
    ).resolves.toEqual(expect.objectContaining({ branch: "main", sha }));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.github.com/repos/example-org/api/tarball/${sha}`,
      expect.anything(),
    );
  });

  it("uses an exact Git checkout when the parent commit declares submodules", async () => {
    const session = fakeSession();
    const downloadWithGit = vi.fn().mockResolvedValue({ sha });

    await expect(
      checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        downloadWithGit,
        fetch: vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(
            new Response(JSON.stringify({ sha }), { status: 200 }),
          )
          .mockResolvedValueOnce(new Response(null, { status: 200 })),
        getRepositories: vi.fn().mockResolvedValue([
          {
            defaultBranch: "main",
            fullName: "example-org/example-repo",
            installationId: 123,
            private: true,
          },
        ]),
        uploadArchive: uploadArchive(),
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        repository: "example-org/example-repo",
        sha,
      }),
    ]);
    expect(downloadWithGit).toHaveBeenCalledWith(
      expect.objectContaining({ fullName: "example-org/example-repo" }),
      "github-secret",
      sha,
      expect.any(String),
      5 * 1024 * 1024 * 1024,
    );
  });

  it("archives recursively materialized submodule files without Git metadata", async () => {
    const session = fakeSession();
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "responder-submodule-checkout-test-"),
    );
    const binDirectory = join(temporaryDirectory, "bin");
    const gitPath = join(binDirectory, "git");
    const callsPath = join(temporaryDirectory, "git-calls");
    const authPath = join(temporaryDirectory, "git-auth");
    const homesPath = join(temporaryDirectory, "git-homes");
    let uploadedEntries = "";
    await mkdir(binDirectory);
    await writeFile(
      gitPath,
      [
        // Git runs without the worker's environment, so the paths are
        // written into the script.
        "#!/bin/sh",
        `printf '%s\\n' "$*" >> '${callsPath}'`,
        `printf '%s\\n' "\${HOME:-}" >> '${homesPath}'`,
        "case \" $* \" in",
        `  *" fetch "*) printf '%s\\n' "$GIT_CONFIG_VALUE_0" > '${authPath}' ;;`,
        `  *" rev-parse "*) printf '%s\\n' '${sha}' ;;`,
        "  *\" ls-tree \"*) printf '.gitmodules\\n' ;;",
        "  *\" worktree add \"*)",
        "    for argument do destination=\"${previous:-}\"; previous=\"$argument\"; done",
        "    mkdir -p \"$destination/.git\" \"$destination/open-core\"",
        "    printf 'pinned source\\n' > \"$destination/open-core/app.ts\"",
        "    ;;",
        "esac",
      ].join("\n"),
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${binDirectory}:${process.env.PATH ?? ""}`);

    try {
      await checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        fetch: vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")),
        getRepositories: vi.fn().mockResolvedValue([
          {
            defaultBranch: "main",
            fullName: "example-org/example-repo",
            installationId: 123,
            private: true,
          },
        ]),
        temporaryDirectory,
        uploadArchive: vi.fn(async (_session, localPath) => {
          const { stdout } = await execFileAsync("tar", ["-tzf", localPath]);
          uploadedEntries = stdout;
        }),
      });

      expect(uploadedEntries).toContain("./open-core/app.ts");
      expect(uploadedEntries).not.toMatch(/(?:^|\/)\.git(?:\/|$)/m);
      const gitCalls = await readFile(callsPath, "utf8");
      expect(gitCalls).toContain(
        "submodule update --init --recursive --depth=1",
      );
      // Every Git call runs with the isolated environment, whose home is the
      // scratch directory rather than the worker's.
      const homes = (await readFile(homesPath, "utf8")).trim().split("\n");
      expect(homes).toHaveLength(gitCalls.trim().split("\n").length);
      for (const home of homes) expect(home.startsWith(temporaryDirectory)).toBe(true);
      expect(await readFile(authPath, "utf8")).toBe(
        `Authorization: Basic ${Buffer.from(
          "x-access-token:github-secret",
        ).toString("base64")}\n`,
      );
    } finally {
      vi.unstubAllEnvs();
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  });

  it.each([
    ["the recursive update fails", "*\"--recursive\"*", ["recursive"]],
    ["every update fails", "*", ["recursive", "first_level"]],
  ])(
    "keeps the parent checkout when %s on a broken submodule",
    async (_case, failingUpdate, failedAttempts) => {
      const session = fakeSession();
      const temporaryDirectory = await mkdtemp(
        join(tmpdir(), "responder-broken-submodule-test-"),
      );
      const binDirectory = join(temporaryDirectory, "bin");
      const callsPath = join(temporaryDirectory, "git-calls");
      let uploadedEntries = "";
      await mkdir(binDirectory);
      await writeFile(
        join(binDirectory, "git"),
        [
          "#!/bin/sh",
          `printf '%s\\n' "$*" >> '${callsPath}'`,
          "case \" $* \" in",
          `  *" rev-parse "*) printf '%s\\n' '${sha}' ;;`,
          "  *\" worktree add \"*)",
          "    for argument do destination=\"${previous:-}\"; previous=\"$argument\"; done",
          "    mkdir -p \"$destination\"",
          "    printf 'parent source\\n' > \"$destination/app.ts\"",
          "    ;;",
          "  *\" submodule update \"*)",
          "    case \" $* \" in",
          `      ${failingUpdate})`,
          "        echo \"fatal: No url found for submodule path 'vendor/tool' in .gitmodules\" >&2",
          "        exit 128 ;;",
          "    esac ;;",
          "esac",
        ].join("\n"),
        { mode: 0o755 },
      );
      vi.stubEnv("PATH", `${binDirectory}:${process.env.PATH ?? ""}`);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      try {
        await expect(checkoutRuntimeRepositories(session, "version-id", {
          createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
          fetch: vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")),
          getRepositories: vi.fn().mockResolvedValue([
            {
              defaultBranch: "main",
              fullName: "example-org/example-repo",
              installationId: 123,
              private: true,
            },
          ]),
          temporaryDirectory,
          uploadArchive: vi.fn(async (_session, localPath) => {
            const { stdout } = await execFileAsync("tar", ["-tzf", localPath]);
            uploadedEntries = stdout;
          }),
        })).resolves.toEqual([
          expect.objectContaining({ repository: "example-org/example-repo", sha }),
        ]);

        expect(uploadedEntries).toContain("./app.ts");
        const updates = (await readFile(callsPath, "utf8"))
          .split("\n")
          .filter((call) => call.includes("submodule update"));
        expect(updates).toHaveLength(2);
        expect(updates[0]).toContain("--recursive");
        expect(updates[1]).not.toContain("--recursive");
        const warnings = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
        expect(warnings.map((warning) => warning.attempt)).toEqual(failedAttempts);
        for (const warning of warnings) {
          expect(warning).toMatchObject({
            event: "repository_submodule_update_failed",
            repository: "example-org/example-repo",
          });
          expect(warning.error).toContain("No url found for submodule path");
          expect(warning.error).not.toContain("github-secret");
        }
      } finally {
        warn.mockRestore();
        vi.unstubAllEnvs();
        await rm(temporaryDirectory, { force: true, recursive: true });
      }
    },
  );

  it("fails the download without retrying when Git is killed during the submodule update", async () => {
    const session = fakeSession();
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "responder-killed-submodule-test-"),
    );
    const binDirectory = join(temporaryDirectory, "bin");
    const callsPath = join(temporaryDirectory, "git-calls");
    await mkdir(binDirectory);
    await writeFile(
      join(binDirectory, "git"),
      [
        "#!/bin/sh",
        `printf '%s\\n' "$*" >> '${callsPath}'`,
        "case \" $* \" in",
        `  *" rev-parse "*) printf '%s\\n' '${sha}' ;;`,
        "  *\" worktree add \"*)",
        "    for argument do destination=\"${previous:-}\"; previous=\"$argument\"; done",
        "    mkdir -p \"$destination\"",
        "    ;;",
        // A timeout kills Git the same way.
        "  *\" submodule update \"*) kill -TERM $$ ;;",
        "esac",
      ].join("\n"),
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${binDirectory}:${process.env.PATH ?? ""}`);
    const uploadArchive = vi.fn();

    try {
      const failure = checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        fetch: vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")),
        getRepositories: vi.fn().mockResolvedValue([
          {
            defaultBranch: "main",
            fullName: "example-org/example-repo",
            installationId: 123,
            private: true,
          },
        ]),
        temporaryDirectory,
        uploadArchive,
      });
      await expect(failure).rejects.toThrow(
        "Unable to download example-org/example-repo@main using Git fallback",
      );
      await expect(failure).rejects.toMatchObject({
        cause: expect.objectContaining({ signal: "SIGTERM" }),
      });

      const updates = (await readFile(callsPath, "utf8"))
        .split("\n")
        .filter((call) => call.includes("submodule update"));
      expect(updates).toHaveLength(1);
      expect(uploadArchive).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  });

  it.each([429, 503])(
    "falls back to an exact Git fetch when the archive host returns %i",
    async (status) => {
      const session = fakeSession();
      const repository = {
        defaultBranch: "main",
        fullName: "example-org/example-repo",
        installationId: 123,
        private: true,
      };
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ sha }), {
            headers: { "content-type": "application/json" },
            status: 200,
          }),
        )
        .mockResolvedValueOnce(missingGitmodules())
        .mockResolvedValueOnce(
          new Response("temporarily unavailable", { status }),
        );
      const downloadWithGit = vi.fn().mockResolvedValue({
        sha,
      });

      await expect(
        checkoutRuntimeRepositories(session, "version-id", {
          createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
          downloadWithGit,
          fetch: fetchMock,
          getRepositories: vi.fn().mockResolvedValue([repository]),
          uploadArchive: uploadArchive(),
        }),
      ).resolves.toEqual([
        expect.objectContaining({ repository: repository.fullName, sha }),
      ]);
      expect(downloadWithGit).toHaveBeenCalledWith(
        repository,
        "github-secret",
        sha,
        expect.any(String),
        5 * 1024 * 1024 * 1024,
      );
      expect(
        JSON.stringify(vi.mocked(session.materializeEntry).mock.calls),
      ).not.toContain("github-secret");
    },
  );

  it.each([429, 503])(
    "falls back to Git when branch resolution returns %i",
    async (status) => {
      const session = fakeSession();
      const repository = {
        defaultBranch: "main",
        fullName: "example-org/example-repo",
        installationId: 123,
        private: true,
      };
      const downloadWithGit = vi.fn().mockResolvedValue({
        sha,
      });

      await expect(
        checkoutRuntimeRepositories(session, "version-id", {
          createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
          downloadWithGit,
          fetch: vi
            .fn<typeof fetch>()
            .mockResolvedValue(
              new Response("temporarily unavailable", { status }),
            ),
          getRepositories: vi.fn().mockResolvedValue([repository]),
          uploadArchive: uploadArchive(),
        }),
      ).resolves.toEqual([
        expect.objectContaining({ repository: repository.fullName, sha }),
      ]);
      expect(downloadWithGit).toHaveBeenCalledWith(
        repository,
        "github-secret",
        repository.defaultBranch,
        expect.any(String),
        5 * 1024 * 1024 * 1024,
      );
    },
  );

  it("falls back to Git when branch resolution times out", async () => {
    const session = fakeSession();
    const repository = {
      defaultBranch: "main",
      fullName: "example-org/example-repo",
      installationId: 123,
      private: true,
    };
    const downloadWithGit = vi.fn().mockResolvedValue({
      sha,
    });

    await expect(
      checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        downloadWithGit,
        fetch: vi
          .fn<typeof fetch>()
          .mockRejectedValue(new DOMException("Timed out", "AbortError")),
        getRepositories: vi.fn().mockResolvedValue([repository]),
        uploadArchive: uploadArchive(),
      }),
    ).resolves.toEqual([
      expect.objectContaining({ repository: repository.fullName, sha }),
    ]);
    expect(downloadWithGit).toHaveBeenCalledWith(
      repository,
      "github-secret",
      repository.defaultBranch,
      expect.any(String),
      5 * 1024 * 1024 * 1024,
    );
  });

  it("falls back to Git when the archive request times out", async () => {
    const session = fakeSession();
    const repository = {
      defaultBranch: "main",
      fullName: "example-org/example-repo",
      installationId: 123,
      private: true,
    };
    const downloadWithGit = vi.fn().mockResolvedValue({
      sha,
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha }), {
          headers: { "content-type": "application/json" },
          status: 200,
        }),
      )
      .mockResolvedValueOnce(missingGitmodules())
      .mockRejectedValueOnce(new DOMException("Timed out", "AbortError"));

    await expect(
      checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        downloadWithGit,
        fetch: fetchMock,
        getRepositories: vi.fn().mockResolvedValue([repository]),
        uploadArchive: uploadArchive(),
      }),
    ).resolves.toEqual([
      expect.objectContaining({ repository: repository.fullName, sha }),
    ]);
    expect(downloadWithGit).toHaveBeenCalledWith(
      repository,
      "github-secret",
      sha,
      expect.any(String),
      5 * 1024 * 1024 * 1024,
    );
  });

  it("accepts repository archives declared larger than the previous 100 MB limit", async () => {
    const session = fakeSession();
    let uploadedArchive: Buffer | undefined;
    const upload = vi.fn(
      async (_session: SandboxSession, localPath: string) => {
        uploadedArchive = await readFile(localPath);
      },
    );
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha }), { status: 200 }),
      )
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(
        new Response(new Uint8Array([31, 139, 8, 0]), {
          headers: { "content-length": String(101 * 1024 * 1024) },
          status: 200,
        }),
      );

    await expect(
      checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        fetch: fetchMock,
        getRepositories: vi.fn().mockResolvedValue([
          {
            defaultBranch: "main",
            fullName: "example-org/large-repo",
            installationId: 123,
            private: true,
          },
        ]),
        uploadArchive: upload,
      }),
    ).resolves.toEqual([
      expect.objectContaining({ repository: "example-org/large-repo", sha }),
    ]);
    expect(upload).toHaveBeenCalledWith(
      session,
      expect.stringMatching(/repository\.tar\.gz$/),
      expect.stringContaining("example-org-large-repo"),
    );
    expect(uploadedArchive).toEqual(Buffer.from([31, 139, 8, 0]));
  });

  it("keeps a configurable disk-safety limit for exceptionally large archives", async () => {
    const session = fakeSession();
    const archive = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5, 6]));
        controller.close();
      },
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sha }), { status: 200 }),
      )
      .mockResolvedValueOnce(missingGitmodules())
      .mockResolvedValueOnce(new Response(archive, { status: 200 }));

    await expect(
      checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
        fetch: fetchMock,
        getRepositories: vi.fn().mockResolvedValue([
          {
            defaultBranch: "main",
            fullName: "example-org/too-large-repo",
            installationId: 123,
            private: true,
          },
        ]),
        maxArchiveBytes: 4,
        uploadArchive: uploadArchive(),
      }),
    ).rejects.toThrow("GitHub repository archive exceeds the 4 bytes limit");
  });

  it("stops fallback archive generation as soon as the disk-safety limit is crossed", async () => {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "responder-git-limit-test-"),
    );
    const binDirectory = join(temporaryDirectory, "bin");
    const gitPath = join(binDirectory, "git");
    const tarPath = join(binDirectory, "tar");
    const completionMarker = join(temporaryDirectory, "archive-completed");
    await mkdir(binDirectory);
    await writeFile(
      gitPath,
      [
        "#!/bin/sh",
        "case \" $* \" in",
        `  *" rev-parse "*) printf '%s\\n' '${sha}' ;;`,
        "  *\" worktree add \"*)",
        "    for argument do destination=\"${previous:-}\"; previous=\"$argument\"; done",
        "    mkdir -p \"$destination\"",
        "    ;;",
        "esac",
      ].join("\n"),
      { mode: 0o755 },
    );
    await writeFile(
      tarPath,
      [
        "#!/bin/sh",
        "printf '12345'",
        "sleep 1",
        ": > \"$RESPONDER_TEST_GIT_COMPLETED\"",
        "printf '6789'",
      ].join("\n"),
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${binDirectory}:${process.env.PATH ?? ""}`);
    vi.stubEnv("RESPONDER_TEST_GIT_COMPLETED", completionMarker);

    try {
      await expect(
        checkoutRuntimeRepositories(fakeSession(), "version-id", {
          createInstallationToken: vi.fn().mockResolvedValue("github-secret"),
          fetch: vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")),
          getRepositories: vi.fn().mockResolvedValue([
            {
              defaultBranch: "main",
              fullName: "example-org/git-fallback-repo",
              installationId: 123,
              private: true,
            },
          ]),
          maxArchiveBytes: 4,
          temporaryDirectory,
        }),
      ).rejects.toThrow("GitHub repository archive exceeds the 4 bytes limit");
      await expect(access(completionMarker)).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  });

  it("rejects repository names that could escape the workspace", () => {
    expect(() => repositoryWorkspacePath("superlog/../../secret")).toThrow(
      "Invalid GitHub repository name",
    );
  });

  it("does not create sandbox files when no repository is selected", async () => {
    const session = fakeSession();
    await expect(
      checkoutRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn(),
        fetch: vi.fn(),
        getRepositories: vi.fn().mockResolvedValue([]),
      }),
    ).resolves.toEqual([]);
    expect(session.materializeEntry).not.toHaveBeenCalled();
    expect(session.execCommand).not.toHaveBeenCalled();
  });

  it("clears repositories and records an empty manifest when configuration changes", async () => {
    const session = fakeSession();

    await expect(
      refreshRuntimeRepositories(session, "version-id", {
        createInstallationToken: vi.fn(),
        fetch: vi.fn(),
        getRepositories: vi.fn().mockResolvedValue([]),
      }),
    ).resolves.toEqual([]);

    expect(session.execCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        cmd: expect.stringContaining(
          "rm -rf '/home/daytona/workspace/repositories'",
        ),
      }),
    );
    expect(session.materializeEntry).toHaveBeenCalledWith({
      entry: {
        type: "file",
        content: '{\n  "repositories": []\n}\n',
      },
      path: "/home/daytona/workspace/.responder/repositories.json",
    });
  });
});

describe("repositoryGitEnvironment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives git only what it needs, not the worker's settings", () => {
    vi.stubEnv("DATABASE_URL", "postgres://worker");
    vi.stubEnv("NO_PROXY", "*");
    const environment = repositoryGitEnvironment("installation-token", "/tmp/home");
    expect(environment.DATABASE_URL).toBeUndefined();
    expect(environment.NO_PROXY).toBeUndefined();
    expect(environment.HOME).toBe("/tmp/home");
    expect(environment.PATH).toBe(process.env.PATH);
  });

  it("does not let a submodule URL reach a host other than GitHub", async () => {
    const connections: string[] = [];
    const server = createServer((socket) => {
      connections.push(String(socket.remoteAddress));
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const root = await mkdtemp(join(tmpdir(), "responder-submodule-"));
    const git = (cwd: string, ...args: string[]) =>
      execFileAsync("git", ["-C", cwd, "-c", "user.email=test@example.com", "-c", "user.name=Test", ...args]);
    try {
      const superproject = join(root, "superproject");
      await mkdir(superproject);
      await git(superproject, "init", "--quiet");
      await writeFile(
        join(superproject, ".gitmodules"),
        `[submodule "internal"]\n\tpath = internal\n\turl = https://127.0.0.1:${port}/internal.git\n`,
      );
      await git(superproject, "add", ".gitmodules");
      await git(superproject, "update-index", "--add", "--cacheinfo", `160000,${"b".repeat(40)},internal`);
      await git(superproject, "commit", "--quiet", "-m", "Add a submodule");
      const checkout = join(root, "checkout");
      await execFileAsync("git", ["clone", "--quiet", superproject, checkout]);

      await expect(execFileAsync(
        "git",
        ["-C", checkout, "submodule", "update", "--init", "--recursive", "--depth=1"],
        { env: repositoryGitEnvironment("installation-token", root), timeout: 30_000 },
      )).rejects.toThrow();
      expect(connections).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { force: true, recursive: true });
    }
  }, 60_000);
});
