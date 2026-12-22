import { createContext, useContext, useEffect, useState } from "react";
import { apiErrorMessage } from "./agents-api";
import { authClient } from "./auth-client";

export const OrganizationCapabilitiesContext = createContext<string[] | null>(null);

// Signal scans the telemetry a workspace keeps elsewhere; Telemetry stores it
// in Superlog.
export type WorkspaceProduct = "signal" | "telemetry";

// The products this deployment lets the workspace turn on, and how pages load
// the capabilities again after one was.
export const WorkspaceProductsContext = createContext<{
  offered: WorkspaceProduct[];
  refresh: () => Promise<void>;
}>({ offered: [], refresh: async () => undefined });

export function useWorkspaceProducts() {
  return useContext(WorkspaceProductsContext);
}

export type WorkspaceContext = { capabilities: string[]; products: WorkspaceProduct[] };

export async function fetchCapabilities(): Promise<string[]> {
  return (await requestCapabilities()) ?? [];
}

// Returns null when the request fails, so callers can tell a failure from a
// workspace without capabilities.
export async function requestCapabilities(): Promise<string[] | null> {
  return (await requestWorkspaceContext())?.capabilities ?? null;
}

export async function requestWorkspaceContext(): Promise<WorkspaceContext | null> {
  const response = await fetch("/api/context").catch(() => null);
  if (!response?.ok) return null;
  const context = await (response.json() as Promise<Partial<WorkspaceContext>>)
    .catch(() => null);
  return context ? { capabilities: context.capabilities ?? [], products: context.products ?? [] } : null;
}

async function postWorkspace<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/workspace${path}`, {
    method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  const payload = (await response.json().catch(() => null)) as T | null;
  if (!response.ok || !payload) throw new Error(apiErrorMessage(payload, response.status));
  return payload;
}

// Turns a product on. `on` is false while Telemetry still needs its trial.
export function chooseProduct(product: WorkspaceProduct): Promise<{ on: boolean }> {
  return postWorkspace("/products", { product });
}

// Ends onboarding, so the application opens on the product from then on.
export function finishOnboarding(): Promise<unknown> {
  return postWorkspace("/onboarding/finish");
}

// Pages outside the provider, such as public templates, fetch their own copy.
// Until that request finishes, and for signed-out visitors, no capability is
// enabled.
export function useOrganizationCapabilities(signedIn = true): string[] {
  const provided = useContext(OrganizationCapabilitiesContext);
  const session = authClient.useSession();
  const activeOrganizationId = session.data?.session.activeOrganizationId;
  const [fetched, setFetched] = useState<string[]>([]);
  const shouldFetch = signedIn && provided === null;

  useEffect(() => {
    if (!shouldFetch) return;
    let cancelled = false;
    void fetchCapabilities().then((capabilities) => {
      if (!cancelled) setFetched(capabilities);
    });
    return () => { cancelled = true; };
  }, [shouldFetch, activeOrganizationId]);

  if (!signedIn) return [];
  return provided ?? fetched;
}
