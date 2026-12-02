import type {
  VercelSandboxClient,
  VercelSandboxSession,
} from "@openai/agents-extensions/sandbox/vercel";
import { Manifest } from "@openai/agents/sandbox";
import { Sandbox } from "@vercel/sandbox";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptCredentials } from "@responder/core/credentials/encryption";
import type { VercelSandboxConfig } from "@responder/core/sandbox-config";
import { sandboxNetworkFor } from "@responder/core/sandbox-network";
import { pausedSandboxExpired, resumeSandbox, serializeSandboxSession } from "./sandbox-runtime.js";
import { miseVersionsHost, vercelSandboxPath } from "./sandbox-snapshot.js";
import { containsDaytonaSecretPlaceholder } from "./secret-safety.js";
import {
  applyVercelSandboxSecrets,
  createVercelSandboxSession,
  resumeVercelSandbox,
  resumedSameVercelSandbox,
  runVercelCommand,
  secretNetworkPolicy,
  uploadVercelSandboxFile,
  vercelSecretPlaceholder,
} from "./vercel-sandbox.js";

vi.mock("@vercel/sandbox", () => ({ Sandbox: { create: vi.fn(), get: vi.fn() } }));

const config: VercelSandboxConfig = {
  region: "cdg1",
  sandboxSnapshotName: "snap_base",
  vercel: { projectId: "prj_1", teamId: "team_1", token: "vercel-token" },
};

function sessionWith(environment: Record<string, string>): VercelSandboxSession {
  return {
    state: { environment, sandboxId: "sbx_1", workspacePersistence: "snapshot" },
  } as unknown as VercelSandboxSession;
}

describe("secretNetworkPolicy", () => {
  const policy = secretNetworkPolicy([
    { allowedHosts: ["api.example.com"], placeholder: "ph-1", value: "real-1" },
    { allowedHosts: ["api.example.com", "*.other.dev"], placeholder: "ph-2", value: "real-2" },
  ]) as { allow: Record<string, Array<{ match: { headers: Array<{ key: { exact: string }; value: { exact: string } }> }; transform: Array<{ headers: Record<string, string> }> }>> };

  it("keeps other hosts reachable and limits each secret to its hosts", () => {
    expect(policy.allow["*"]).toEqual([]);
    expect(JSON.stringify(policy.allow["*.other.dev"])).toContain("real-2");
    expect(JSON.stringify(policy.allow["*.other.dev"])).not.toContain("real-1");
  });

  it("only rewrites requests that carry the placeholder", () => {
    const bearer = policy.allow["api.example.com"]!.find((rule) =>
      rule.match.headers[0]!.value.exact === "Bearer ph-1"
    );
    expect(bearer?.match.headers[0]?.key.exact).toBe("authorization");
    expect(bearer?.transform).toEqual([{ headers: { authorization: "Bearer real-1" } }]);
    for (const rule of policy.allow["api.example.com"]!) {
      expect(JSON.stringify(rule.match)).not.toContain("real-");
    }
  });
});

const { application } = sandboxNetworkFor({ allowedDomains: [], restricted: true }, "https://superlog.sh")!;

interface FirewallRule {
  forwardURL?: string;
  match?: {
    headers?: Array<{ key?: { exact?: string }; value?: { exact?: string } }>;
    path?: { regex?: string; startsWith?: string };
  };
  transform?: Array<{ headers?: Record<string, string> }>;
}

// Vercel's firewall: the first rule that matches a request applies, and a
// request no rule matches goes out unchanged.
function throughFirewall(
  policy: unknown,
  domain: string,
  request: { headers?: Record<string, string>; path?: string },
): { headers: Record<string, string>; refused: boolean } {
  const rules = (policy as { allow: Record<string, FirewallRule[]> }).allow[domain];
  if (!rules) throw new Error(`${domain} is not allowed`);
  const headers = { ...request.headers };
  const path = request.path ?? "/";
  const rule = rules.find(({ match }) =>
    (!match?.path?.startsWith || path.startsWith(match.path.startsWith)) &&
    (!match?.path?.regex || new RegExp(match.path.regex, "u").test(path)) &&
    (match?.headers ?? []).every(({ key, value }) =>
      key?.exact !== undefined && key.exact in headers &&
      (value?.exact === undefined || headers[key.exact] === value.exact))
  );
  if (rule?.forwardURL) return { headers, refused: new URL(rule.forwardURL).hostname.endsWith(".invalid") };
  for (const transform of rule?.transform ?? []) Object.assign(headers, transform.headers);
  return { headers, refused: false };
}

describe("secretNetworkPolicy for a restricted workspace", () => {
  const policy = secretNetworkPolicy(
    [{ allowedHosts: ["api.example.com"], placeholder: "ph-1", value: "real-1" }],
    { allowedDomains: ["superlog.sh", "*.npmjs.org", "registry.npmjs.org", "github.com", "api.github.com"], application },
  ) as { allow: Record<string, unknown[]> };

  it("allows only the listed domains, the secrets' hosts, and mise's version list", () => {
    expect(Object.keys(policy.allow).sort()).toEqual([
      "*.npmjs.org",
      "api.example.com",
      "api.github.com",
      "github.com",
      "mise-versions.jdx.dev",
      "npmjs.org",
      "registry.npmjs.org",
      "superlog.sh",
    ]);
    expect(miseVersionsHost).toBe("mise-versions.jdx.dev");
  });

  it("still swaps a secret's placeholder on its hosts", () => {
    expect(throughFirewall(policy, "api.example.com", { headers: { authorization: "Bearer ph-1" } }).headers)
      .toEqual({ authorization: "Bearer real-1" });
  });

  it("swaps a wildcard secret's placeholder on the apex host too", () => {
    const wildcard = secretNetworkPolicy(
      [{ allowedHosts: ["*.example.com"], placeholder: "ph-1", value: "real-1" }],
      { allowedDomains: ["superlog.sh"], application },
    ) as { allow: Record<string, unknown[]> };
    expect(JSON.stringify(wildcard.allow["*.example.com"])).toContain("real-1");
    expect(JSON.stringify(wildcard.allow["example.com"])).toContain("real-1");
  });

  it("clears credentials the sandbox brings itself to Superlog's default domains", () => {
    for (const [domain, headers] of [
      ["github.com", { authorization: "Basic eC1hY2Nlc3MtdG9rZW46Z2hwX290aGVy" }],
      ["api.github.com", { authorization: "token ghp_other" }],
      ["api.github.com", { cookie: "user_session=other" }],
      ["registry.npmjs.org", { authorization: "Bearer npm_other", "x-request": "kept" }],
      ["mise-versions.jdx.dev", { "x-api-key": "other" }],
    ] as const) {
      const { headers: sent, refused } = throughFirewall(policy, domain, { headers });
      expect(refused).toBe(false);
      for (const [name, value] of Object.entries(headers)) {
        expect(sent[name], `${domain} ${name}`).toBe(name === "x-request" ? value : "");
      }
    }
  });

  it("leaves requests without credentials untouched, so public downloads keep working", () => {
    expect(throughFirewall(policy, "github.com", { headers: { accept: "*/*" } }).headers).toEqual({ accept: "*/*" });
    expect(throughFirewall(policy, "registry.npmjs.org", {}).headers).toEqual({});
  });

  it("leaves domains the workspace added as they are", () => {
    expect(throughFirewall(policy, "*.npmjs.org", { headers: { authorization: "Bearer kept" } }).headers)
      .toEqual({ authorization: "Bearer kept" });
  });

  it("clears other credentials on a secret's host only when it is a default domain", () => {
    expect(throughFirewall(policy, "api.example.com", { headers: { authorization: "Bearer kept" } }).headers)
      .toEqual({ authorization: "Bearer kept" });
    const github = secretNetworkPolicy(
      [{ allowedHosts: ["api.github.com"], placeholder: "ph-1", value: "real-1" }],
      { allowedDomains: ["superlog.sh", "api.github.com"], application },
    );
    expect(throughFirewall(github, "api.github.com", { headers: { authorization: "token ph-1" } }).headers.authorization)
      .toBe("token real-1");
    expect(throughFirewall(github, "api.github.com", { headers: { authorization: "token other" } }).headers.authorization)
      .toBe("");
  });

  it("clears other credentials sent along with a secret's placeholder on a default domain", () => {
    const github = secretNetworkPolicy(
      [{ allowedHosts: ["api.github.com", "api.example.com"], placeholder: "ph-1", value: "real-1" }],
      { allowedDomains: ["superlog.sh", "api.github.com"], application },
    );
    expect(throughFirewall(github, "api.github.com", {
      headers: { authorization: "token ph-1", cookie: "user_session=other", "x-api-key": "other" },
    }).headers).toMatchObject({ authorization: "token real-1", cookie: "", "x-api-key": "" });
    // A domain the workspace added keeps the request's other headers.
    expect(throughFirewall(github, "api.example.com", {
      headers: { authorization: "token ph-1", cookie: "session=kept" },
    }).headers).toEqual({ authorization: "token real-1", cookie: "session=kept" });
  });

  it("does not let a secret open Superlog's host", () => {
    const mounted = secretNetworkPolicy(
      [{ allowedHosts: ["superlog.sh"], placeholder: "ph-1", value: "real-1" }],
      { allowedDomains: ["superlog.sh"], application, brokerToken: "run-token" },
    );
    expect(throughFirewall(mounted, "superlog.sh", { headers: { authorization: "Bearer ph-1" }, path: "/api/mcp" }).refused)
      .toBe(true);
    expect(JSON.stringify(mounted)).not.toContain("real-1");
  });

  it("refuses every request to Superlog's host from a sandbox without a run token", () => {
    expect(throughFirewall(policy, "superlog.sh", { path: "/api/health" }).refused).toBe(true);
    expect(throughFirewall(policy, "superlog.sh", {
      headers: { authorization: "Bearer other" },
      path: "/api/automation-model-broker/v1/messages",
    }).refused).toBe(true);
  });

  describe("with a run token", () => {
    const run = secretNetworkPolicy([], {
      allowedDomains: ["superlog.sh"],
      application,
      brokerToken: "run-token",
    });

    it("lets the run's token reach the brokers", () => {
      for (const [path, headers] of [
        ["/api/automation-model-broker/v1/messages?beta=true", { authorization: "Bearer run-token" }],
        ["/api/automation-model-broker/v1/messages", { "x-api-key": "run-token" }],
        ["/api/automation-context-broker/v1/connection-1/logging", { authorization: "Bearer run-token" }],
      ] as const) {
        const result = throughFirewall(run, "superlog.sh", { headers, path });
        expect(result.refused, path).toBe(false);
        expect(result.headers.authorization).toBe("Bearer run-token");
        expect(result.headers["x-api-key"]).toBe("run-token");
      }
    });

    it("replaces any other credential sent along with the run's token", () => {
      const { headers } = throughFirewall(run, "superlog.sh", {
        headers: { authorization: "Bearer other-run", cookie: "session=other", "x-api-key": "run-token" },
        path: "/api/automation-model-broker/v1/messages",
      });
      expect(headers).toMatchObject({ authorization: "Bearer run-token", cookie: "", "x-api-key": "run-token" });
    });

    it("follows a path prefix on the application URL", () => {
      const prefixed = secretNetworkPolicy([], {
        ...sandboxNetworkFor({ allowedDomains: [], restricted: true }, "https://superlog.sh/app")!,
        brokerToken: "run-token",
      });
      const headers = { authorization: "Bearer run-token" };
      expect(throughFirewall(prefixed, "superlog.sh", { headers, path: "/app/api/automation-model-broker/v1/messages" }).refused)
        .toBe(false);
      expect(throughFirewall(prefixed, "superlog.sh", { headers, path: "/api/automation-model-broker/v1/messages" }).refused)
        .toBe(true);
    });

    it("refuses other paths, other tokens, and paths that resolve elsewhere", () => {
      for (const [path, authorization] of [
        ["/api/mcp", "Bearer run-token"],
        ["/api/ingest/v1/logs", "Bearer run-token"],
        ["/api/automation-model-broker/%2e%2e/mcp", "Bearer run-token"],
        ["/api/automation-model-broker/v1/../../automations", "Bearer run-token"],
        ["/api/automation-model-broker/v1/messages", "Bearer other-run"],
        ["/api/automation-model-broker/v1/messages", undefined],
      ] as const) {
        const headers = authorization ? { authorization } : undefined;
        expect(throughFirewall(run, "superlog.sh", { headers, path }).refused, `${path} ${authorization}`).toBe(true);
      }
    });
  });
});

describe("vercelSecretPlaceholder", () => {
  it("is redacted like a Daytona placeholder and never repeats", () => {
    const placeholder = vercelSecretPlaceholder();
    expect(containsDaytonaSecretPlaceholder(placeholder)).toBe(true);
    expect(placeholder).not.toBe(vercelSecretPlaceholder());
  });
});

describe("applyVercelSandboxSecrets", () => {
  const updateNetworkPolicy = vi.fn();

  beforeEach(() => {
    updateNetworkPolicy.mockReset();
    vi.mocked(Sandbox.get).mockReset();
    vi.mocked(Sandbox.get).mockResolvedValue({ updateNetworkPolicy } as unknown as Awaited<ReturnType<typeof Sandbox.get>>);
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("puts the placeholder in the sandbox and the value in the firewall", async () => {
    const session = sessionWith({});
    await applyVercelSandboxSecrets(session, config, [{
      allowedHosts: ["api.example.com"],
      daytonaSecretName: null,
      encryptedValue: encryptCredentials({ value: "real-value" }),
      environmentVariable: "SERVICE_KEY",
    }]);
    const placeholder = session.state.environment.SERVICE_KEY!;
    expect(containsDaytonaSecretPlaceholder(placeholder)).toBe(true);
    expect(JSON.stringify(session.state)).not.toContain("real-value");
    expect(JSON.stringify(updateNetworkPolicy.mock.calls[0]?.[0])).toContain(`Bearer real-value`);
  });

  it("uses the placeholder a run token already carries", async () => {
    const session = sessionWith({});
    await applyVercelSandboxSecrets(session, config, [{
      allowedHosts: ["chatgpt.com"],
      daytonaSecretName: "",
      environmentVariable: "RESPONDER_CHATGPT_ACCESS_TOKEN",
      placeholder: "dtn_secret_run",
      value: "access-token",
    }]);
    expect(session.state.environment.RESPONDER_CHATGPT_ACCESS_TOKEN).toBe("dtn_secret_run");
  });

  it("removes secrets a later turn no longer uses", async () => {
    const session = sessionWith({ OLD_KEY: "dtn_secret_old", PATH: vercelSandboxPath, PLAIN: "kept" });
    await applyVercelSandboxSecrets(session, config, []);
    expect(session.state.environment).toEqual({ PATH: vercelSandboxPath, PLAIN: "kept" });
    expect(updateNetworkPolicy).toHaveBeenCalledWith({ allow: { "*": [] } });
  });

  it("restricts a sandbox that has no secrets", async () => {
    await applyVercelSandboxSecrets(sessionWith({}), config, [], { allowedDomains: ["superlog.sh"], application });
    const policy = updateNetworkPolicy.mock.calls[0]?.[0] as { allow: Record<string, unknown[]> };
    expect(Object.keys(policy.allow).sort()).toEqual(["mise-versions.jdx.dev", "superlog.sh"]);
    expect(throughFirewall(policy, "superlog.sh", { path: "/" }).refused).toBe(true);
  });

  it("makes no request when there are no secrets to apply or remove", async () => {
    await applyVercelSandboxSecrets(sessionWith({}), config, []);
    expect(Sandbox.get).not.toHaveBeenCalled();
  });

  it("refuses a secret saved before values were stored", async () => {
    await expect(applyVercelSandboxSecrets(sessionWith({}), config, [{
      allowedHosts: ["api.example.com"],
      daytonaSecretName: "dtn_old",
      encryptedValue: null,
      environmentVariable: "OLD_KEY",
    }])).rejects.toThrow("Workspace secret OLD_KEY must be saved again");
  });
});

describe("createVercelSandboxSession", () => {
  const noSleep = () => Promise.resolve();
  const stop = vi.fn().mockResolvedValue(undefined);
  const runCommand = vi.fn().mockResolvedValue({ exitCode: 0, output: () => Promise.resolve("") });
  const started = () => ({
    mkDir: vi.fn(),
    name: "sbx-new",
    runCommand,
    stop,
  }) as unknown as Awaited<ReturnType<typeof Sandbox.create>>;

  beforeEach(() => {
    stop.mockClear();
    vi.mocked(Sandbox.create).mockReset();
  });

  it("starts from the prebuilt snapshot in the configured region", async () => {
    vi.mocked(Sandbox.create).mockResolvedValue(started());
    const session = await createVercelSandboxSession(config, "tar", undefined, noSleep);
    expect(Sandbox.create).toHaveBeenCalledWith(expect.objectContaining({
      persistent: false,
      region: "cdg1",
      source: { snapshotId: "snap_base", type: "snapshot" },
    }));
    expect(session.state.sandboxId).toBe("sbx-new");
    expect(session.state.workspacePersistence).toBe("tar");
  });

  it("puts mise's shims first on the commands' PATH", async () => {
    vi.mocked(Sandbox.create).mockResolvedValue(started());
    const session = await createVercelSandboxSession(config, "tar", undefined, noSleep);
    expect(session.state.environment).toEqual({ PATH: vercelSandboxPath });
  });

  it("gives a resumed sandbox the current PATH and keeps its other variables", async () => {
    vi.mocked(Sandbox.create).mockResolvedValue(started());
    const persisted = {
      environment: { PATH: "/usr/bin:/bin", SERVICE_KEY: "dtn_secret_1" },
      sandboxId: "sbx-old",
      snapshotId: "snap_paused",
      snapshotSandboxId: "sbx-old",
      workspacePersistence: "snapshot",
    };
    const client = {
      deserializeSessionState: vi.fn().mockResolvedValue({
        ...persisted,
        manifest: new Manifest({ root: "/vercel/sandbox" }),
      }),
    } as unknown as VercelSandboxClient;
    const session = await resumeVercelSandbox(client, persisted, config);
    expect(Sandbox.create).toHaveBeenCalledWith(expect.objectContaining({
      source: { snapshotId: "snap_paused", type: "snapshot" },
    }));
    expect(session.state.environment).toEqual({ PATH: vercelSandboxPath, SERVICE_KEY: "dtn_secret_1" });
  });

  it("reports an expired snapshot apart from other resume failures", async () => {
    const persisted = {
      environment: {},
      sandboxId: "sbx-old",
      snapshotId: "snap_paused",
      snapshotSandboxId: "sbx-old",
      workspacePersistence: "snapshot",
    };
    const client = {
      deserializeSessionState: vi.fn().mockResolvedValue({
        ...persisted,
        manifest: new Manifest({ root: "/vercel/sandbox" }),
      }),
    } as unknown as VercelSandboxClient;
    const gone = Object.assign(new Error("gone"), { response: { status: 410 } });
    const outage = Object.assign(new Error("unavailable"), { response: { status: 503 } });
    vi.mocked(Sandbox.create).mockRejectedValueOnce(gone).mockRejectedValueOnce(outage);

    const expired = await resumeVercelSandbox(client, persisted, config).catch((error: unknown) => error);
    expect(pausedSandboxExpired(expired)).toBe(true);
    expect((expired as Error).cause).toBe(gone);
    const failed = await resumeVercelSandbox(client, persisted, config).catch((error: unknown) => error);
    expect(failed).toBe(outage);
    expect(pausedSandboxExpired(failed)).toBe(false);
  });

  it("runs the session's commands detached", async () => {
    const finished = { exitCode: 0, output: () => Promise.resolve("") };
    const detachedRun = vi.fn().mockResolvedValue({ cmdId: "cmd_1", wait: () => Promise.resolve(finished) });
    const sandbox = { ...started(), runCommand: detachedRun };
    vi.mocked(Sandbox.create).mockResolvedValue(sandbox as unknown as Awaited<ReturnType<typeof Sandbox.create>>);
    await createVercelSandboxSession(config, "tar", undefined, noSleep);
    await expect(sandbox.runCommand({ args: ["-lc", "true"], cmd: "/bin/sh" })).resolves.toBe(finished);
    expect(detachedRun).toHaveBeenLastCalledWith({ args: ["-lc", "true"], cmd: "/bin/sh", detached: true });
  });

  it("retries a provider outage but not a rejected request", async () => {
    const outage = Object.assign(new Error("unavailable"), { response: { status: 503 } });
    const rejected = Object.assign(new Error("forbidden"), { response: { status: 403 } });
    vi.mocked(Sandbox.create).mockRejectedValueOnce(outage).mockResolvedValue(started());
    await expect(createVercelSandboxSession(config, "tar", undefined, noSleep)).resolves.toBeDefined();
    expect(Sandbox.create).toHaveBeenCalledTimes(2);

    vi.mocked(Sandbox.create).mockReset();
    vi.mocked(Sandbox.create).mockRejectedValue(rejected);
    await expect(createVercelSandboxSession(config, "tar", undefined, noSleep)).rejects.toBe(rejected);
    expect(Sandbox.create).toHaveBeenCalledTimes(1);
  });

  it("stops a sandbox that started after the caller gave up", async () => {
    const abort = new AbortController();
    vi.mocked(Sandbox.create).mockImplementation(async () => {
      abort.abort(new Error("cancelled"));
      return started();
    });
    await expect(createVercelSandboxSession(config, "tar", abort.signal, noSleep)).rejects.toThrow("cancelled");
    expect(stop).toHaveBeenCalled();
  });
});

describe("runVercelCommand", () => {
  const noSleep = () => Promise.resolve();
  const finished = { exitCode: 0, output: () => Promise.resolve("done\n") };
  const streamEnded = Object.assign(new Error("Stream ended before command finished"), {
    name: "StreamError",
  });

  function sandboxWithWaits(...waits: Array<() => Promise<unknown>>) {
    const wait = vi.fn();
    for (const next of waits) wait.mockImplementationOnce(next);
    const runCommand = vi.fn().mockResolvedValue({ cmdId: "cmd_1", wait });
    return { runCommand, wait, sandbox: { runCommand } as unknown as Sandbox };
  }

  it("starts the command detached", async () => {
    const { runCommand, sandbox } = sandboxWithWaits(() => Promise.resolve(finished));
    await expect(runVercelCommand(sandbox, { args: ["-lc", "codex exec"], cmd: "/bin/sh" }, noSleep))
      .resolves.toBe(finished);
    expect(runCommand).toHaveBeenCalledWith({ args: ["-lc", "codex exec"], cmd: "/bin/sh", detached: true });
  });

  it("waits again when the stream or connection drops", async () => {
    const { runCommand, sandbox, wait } = sandboxWithWaits(
      () => Promise.reject(streamEnded),
      () => Promise.reject(new TypeError("terminated")),
      () => Promise.reject(Object.assign(new Error("bad gateway"), { response: { status: 502 } })),
      () => Promise.reject(Object.assign(new Error("Body Timeout Error"), { code: "UND_ERR_BODY_TIMEOUT" })),
      () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })),
      () => Promise.resolve(finished),
    );
    await expect(runVercelCommand(sandbox, { cmd: "/bin/sh" }, noSleep)).resolves.toBe(finished);
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledTimes(6);
  });

  it("does not wait again after a rejected request or a cancellation", async () => {
    const rejected = Object.assign(new Error("not found"), { response: { status: 404 } });
    const first = sandboxWithWaits(() => Promise.reject(rejected));
    await expect(runVercelCommand(first.sandbox, { cmd: "/bin/sh" }, noSleep)).rejects.toBe(rejected);
    expect(first.wait).toHaveBeenCalledTimes(1);

    const abort = new AbortController();
    const second = sandboxWithWaits(() => {
      abort.abort();
      return Promise.reject(streamEnded);
    });
    await expect(runVercelCommand(second.sandbox, { cmd: "/bin/sh", signal: abort.signal }, noSleep))
      .rejects.toBe(streamEnded);
    expect(second.wait).toHaveBeenCalledTimes(1);
  });
});

describe("pausing and resuming", () => {
  it("keeps credentials and firewall rules out of the saved state", async () => {
    const snapshot = vi.fn().mockResolvedValue({ snapshotId: "snap_1" });
    vi.mocked(Sandbox.get).mockResolvedValue({ snapshot } as unknown as Awaited<ReturnType<typeof Sandbox.get>>);
    const session = sessionWith({});
    const client = {
      serializeSessionState: vi.fn().mockResolvedValue({
        environment: {},
        networkPolicy: { allow: { "api.example.com": [] } },
        projectId: "prj_1",
        sandboxId: "sbx_1",
        snapshotId: "snap_1",
        teamId: "team_1",
        token: "vercel-token",
        workspacePersistence: "snapshot",
      }),
    } as unknown as VercelSandboxClient;
    const state = await serializeSandboxSession(client, session, config);
    expect(state).toEqual({
      environment: {},
      sandboxId: "sbx_1",
      snapshotId: "snap_1",
      workspacePersistence: "snapshot",
    });
    expect(session.state).toMatchObject({ snapshotId: "snap_1", snapshotSandboxId: "sbx_1" });
  });

  it("keeps the turn when the snapshot fails, and the next turn starts fresh", async () => {
    const snapshot = vi.fn().mockRejectedValue(new Error("snapshot failed"));
    vi.mocked(Sandbox.get).mockResolvedValue({ snapshot } as unknown as Awaited<ReturnType<typeof Sandbox.get>>);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const session = sessionWith({});
    const client = {
      serializeSessionState: vi.fn(async (state: Record<string, unknown>) => ({ ...state })),
    } as unknown as VercelSandboxClient;
    const reportException = vi.fn().mockResolvedValue(undefined);

    const state = await serializeSandboxSession(
      client,
      session,
      config,
      { jobId: "run-1", organizationId: "org-1" },
      reportException,
    );

    expect(reportException).toHaveBeenCalledWith(expect.any(Error), {
      jobId: "run-1",
      operation: "sandbox_cleanup",
      organizationId: "org-1",
      sandboxId: "sbx_1",
    });
    expect(resumedSameVercelSandbox(state)).toBe(false);
  });

  it("refuses state saved by another provider so the run starts fresh", async () => {
    const client = {} as VercelSandboxClient;
    await expect(resumeSandbox(client, { sandboxId: "daytona-id" }, config)).rejects.toThrow(
      "paused on another provider",
    );
    await expect(resumeSandbox(
      {} as never,
      { sandboxId: "sbx_1", workspacePersistence: "snapshot" },
      { daytonaApiKey: "key" },
    )).rejects.toThrow("paused on another provider");
  });

  it("treats only a captured snapshot as the same sandbox", () => {
    expect(resumedSameVercelSandbox({ sandboxId: "a", snapshotId: "s", snapshotSandboxId: "a" })).toBe(true);
    expect(resumedSameVercelSandbox({ sandboxId: "b", snapshotId: "s", snapshotSandboxId: "a" })).toBe(false);
    expect(resumedSameVercelSandbox({ sandboxId: "a" })).toBe(false);
  });
});

describe("uploadVercelSandboxFile", () => {
  let directory: string;
  let inFlight: number;
  let mostInFlight: number;
  let failPart: string | null;
  const written: string[] = [];

  // Stands in for a sandbox whose filesystem is a local directory: writes
  // land on disk and commands run in the local shell.
  const sandbox = {
    runCommand: vi.fn(async (params: { args: string[] }) => {
      let exitCode = 0;
      try {
        execFileSync("/bin/sh", params.args, { stdio: "ignore" });
      } catch {
        exitCode = 1;
      }
      return { cmdId: "cmd_1", wait: async () => ({ exitCode }) };
    }),
    writeFiles: vi.fn(async (files: Array<{ content: Buffer; path: string }>) => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        for (const file of files) {
          if (file.path === failPart) throw new Error("write failed");
          await mkdir(dirname(file.path), { recursive: true });
          await writeFile(file.path, file.content);
          written.push(file.path);
        }
      } finally {
        inFlight -= 1;
      }
    }),
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "vercel-upload-test-"));
    inFlight = 0;
    mostInFlight = 0;
    failPart = null;
    written.length = 0;
    sandbox.runCommand.mockClear();
    sandbox.writeFiles.mockClear();
    vi.mocked(Sandbox.get).mockReset();
    vi.mocked(Sandbox.get).mockResolvedValue(sandbox as unknown as Awaited<ReturnType<typeof Sandbox.get>>);
  });

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  function session(): VercelSandboxSession {
    return {
      state: { projectId: "prj_1", sandboxId: "sbx_1", teamId: "team_1", token: "vercel-token" },
    } as unknown as VercelSandboxSession;
  }

  async function localFile(bytes: number): Promise<{ content: Buffer; path: string }> {
    const content = randomBytes(bytes);
    const path = join(directory, "archive.tar.gz");
    await writeFile(path, content);
    return { content, path };
  }

  it("writes the file's parts at the same time and joins them in order", async () => {
    const local = await localFile(10 * 1024 + 7);
    const remote = join(directory, "sandbox", "archives", "archive.tar.gz");

    await uploadVercelSandboxFile(session(), local.path, remote, { concurrency: 4, partBytes: 1024 });

    expect(await readFile(remote)).toEqual(local.content);
    expect(sandbox.writeFiles).toHaveBeenCalledTimes(11);
    expect(mostInFlight).toBe(4);
    expect(existsSync(`${remote}.parts`)).toBe(false);
  });

  it("writes an empty file", async () => {
    const local = await localFile(0);
    const remote = join(directory, "sandbox", "empty");

    await uploadVercelSandboxFile(session(), local.path, remote, { concurrency: 4, partBytes: 1024 });

    expect(await readFile(remote)).toEqual(Buffer.alloc(0));
  });

  it("stops writing parts and leaves no file after a part fails", async () => {
    const local = await localFile(20 * 1024);
    const remote = join(directory, "sandbox", "archive.tar.gz");
    failPart = `${remote}.parts/2`;
    // A file left by an earlier attempt is removed too.
    await mkdir(dirname(remote), { recursive: true });
    await writeFile(remote, "stale");

    await expect(uploadVercelSandboxFile(session(), local.path, remote, { concurrency: 2, partBytes: 1024 }))
      .rejects.toThrow("write failed");

    expect(sandbox.writeFiles.mock.calls.length).toBeLessThan(20);
    expect(existsSync(remote)).toBe(false);
    expect(existsSync(`${remote}.parts`)).toBe(false);
  });

  it("refuses a part size that would never finish", async () => {
    const local = await localFile(10);

    await expect(uploadVercelSandboxFile(session(), local.path, join(directory, "out"), { partBytes: 0 }))
      .rejects.toThrow(RangeError);
    expect(sandbox.writeFiles).not.toHaveBeenCalled();
  });
});
