import {
  extensionConfig,
  extensionOrganizationHeader,
  extensionRoleHeader,
  extensionUserHeader,
  type ExtensionConfig,
} from "./extensions.js";

// Signal runs as the deployment's extension and keeps its findings and plan
// there. The control plane reaches it the way the application's Signal
// pages do: the request carries the extension's token and the caller's
// member and workspace, and the extension checks them again.

export type SignalCaller = { organizationId: string; role: string; userId: string };

const requestTimeoutMs = 15_000;

// Sends a GET to Signal as the caller. Throws when Signal can't be reached.
export function signalGet(config: ExtensionConfig, caller: SignalCaller, path: string): Promise<Response> {
  const target = new URL(`${config.pathPrefix}${path}`, config.origin);
  if (target.origin !== config.origin) throw new Error("The Signal path is invalid");
  return fetch(target, {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${config.token}`,
      [extensionOrganizationHeader]: caller.organizationId,
      [extensionRoleHeader]: caller.role,
      [extensionUserHeader]: caller.userId,
    },
    redirect: "manual",
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
}

// Whether the workspace pays for Signal: it has a Signal plan, or findings
// granted by hand this period. False when Signal has no answer, such as a
// workspace without it or a deployment without Signal's billing.
export async function workspaceHasSignalPlan(
  caller: SignalCaller,
  config: ExtensionConfig | null = extensionConfig(),
): Promise<boolean> {
  if (!config) return false;
  const response = await signalGet(config, caller, "/billing");
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    // A workspace without Signal is refused, which means no plan.
    if (response.status === 403 || response.status === 404) return false;
    throw new Error(`Signal answered ${response.status}`);
  }
  const billing = (await response.json()) as { enabled?: unknown; included?: unknown; plan?: unknown } | null;
  if (billing?.enabled !== true) return false;
  return (typeof billing.plan === "object" && billing.plan !== null) ||
    (typeof billing.included === "number" && billing.included > 0);
}
