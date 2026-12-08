import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { authErrorCode } from "../auth-error-code";
import { authClient } from "../auth-client";
import { resetBrowserAnalytics } from "../browser-analytics";
import { trackSignupConversion } from "../signup-conversion";
import { socialAuthErrorMessage, socialAuthUrls } from "../social-auth-url";
import {
  explicitSignupIntent,
  explicitSignupStorageKey,
  legacySessionRoutingIntent,
  tryLegacyEmailSignIn,
} from "../legacy-account-handoff";
import { workspaceSlug } from "./workspace";
import { useSessionScreen } from "./session-screen";
import { automationSetupReturnPath } from "../pages/shared-automation-template-presentation";
import { ActiveWorkspaceCheck } from "./active-workspace-check";
import { ImpersonationBanner } from "./impersonation-banner";
import { OrganizationCapabilitiesProvider } from "./organization-capabilities-provider";
import { requestCapabilities } from "../organization-capabilities";
import { newWorkspacePath } from "../primary-navigation";
import { ProviderGlyph } from "./icons";
import { ColorThemeToggle } from "./color-theme-toggle";
import { OnboardingLoading } from "./onboarding-frame";
import { AppFrameSkeleton, CardContentSkeleton, WorkspaceListSkeleton } from "./screen-skeletons";
import { onboardingStepAtPath } from "../pages/onboarding-presentation";
import {
  cellSwitchUrl,
  fetchWorkspacesInOtherCells,
  rememberCell,
  useCellDirectory,
  workspacesByCell,
  type Cell,
  type WorkspacesInOtherCells,
} from "../cells";
import { SegmentedControl } from "../design-system";

interface AuthGateProps {
  children: ReactNode;
}

export function AuthFrame({ children }: AuthGateProps) {
  return (
    <main className="authPage">
      <ColorThemeToggle className="authThemeToggle" />
      <section className="authCard">
        <div className="authBrand">
          <img alt="Superlog" draggable={false} src="/superlog-mark.svg" />
        </div>
        {children}
      </section>
    </main>
  );
}

export function SignIn({
  allowLegacyHandoff = true,
  allowRegionChoice = true,
  isInvitation = false,
}: {
  allowLegacyHandoff?: boolean;
  // An invitation or an OAuth authorization belongs to the cell that issued
  // it, so those pages do not offer another region.
  allowRegionChoice?: boolean;
  isInvitation?: boolean;
}) {
  const cells = useCellDirectory(allowRegionChoice && !isInvitation);
  // Visitors who follow a sign-up link or open an automation template are
  // usually new, so they start on account creation.
  const [settingUpTemplate] = useState(() => automationSetupReturnPath(window.location) !== null);
  const [isCreatingAccount, setIsCreatingAccount] = useState(
    () => settingUpTemplate || new URLSearchParams(window.location.search).has("signup"),
  );
  const [showPassword, setShowPassword] = useState(false);
  const [isRequestingReset, setIsRequestingReset] = useState(false);
  const [isRequestingLink, setIsRequestingLink] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [socialProvider, setSocialProvider] = useState<
    "github" | "google" | null
  >(null);
  const [error, setError] = useState<string | null>(() =>
    socialAuthErrorMessage(window.location.search),
  );
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("error")) {
      sessionStorage.removeItem(explicitSignupStorageKey);
    }
  }, []);
  let heading = isCreatingAccount ? "Create your account" : "Welcome back";
  let description = isCreatingAccount
    ? "Start a workspace for your incident response agents."
    : "Sign in to manage your agents and investigations.";
  if (settingUpTemplate) {
    description = isCreatingAccount
      ? "Create an account to set up this automation in your own workspace."
      : "Sign in to set up this automation in your workspace.";
  }
  if (isInvitation) {
    heading = isCreatingAccount
      ? "Create your account to join"
      : "You're invited";
    description =
      "Sign in or create an account with the invited email to join this workspace.";
  }

  async function socialSignIn(provider: "github" | "google") {
    setError(null);
    setSocialProvider(provider);
    console.info(
      JSON.stringify({
        event: "social_sign_in_started",
        provider,
      }),
    );
    try {
      // First-time social signups land with this marker so the X signup pixel
      // fires exactly once, in AuthGate. Stale OAuth parameters are removed so
      // retries do not accumulate duplicate errors in the return URL.
      const signupIntent = isCreatingAccount ? crypto.randomUUID() : undefined;
      const returnUrls = socialAuthUrls(window.location.href, signupIntent);
      if (isCreatingAccount) {
        sessionStorage.setItem(
          explicitSignupStorageKey,
          `social:${signupIntent}`,
        );
      }
      const result = await authClient.signIn.social({
        provider,
        ...returnUrls,
      });
      if (result.error || !result.data) {
        if (isCreatingAccount) {
          sessionStorage.removeItem(explicitSignupStorageKey);
        }
        console.error(
          JSON.stringify({
            event: "social_sign_in_failed",
            provider,
            errorCode: authErrorCode(result.error, "missing_data"),
          }),
        );
        setSocialProvider(null);
        setError(
          result.error?.message ??
            `${provider === "google" ? "Google" : "GitHub"} sign in failed`,
        );
        return;
      }
    } catch {
      if (isCreatingAccount) sessionStorage.removeItem(explicitSignupStorageKey);
      setSocialProvider(null);
      console.error(JSON.stringify({ event: "social_sign_in_failed", provider, errorCode: "network_error" }));
      setError("Could not connect. Please try again.");
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting || socialProvider !== null) return;
    setError(null);
    setIsSubmitting(true);

    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "");
    const password = String(data.get("password") ?? "");
    try {
      if (isCreatingAccount && allowLegacyHandoff) {
        // AuthGate clears a legacy marker after the newly-created session is
        // visible. Keeping this intent in sessionStorage closes the race between
        // Better Auth returning a session and the clear request completing.
        sessionStorage.setItem(explicitSignupStorageKey, "email");
      }
      const result = isCreatingAccount
        ? await authClient.signUp.email({
            email,
            name: String(data.get("name") ?? ""),
            password,
          })
        : await authClient.signIn.email({ email, password });

      if (result.error) {
        if (isCreatingAccount) {
          sessionStorage.removeItem(explicitSignupStorageKey);
        } else if (allowLegacyHandoff) {
          const targetUrl = await tryLegacyEmailSignIn(email, password);
          if (targetUrl) {
            console.info(
              JSON.stringify({ event: "legacy_email_handoff_success" }),
            );
            window.location.replace(targetUrl);
            return;
          }
        }
        setIsSubmitting(false);
        console.error(
          JSON.stringify({
            event: isCreatingAccount
              ? "email_sign_up_failed"
              : "email_sign_in_failed",
            errorCode: authErrorCode(result.error),
          }),
        );
        setError(result.error.message ?? "Authentication failed");
        return;
      }
      // The form stays busy until the new session replaces it.
      console.info(
        JSON.stringify({
          event: isCreatingAccount
            ? "email_sign_up_success"
            : "email_sign_in_success",
        }),
      );
      // During MCP OAuth the response is the next step of that flow, which
      // the auth client follows, so it may not include the new user.
      const signedUpUserId = (result.data as { user?: { id?: string } }).user?.id;
      if (isCreatingAccount && signedUpUserId) {
        trackSignupConversion(signedUpUserId);
      }
    } catch {
      console.error(JSON.stringify({
        event: isCreatingAccount ? "email_sign_up_failed" : "email_sign_in_failed",
        errorCode: "network_error",
      }));
      if (isCreatingAccount) sessionStorage.removeItem(explicitSignupStorageKey);
      setIsSubmitting(false);
      setError("Could not connect. Please try again.");
    }
  }

  function chooseCell(id: string) {
    const cell = cells?.cells.find((candidate) => candidate.id === id);
    if (!cells || !cell || id === cells.current) return;
    rememberCell(cell.id, cells.cookieDomain);
    window.location.assign(cellSwitchUrl(cell, new URL(window.location.href)));
  }
  const regionChoice =
    isCreatingAccount && allowRegionChoice && !isInvitation && cells?.current && cells.cells.length > 1
      ? { current: cells.current, options: cells.cells }
      : null;

  if (isRequestingReset) {
    return (
      <PasswordResetRequest
        onBack={() => {
          setError(null);
          setIsRequestingReset(false);
        }}
      />
    );
  }

  if (isRequestingLink) {
    return (
      <SignInLinkRequest
        onBack={() => {
          setError(null);
          setIsRequestingLink(false);
        }}
      />
    );
  }

  return (
    <>
      <div className="authIntro">
        {isInvitation ? (
          <span className="invitationLabel">Workspace invitation</span>
        ) : null}
        <div className="authHeading">
        <h1>{heading}</h1>
        <div className="authAccountSwitch">
          <span className="authSwitchPrompt">
            {isCreatingAccount ? "Already have an account?" : "Don’t have an account?"}
          </span>{" "}
          <button
            className="authSwitch"
            disabled={isSubmitting || socialProvider !== null}
            onClick={() => {
              setError(null);
              setShowPassword(false);
              setIsCreatingAccount((value) => !value);
            }}
            type="button"
          >
            {isCreatingAccount ? "Sign in" : "Get started"}
          </button>
        </div>
        </div>
        <p className={isInvitation || settingUpTemplate ? undefined : "authDescription"}>{description}</p>
      </div>
      {regionChoice ? (
        <div className="authRegion">
          <span className="authFieldLabel">Data region</span>
          <SegmentedControl
            aria-label="Data region"
            onChange={chooseCell}
            options={regionChoice.options.map((cell) => ({
              disabled: isSubmitting || socialProvider !== null,
              label: cell.label,
              value: cell.id,
            }))}
            value={regionChoice.current}
          />
        </div>
      ) : null}
      <div className="socialAuth">
        <button
          className="socialAuth__button"
          disabled={socialProvider !== null || isSubmitting}
          onClick={() => void socialSignIn("google")}
          type="button"
        >
          <ProviderGlyph decorative provider="google" />
          {socialProvider === "google"
            ? "Opening Google…"
            : "Continue with Google"}
        </button>
        <button
          className="socialAuth__button"
          disabled={socialProvider !== null || isSubmitting}
          onClick={() => void socialSignIn("github")}
          type="button"
        >
          <ProviderGlyph decorative provider="github" />
          {socialProvider === "github"
            ? "Opening GitHub…"
            : "Continue with GitHub"}
        </button>
      </div>
      <div className="authDivider">
        <span>or continue with email</span>
      </div>
      <form className="authForm" onSubmit={submit}>
        {isCreatingAccount ? (
          <label className="authField">
            <span>Name</span>
            <input
              autoComplete="name"
              minLength={2}
              name="name"
              placeholder="Ada Lovelace"
              required
              type="text"
            />
          </label>
        ) : null}
        <label className="authField">
          <span>Email</span>
          <input
            autoComplete="email"
            name="email"
            placeholder="you@company.com"
            required
            type="email"
          />
        </label>
        <div className="authField">
          <span className="authFieldLabel">
            <label htmlFor="auth-password">Enter your password</label>
            {isCreatingAccount ? null : (
              <button
                className="authForgot"
                disabled={isSubmitting}
                onClick={() => {
                  setError(null);
                  setIsRequestingReset(true);
                }}
                type="button"
              >
                Forgot password?
              </button>
            )}
          </span>
          <span className="authPassword">
            <input
              id="auth-password"
              autoComplete={
                isCreatingAccount ? "new-password" : "current-password"
              }
              minLength={8}
              name="password"
              placeholder="At least 8 characters"
              required
              type={showPassword ? "text" : "password"}
            />
            <button
              type="button"
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((value) => !value)}
            >
              <svg aria-hidden="true" fill="none" viewBox="0 0 18 18">
                <path
                  d="M1.5 9s2.5-5 7.5-5 7.5 5 7.5 5-2.5 5-7.5 5S1.5 9 1.5 9Z"
                  stroke="currentColor"
                />
                <circle cx="9" cy="9" r="2" stroke="currentColor" />
                {showPassword ? (
                  <path d="m2 2 14 14" stroke="currentColor" />
                ) : null}
              </svg>
            </button>
          </span>
        </div>
        <button
          aria-busy={isSubmitting}
          aria-label={isSubmitting
            ? isCreatingAccount ? "Creating account…" : "Signing in…"
            : isCreatingAccount ? "Create account" : "Sign in"}
          className="button button--primary authSubmit authSubmit--animated"
          disabled={isSubmitting || socialProvider !== null}
          type="submit"
        >
          <span aria-hidden="true" className="authSubmitIdle">
            {isCreatingAccount ? "Create account" : "Sign in"}
          </span>
          <span aria-hidden="true" className="authSubmitPending">
            {isSubmitting && <span className="dsSpinner" />}
            {isCreatingAccount ? "Creating account…" : "Signing in…"}
          </span>
        </button>
      </form>
      {isCreatingAccount ? null : (
        <button
          className="authSwitch authBack"
          disabled={isSubmitting || socialProvider !== null}
          onClick={() => {
            setError(null);
            setIsRequestingLink(true);
          }}
          type="button"
        >
          Email me a sign-in link
        </button>
      )}
      <div className="authFeedback" aria-live="polite" aria-atomic="true">
        {error ? <p className="authError">{error}</p> : null}
      </div>
      <p className="authTerms">
        By {isCreatingAccount ? "creating an account" : "signing in"}, you agree to the <a href="/tos">Terms of Service</a> and{" "}
        <a href="/privacy">Privacy Policy</a>.
      </p>
    </>
  );
}

// Where a sign-in link returns: the page the person was on, so a flow such
// as an MCP client's authorization continues after sign-in.
function signInLinkCallbackPath(location: Location): string {
  return location.pathname === "/sign-in/link" ? "/" : `${location.pathname}${location.search}`;
}

export function SignInLinkRequest({
  description = "Enter your account email and we’ll send you a link that signs you in.",
  heading = "Sign in with an email link",
  onBack,
}: {
  description?: string;
  heading?: string;
  onBack?: () => void;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    const email = String(new FormData(event.currentTarget).get("email") ?? "");
    const result = await authClient.signIn
      .magicLink({
        callbackURL: signInLinkCallbackPath(window.location),
        email,
        errorCallbackURL: "/sign-in/link",
      })
      .catch(() => ({ error: { code: "network_error", message: undefined } }));
    setIsSubmitting(false);
    if (result.error) {
      console.error(JSON.stringify({ event: "sign_in_link_request_failed", errorCode: authErrorCode(result.error) }));
      setError(result.error.message ?? "Could not send the sign-in link");
      return;
    }
    console.info(JSON.stringify({ event: "sign_in_link_request_success" }));
    setSentTo(email);
  }

  if (sentTo) {
    return (
      <>
        <div className="authIntro">
          <h1>Check your email</h1>
          <p>
            If {sentTo} has a Superlog account, we sent it a sign-in link. The
            link works once and expires in 15 minutes.
          </p>
        </div>
        {onBack ? (
          <button className="authSwitch authBack" onClick={onBack} type="button">
            Back to sign in
          </button>
        ) : null}
      </>
    );
  }

  return (
    <>
      <div className="authIntro">
        <h1>{heading}</h1>
        <p>{description}</p>
      </div>
      <form className="authForm" onSubmit={submit}>
        <label className="authField">
          <span>Email</span>
          <input
            autoComplete="email"
            autoFocus
            name="email"
            placeholder="you@company.com"
            required
            type="email"
          />
        </label>
        {error ? (
          <p className="authError" role="alert">
            {error}
          </p>
        ) : null}
        <button
          className="button button--primary authSubmit"
          disabled={isSubmitting}
          type="submit"
        >
          {isSubmitting ? "Please wait…" : "Send sign-in link"}
        </button>
      </form>
      {onBack ? (
        <button
          className="authSwitch authBack"
          disabled={isSubmitting}
          onClick={onBack}
          type="button"
        >
          Back to sign in
        </button>
      ) : null}
    </>
  );
}

function PasswordResetRequest({ onBack }: { onBack: () => void }) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    const email = String(new FormData(event.currentTarget).get("email") ?? "");
    const result = await authClient
      .requestPasswordReset({ email, redirectTo: "/reset-password" })
      .catch(() => ({ error: { code: "network_error", message: undefined } }));
    setIsSubmitting(false);
    if (result.error) {
      console.error(
        JSON.stringify({
          event: "password_reset_request_failed",
          errorCode: authErrorCode(result.error),
        }),
      );
      setError(result.error.message ?? "Could not send the reset link");
      return;
    }
    console.info(JSON.stringify({ event: "password_reset_request_success" }));
    setSentTo(email);
  }

  if (sentTo) {
    return (
      <>
        <div className="authIntro">
          <h1>Check your email</h1>
          <p>
            If {sentTo} has a Superlog account, we sent it a link to reset the
            password. The link expires in one hour.
          </p>
        </div>
        <button className="authSwitch authBack" onClick={onBack} type="button">
          Back to sign in
        </button>
      </>
    );
  }

  return (
    <>
      <div className="authIntro">
        <h1>Reset your password</h1>
        <p>Enter your account email and we’ll send you a reset link.</p>
      </div>
      <form className="authForm" onSubmit={submit}>
        <label className="authField">
          <span>Email</span>
          <input
            autoComplete="email"
            autoFocus
            name="email"
            placeholder="you@company.com"
            required
            type="email"
          />
        </label>
        {error ? (
          <p className="authError" role="alert">
            {error}
          </p>
        ) : null}
        <button
          className="button button--primary authSubmit"
          disabled={isSubmitting}
          type="submit"
        >
          {isSubmitting ? "Please wait…" : "Send reset link"}
        </button>
      </form>
      <button
        className="authSwitch authBack"
        disabled={isSubmitting}
        onClick={onBack}
        type="button"
      >
        Back to sign in
      </button>
    </>
  );
}

function workspaceNames(names: string[]): string {
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// Shown instead of workspace setup to a person whose workspaces are in
// another region. Switching remembers that region, so the next visit goes
// straight there.
function WorkspaceInOtherCell({
  found,
  onStay,
}: {
  found: WorkspacesInOtherCells;
  onStay: () => void;
}) {
  const groups = workspacesByCell(found.workspaces);
  const [first] = groups;
  function open(cell: Cell) {
    rememberCell(cell.id, found.cookieDomain);
    window.location.assign(cellSwitchUrl(cell, new URL(window.location.href)));
  }
  return (
    <AuthFrame>
      <div className="authIntro">
        <h1>
          {groups.length > 1
            ? "Your workspaces are in other regions"
            : first!.names.length === 1
              ? `Your workspace ${first!.names[0]} is in the ${first!.cell.label} region`
              : `Your workspaces ${workspaceNames(first!.names)} are in the ${first!.cell.label} region`}
        </h1>
        <p>Sign in there with the same account.</p>
      </div>
      <div className="workspaceList">
        {groups.map((group) => (
          <button
            className="workspaceChoice"
            key={group.cell.id}
            onClick={() => open(group.cell)}
            type="button"
          >
            <span>{`Open ${workspaceNames(group.names)} in ${group.cell.label}`}</span>
          </button>
        ))}
      </div>
      <button className="button button--secondary authSubmit" onClick={onStay} type="button">
        Create a workspace here instead
      </button>
    </AuthFrame>
  );
}

// The sign-in card holds the place while the workspace list loads, so a new
// member does not see the workspace picker before naming their workspace.
function WorkspaceSetupLoading() {
  return (
    <AuthFrame>
      <CardContentSkeleton label="Loading workspaces…" />
    </AuthFrame>
  );
}

interface WorkspaceSetupProps {
  // Reports while a new workspace is being created, so the gate keeps this
  // setup on screen after the workspace becomes active.
  onCreating: (creating: boolean) => void;
  onReady: () => Promise<void>;
}

function WorkspaceSetup({ onCreating, onReady }: WorkspaceSetupProps) {
  const navigate = useNavigate();
  const organizations = authClient.useListOrganizations();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasOrganizations = (organizations.data?.length ?? 0) > 0;
  // Guided setup stays on screen once shown, including after the new
  // workspace joins the list.
  const [isGuided, setIsGuided] = useState(false);
  if (!isGuided && !organizations.isPending && !hasOrganizations && !automationSetupReturnPath(window.location)) {
    setIsGuided(true);
  }
  // A person with no workspace here may have one in another region. Until
  // that is known, setup waits; undefined is still loading, null is none.
  const lookForOtherCells = !organizations.isPending && !hasOrganizations;
  const [elsewhere, setElsewhere] = useState<WorkspacesInOtherCells | null | undefined>(undefined);
  const [stayHere, setStayHere] = useState(false);
  useEffect(() => {
    if (!lookForOtherCells) return;
    let active = true;
    void fetchWorkspacesInOtherCells().then((found) => {
      if (active) setElsewhere(found);
    });
    return () => {
      active = false;
    };
  }, [lookForOtherCells]);

  async function activate(organizationId: string): Promise<boolean> {
    const result = await authClient.organization.setActive({ organizationId });
    if (result.error) {
      console.error(
        JSON.stringify({
          event: "workspace_activation_failed",
          organizationId,
          errorCode: authErrorCode(result.error),
        }),
      );
      setError(result.error.message ?? "Could not open that workspace");
      return false;
    }
    console.info(
      JSON.stringify({
        event: "workspace_activation_success",
        organizationId,
      }),
    );
    await onReady();
    return true;
  }

  async function open(organizationId: string) {
    setError(null);
    setIsSubmitting(true);
    await activate(organizationId);
    setIsSubmitting(false);
  }

  // Opens the new workspace's first page in place, so guided setup moves to
  // its next step without reloading the page.
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    const data = new FormData(event.currentTarget);
    const name = String(data.get("organizationName") ?? "").trim();
    const slug = workspaceSlug(name);
    if (!slug) {
      setIsSubmitting(false);
      setError("Use at least one letter or number in the workspace name");
      return;
    }
    onCreating(true);
    const result = await authClient.organization.create({ name, slug });

    if (result.error || !result.data) {
      onCreating(false);
      console.error(
        JSON.stringify({
          event: "workspace_creation_failed",
          errorCode: authErrorCode(result.error, "missing_data"),
        }),
      );
      setIsSubmitting(false);
      setError(result.error?.message ?? "Could not create the workspace");
      return;
    }

    console.info(
      JSON.stringify({
        event: "workspace_creation_success",
        organizationId: result.data.id,
      }),
    );
    if (!(await activate(result.data.id))) {
      onCreating(false);
      setIsSubmitting(false);
      return;
    }
    // The first page depends on the new workspace's capabilities, which are
    // readable once it is active.
    const destination =
      automationSetupReturnPath(window.location) ??
      newWorkspacePath(await requestCapabilities());
    navigate(destination, { replace: true });
    onCreating(false);
  }

  if (organizations.isPending && !automationSetupReturnPath(window.location)) {
    return <WorkspaceSetupLoading />;
  }

  if (lookForOtherCells && !stayHere) {
    if (elsewhere === undefined) return <WorkspaceSetupLoading />;
    if (elsewhere && elsewhere.workspaces.length > 0) {
      return <WorkspaceInOtherCell found={elsewhere} onStay={() => setStayHere(true)} />;
    }
  }

  // A member without workspaces starts guided setup by naming one, unless
  // they came to set up a template.
  if (isGuided) {
    return (
      <AuthFrame>
        <div className="authIntro">
          <h1>Name your workspace</h1>
          <p>Usually your company name. Your team will see it.</p>
        </div>
        <form className="authForm" onSubmit={create}>
          <label className="authField">
            <span>Workspace name</span>
            <input
              autoFocus
              minLength={2}
              name="organizationName"
              placeholder="Acme"
              required
              type="text"
            />
          </label>
          <button
            aria-busy={isSubmitting}
            aria-label={isSubmitting ? "Creating workspace…" : "Create workspace"}
            className="button button--primary authSubmit authSubmit--animated"
            disabled={isSubmitting}
            type="submit"
          >
            <span aria-hidden="true" className="authSubmitIdle">Create workspace</span>
            <span aria-hidden="true" className="authSubmitPending">
              {isSubmitting && <span className="dsSpinner" />}
              Creating workspace…
            </span>
          </button>
        </form>
        <div className="authFeedback" aria-live="polite" aria-atomic="true">
          {error ? <p className="authError">{error}</p> : null}
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <div className="authIntro">
        <h1>
          {organizations.isPending || hasOrganizations
            ? "Choose a workspace"
            : "Create a workspace"}
        </h1>
        <p>Your agents and integrations are isolated inside a workspace.</p>
      </div>
      {organizations.isPending ? (
        <WorkspaceListSkeleton />
      ) : hasOrganizations ? (
        <div className="workspaceList">
          {organizations.data?.map((organization) => (
            <button
              className="workspaceChoice"
              disabled={isSubmitting}
              key={organization.id}
              onClick={() => void open(organization.id)}
              type="button"
            >
              <span>{organization.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      <form className="authForm workspaceCreate" onSubmit={create}>
        <label className="authField">
          <span>New workspace</span>
          <input
            minLength={2}
            name="organizationName"
            placeholder="Acme"
            required
            type="text"
          />
        </label>
        {error ? <p className="authError">{error}</p> : null}
        <button
          className="button button--primary authSubmit"
          disabled={isSubmitting}
          type="submit"
        >
          {isSubmitting ? "Please wait…" : "Create workspace"}
        </button>
      </form>
    </AuthFrame>
  );
}

// The link confirms an email only in the browser signed in to that account.
function confirmationLinkError(code: string | null): string | null {
  if (!code) return null;
  if (code === "SIGN_IN_REQUIRED") {
    return "Open the confirmation link in a browser signed in to this account.";
  }
  return "That confirmation link is invalid or expired. Send a new one.";
}

function InvitationGate({
  email,
  emailVerified,
  invitationId,
  onReady,
}: {
  email: string;
  emailVerified: boolean;
  invitationId: string;
  onReady: () => Promise<void>;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    confirmationLinkError(new URL(window.location.href).searchParams.get("error")),
  );
  const [verificationSent, setVerificationSent] = useState(false);

  async function signOut() {
    const result = await authClient.signOut();
    if (result.error) {
      console.error(
        JSON.stringify({
          event: "sign_out_failed",
          source: "invitation_gate",
          invitationId,
          errorCode: authErrorCode(result.error),
        }),
      );
      setError("Could not sign out. Please try again.");
      return;
    }
    console.info(
      JSON.stringify({
        event: "sign_out_success",
        source: "invitation_gate",
        invitationId,
      }),
    );
    await resetBrowserAnalytics();
    window.location.assign("/");
  }

  async function sendVerification() {
    setError(null);
    setIsSubmitting(true);
    const result = await authClient.sendVerificationEmail({
      callbackURL: `/invite/${encodeURIComponent(invitationId)}`,
      email,
    });
    setIsSubmitting(false);
    if (result.error) {
      console.error(
        JSON.stringify({
          event: "invitation_verification_email_failed",
          invitationId,
          errorCode: authErrorCode(result.error),
        }),
      );
      setError(result.error.message ?? "Could not send the email. Please try again.");
      return;
    }
    setVerificationSent(true);
  }

  async function accept() {
    setError(null);
    setIsSubmitting(true);
    const result = await authClient.organization.acceptInvitation({
      invitationId,
    });
    if (result.error || !result.data) {
      console.error(
        JSON.stringify({
          event: "invitation_acceptance_failed",
          invitationId,
          errorCode: authErrorCode(result.error, "missing_data"),
        }),
      );
      setIsSubmitting(false);
      setError(
        result.error?.message ??
          "This invitation is invalid, expired, or belongs to another account.",
      );
      return;
    }

    console.info(
      JSON.stringify({
        event: "invitation_acceptance_success",
        invitationId,
        organizationId: result.data.member.organizationId,
      }),
    );
    const activeResult = await authClient.organization.setActive({
      organizationId: result.data.member.organizationId,
    });
    if (activeResult.error) {
      console.error(
        JSON.stringify({
          event: "invitation_workspace_activation_failed",
          organizationId: result.data.member.organizationId,
          errorCode: authErrorCode(activeResult.error),
        }),
      );
      setIsSubmitting(false);
      setError(activeResult.error.message ?? "Could not open the workspace");
      return;
    }
    console.info(
      JSON.stringify({
        event: "invitation_workspace_activation_success",
        organizationId: result.data.member.organizationId,
      }),
    );
    await onReady();
    window.location.replace("/app");
  }

  if (!emailVerified) {
    return (
      <>
        <div className="authIntro">
          <h1>Confirm your email</h1>
          <p>
            {verificationSent
              ? `We sent a link to ${email}. Open it in this browser to come back here and join the workspace.`
              : `To join this workspace, confirm that you own ${email}. We'll email you a link.`}
          </p>
        </div>
        {error ? <p className="authError invitationError">{error}</p> : null}
        <button
          className="button button--primary authSubmit"
          disabled={isSubmitting}
          onClick={() => void sendVerification()}
          type="button"
        >
          {isSubmitting
            ? "Sending…"
            : verificationSent
              ? "Send another link"
              : "Email me a link"}
        </button>
        <button
          className="authSwitch"
          disabled={isSubmitting}
          onClick={() => void signOut()}
          type="button"
        >
          Sign in with a different account
        </button>
      </>
    );
  }

  return (
    <>
      <div className="authIntro">
        <h1>Join this workspace</h1>
        <p>
          Accept the invitation to access its agents, integrations, and
          investigations.
        </p>
      </div>
      {error ? <p className="authError invitationError">{error}</p> : null}
      <button
        className="button button--primary authSubmit"
        disabled={isSubmitting}
        onClick={() => void accept()}
        type="button"
      >
        {isSubmitting ? "Joining workspace…" : "Accept invitation"}
      </button>
      <button
        className="authSwitch"
        disabled={isSubmitting}
        onClick={() => void signOut()}
        type="button"
      >
        Sign in with a different account
      </button>
    </>
  );
}

function WorkspaceActivation({
  organizationId,
  refetch,
}: {
  organizationId: string;
  refetch: () => Promise<unknown>;
}) {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void authClient.organization
      .setActive({ organizationId })
      .then(async (result) => {
        if (cancelled) return;
        if (result.error) {
          setError(result.error.message ?? "Could not open the workspace");
          return;
        }
        const url = new URL(window.location.href);
        url.searchParams.delete("organization_id");
        window.history.replaceState(window.history.state, "", url);
        await refetch();
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not open the workspace",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId, refetch]);

  return (
    <AuthFrame>
      {error ? (
        <div className="authIntro">
          <h1>Workspace unavailable</h1>
          <p>{error}</p>
        </div>
      ) : (
        <p className="authMuted">Opening workspace…</p>
      )}
    </AuthFrame>
  );
}

export function AuthGate({ children }: AuthGateProps) {
  const session = authClient.useSession();
  const cells = useCellDirectory();
  const invitationMatch = window.location.pathname.match(
    /^\/invite\/([0-9a-f-]+)$/i,
  );
  const requestedOrganizationId = new URL(
    window.location.href,
  ).searchParams.get("organization_id");

  const signedInUserId = session.data?.user.id;
  const activeOrganizationId = session.data?.session.activeOrganizationId;
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false);
  const screen = useSessionScreen(session);
  // A signed-in visitor's next /app visit on any cell's host comes back here.
  useEffect(() => {
    if (signedInUserId && cells?.current) {
      rememberCell(cells.current, cells.cookieDomain);
    }
  }, [cells, signedInUserId]);
  useEffect(() => {
    if (!signedInUserId) return;
    const url = new URL(window.location.href);
    const newSocialUser = url.searchParams.get("signed_up") === "1";
    const returnedSignupIntent = url.searchParams.get("signup_intent");
    const intent = legacySessionRoutingIntent({
      explicitSignup: explicitSignupIntent(
        sessionStorage.getItem(explicitSignupStorageKey),
        returnedSignupIntent,
      ),
      newSocialUser,
    });
    sessionStorage.removeItem(explicitSignupStorageKey);
    if (newSocialUser || returnedSignupIntent) {
      url.searchParams.delete("signed_up");
      url.searchParams.delete("signup_intent");
      window.history.replaceState(window.history.state, "", url);
    }
    if (intent.trackSocialSignup) {
      trackSignupConversion(signedInUserId);
    }
    let cancelled = false;
    async function routeLegacyAccount() {
      if (intent.clearMarker) {
        await fetch("/api/legacy-account-redirect/clear", {
          credentials: "include",
          method: "POST",
        }).catch(() => undefined);
        return;
      }
      if (!intent.lookupMarker) return;
      const response = await fetch("/api/legacy-account-redirect", {
        credentials: "include",
      }).catch(() => null);
      if (!response?.ok) return;
      const routing = (await response.json()) as {
        redirect?: boolean;
        targetUrl?: string;
      };
      if (cancelled || !routing.redirect || !routing.targetUrl) return;
      window.location.replace(routing.targetUrl);
    }
    void routeLegacyAccount();
    return () => {
      cancelled = true;
    };
  }, [signedInUserId]);

  // Guided setup keeps its card on screen while the session and the
  // workspace load.
  const onboardingStep = onboardingStepAtPath(window.location.pathname);
  const loading = onboardingStep ? (
    <OnboardingLoading step={onboardingStep} />
  ) : (
    <AppFrameSkeleton />
  );

  if (screen === "loading") return loading;

  if (screen === "unavailable") {
    return (
      <AuthFrame>
        <div className="authIntro">
          <h1>Authentication is unavailable</h1>
          <p>
            Check the local database and Better Auth environment variables, then
            try again.
          </p>
        </div>
        <button
          className="button button--secondary authSubmit"
          onClick={() => void session.refetch()}
          type="button"
        >
          Try again
        </button>
      </AuthFrame>
    );
  }

  if (!session.data) {
    return (
      <AuthFrame>
        <SignIn isInvitation={Boolean(invitationMatch?.[1])} />
      </AuthFrame>
    );
  }

  if (
    requestedOrganizationId &&
    requestedOrganizationId !== activeOrganizationId
  ) {
    return (
      <WorkspaceActivation
        organizationId={requestedOrganizationId}
        refetch={session.refetch}
      />
    );
  }

  if (invitationMatch?.[1]) {
    return (
      <>
        <ImpersonationBanner />
        <AuthFrame>
          <InvitationGate
            email={session.data.user.email}
            emailVerified={session.data.user.emailVerified}
            invitationId={invitationMatch[1]}
            onReady={session.refetch}
          />
        </AuthFrame>
      </>
    );
  }

  if (!session.data.session.activeOrganizationId || isCreatingWorkspace) {
    return (
      <>
        <ImpersonationBanner />
        <WorkspaceSetup onCreating={setIsCreatingWorkspace} onReady={session.refetch} />
      </>
    );
  }

  return (
    <>
      <ImpersonationBanner />
      <ActiveWorkspaceCheck
        activeOrganizationId={session.data.session.activeOrganizationId}
        fallback={loading}
        onCleared={session.refetch}
      >
        <OrganizationCapabilitiesProvider fallback={loading}>
          {children}
        </OrganizationCapabilitiesProvider>
      </ActiveWorkspaceCheck>
    </>
  );
}
