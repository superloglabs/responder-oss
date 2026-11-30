import type {
  DaytonaSandboxClient,
  DaytonaSandboxSession,
} from "@openai/agents-extensions/sandbox/daytona";
import { describe, expect, it, vi } from "vitest";
import { runInFreshAutomationSandbox } from "./automation-sandbox.js";
import { createDaytonaSandboxSession } from "./sandbox.js";
import { PausedSandboxExpiredError } from "./vercel-sandbox.js";

function harness() {
  const session = {
    materializeEntry: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockRejectedValue(new Error("not found")),
    state: { environment: {}, sandboxId: "sandbox-1" },
  } as unknown as DaytonaSandboxSession & {
    materializeEntry: ReturnType<typeof vi.fn>;
    readFile: ReturnType<typeof vi.fn>;
  };
  const client = { create: vi.fn() } as unknown as DaytonaSandboxClient;
  const meter = { stop: vi.fn().mockResolvedValue(undefined) };
  const dependencies = {
    applyNetwork: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    closePending: vi.fn().mockResolvedValue(undefined),
    configure: vi.fn().mockResolvedValue(undefined),
    createClient: vi.fn(() => client),
    createSession: vi.fn().mockResolvedValue(session),
    meter: vi.fn(() => meter),
    prepare: vi.fn().mockResolvedValue(undefined),
    replaceSecrets: vi.fn().mockResolvedValue(undefined),
    runStartCommand: vi.fn().mockResolvedValue(undefined),
  };
  return { client, dependencies, meter, session };
}

// A creation error from the real helper after it deleted the failed sandbox.
async function creationFailureWithDeletedSandbox(error: Error): Promise<Error> {
  const dependencies = {
    createClient: () => ({
      delete: vi.fn().mockResolvedValue(undefined),
      list: vi.fn(async function* (query: { name: string }) {
        yield { id: "sandbox-1", name: query.name };
      }),
      [Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
    }),
    reportException: vi.fn(),
    sleep: vi.fn().mockResolvedValue(undefined),
  } as unknown as Parameters<typeof createDaytonaSandboxSession>[3];
  return createDaytonaSandboxSession(
    { create: vi.fn().mockRejectedValue(error) },
    { daytonaApiKey: "daytona-test" },
    "responder-automation-run-1",
    dependencies,
  ).then(
    () => {
      throw new Error("Expected sandbox creation to fail");
    },
    (failure: Error) => failure,
  );
}

const input = {
  brokerToken: "short-lived-run-token",
  config: { daytonaApiKey: "daytona-test" },
  organizationId: "organization-1",
  run: vi.fn(
    async (
      session: DaytonaSandboxSession,
      withModelBroker: <Result>(
        operation: () => Promise<Result>,
      ) => Promise<Result>,
    ) =>
      withModelBroker(async () =>
        session.state.environment.RESPONDER_MODEL_BROKER_TOKEN
          ? "completed"
          : "missing token",
      ),
  ),
  runId: "run-1",
};

describe("fresh automation sandbox", () => {
  it("creates one run-scoped sandbox and always deletes it", async () => {
    const { client, dependencies, session } = harness();

    await expect(
      runInFreshAutomationSandbox(input, dependencies),
    ).resolves.toBe("completed");

    expect(dependencies.createClient).toHaveBeenCalledWith({
      apiKey: "daytona-test",
      apiUrl: undefined,
      name: "responder-automation-run-1",
      pauseOnExit: false,
      sandboxSnapshotName: undefined,
      target: undefined,
    });
    expect(dependencies.createSession).toHaveBeenCalledWith(
      client,
      input.config,
      "responder-automation-run-1",
      undefined,
      undefined,
      { keepPaused: undefined },
    );
    expect(input.run).toHaveBeenCalledWith(
      session,
      expect.any(Function),
      undefined,
      false,
    );
    expect(
      session.state.environment.RESPONDER_MODEL_BROKER_TOKEN,
    ).toBeUndefined();
    expect(dependencies.close).toHaveBeenCalledWith(
      session,
      input.config,
      { jobId: "run-1", organizationId: "organization-1" },
    );
  });

  it("deletes the sandbox when the harness fails", async () => {
    const { dependencies, session } = harness();
    const runError = new Error("harness failed");

    await expect(
      runInFreshAutomationSandbox(
        {
          ...input,
          run: vi.fn((_session, withModelBroker) =>
            withModelBroker(async () => {
              throw runError;
            }),
          ),
        },
        dependencies,
      ),
    ).rejects.toBe(runError);

    expect(dependencies.close).toHaveBeenCalledWith(
      session,
      input.config,
      { jobId: "run-1", organizationId: "organization-1" },
    );
    expect(
      session.state.environment.RESPONDER_MODEL_BROKER_TOKEN,
    ).toBeUndefined();
  });

  it("closes the sandbox when an aborted run never settles", async () => {
    vi.useFakeTimers();
    const { dependencies, session } = harness();
    const controller = new AbortController();
    const timeout = new Error("runtime limit reached");

    try {
      const run = runInFreshAutomationSandbox(
        {
          ...input,
          run: vi.fn(() => new Promise(() => undefined)),
          signal: controller.signal,
        },
        dependencies,
      );

      controller.abort(timeout);
      const rejection = expect(run).rejects.toBe(timeout);
      await vi.runAllTimersAsync();
      await rejection;
      expect(dependencies.close).toHaveBeenCalledWith(
        session,
        input.config,
        { jobId: "run-1", organizationId: "organization-1" },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the sandbox until an aborted run stops reading it", async () => {
    const { dependencies } = harness();
    const controller = new AbortController();
    const timeout = new Error("runtime limit reached");
    const events: string[] = [];
    let finishRead: (() => void) | undefined;
    dependencies.close.mockImplementation(async () => {
      events.push("close");
    });

    const run = runInFreshAutomationSandbox(
      {
        ...input,
        run: async () => {
          // The run reads its final transcript after the abort.
          await new Promise<void>((resolve) => {
            finishRead = resolve;
          });
          events.push("read");
          throw timeout;
        },
        signal: controller.signal,
      },
      dependencies,
    );

    await vi.waitFor(() => {
      expect(finishRead).toBeDefined();
    });
    controller.abort(timeout);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual([]);
    finishRead?.();
    await expect(run).rejects.toBe(timeout);
    expect(events).toEqual(["read", "close"]);
  });

  it("passes the run's abort signal to sandbox creation", async () => {
    const { client, dependencies } = harness();
    const controller = new AbortController();

    await runInFreshAutomationSandbox(
      { ...input, signal: controller.signal },
      dependencies,
    );

    expect(dependencies.createSession).toHaveBeenCalledWith(
      client,
      input.config,
      "responder-automation-run-1",
      undefined,
      controller.signal,
      { keepPaused: undefined },
    );
  });

  it("cancels setup and deletes a sandbox that has not returned a session", async () => {
    const { dependencies } = harness();
    const controller = new AbortController();
    const timeout = new Error("runtime limit reached during setup");
    dependencies.createSession.mockImplementation(
      () => new Promise(() => undefined),
    );
    const run = runInFreshAutomationSandbox(
      { ...input, signal: controller.signal },
      dependencies,
    );

    controller.abort(timeout);

    await expect(run).rejects.toBe(timeout);
    expect(dependencies.closePending).toHaveBeenCalledWith(
      "responder-automation-run-1",
      input.config,
    );
    expect(dependencies.configure).not.toHaveBeenCalled();
  });

  it("does not clean up again after creation deleted its sandbox", async () => {
    const { dependencies } = harness();
    const onCleanupConfirmed = vi.fn();
    const setupError = await creationFailureWithDeletedSandbox(
      new Error("sandbox creation failed"),
    );
    dependencies.createSession.mockRejectedValue(setupError);

    await expect(
      runInFreshAutomationSandbox({ ...input, onCleanupConfirmed }, dependencies),
    ).rejects.toBe(setupError);

    expect(dependencies.closePending).not.toHaveBeenCalled();
    expect(dependencies.close).not.toHaveBeenCalled();
    expect(onCleanupConfirmed).toHaveBeenCalledOnce();
  });

  it("deletes the sandbox when creation did not confirm its deletion", async () => {
    const { dependencies } = harness();
    const onCleanupConfirmed = vi.fn();
    const setupError = new AggregateError(
      [new Error("sandbox failed to start"), new Error("delete timed out")],
      "Unable to create or clean up Daytona sandbox responder-automation-run-1",
    );
    dependencies.createSession.mockRejectedValue(setupError);

    await expect(
      runInFreshAutomationSandbox({ ...input, onCleanupConfirmed }, dependencies),
    ).rejects.toBe(setupError);

    expect(dependencies.closePending).toHaveBeenCalledWith(
      "responder-automation-run-1",
      input.config,
    );
    expect(onCleanupConfirmed).toHaveBeenCalledOnce();
  });

  it("deletes and logs every sandbox a failed creation left behind", async () => {
    const { dependencies } = harness();
    const startFailure = new Error(
      "DaytonaSandboxClient failed to create sandbox: Sandbox failed to start (status: 400)",
    );
    const failedNames = new Set<string>();
    const sandboxDependencies = {
      createClient: () => ({
        delete: vi.fn(async (sandbox: { id: string }) => {
          if (failedNames.has(sandbox.id) && sandbox.id !== "responder-automation-run-1") {
            throw new Error("delete rejected");
          }
        }),
        list: vi.fn(async function* (query: { name: string }) {
          yield { id: query.name, name: query.name };
        }),
        [Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
      }),
      reportException: vi.fn(),
      sleep: vi.fn().mockResolvedValue(undefined),
    } as unknown as Parameters<typeof createDaytonaSandboxSession>[3];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const setupError = await createDaytonaSandboxSession(
      {
        create: vi.fn(async (args: { options: { name: string } }) => {
          failedNames.add(args.options.name);
          throw startFailure;
        }),
      } as unknown as Parameters<typeof createDaytonaSandboxSession>[0],
      { daytonaApiKey: "daytona-test" },
      "responder-automation-run-1",
      sandboxDependencies,
    ).catch((error: unknown) => error);
    dependencies.createSession.mockRejectedValue(setupError);
    dependencies.closePending.mockRejectedValue(new Error("delete rejected"));

    await expect(runInFreshAutomationSandbox(input, dependencies)).rejects.toBe(
      setupError,
    );

    expect(dependencies.closePending.mock.calls).toEqual([
      ["responder-automation-run-1-2", input.config],
      ["responder-automation-run-1-3", input.config],
    ]);
    for (const sandboxId of [
      "responder-automation-run-1-2",
      "responder-automation-run-1-3",
    ]) {
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining(
        `"event":"automation_pending_sandbox_delete_failed","runId":"run-1","sandboxId":"${sandboxId}"`,
      ));
    }
    consoleError.mockRestore();
  });

  it("does not confirm cleanup when neither deletion succeeds", async () => {
    const { dependencies } = harness();
    const onCleanupConfirmed = vi.fn();
    const setupError = new Error("delete failed before creation");
    dependencies.createSession.mockRejectedValue(setupError);
    dependencies.closePending.mockRejectedValue(new Error("delete timed out"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      runInFreshAutomationSandbox({ ...input, onCleanupConfirmed }, dependencies),
    ).rejects.toBe(setupError);

    expect(dependencies.closePending).toHaveBeenCalledOnce();
    expect(onCleanupConfirmed).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("preserves the setup failure when pending sandbox cleanup also fails", async () => {
    const { dependencies } = harness();
    const controller = new AbortController();
    const timeout = new Error("runtime limit reached during setup");
    dependencies.createSession.mockImplementation(
      () => new Promise(() => undefined),
    );
    dependencies.closePending.mockRejectedValue(
      new Error("pending sandbox cleanup failed"),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = runInFreshAutomationSandbox(
      { ...input, signal: controller.signal },
      dependencies,
    );

    controller.abort(timeout);

    await expect(run).rejects.toBe(timeout);
    expect(dependencies.closePending).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("automation_pending_sandbox_cleanup_failed"),
    );
    consoleError.mockRestore();
  });

  it("uses a prepared snapshot without mutating its toolchain", async () => {
    const { dependencies } = harness();

    await runInFreshAutomationSandbox(
      {
        ...input,
        config: {
          daytonaApiKey: "daytona-test",
          sandboxSnapshotName: "automation-runtime",
        },
      },
      dependencies,
    );

    expect(dependencies.prepare).not.toHaveBeenCalled();
  });

  it("fails before creating a sandbox without a scoped broker token", async () => {
    const { dependencies } = harness();

    await expect(
      runInFreshAutomationSandbox(
        { ...input, brokerToken: "" },
        dependencies,
      ),
    ).rejects.toThrow("short-lived model broker token is required");
    expect(dependencies.createClient).not.toHaveBeenCalled();
  });

  it("rejects run IDs that could escape the sandbox namespace", async () => {
    const { dependencies } = harness();

    await expect(
      runInFreshAutomationSandbox(
        { ...input, runId: "../another-tenant" },
        dependencies,
      ),
    ).rejects.toThrow("cannot be used as a sandbox name");
    expect(dependencies.createClient).not.toHaveBeenCalled();
  });

  it("rejects generated sandbox names over the provider limit", async () => {
    const { dependencies } = harness();

    await expect(
      runInFreshAutomationSandbox(
        { ...input, runId: "a".repeat(44) },
        dependencies,
      ),
    ).rejects.toThrow("cannot be used as a sandbox name");
    expect(dependencies.createClient).not.toHaveBeenCalled();
  });

  it("serializes overlapping model broker operations and clears the token", async () => {
    const { dependencies, session } = harness();
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;

    await runInFreshAutomationSandbox(
      {
        ...input,
        run: async (activeSession, withModelBroker) => {
          const first = withModelBroker(async () => {
            events.push("first:start");
            expect(
              activeSession.state.environment.RESPONDER_MODEL_BROKER_TOKEN,
            ).toBe("short-lived-run-token");
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
            events.push("first:end");
          });
          const second = withModelBroker(async () => {
            events.push("second:start");
            expect(
              activeSession.state.environment.RESPONDER_MODEL_BROKER_TOKEN,
            ).toBe("short-lived-run-token");
          });

          await vi.waitFor(() => {
            expect(events).toEqual(["first:start"]);
          });
          releaseFirst?.();
          await Promise.all([first, second]);
        },
      },
      dependencies,
    );

    expect(events).toEqual(["first:start", "first:end", "second:start"]);
    expect(
      session.state.environment.RESPONDER_MODEL_BROKER_TOKEN,
    ).toBeUndefined();
  });

  it("drains queued model operations before closing the sandbox", async () => {
    const { dependencies } = harness();
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    dependencies.close.mockImplementation(async () => {
      events.push("close");
    });

    const run = runInFreshAutomationSandbox(
      {
        ...input,
        run: async (_session, withModelBroker) => {
          void withModelBroker(async () => {
            events.push("first:start");
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
            events.push("first:end");
          });
          void withModelBroker(async () => {
            events.push("second");
          });
          return "completed";
        },
      },
      dependencies,
    );

    await vi.waitFor(() => {
      expect(events).toEqual(["first:start"]);
    });
    releaseFirst?.();
    await expect(run).resolves.toBe("completed");
    expect(events).toEqual(["first:start", "first:end", "second", "close"]);
  });

  it("fails the run when a detached queued model operation fails", async () => {
    const { dependencies, session } = harness();
    const queueError = new Error("queued model call failed");

    await expect(
      runInFreshAutomationSandbox(
        {
          ...input,
          run: async (_session, withModelBroker) => {
            void withModelBroker(async () => {
              throw queueError;
            });
            return "completed too early";
          },
        },
        dependencies,
      ),
    ).rejects.toBe(queueError);
    expect(dependencies.close).toHaveBeenCalledWith(
      session,
      input.config,
      { jobId: "run-1", organizationId: "organization-1" },
    );
  });

  it("closes the sandbox when a detached model operation never settles", async () => {
    vi.useFakeTimers();
    const { dependencies, session } = harness();

    try {
      const run = runInFreshAutomationSandbox(
        {
          ...input,
          run: async (_session, withModelBroker) => {
            void withModelBroker(() => new Promise(() => undefined));
            return "completed too early";
          },
        },
        dependencies,
      );

      const rejection = expect(run).rejects.toThrow(
        "Model broker drain timed out",
      );
      await vi.runAllTimersAsync();
      await rejection;
      expect(dependencies.close).toHaveBeenCalledWith(
        session,
        input.config,
        { jobId: "run-1", organizationId: "organization-1" },
      );
      expect(
        session.state.environment.RESPONDER_MODEL_BROKER_TOKEN,
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
  it("pauses the sandbox and reports its state without the API key", async () => {
    const { client, dependencies, session } = harness();
    Object.assign(session, { close: vi.fn().mockResolvedValue(undefined) });
    Object.assign(client, {
      serializeSessionState: vi.fn().mockResolvedValue({
        apiKey: "daytona-test",
        environment: { RESPONDER_MODEL_BROKER_TOKEN: "leftover" },
        sandboxId: "sandbox-1",
      }),
    });
    const onPaused = vi.fn();

    await expect(runInFreshAutomationSandbox({ ...input, keepPaused: true, onPaused }, dependencies)).resolves.toBe("completed");

    expect(dependencies.createClient).toHaveBeenCalledWith(expect.objectContaining({ pauseOnExit: true }));
    expect(dependencies.configure).toHaveBeenCalledWith(session, input.config, [], 1_440, null);
    expect(session.close).toHaveBeenCalledOnce();
    expect(dependencies.close).not.toHaveBeenCalled();
    expect(onPaused).toHaveBeenCalledWith({ id: "sandbox-1", sessionState: { environment: {}, sandboxId: "sandbox-1" } });
  });

  it("resumes a set-up sandbox without setting it up again", async () => {
    const { client, dependencies, session } = harness();
    Object.assign(session, { close: vi.fn(), pathExists: vi.fn().mockResolvedValue(true) });
    Object.assign(client, {
      deserializeSessionState: vi.fn(async (state: unknown) => state),
      resume: vi.fn().mockResolvedValue(session),
      serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-1" }),
    });

    await runInFreshAutomationSandbox({ ...input, keepPaused: true, resumeState: { sandboxId: "sandbox-1" } }, dependencies);

    // The saved state leaves out the API key; the resumed session's file
    // transfers need it.
    expect(client.resume).toHaveBeenCalledWith({ apiKey: "daytona-test", sandboxId: "sandbox-1" });
    expect(dependencies.createSession).not.toHaveBeenCalled();
    expect(dependencies.configure).not.toHaveBeenCalled();
    expect(dependencies.prepare).not.toHaveBeenCalled();
    expect(input.run).toHaveBeenLastCalledWith(session, expect.any(Function), undefined, true);
  });

  it("sets up again a sandbox that Daytona recreated with the ready marker", async () => {
    const { client, dependencies, session } = harness();
    // Recreation restores the files written through the manifest, the
    // ready marker among them, in a sandbox with a new ID.
    Object.assign(session, { close: vi.fn(), pathExists: vi.fn().mockResolvedValue(true) });
    session.state.sandboxId = "sandbox-2";
    Object.assign(client, {
      deserializeSessionState: vi.fn(async (state: unknown) => state),
      resume: vi.fn().mockResolvedValue(session),
      serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-2" }),
    });

    await runInFreshAutomationSandbox({ ...input, keepPaused: true, resumeState: { sandboxId: "sandbox-1" } }, dependencies);

    expect(dependencies.createSession).not.toHaveBeenCalled();
    expect(dependencies.configure).toHaveBeenCalledWith(session, input.config, [], 1_440, null);
    expect(dependencies.prepare).toHaveBeenCalledWith(session);
    // Not resumed, so the run checks out its repositories again.
    expect(input.run).toHaveBeenLastCalledWith(session, expect.any(Function), undefined, false);
  });

  it("records a paused sandbox's secrets and keeps them when a resumed turn needs the same", async () => {
    const secrets = [
      { daytonaSecretName: "dtn_status", environmentVariable: "STATUS_TOKEN" },
      { daytonaSecretName: "dtn_billing", environmentVariable: "BILLING_API_KEY" },
    ];
    const first = harness();
    Object.assign(first.session, { close: vi.fn() });
    Object.assign(first.client, { serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-1" }) });

    await runInFreshAutomationSandbox({ ...input, keepPaused: true, secrets }, first.dependencies);

    const [record] = first.session.materializeEntry.mock.calls.map(([call]) => call)
      .filter((call) => call.path === "/home/daytona/workspace/.responder/secret-mounts.json");
    expect(record?.entry.content).toBe('[["BILLING_API_KEY","dtn_billing"],["STATUS_TOKEN","dtn_status"]]');

    const resumed = harness();
    Object.assign(resumed.session, { close: vi.fn(), pathExists: vi.fn().mockResolvedValue(true) });
    resumed.session.readFile.mockResolvedValue(new TextEncoder().encode(record!.entry.content));
    Object.assign(resumed.client, {
      deserializeSessionState: vi.fn(async (state: unknown) => state),
      resume: vi.fn().mockResolvedValue(resumed.session),
      serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-1" }),
    });

    const network = { allowedDomains: ["superlog.sh"], application: { brokerPathPattern: "^/api/", host: "superlog.sh" } };
    await runInFreshAutomationSandbox({ ...input, keepPaused: true, network, resumeState: { sandboxId: "sandbox-1" }, secrets: [...secrets].reverse() }, resumed.dependencies);

    expect(resumed.dependencies.replaceSecrets).not.toHaveBeenCalled();
    // The workspace's current allowlist still reaches the resumed sandbox,
    // which reaches Superlog's host only with this turn's broker token.
    expect(resumed.dependencies.applyNetwork).toHaveBeenCalledWith(
      resumed.session,
      input.config,
      [...secrets].reverse(),
      { ...network, brokerToken: input.brokerToken },
    );
  });

  it("lets a fresh sandbox reach Superlog's host only with the run's broker token", async () => {
    const { dependencies, session } = harness();
    const network = { allowedDomains: ["superlog.sh"], application: { brokerPathPattern: "^/api/", host: "superlog.sh" } };

    await runInFreshAutomationSandbox({ ...input, network }, dependencies);

    expect(dependencies.configure).toHaveBeenCalledWith(
      session,
      input.config,
      [],
      0,
      { ...network, brokerToken: "short-lived-run-token" },
    );
  });

  it("mounts the current secrets when a resumed turn needs different ones", async () => {
    const { client, dependencies, session } = harness();
    Object.assign(session, { close: vi.fn(), pathExists: vi.fn().mockResolvedValue(true) });
    session.readFile.mockResolvedValue(new TextEncoder().encode('[["BILLING_API_KEY","dtn_billing"]]'));
    Object.assign(client, {
      deserializeSessionState: vi.fn(async (state: unknown) => state),
      resume: vi.fn().mockResolvedValue(session),
      serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-1" }),
    });
    const secrets = [{ daytonaSecretName: "dtn_status", environmentVariable: "STATUS_TOKEN" }];

    await runInFreshAutomationSandbox({ ...input, keepPaused: true, resumeState: { sandboxId: "sandbox-1" }, secrets }, dependencies);

    expect(dependencies.replaceSecrets).toHaveBeenCalledWith(session, input.config, secrets, null);
    expect(dependencies.configure).not.toHaveBeenCalled();
    expect(session.materializeEntry).toHaveBeenCalledWith({
      entry: { type: "file", content: '[["STATUS_TOKEN","dtn_status"]]' },
      path: "/home/daytona/workspace/.responder/secret-mounts.json",
    });
  });

  it("starts a fresh sandbox when the paused one cannot be resumed", async () => {
    const { client, dependencies, session } = harness();
    Object.assign(session, { close: vi.fn() });
    Object.assign(client, {
      deserializeSessionState: vi.fn(async (state: unknown) => state),
      resume: vi.fn().mockRejectedValue(new Error("gone")),
      serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-2" }),
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await runInFreshAutomationSandbox({ ...input, keepPaused: true, resumeState: { sandboxId: "sandbox-1" } }, dependencies);

    expect(dependencies.createSession).toHaveBeenCalledOnce();
    expect(dependencies.configure).toHaveBeenCalledOnce();
    expect(input.run).toHaveBeenLastCalledWith(session, expect.any(Function), undefined, false);
  });

  it("logs an expired paused sandbox as info, not an error", async () => {
    const { client, dependencies, session } = harness();
    Object.assign(session, { close: vi.fn() });
    Object.assign(client, {
      deserializeSessionState: vi.fn(async (state: unknown) => state),
      resume: vi.fn().mockRejectedValue(new PausedSandboxExpiredError("expired")),
      serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-2" }),
    });
    // Earlier tests leave these spied, with their calls.
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    error.mockClear();
    log.mockClear();

    await runInFreshAutomationSandbox({ ...input, keepPaused: true, resumeState: { sandboxId: "sandbox-1" } }, dependencies);

    expect(dependencies.createSession).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("automation_sandbox_resume_expired"));
    expect(error).not.toHaveBeenCalledWith(expect.stringContaining("automation_sandbox_resume_failed"));
  });

  it("deletes the sandbox when it cannot be paused", async () => {
    const { client, dependencies, session } = harness();
    Object.assign(session, { close: vi.fn().mockRejectedValue(new Error("stop failed")) });
    Object.assign(client, { serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-1" }) });
    const onPaused = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await runInFreshAutomationSandbox({ ...input, keepPaused: true, onPaused }, dependencies);

    expect(onPaused).not.toHaveBeenCalled();
    expect(dependencies.close).toHaveBeenCalledOnce();
  });

  it("meters sandbox time from start until the sandbox is deleted", async () => {
    const { dependencies, meter } = harness();
    dependencies.close.mockImplementation(async () => {
      expect(meter.stop).not.toHaveBeenCalled();
    });

    await runInFreshAutomationSandbox(input, dependencies);

    expect(dependencies.meter).toHaveBeenCalledWith({
      billable: true,
      organizationId: "organization-1",
      snapshot: false,
      workload: "automation",
      workloadId: "run-1",
    });
    expect(meter.stop).toHaveBeenCalledOnce();
  });

  it("stops metering when the sandbox is paused", async () => {
    const { client, dependencies, meter, session } = harness();
    Object.assign(session, { close: vi.fn().mockResolvedValue(undefined) });
    Object.assign(client, { serializeSessionState: vi.fn().mockResolvedValue({ sandboxId: "sandbox-1" }) });

    await runInFreshAutomationSandbox({ ...input, keepPaused: true }, dependencies);

    expect(meter.stop).toHaveBeenCalledOnce();
    expect(dependencies.close).not.toHaveBeenCalled();
  });

  it("does not meter a sandbox that was never created", async () => {
    const { dependencies } = harness();
    dependencies.createSession.mockRejectedValue(new Error("create failed"));

    await expect(runInFreshAutomationSandbox(input, dependencies)).rejects.toThrow("create failed");

    expect(dependencies.meter).not.toHaveBeenCalled();
  });
});
