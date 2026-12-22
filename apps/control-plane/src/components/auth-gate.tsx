import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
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
} from "../legacy-account-handoff";
import { turnstileToken } from "../turnstile";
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
import { AppFrameFallback } from "./app-frame-fallback";
import { CardContentSkeleton, WorkspaceListSkeleton } from "./screen-skeletons";
import {
  cellSwitchUrl,
  fetchWorkspacesInOtherCells,
  rememberCell,
  useCellDirectory,
  workspacesByCell,
  type Cell,
  type WorkspacesInOtherCells,
} from "../cells";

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

type SocialProvider = "github" | "google";

// What the email lookup says comes next. See server/sign-in-routes.ts.
type SignInMethod =
  | { method: "password"; providers: SocialProvider[] }
  | { method: "social"; provider: SocialProvider }
  | { method: "link" }
  | { method: "new"; turnstileSiteKey?: string }
  | { cell: Cell; method: "elsewhere"; turnstileSiteKey?: string };

type SignInStep =
  | { kind: "email" }
  | { email: string; kind: "password"; providers: SocialProvider[] }
  | { email: string; kind: "social"; provider: SocialProvider }
  | { email: string; kind: "sent"; newAccount: boolean }
  | { cell: Cell; email: string; kind: "elsewhere" }
  | { email: string; kind: "reset"; providers: SocialProvider[] };

type Pending = "continue" | "link" | "password" | SocialProvider | null;

const providerNames: Record<SocialProvider, string> = { github: "GitHub", google: "Google" };
const resendWaitSeconds = 30;

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    body: JSON.stringify(body),
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const answer = (await response.json().catch(() => null)) as (T & { error?: unknown; message?: unknown }) | null;
  if (!response.ok || !answer) {
    // Our routes answer with `error`; the edge firewall's blocks with `message`.
    const reason = typeof answer?.error === "string" ? answer.error : answer?.message;
    throw new Error(typeof reason === "string" ? reason : "Could not continue. Try again.");
  }
  return answer;
}

// Emails a link that signs in to an existing account, or one that creates
// the account. Either returns to this page; a new account's return address
// is marked so AuthGate counts the sign-up.
async function sendEmailLink(email: string, newAccount: boolean, humanToken: string | null): Promise<void> {
  const urls = socialAuthUrls(window.location.href);
  if (newAccount) {
    // On an invitation page the account is made in this region, where the
    // invitation is, even when the address has one in another region.
    const invitationId = window.location.pathname.match(/^\/invite\/([0-9a-f-]+)$/iu)?.[1];
    await postJson("/api/auth/sign-up/email-link", {
      callbackURL: urls.callbackURL,
      email,
      ...(invitationId ? { invitationId } : {}),
      newUserCallbackURL: urls.newUserCallbackURL,
      ...(humanToken ? { turnstileToken: humanToken } : {}),
    });
    return;
  }
  const result = await authClient.signIn.magicLink({
    callbackURL: urls.callbackURL,
    email,
    errorCallbackURL: "/sign-in/link",
    newUserCallbackURL: urls.newUserCallbackURL,
  });
  if (result.error) throw new Error(result.error.message ?? "Could not send the link");
}

function useResendCountdown(active: boolean): [number, () => void] {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!active || left <= 0) return;
    const timer = window.setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [active, left]);
  return [left, () => setLeft(resendWaitSeconds)];
}

// The sign-in password, masked until the person shows it.
export function CurrentPasswordInput() {
  const [showPassword, setShowPassword] = useState(false);
  return (
    <span className="authPassword">
      <input
        autoComplete="current-password"
        autoFocus
        id="auth-password"
        name="password"
        placeholder="Your password"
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
          <path d="M1.5 9s2.5-5 7.5-5 7.5 5 7.5 5-2.5 5-7.5 5S1.5 9 1.5 9Z" stroke="currentColor" />
          <circle cx="9" cy="9" r="2" stroke="currentColor" />
          {showPassword ? <path d="m2 2 14 14" stroke="currentColor" /> : null}
        </svg>
      </button>
    </span>
  );
}

// Email-first sign-in: the email decides whether the person types a
// password, goes to Google or GitHub, or gets an emailed link. New
// addresses get a link that creates the account.
export function SignIn({
  allowRegionChoice = true,
  isInvitation = false,
}: {
  // An invitation or an OAuth authorization belongs to the cell that issued
  // it, so those pages do not send people to another region.
  allowRegionChoice?: boolean;
  isInvitation?: boolean;
}) {
  const cells = useCellDirectory(allowRegionChoice && !isInvitation);
  const [settingUpTemplate] = useState(() => automationSetupReturnPath(window.location) !== null);
  const [initialEmail] = useState(() => new URLSearchParams(window.location.search).get("email") ?? "");
  const [step, setStep] = useState<SignInStep>({ kind: "email" });
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(() => socialAuthErrorMessage(window.location.search));
  // Set when sign-ups need Turnstile's check. Its widget shows in the
  // container only when the person has to do something.
  const turnstileSiteKey = useRef<string | null>(null);
  const humanCheckRef = useRef<HTMLDivElement>(null);
  const [resendIn, startResendCountdown] = useResendCountdown(step.kind === "sent");
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("error")) {
      sessionStorage.removeItem(explicitSignupStorageKey);
    }
  }, []);

  function goTo(next: SignInStep) {
    setError(null);
    setPending(null);
    setStep(next);
  }

  async function socialSignIn(provider: SocialProvider, loginHint?: string) {
    setError(null);
    setPending(provider);
    console.info(JSON.stringify({ event: "social_sign_in_started", provider }));
    try {
      const result = await authClient.signIn.social({
        provider,
        ...socialAuthUrls(window.location.href),
        ...(loginHint ? { loginHint } : {}),
      });
      if (result.error || !result.data) {
        console.error(JSON.stringify({
          event: "social_sign_in_failed",
          provider,
          errorCode: authErrorCode(result.error, "missing_data"),
        }));
        setPending(null);
        setError(result.error?.message ?? `${providerNames[provider]} sign in failed`);
      }
    } catch {
      console.error(JSON.stringify({ event: "social_sign_in_failed", provider, errorCode: "network_error" }));
      setPending(null);
      setError("Could not connect. Please try again.");
    }
  }

  async function sendLink(email: string, newAccount: boolean) {
    setError(null);
    setPending("link");
    try {
      const humanToken = newAccount && turnstileSiteKey.current && humanCheckRef.current
        ? await turnstileToken(turnstileSiteKey.current, humanCheckRef.current)
        : null;
      await sendEmailLink(email, newAccount, humanToken);
      console.info(JSON.stringify({ event: newAccount ? "sign_up_link_request_success" : "sign_in_link_request_success" }));
      goTo({ email, kind: "sent", newAccount });
      startResendCountdown();
    } catch (cause) {
      console.error(JSON.stringify({ event: newAccount ? "sign_up_link_request_failed" : "sign_in_link_request_failed" }));
      setPending(null);
      setError(cause instanceof Error ? cause.message : "Could not send the link");
    }
  }

  async function continueWithEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    setError(null);
    setPending("continue");
    let next: SignInMethod;
    try {
      next = await postJson<SignInMethod>("/api/auth/sign-in/lookup", { email });
    } catch (cause) {
      setPending(null);
      setError(cause instanceof Error ? cause.message : "Could not continue. Try again.");
      return;
    }
    if (next.method === "password") return goTo({ email, kind: "password", providers: next.providers });
    if (next.method === "social") {
      goTo({ email, kind: "social", provider: next.provider });
      return void socialSignIn(next.provider, email);
    }
    turnstileSiteKey.current = (next.method === "new" || next.method === "elsewhere") ? next.turnstileSiteKey ?? null : null;
    // An invitation is accepted in this cell, so an account elsewhere signs
    // up here like a new one.
    if (next.method === "elsewhere" && !isInvitation) return goTo({ cell: next.cell, email, kind: "elsewhere" });
    return void sendLink(email, next.method !== "link");
  }

  async function signInWithPassword(event: FormEvent<HTMLFormElement>, email: string) {
    event.preventDefault();
    if (pending) return;
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setError(null);
    setPending("password");
    try {
      const result = await authClient.signIn.email({ email, password });
      if (result.error) {
        console.error(JSON.stringify({ event: "email_sign_in_failed", errorCode: authErrorCode(result.error) }));
        setPending(null);
        setError(result.error.message ?? "Authentication failed");
        return;
      }
      // The form stays busy until the new session replaces it.
      console.info(JSON.stringify({ event: "email_sign_in_success" }));
    } catch {
      console.error(JSON.stringify({ event: "email_sign_in_failed", errorCode: "network_error" }));
      setPending(null);
      setError("Could not connect. Please try again.");
    }
  }

  function continueInCell(cell: Cell, email: string) {
    const target = new URL(cellSwitchUrl(cell, new URL(window.location.href)));
    target.searchParams.set("email", email);
    rememberCell(cell.id, cells?.cookieDomain ?? null);
    window.location.assign(target.toString());
  }

  if (step.kind === "reset") {
    return (
      <PasswordResetRequest
        initialEmail={step.email}
        onBack={() => goTo({ email: step.email, kind: "password", providers: step.providers })}
      />
    );
  }

  const busy = pending !== null;
  const identity = step.kind === "email" ? null : (
    <p className="authLead">
      {step.email}{" "}
      <button className="authSwitch" disabled={busy} onClick={() => goTo({ kind: "email" })} type="button">Change</button>
    </p>
  );
  const linkInstead = step.kind === "password" || step.kind === "social" ? (
    <div className="authAltAction">
      <button className="authForgot" disabled={busy} onClick={() => void sendLink(step.email, false)} type="button">
        {pending === "link" ? "Sending…" : "Email me a sign-in link instead"}
      </button>
    </div>
  ) : null;
  const terms = (
    <p className="authTerms">
      By continuing, you agree to our <a href="/tos">Terms</a> and <a href="/privacy">Privacy Policy</a>.
    </p>
  );
  const feedback = (
    <div className="authFeedback" aria-live="polite" aria-atomic="true">
      {error ? <p className="authError">{error}</p> : null}
    </div>
  );
  const humanCheck = <div className="authHumanCheck" ref={humanCheckRef} />;
  const socialButton = (provider: SocialProvider, loginHint?: string) => (
    <button
      className="socialAuth__button"
      disabled={busy}
      key={provider}
      onClick={() => void socialSignIn(provider, loginHint)}
      type="button"
    >
      <ProviderGlyph decorative provider={provider} />
      {pending === provider ? `Opening ${providerNames[provider]}…` : `Continue with ${providerNames[provider]}`}
    </button>
  );

  if (step.kind === "sent") {
    return (
      <>
        <div className="authIntro">
          <h1>Check your email</h1>
          <p className="authLead">
            {step.newAccount ? "We sent a link to create your account to " : "We sent a sign-in link to "}
            <strong>{step.email}</strong>.<br />It works once and expires in 15 minutes.
          </p>
        </div>
        <div className="authAltAction">
          <button className="authForgot" disabled={busy || resendIn > 0} onClick={() => void sendLink(step.email, step.newAccount)} type="button">
            {pending === "link" ? "Sending…" : resendIn > 0 ? `Resend link in ${resendIn}s` : "Resend link"}
          </button>
          <button className="authForgot" disabled={busy} onClick={() => goTo({ kind: "email" })} type="button">
            Use a different email
          </button>
        </div>
        {humanCheck}
        {feedback}
      </>
    );
  }

  if (step.kind === "elsewhere") {
    const host = new URL(step.cell.url).host;
    return (
      <>
        <div className="authIntro">
          <h1>Your account is in the {step.cell.label} region</h1>
          {identity}
        </div>
        {allowRegionChoice ? (
          <button className="button button--primary authSubmit" onClick={() => continueInCell(step.cell, step.email)} type="button">
            Continue to {host}
          </button>
        ) : (
          <p className="authLead">Sign in at {host} instead.</p>
        )}
        {feedback}
      </>
    );
  }

  if (step.kind === "social") {
    return (
      <>
        <div className="authIntro">
          <h1>{pending === step.provider ? `Opening ${providerNames[step.provider]}…` : `Continue with ${providerNames[step.provider]}`}</h1>
          {identity}
        </div>
        <div className="socialAuth">{socialButton(step.provider, step.email)}</div>
        {linkInstead}
        {feedback}
        {terms}
      </>
    );
  }

  if (step.kind === "password") {
    return (
      <>
        <div className="authIntro">
          <h1>Welcome back</h1>
          {identity}
        </div>
        {step.providers.length > 0 ? (
          <div className="socialAuth">{step.providers.map((provider) => socialButton(provider, step.email))}</div>
        ) : null}
        <form className="authForm" onSubmit={(event) => void signInWithPassword(event, step.email)}>
          <input autoComplete="username" hidden name="email" readOnly type="email" value={step.email} />
          <div className="authField">
            <span className="authFieldLabel">
              <label htmlFor="auth-password">Enter your password</label>
              <button
                className="authForgot"
                disabled={busy}
                onClick={() => goTo({ email: step.email, kind: "reset", providers: step.providers })}
                type="button"
              >
                Forgot password?
              </button>
            </span>
            <CurrentPasswordInput />
          </div>
          <button
            aria-busy={pending === "password"}
            className="button button--primary authSubmit"
            disabled={busy}
            type="submit"
          >
            {pending === "password" ? "Signing in…" : "Sign in"}
          </button>
        </form>
        {linkInstead}
        {feedback}
        {terms}
      </>
    );
  }

  let heading = "Welcome to Superlog";
  let lead = "Sign in or create an account with your email.";
  if (settingUpTemplate) lead = "Sign in or create an account to set up this automation in your own workspace.";
  if (isInvitation) {
    heading = "You're invited";
    lead = "Sign in or create an account with the invited email to join this workspace.";
  }
  return (
    <>
      <div className="authIntro">
        {isInvitation ? <span className="invitationLabel">Workspace invitation</span> : null}
        <h1>{heading}</h1>
        <p className="authLead">{lead}</p>
      </div>
      <div className="socialAuth">{socialButton("google")}{socialButton("github")}</div>
      <div className="authDivider">
        <span>or continue with email</span>
      </div>
      <form className="authForm" onSubmit={(event) => void continueWithEmail(event)}>
        <label className="authField">
          <span>Email</span>
          <input
            autoComplete="email"
            defaultValue={initialEmail}
            name="email"
            placeholder="you@company.com"
            required
            type="email"
          />
        </label>
        {humanCheck}
        <button
          aria-busy={pending === "continue" || pending === "link"}
          className="button button--primary authSubmit"
          disabled={busy}
          type="submit"
        >
          {pending === "continue" || pending === "link" ? "Continuing…" : "Continue"}
        </button>
      </form>
      {feedback}
      {terms}
    </>
  );
}

function PasswordResetRequest({ initialEmail, onBack }: { initialEmail?: string; onBack: () => void }) {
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
            defaultValue={initialEmail}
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
  const loading = <AppFrameFallback />;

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
