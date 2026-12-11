import { useEffect, useRef } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { authClient } from "../auth-client";
import { AppShell } from "../components/app-shell";
import { Button } from "../design-system";
import { useOrganizationCapabilities } from "../organization-capabilities";
import { homePath, type NavigationSection } from "../primary-navigation";
import { loadShieldSetupState, useShieldSetupState } from "./setup-state";
import "./shield.css";

export function ShieldLayout() {
  const capabilities = useOrganizationCapabilities();
  const session = authClient.useSession();
  if (!capabilities.includes("shield")) return <Navigate replace to={homePath(capabilities)} />;
  return <ShieldWorkspace key={session.data?.session.activeOrganizationId} />;
}

function ShieldWorkspace() {
  const { pathname } = useLocation();
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    contentRef.current?.closest(".workspaceSurface")?.scrollTo({ top: 0 });
  }, [pathname]);

  const active: NavigationSection = pathname.startsWith("/shield/users")
    ? "shield-users"
    : pathname.startsWith("/shield/blocklist")
      ? "shield-blocklist"
      : pathname.startsWith("/shield/setup")
        ? "shield-setup"
        : "shield-overview";

  return (
    <AppShell active={active} redesigned wide>
      <div className="shield" ref={contentRef}>
        <Outlet />
      </div>
    </AppShell>
  );
}

export function ShieldHome() {
  const organizationId = authClient.useSession().data?.session.activeOrganizationId;
  const setup = useShieldSetupState(organizationId, true);
  if (setup === "complete") return <Navigate replace to="/shield/overview" />;
  if (setup === "incomplete") return <Navigate replace to="/shield/setup" />;
  if (setup === "unknown") {
    return (
      <section className="shieldCenteredState">
        <p className="shieldErrorText" role="alert">
          Could not load Shield. Ensure the Shield service is running and try again.
        </p>
        <Button
          onClick={() => {
            if (organizationId) void loadShieldSetupState(organizationId, { retry: true });
          }}
        >
          Try again
        </Button>
      </section>
    );
  }
  return (
    <p className="shieldLoading" role="status">
      Loading…
    </p>
  );
}
