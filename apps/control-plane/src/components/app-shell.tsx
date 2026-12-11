import { NavigationIcon } from "./navigation-icon";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { authErrorCode } from "../auth-error-code";
import { useSignalSetupState } from "../signal/setup-state";
import { useShieldSetupState } from "../shield/setup-state";
import { authClient } from "../auth-client";
import { resetBrowserAnalytics } from "../browser-analytics";
import { useOrganizationCapabilities } from "../organization-capabilities";
import {
  activeNavigationSection,
  navigationBlocks,
  navigationOptions,
  primaryNavigation,
  settingsInSidebar,
  type NavigationItem,
  type NavigationSection,
} from "../primary-navigation";
import { BillingBanner } from "./billing-banner";
import {
  CaretDownIcon,
  CheckIcon,
  GearIcon,
  ListIcon,
  SignOutIcon,
  UserCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import { ColorThemeToggle } from "./color-theme-toggle";
import { SidebarUsageCard } from "./sidebar-usage-card";
import { TelemetryCallCard } from "./telemetry-call-card";
import "./workspace.css";

interface AppShellProps {
  active: NavigationSection;
  // The open page among the active section's sub-items.
  activePage?: string;
  children: ReactNode;
  // Shown to a signed-out visitor of a public page in place of the account
  // menu. The navigation stays as members see it.
  guest?: ReactNode;
  redesigned?: boolean;
  density?:
    | "default"
    | "compact"
    | "create"
    | "dashboard"
    | "edit"
    | "investigation"
    | "scans"
    | "settings"
    | "issues";
  // Content spans the panel instead of the centered column.
  wide?: boolean;
  // A notice that forms the top edge of the sheet, such as paused telemetry.
  sheetAlert?: ReactNode;
}

export function AppShell({
  active,
  activePage,
  children,
  density = "default",
  guest,
  redesigned = false,
  sheetAlert,
  wide = false,
}: AppShellProps) {
  const capabilities = useOrganizationCapabilities(!guest);
  const options = navigationOptions(capabilities);
  const onShieldRoute = active.startsWith("shield-");
  const inShield = Boolean(options.shield) || onShieldRoute;
  const workspace = redesigned || density === "issues" || Boolean(options.signal) || inShield;
  const session = authClient.useSession();
  const activeOrganization = authClient.useActiveOrganization();
  const organizations = authClient.useListOrganizations();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  // A Signal workspace sees only setup until setup is complete. While the
  // state loads, Findings and Usage stay hidden too, so a new workspace never
  // sees them flash; a finished one sees them appear once it loads. A failed
  // lookup shows everything, and the pages show the error.
  const signalSetup = useSignalSetupState(session.data?.session.activeOrganizationId, Boolean(options.signal) && !guest);
  const shieldSetup = useShieldSetupState(session.data?.session.activeOrganizationId, inShield && !guest);
  const effectiveOptions = onShieldRoute
    ? { ...options, shield: true, signal: false, automations: false, telemetry: false }
    : options;
  const navigation = primaryNavigation({
    ...effectiveOptions,
    automations: effectiveOptions.automations || Boolean(guest),
    signalSetupComplete: signalSetup === null || signalSetup === "complete" || signalSetup === "unknown",
    shieldSetupComplete: shieldSetup === null || shieldSetup === "complete" || shieldSetup === "unknown",
  });
  const activeSection = activeNavigationSection(active, settingsInSidebar(options));
  const menuRef = useRef<HTMLDivElement>(null);
  const accountTriggerRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarTriggerRef = useRef<HTMLButtonElement>(null);
  const restoreSidebarFocusRef = useRef(false);
  const displayName = session.data?.user.name || session.data?.user.email || "Account";
  const initials = displayName
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  useEffect(() => {
    if (!isMenuOpen) return;

    function closeOnOutsideClick(event: MouseEvent) {
      if (
        event.target instanceof Node &&
        !menuRef.current?.contains(event.target)
      ) {
        setIsMenuOpen(false);
      }
    }

    function closeOnEscape(event: KeyboardEvent) {
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
      if (event.key === "Escape") { setIsMenuOpen(false); accountTriggerRef.current?.focus(); }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && menuRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }
      if (event.key === "Tab") setIsMenuOpen(false);
    }

    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isMenuOpen]);

  useEffect(() => {
    if (!isSidebarOpen && restoreSidebarFocusRef.current) {
      restoreSidebarFocusRef.current = false;
      sidebarTriggerRef.current?.focus();
    }
  }, [isSidebarOpen]);

  useEffect(() => {
    if (!isSidebarOpen || !workspace) return;

    const media = window.matchMedia("(max-width: 600px)");
    if (!media.matches) return;

    sidebarRef.current?.querySelector<HTMLAnchorElement>(".primaryNav a")?.focus();

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        restoreSidebarFocusRef.current = true;
        setIsSidebarOpen(false);
      } else if (event.key === "Tab") {
        const focusable = sidebarRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled])',
        );
        if (!focusable?.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    function closeOnResize() {
      if (!media.matches) setIsSidebarOpen(false);
    }

    document.addEventListener("keydown", closeOnEscape);
    media.addEventListener("change", closeOnResize);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      media.removeEventListener("change", closeOnResize);
    };
  }, [isSidebarOpen, workspace]);

  async function switchWorkspace(organizationId: string) {
    if (organizationId === session.data?.session.activeOrganizationId) {
      setIsMenuOpen(false);
      return;
    }
    setSwitchingTo(organizationId);
    const result = await authClient.organization.setActive({ organizationId });
    setSwitchingTo(null);
    if (result.error) {
      console.error(
        JSON.stringify({
          event: "workspace_switch_failed",
          organizationId,
          errorCode: authErrorCode(result.error),
        }),
      );
      return;
    }
    console.info(
      JSON.stringify({
        event: "workspace_switch_success",
        organizationId,
      }),
    );
    window.location.assign("/app");
  }

  async function signOut() {
    setMenuError(null);
    const result = await authClient.signOut();
    if (result.error) {
      console.error(
        JSON.stringify({
          event: "sign_out_failed",
          source: "account_menu",
          errorCode: authErrorCode(result.error),
        }),
      );
      setMenuError("Could not log out. Please try again.");
      return;
    }
    console.info(
      JSON.stringify({
        event: "sign_out_success",
        source: "account_menu",
      }),
    );
    await resetBrowserAnalytics();
    window.location.assign("/");
  }

  function renderNavigationItem(item: NavigationItem) {
    const isActive = item.section === activeSection;
    return (
      <Fragment key={item.section}>
        <Link
          aria-current={isActive && !(workspace && item.children) ? "page" : undefined}
          className={isActive && !(workspace && item.children) ? "isActive" : undefined}
          to={item.to}
        >
          {workspace ? <NavigationIcon section={item.section} signal={Boolean(options.signal) || inShield} /> : null}
          {item.label}
        </Link>
        {workspace && isActive && item.children ? (
          <div className="primaryNav__children">
            {item.children.map((child) => (
              <Link
                aria-current={child.to === activePage ? "page" : undefined}
                className={child.to === activePage ? "isActive" : undefined}
                key={child.to}
                to={child.to}
              >
                {child.label}
              </Link>
            ))}
          </div>
        ) : null}
      </Fragment>
    );
  }

  return (
    <main className={`appShell${options.signal || inShield ? " appShell--signal" : ""}${inShield ? " appShell--shield" : ""} appShell--${density}${workspace ? " appShell--workspace" : ""}${workspace && isSidebarOpen ? " appShell--sidebarOpen" : ""}`}>
      {workspace && isSidebarOpen ? (
        <button
          aria-hidden="true"
          className="mobileSidebarBackdrop"
          onClick={() => {
            restoreSidebarFocusRef.current = true;
            setIsSidebarOpen(false);
          }}
          tabIndex={-1}
          type="button"
        />
      ) : null}
      <header
        aria-label={workspace && isSidebarOpen ? "Navigation" : undefined}
        aria-modal={workspace && isSidebarOpen ? true : undefined}
        className={`globalHeader${workspace && isSidebarOpen ? " globalHeader--open" : ""}`}
        id={workspace ? "workspace-sidebar" : undefined}
        ref={sidebarRef}
        role={workspace && isSidebarOpen ? "dialog" : undefined}
      >
        {workspace ? (
          <button
            aria-label="Close navigation"
            className="mobileSidebarClose"
            onClick={() => {
              restoreSidebarFocusRef.current = true;
              setIsSidebarOpen(false);
            }}
            type="button"
          >
            <XIcon aria-hidden="true" size={20} />
          </button>
        ) : null}
        <div className="globalHeader__left">
          <Link aria-label="Superlog home" className="brand" onClick={() => setIsSidebarOpen(false)} to={navigation[0].to}>
            {workspace ? (
              <svg aria-hidden="true" className="brandPictogram" width="16" height="16" viewBox="175 175 350 350" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
                <rect x="347.464" y="347.464" width="96.3768" height="96.3768" />
                <rect x="175" y="256.159" width="81.1594" height="187.681" />
                <rect x="443.841" y="256.159" width="81.1594" height="187.681" />
                <rect x="443.841" y="175" width="81.1594" height="187.681" transform="rotate(90 443.841 175)" />
                <rect x="443.841" y="443.841" width="81.1594" height="187.681" transform="rotate(90 443.841 443.841)" />
              </svg>
            ) : (
              <img alt="Superlog" draggable={false} src="/superlog-wordmark.svg" />
            )}
          </Link>
          <nav aria-label="Primary navigation" className="primaryNav" onClick={() => setIsSidebarOpen(false)}>
            {workspace
              ? navigationBlocks(navigation).map((block) =>
                  block.group ? (
                    <div
                      aria-labelledby={`primary-nav-${block.group.toLowerCase()}`}
                      className="primaryNav__group"
                      key={block.group}
                      role="group"
                    >
                      <span className="primaryNav__label" id={`primary-nav-${block.group.toLowerCase()}`}>
                        {block.group}
                      </span>
                      {block.items.map(renderNavigationItem)}
                    </div>
                  ) : (
                    block.items.map(renderNavigationItem)
                  ),
                )
              : navigation.map(renderNavigationItem)}
          </nav>
        </div>
        <div className="globalHeader__right" ref={menuRef}>
          {!workspace ? <ColorThemeToggle className="globalThemeToggle" /> : null}
          {workspace && !guest && !options.signal && !inShield ? <TelemetryCallCard /> : null}
          {workspace && !guest ? <SidebarUsageCard enabled={options.automations && !options.signal && !inShield} /> : null}
          {guest ?? <div className="accountMenu">
            <button
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              aria-label={`Open ${activeOrganization.data?.name ?? "workspace"} and account menu for ${displayName}`}
              ref={accountTriggerRef}
              className="accountMenuTrigger"
              onClick={() => setIsMenuOpen((value) => !value)}
              type="button"
            >
              <span className="accountMenuTrigger__workspace">
                {workspace ? displayName : activeOrganization.data?.name ?? "Workspace"}
              </span>
              <span className="avatar accountMenuTrigger__avatar">
                {session.data?.user.image ? (
                  <img alt="" src={session.data.user.image} />
                ) : (
                  initials
                )}
              </span>
              {!workspace ? <CaretDownIcon aria-hidden="true" size={12} /> : null}
            </button>
            {isMenuOpen ? (
              <div className="accountPopover" role="menu">
                <div className="accountPopover__user">
                  <strong>{displayName}</strong>
                  <span>{session.data?.user.email}</span>
                </div>
                <div className="accountPopover__section">
                  <span className="accountPopover__label">Workspaces</span>
                  {organizations.data?.map((organization) => {
                    const isActive =
                      organization.id ===
                      session.data?.session.activeOrganizationId;
                    return (
                      <button
                        aria-current={isActive ? true : undefined}
                        className="accountPopover__item"
                        disabled={switchingTo !== null}
                        key={organization.id}
                        onClick={() => void switchWorkspace(organization.id)}
                        role="menuitem"
                        type="button"
                      >
                        <span className="workspaceMonogram">
                          {organization.name.slice(0, 1).toUpperCase()}
                        </span>
                        <span>{organization.name}</span>
                        {isActive ? (
                          <span aria-label="Active workspace" className="menuCheck">
                            <CheckIcon aria-hidden="true" size={12} />
                          </span>
                        ) : switchingTo === organization.id ? (
                          <span className="menuCheck">…</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <div className="accountPopover__section">
                  {session.data?.user.role?.split(",").includes("superuser") ? (
                    <Link
                      className="accountPopover__item"
                      onClick={() => setIsMenuOpen(false)}
                      role="menuitem"
                      to="/superuser/users"
                    >
                      {workspace ? <UserCircleIcon aria-hidden="true" size={16} /> : null}
                      User support
                    </Link>
                  ) : null}
                  <Link
                    className="accountPopover__item"
                    onClick={() => setIsMenuOpen(false)}
                    role="menuitem"
                    to="/settings/workspace"
                  >
                    {workspace ? <GearIcon aria-hidden="true" size={16} /> : null}
                    Workspace settings
                  </Link>
                </div>
                <div className="accountPopover__section">
                  <button
                    className="accountPopover__item accountPopover__item--danger"
                    onClick={() => void signOut()}
                    role="menuitem"
                    type="button"
                  >
                    {workspace ? <SignOutIcon aria-hidden="true" size={16} /> : null}
                    Log out
                  </button>
                  {menuError ? (
                    <p className="accountPopover__error" role="alert">
                      {menuError}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>}
        </div>
      </header>
      {workspace ? (
        <div className="workspaceSurface" inert={isSidebarOpen}>
          {sheetAlert}
          <div className="mobileSidebarBar">
            <button
              aria-controls="workspace-sidebar"
              aria-expanded={isSidebarOpen}
              aria-label="Open navigation"
              className="mobileSidebarTrigger"
              onClick={() => setIsSidebarOpen(true)}
              ref={sidebarTriggerRef}
              type="button"
            >
              <ListIcon aria-hidden="true" size={20} />
            </button>
          </div>
          {guest || options.signal || inShield ? null : <BillingBanner />}<div className={wide ? "workspaceContent workspaceContent--wide" : "workspaceContent"}>{children}</div>
        </div>
      ) : <>{guest || options.signal || inShield ? null : <BillingBanner />}{children}</>}
    </main>
  );
}
