import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const vercel = vi.hoisted(() => ({ create: vi.fn(), get: vi.fn() }));
const daytona = vi.hoisted(() => ({
  constructed: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
  dispose: vi.fn(),
  get: vi.fn(),
}));
vi.mock("@vercel/sandbox", () => ({ Sandbox: vercel }));
vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    constructor(options: unknown) {
      daytona.constructed(options);
    }
    create = daytona.create;
    delete = daytona.delete;
    get = daytona.get;
    [Symbol.asyncDispose] = daytona.dispose;
  },
}));

const {
  connectSubscriptionSandbox,
  createSubscriptionSandbox,
  subscriptionClientSetup,
  subscriptionSandboxRoot,
  SubscriptionSandboxNotFoundError,
} = await import("./subscription-sandbox.js");

const environment = {
  SANDBOX_PROVIDER: "vercel",
  VERCEL_PROJECT_ID: "prj_test",
  VERCEL_SANDBOX_REGION: "cdg1",
  VERCEL_SANDBOX_SNAPSHOT_ID: "snap_test",
  VERCEL_TEAM_ID: "team_test",
  VERCEL_TOKEN: "token_test",
};

function notFound(): Error {
  return Object.assign(new Error("not found"), { response: { status: 404 } });
}

function fakeSandbox() {
  const finished = { exitCode: 0 };
  return {
    delete: vi.fn().mockResolvedValue(undefined),
    name: "sandbox-1",
    readFileToBuffer: vi.fn(),
    runCommand: vi.fn().mockResolvedValue({ cmdId: "cmd-1", wait: vi.fn().mockResolvedValue(finished) }),
    writeFiles: vi.fn().mockResolvedValue(undefined),
  };
}

describe("subscription sandbox on Vercel", () => {
  beforeEach(() => {
    vercel.create.mockReset();
    vercel.get.mockReset();
  });
  afterEach(() => vi.clearAllMocks());

  it("starts from the configured snapshot and region and never reaches Daytona", async () => {
    const sandbox = fakeSandbox();
    vercel.create.mockResolvedValue(sandbox);

    const created = await createSubscriptionSandbox({ lifetimeMinutes: 5, name: "refresh" }, environment);

    expect(created.id).toBe("sandbox-1");
    expect(vercel.create).toHaveBeenCalledWith({
      persistent: false,
      projectId: "prj_test",
      region: "cdg1",
      source: { snapshotId: "snap_test", type: "snapshot" },
      teamId: "team_test",
      timeout: 300_000,
      token: "token_test",
    });
    expect(daytona.constructed).not.toHaveBeenCalled();
  });

  it("runs commands detached through a shell with the sandbox PATH", async () => {
    const sandbox = fakeSandbox();
    vercel.create.mockResolvedValue(sandbox);
    const created = await createSubscriptionSandbox({ lifetimeMinutes: 5, name: "refresh" }, environment);

    expect(await created.run("node run.mjs", 30)).toBe(0);
    await created.start("node login.mjs");

    expect(sandbox.runCommand).toHaveBeenNthCalledWith(1, expect.objectContaining({
      args: ["-c", "node run.mjs"],
      cmd: "/bin/sh",
      detached: true,
      env: { PATH: expect.stringContaining("/mise/shims:") },
    }));
    expect(sandbox.runCommand).toHaveBeenNthCalledWith(2, expect.objectContaining({
      args: ["-c", "node login.mjs"],
      detached: true,
    }));
  });

  it("writes files readable only by the sandbox user and fails on a missing file", async () => {
    const sandbox = fakeSandbox();
    vercel.create.mockResolvedValue(sandbox);
    sandbox.readFileToBuffer.mockResolvedValueOnce(Buffer.from("{}")).mockResolvedValueOnce(null);
    const created = await createSubscriptionSandbox({ lifetimeMinutes: 5, name: "refresh" }, environment);

    await created.writeFile("/root/auth/auth.json", "{}");
    expect(sandbox.writeFiles).toHaveBeenCalledWith([{ content: "{}", mode: 0o600, path: "/root/auth/auth.json" }]);
    expect((await created.readFile("/root/out.json")).toString()).toBe("{}");
    await expect(created.readFile("/root/missing.json")).rejects.toThrow();
  });

  it("treats a sandbox that is already gone as deleted", async () => {
    const sandbox = fakeSandbox();
    sandbox.delete.mockRejectedValue(notFound());
    vercel.create.mockResolvedValue(sandbox);
    const created = await createSubscriptionSandbox({ lifetimeMinutes: 5, name: "refresh" }, environment);

    await expect(created.delete()).resolves.toBeUndefined();
  });

  it("reports a missing sandbox when reconnecting", async () => {
    vercel.get.mockRejectedValue(notFound());

    await expect(connectSubscriptionSandbox("sandbox-1", environment))
      .rejects.toBeInstanceOf(SubscriptionSandboxNotFoundError);
    expect(vercel.get).toHaveBeenCalledWith({
      name: "sandbox-1",
      projectId: "prj_test",
      teamId: "team_test",
      token: "token_test",
    });
  });
});

describe("subscription sandbox on Daytona", () => {
  const daytonaEnvironment = { DAYTONA_API_KEY: "daytona-key", DAYTONA_SANDBOX_SNAPSHOT_NAME: "responder-snapshot", SANDBOX_PROVIDER: "daytona" };

  function fakeDaytonaSandbox() {
    return {
      fs: {
        downloadFile: vi.fn().mockResolvedValue(Buffer.from("{}")),
        uploadFile: vi.fn().mockResolvedValue(undefined),
      },
      id: "daytona-1",
      process: {
        createSession: vi.fn().mockResolvedValue(undefined),
        executeCommand: vi.fn().mockResolvedValue({ exitCode: 0, result: "" }),
        executeSessionCommand: vi.fn().mockResolvedValue(undefined),
      },
    };
  }

  beforeEach(() => {
    for (const mock of Object.values(daytona)) mock.mockReset();
    daytona.dispose.mockResolvedValue(undefined);
  });

  it("starts an ephemeral sandbox from the configured snapshot", async () => {
    const sandbox = fakeDaytonaSandbox();
    daytona.create.mockResolvedValue(sandbox);

    const created = await createSubscriptionSandbox({ lifetimeMinutes: 20, name: "login" }, daytonaEnvironment);

    expect(created.id).toBe("daytona-1");
    expect(daytona.create).toHaveBeenCalledWith(expect.objectContaining({
      autoDeleteInterval: 0,
      autoStopInterval: 20,
      ephemeral: true,
      name: expect.stringMatching(/^responder-login-/u),
      snapshot: "responder-snapshot",
    }), { timeout: 60 });
    expect(vercel.create).not.toHaveBeenCalled();
  });

  it("releases the client when the sandbox cannot start", async () => {
    daytona.create.mockRejectedValue(new Error("quota"));

    await expect(createSubscriptionSandbox({ lifetimeMinutes: 5, name: "refresh" }, daytonaEnvironment)).rejects.toThrow("quota");
    expect(daytona.dispose).toHaveBeenCalledOnce();
  });

  it("runs commands, starts background commands in one session, and moves files", async () => {
    const sandbox = fakeDaytonaSandbox();
    daytona.create.mockResolvedValue(sandbox);
    const created = await createSubscriptionSandbox({ lifetimeMinutes: 5, name: "refresh" }, daytonaEnvironment);

    expect(await created.run("node run.mjs", 55)).toBe(0);
    await created.start("node a.mjs");
    await created.start("node b.mjs");
    await created.writeFile("/root/auth/auth.json", "{}");

    expect(sandbox.process.executeCommand).toHaveBeenCalledWith("node run.mjs", undefined, undefined, 55);
    expect(sandbox.process.createSession).toHaveBeenCalledOnce();
    expect(sandbox.process.executeSessionCommand).toHaveBeenLastCalledWith("subscription", { command: "node b.mjs", runAsync: true });
    expect(sandbox.fs.uploadFile).toHaveBeenCalledWith(Buffer.from("{}"), "/root/auth/auth.json");
    expect((await created.readFile("/root/out.json")).toString()).toBe("{}");
  });

  it("deletes the sandbox, treats a missing one as deleted, and releases the client", async () => {
    const sandbox = fakeDaytonaSandbox();
    daytona.create.mockResolvedValue(sandbox);
    daytona.delete.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 404 }));
    const created = await createSubscriptionSandbox({ lifetimeMinutes: 5, name: "refresh" }, daytonaEnvironment);

    await expect(created.delete()).resolves.toBeUndefined();
    expect(daytona.delete).toHaveBeenCalledWith(sandbox);
    expect(daytona.dispose).toHaveBeenCalledOnce();
  });

  it("reports a missing sandbox when reconnecting and releases the client", async () => {
    daytona.get.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 404 }));

    await expect(connectSubscriptionSandbox("daytona-1", daytonaEnvironment))
      .rejects.toBeInstanceOf(SubscriptionSandboxNotFoundError);
    expect(daytona.dispose).toHaveBeenCalledOnce();
  });
});

describe("subscriptionSandboxRoot", () => {
  it("follows the provider of the environment it is given", () => {
    expect(subscriptionSandboxRoot("subscription-refresh", { SANDBOX_PROVIDER: "vercel" }))
      .toBe("/home/vercel-sandbox/.responder-subscription-refresh");
    expect(subscriptionSandboxRoot("subscription-refresh", { SANDBOX_PROVIDER: "daytona" }))
      .toBe("/home/daytona/.responder-subscription-refresh");
  });
});

describe("subscriptionClientSetup", () => {
  it("links the snapshot's client and installs one only when it is missing", () => {
    const setup = subscriptionClientSetup("/home/test/.responder-subscription-refresh");

    expect(setup).toMatch(/^set -e; umask 077; /u);
    expect(setup).toContain("ln -sf /opt/responder/codex/");
    expect(setup).toContain("/home/test/.responder-subscription-refresh/node_modules/.bin/codex");
    expect(setup).toContain("else npm install --prefix /home/test/.responder-subscription-refresh");
  });
});
