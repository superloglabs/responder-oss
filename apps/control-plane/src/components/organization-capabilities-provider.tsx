import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { authClient } from "../auth-client";
import {
  OrganizationCapabilitiesContext,
  requestWorkspaceContext,
  type WorkspaceContext,
  WorkspaceProductsContext,
} from "../organization-capabilities";

const nothing: WorkspaceContext = { capabilities: [], products: [] };

// Loads the active organization's capabilities once for every page below it.
// Pages render after the capabilities arrive, so navigation does not switch
// layouts after the first paint.
export function OrganizationCapabilitiesProvider({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const session = authClient.useSession();
  const organizationId = session.data?.session.activeOrganizationId ?? null;
  const [loaded, setLoaded] = useState<{ context: WorkspaceContext; organizationId: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void requestWorkspaceContext().then((context) => {
      if (!cancelled) setLoaded({ context: context ?? nothing, organizationId });
    });
    return () => { cancelled = true; };
  }, [organizationId]);

  // A failed refresh keeps what is known, rather than taking pages away, and
  // fails for its caller: a page opened next would not know the new product.
  const refresh = useCallback(async () => {
    const context = await requestWorkspaceContext();
    if (!context) throw new Error("Could not load the workspace. Try again.");
    setLoaded((current) => current?.organizationId === organizationId ? { context, organizationId } : current);
  }, [organizationId]);
  const offered = loaded?.context.products;
  const products = useMemo(() => ({ offered: offered ?? [], refresh }), [offered, refresh]);

  if (loaded?.organizationId !== organizationId) return fallback;
  return (
    <OrganizationCapabilitiesContext.Provider value={loaded.context.capabilities}>
      <WorkspaceProductsContext.Provider value={products}>{children}</WorkspaceProductsContext.Provider>
    </OrganizationCapabilitiesContext.Provider>
  );
}
