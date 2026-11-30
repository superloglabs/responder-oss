import {
  DaytonaSandboxClient,
  type DaytonaSandboxClientOptions,
} from "@openai/agents-extensions/sandbox/daytona";
import { daytonaClientOptions } from "@responder/core/daytona-config";
import type { SandboxConfig } from "@responder/core/sandbox-config";
import type { SandboxNetwork } from "@responder/core/sandbox-network";
import {
  automationWorkspaceRoot,
  modelBrokerTokenEnvironmentVariable,
} from "./automation-harness.js";
import {
  maxDaytonaSandboxBaseNameLength,
  prepareDaytonaSandbox,
  sandboxesLeftAfterFailedCreation,
} from "./sandbox.js";
import { runSandboxStartCommand } from "./sandbox-image.js";
import { startSandboxMeter, type SandboxMeter } from "./sandbox-metering.js";
import {
  applySandboxNetwork,
  closeSandbox,
  configureSandbox,
  createSandboxClient,
  createSandboxSession,
  deleteSandboxByName,
  pausedSandboxExpired,
  replaceSandboxSecrets,
  resumedSameSandbox,
  resumeSandbox,
  serializeSandboxSession,
} from "./sandbox-runtime.js";
import type {
  SandboxClient,
  SandboxSecretMount,
  SandboxSession,
} from "./sandbox-session.js";

interface AutomationSandboxDependencies {
  applyNetwork: typeof applySandboxNetwork;
  close: typeof closeSandbox;
  closePending: typeof deleteSandboxByName;
  configure: typeof configureSandbox;
  createClient(options: DaytonaSandboxClientOptions): DaytonaSandboxClient;
  createSession: typeof createSandboxSession;
  meter: typeof startSandboxMeter;
  prepare: typeof prepareDaytonaSandbox;
  replaceSecrets: typeof replaceSandboxSecrets;
  runStartCommand: typeof runSandboxStartCommand;
}

const defaultDependencies: AutomationSandboxDependencies = {
  applyNetwork: applySandboxNetwork,
  close: closeSandbox,
  closePending: deleteSandboxByName,
  configure: configureSandbox,
  createClient: (options) => new DaytonaSandboxClient(options),
  createSession: createSandboxSession,
  meter: startSandboxMeter,
  prepare: prepareDaytonaSandbox,
  replaceSecrets: replaceSandboxSecrets,
  runStartCommand: runSandboxStartCommand,
};

// Written once a sandbox has its tools and repositories. A resumed sandbox
// without it is set up again.
export const automationSandboxReadyMarker =
  `${automationWorkspaceRoot}/.responder/automation-sandbox-ready`;

// The secrets mounted in a paused sandbox: environment variable and Daytona
// secret names, never values. A later turn may need different secrets, for
// example after a skill it uses gained one, so a resumed sandbox compares
// them and mounts the current set when they differ.
export const automationSecretMountsPath =
  `${automationWorkspaceRoot}/.responder/secret-mounts.json`;

function secretMountsRecord(secrets: SandboxSecretMount[]): string {
  return JSON.stringify(secrets
    .map((secret) => [secret.environmentVariable, secret.daytonaSecretName])
    .sort(([left], [right]) => left!.localeCompare(right!)));
}

// A paused sandbox is deleted by Daytona this long after it stops.
export const pausedAutomationSandboxLifetimeMinutes = 24 * 60;

export interface PausedAutomationSandbox {
  id: string;
  sessionState: Record<string, unknown>;
}

export interface FreshAutomationSandboxInput<T> {
  brokerToken: string;
  onCleanupConfirmed?: () => void;
  config: SandboxConfig;
  // Pause the sandbox after the run so a follow-up can resume it.
  keepPaused?: boolean;
  // The workspace's outbound allowlist, or null for open access.
  network?: SandboxNetwork | null;
  onPaused?: (sandbox: PausedAutomationSandbox) => void;
  organizationId: string;
  // The sandbox size the workspace chose, for metering.
  resources?: { cpu: number; disk: number; memory: number };
  // A paused sandbox from an earlier turn of the run.
  resumeState?: Record<string, unknown>;
  signal?: AbortSignal;
  // The workspace's command for every sandbox start and resume.
  startCommand?: string;
  secrets?: SandboxSecretMount[];
  run(
    session: SandboxSession,
    withModelBroker: <Result>(operation: () => Promise<Result>) => Promise<Result>,
    signal: AbortSignal | undefined,
    resumed: boolean,
  ): Promise<T>;
  runId: string;
}

function sandboxNameForRun(runId: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/u.test(runId)) {
    throw new Error("Automation run ID cannot be used as a sandbox name");
  }
  const sandboxName = `responder-automation-${runId}`;
  if (sandboxName.length > maxDaytonaSandboxBaseNameLength) {
    throw new Error("Automation run ID cannot be used as a sandbox name");
  }
  return sandboxName;
}

async function withRunScopedModelBroker<Result>(
  session: SandboxSession,
  brokerToken: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  // This token is an intentionally untrusted, least-privilege capability for
  // the harness process, not a customer provider credential. The broker must
  // bind it to one run, model, budget, and short expiry. Limit its lifetime in
  // the sandbox environment to the model operation so setup commands never
  // receive it.
  const environment = session.state.environment;
  const previousValue = environment[modelBrokerTokenEnvironmentVariable];
  environment[modelBrokerTokenEnvironmentVariable] = brokerToken;
  try {
    return await operation();
  } finally {
    if (previousValue === undefined) {
      delete environment[modelBrokerTokenEnvironmentVariable];
    } else {
      environment[modelBrokerTokenEnvironmentVariable] = previousValue;
    }
  }
}

interface SerializedModelBrokerAccess {
  drain(): Promise<void>;
  run<Result>(operation: () => Promise<Result>): Promise<Result>;
}

const modelBrokerDrainTimeoutMs = 30_000;
// How long an aborted run callback may keep using the sandbox after its
// model operations drain, before the sandbox is paused or deleted anyway.
const abortedRunSettleTimeoutMs = 10_000;

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Automation sandbox operation was aborted");
}

async function abortable<Result>(
  operation: Promise<Result>,
  signal: AbortSignal | undefined,
): Promise<Result> {
  if (!signal) return operation;
  if (signal.aborted) throw abortReason(signal);
  let rejectFromAbort: ((error: Error) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectFromAbort = reject;
  });
  const onAbort = () => rejectFromAbort?.(abortReason(signal));
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// Resolves when the operation settles or the timeout passes.
async function settled(operation: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      operation.then(() => undefined, () => undefined),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function serializedModelBrokerAccess(
  session: SandboxSession,
  brokerToken: string,
): SerializedModelBrokerAccess {
  let previous = Promise.resolve();
  let acceptingOperations = true;
  let queuedFailure: unknown;
  let queuedOperationFailed = false;

  return {
    async drain(): Promise<void> {
      acceptingOperations = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          previous,
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => {
              delete session.state.environment[
                modelBrokerTokenEnvironmentVariable
              ];
              reject(new Error("Model broker drain timed out"));
            }, modelBrokerDrainTimeoutMs);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      if (queuedOperationFailed) throw queuedFailure;
    },
    run<Result>(operation: () => Promise<Result>): Promise<Result> {
      if (!acceptingOperations) {
        return Promise.reject(new Error("Model broker operation queue is closed"));
      }
      const current = previous.then(() =>
        withRunScopedModelBroker(session, brokerToken, operation)
      );
      previous = current.then(
        () => undefined,
        (error: unknown) => {
          if (!queuedOperationFailed) {
            queuedOperationFailed = true;
            queuedFailure = error;
          }
        },
      );
      return current;
    },
  };
}

// Stops the sandbox and reports its state for the next turn. Returns false
// when it could not be paused, so the caller deletes it instead.
async function pauseSandbox(
  client: SandboxClient,
  session: SandboxSession,
  input: Pick<FreshAutomationSandboxInput<unknown>, "config" | "onPaused" | "organizationId" | "runId">,
): Promise<boolean> {
  try {
    const sessionState = await serializeSandboxSession(client, session, input.config, {
      jobId: input.runId,
      organizationId: input.organizationId,
    });
    const environment = sessionState.environment;
    if (typeof environment === "object" && environment !== null) {
      delete (environment as Record<string, unknown>)[modelBrokerTokenEnvironmentVariable];
    }
    await session.close();
    input.onPaused?.({ id: session.state.sandboxId, sessionState });
    return true;
  } catch (error) {
    console.error(JSON.stringify({
      errorCode: error instanceof Error ? error.name : typeof error,
      event: "automation_sandbox_pause_failed",
      runId: input.runId,
    }));
    return false;
  }
}

export async function runInFreshAutomationSandbox<T>(
  input: FreshAutomationSandboxInput<T>,
  dependencies: AutomationSandboxDependencies = defaultDependencies,
): Promise<T> {
  if (!input.brokerToken) {
    throw new Error("A short-lived model broker token is required");
  }
  const sandboxName = sandboxNameForRun(input.runId);
  const pauseOnExit = Boolean(input.keepPaused);
  const client = input.config.vercel
    ? createSandboxClient(input.config, { name: sandboxName, pauseOnExit })
    : dependencies.createClient({
      ...daytonaClientOptions(input.config),
      name: sandboxName,
      pauseOnExit,
    });
  let session: SandboxSession | null = null;
  let meter: SandboxMeter | null = null;
  // Sandboxes that may exist while `session` does not hold one yet.
  let pendingSandboxNames: readonly string[] = [];
  let resumed = false;
  let executionOutcome:
    | { error: unknown; succeeded: false }
    | { succeeded: true; value: T };

  try {
    pendingSandboxNames = [sandboxName];
    if (input.resumeState) {
      try {
        session = await abortable(
          resumeSandbox(client, input.resumeState, input.config),
          input.signal,
        );
        // A sandbox Daytona recreated has the marker but not the
        // repositories, so it is set up again.
        resumed = resumedSameSandbox(session, input.resumeState, input.config) &&
          await session.pathExists(automationSandboxReadyMarker);
      } catch (error) {
        input.signal?.throwIfAborted();
        if (pausedSandboxExpired(error)) {
          console.log(JSON.stringify({ event: "automation_sandbox_resume_expired", runId: input.runId }));
        } else {
          console.error(JSON.stringify({
            errorCode: error instanceof Error ? error.name : typeof error,
            event: "automation_sandbox_resume_failed",
            runId: input.runId,
          }));
        }
        session = null;
      }
    }
    if (!session) {
      const creation = dependencies.createSession(
        client,
        input.config,
        sandboxName,
        undefined,
        input.signal,
        { keepPaused: input.keepPaused },
      );
      // Limit the cleanup below to the sandboxes a failed creation could not
      // confirm deleted. This handler runs before the rejection reaches it.
      creation.catch((error: unknown) => {
        pendingSandboxNames =
          sandboxesLeftAfterFailedCreation(error) ?? pendingSandboxNames;
      });
      session = await abortable(creation, input.signal);
    }
    // Automation sandbox time is always Responder-funded, whoever pays for
    // the model.
    meter = dependencies.meter({
      billable: true,
      organizationId: input.organizationId,
      snapshot: Boolean(input.config.sandboxSnapshotName),
      ...(input.resources ? { resources: input.resources } : {}),
      workload: "automation",
      workloadId: input.runId,
    });
    // Superlog's host takes only this turn's broker token from the sandbox.
    const network = input.network ? { ...input.network, brokerToken: input.brokerToken } : null;
    if (!resumed) {
      await abortable(
        dependencies.configure(
          session,
          input.config,
          input.secrets ?? [],
          input.keepPaused ? pausedAutomationSandboxLifetimeMinutes : 0,
          network,
        ),
        input.signal,
      );
      if (!input.config.sandboxSnapshotName) {
        await abortable(dependencies.prepare(session), input.signal);
      }
    } else {
      const mounted = await session
        .readFile({ maxBytes: 64_000, path: automationSecretMountsPath })
        .then((bytes) => new TextDecoder().decode(bytes))
        .catch(() => null);
      await abortable(
        !input.config.vercel && mounted !== secretMountsRecord(input.secrets ?? [])
          ? dependencies.replaceSecrets(
            session,
            input.config,
            input.secrets ?? [],
            network,
          )
          : dependencies.applyNetwork(
            session,
            input.config,
            input.secrets ?? [],
            network,
          ),
        input.signal,
      );
    }
    if (input.startCommand) {
      await abortable(
        dependencies.runStartCommand(session, input.startCommand),
        input.signal,
      );
    }
    if (input.keepPaused) {
      await session.materializeEntry({
        entry: { type: "file", content: secretMountsRecord(input.secrets ?? []) },
        path: automationSecretMountsPath,
      });
    }
    const activeSession = session;
    const modelBroker = serializedModelBrokerAccess(
      activeSession,
      input.brokerToken,
    );
    let outcome:
      | { error: unknown; succeeded: false }
      | { succeeded: true; value: T };
    let run: Promise<T> | undefined;
    try {
      run = input.run(activeSession, modelBroker.run, input.signal, resumed);
      const value = await abortable(run, input.signal);
      outcome = { succeeded: true, value };
    } catch (error) {
      outcome = { error, succeeded: false };
    }
    try {
      await modelBroker.drain();
    } catch (queueError) {
      if (outcome.succeeded) throw queueError;
      if (queueError === outcome.error) throw outcome.error;
      throw new AggregateError(
        [outcome.error, queueError],
        "Automation callback and queued model operation failed",
      );
    } finally {
      // An aborted callback still reads the sandbox after its harness
      // stops, so the sandbox stays up until the callback settles.
      if (run) await settled(run, abortedRunSettleTimeoutMs);
    }
    if (!outcome.succeeded) throw outcome.error;
    executionOutcome = { succeeded: true, value: outcome.value };
  } catch (error) {
    executionOutcome = { error, succeeded: false };
  }

  if (session && input.keepPaused && await pauseSandbox(client, session, input)) {
    await meter?.stop();
    if (!executionOutcome.succeeded) throw executionOutcome.error;
    return executionOutcome.value;
  }

  let cleanupFailure: unknown;
  if (session) {
    try {
      await dependencies.close(session, input.config, {
        jobId: input.runId,
        organizationId: input.organizationId,
      });
    } catch (error) {
      cleanupFailure = error;
    }
  } else {
    for (const name of pendingSandboxNames) {
      try {
        await dependencies.closePending(name, input.config);
      } catch (error) {
        console.error(JSON.stringify({
          errorCode: error instanceof Error ? error.name : typeof error,
          event: "automation_pending_sandbox_delete_failed",
          runId: input.runId,
          sandboxId: name,
        }));
        cleanupFailure ??= error;
      }
    }
  }
  await meter?.stop();

  if (cleanupFailure === undefined) input.onCleanupConfirmed?.();
  if (!executionOutcome.succeeded) {
    if (cleanupFailure !== undefined) {
      console.error(JSON.stringify({
        cleanupError:
          cleanupFailure instanceof Error
            ? cleanupFailure.constructor.name
            : "unknown",
        event: "automation_pending_sandbox_cleanup_failed",
        primaryError:
          executionOutcome.error instanceof Error
            ? executionOutcome.error.constructor.name
            : "unknown",
        runId: input.runId,
      }));
    }
    throw executionOutcome.error;
  }
  if (cleanupFailure !== undefined) throw cleanupFailure;
  return executionOutcome.value;
}
