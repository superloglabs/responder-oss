import type { Command, CommandFinished, Sandbox } from "@vercel/sandbox";

type VercelCommandParams = Parameters<Sandbox["runCommand"]>[0];

// Enough waits to outlast the sandbox even when each one drops early.
const commandWaitAttempts = 50;
const commandWaitRetryDelayMs = 2_000;

export function isRetryableVercelError(error: unknown): boolean {
  const status = typeof error === "object" && error !== null && "response" in error
    ? (error.response as { status?: unknown } | undefined)?.status
    : undefined;
  return typeof status !== "number" || status === 429 || status >= 500;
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
