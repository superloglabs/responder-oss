import { type FormEvent, useEffect, useRef, useState } from "react";
import { authClient } from "../auth-client";
import { AuthFrame, SignIn } from "../components/auth-gate";
import { CopyPromptButton } from "../components/copy-prompt-button";
import { NameWorkspaceStep, SignupPill, StartTrialStep } from "../components/mcp-signup";
import { postSignupJson } from "../mcp-signup-api";
import { CardContentSkeleton } from "../components/screen-skeletons";
import { useSessionScreen } from "../components/session-screen";
import { workspaceSlug } from "../components/workspace";
import { agentSetupKeyName, agentSetupPrompt, createIngestKey } from "../ingest-keys-api";
import {
  agentSetupClientLabel,
  agentSetupClosedReason,
  agentSetupSessionId,
  approveAgentSetup,
  denyAgentSetup,
  fetchAgentSetupSummary,
  type AgentSetupSummary,
} from "../agent-setup";
import { oauthErrorMessage, trialStartedOnReturn } from "../oauth-authorization";
import { startStepFromUrl, startStepSearch, type StartStep } from "../telemetry-start-state";
import { useDocumentTitle } from "../use-document-title";
import { SignUpSkeleton } from "../components/sign-up-skeleton";

// The web agent sign-up: create an account, name a new workspace, start its
// telemetry trial, and leave with a prompt for a coding agent that holds a
// new ingest key. The agent then follows this cell's /setup.md. The
// workspace is the same one an MCP client's sign-in creates.

// The trial and prompt steps survive a reload: the page marks its step and
// workspace in the URL, and checkout returns with trial=started.
function markStep(step: StartStep, billingEnabled: boolean, organizationId: string): void {
  const url = new URL(window.location.href);
  const search = startStepSearch(step, billingEnabled, organizationId, url.search);
  if (url.search === search || new URLSearchParams(url.search).get("trial") === "started") return;
  url.search = search;
  window.history.replaceState(window.history.state, "", url);
}

const pill = "Set up with your coding agent";

// The key is shown once. A reload doesn't make another one silently; the
// person asks for a new one instead.
const shownKeyStorageKey = (organizationId: string) => `superlog:agent-setup-key-shown:${organizationId}`;

async function setActiveWorkspace(organizationId: string): Promise<void> {
  const response = await fetch("/api/auth/organization/set-active", {
    body: JSON.stringify({ organizationId }),
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (!response.ok) throw new Error(oauthErrorMessage(await response.json().catch(() => null)));
}

function Start({ activeOrganizationId, email }: { activeOrganizationId: string | null; email: string }) {
  const organizations = authClient.useListOrganizations();
  const [resumed] = useState(() => startStepFromUrl(window.location.search, activeOrganizationId));
  const [step, setStep] = useState<StartStep>(resumed.step);
  const [organizationId, setOrganizationId] = useState<string | null>(resumed.organizationId);
  const [billingEnabled, setBillingEnabled] = useState(resumed.billingEnabled);
  // The workspace this page created, so a retry after a later failure doesn't
  // create another one.
  const created = useRef<{ id: string; trialRequired: boolean } | null>(null);
  // StrictMode runs the effect twice; one key request at a time.
  const creatingKey = useRef(false);
  const [token, setToken] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspaceName =
    (organizations.data ?? []).find((workspace) => workspace.id === organizationId)?.name ?? "your workspace";

  async function createKey(id: string) {
    if (creatingKey.current) return;
    creatingKey.current = true;
    setError(null);
    setIsSubmitting(true);
    try {
      const key = await createIngestKey({ name: agentSetupKeyName });
      sessionStorage.setItem(shownKeyStorageKey(id), "1");
      setToken(key.token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the ingest key");
    } finally {
      creatingKey.current = false;
      setIsSubmitting(false);
    }
  }

  // Arriving at the prompt creates its key, unless this tab already
  // showed one for the workspace.
  useEffect(() => {
    if (step !== "name" && organizationId) markStep(step, billingEnabled, organizationId);
    if (step !== "prompt" || !organizationId || token) return;
    if (sessionStorage.getItem(shownKeyStorageKey(organizationId))) return;
    void Promise.resolve().then(() => createKey(organizationId));
  }, [step, organizationId, token, billingEnabled]);

  async function createWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const name = String(new FormData(event.currentTarget).get("organizationName") ?? "").trim();
    const slug = workspaceSlug(name);
    if (!slug) {
      setError("Use at least one letter or number in the workspace name");
      return;
    }
    setIsSubmitting(true);
    try {
      if (!created.current) {
        const response = (await postSignupJson("/api/mcp-signup/workspace", { flow: "web", name, slug })) as {
          id?: unknown;
          trialRequired?: unknown;
        } | null;
        if (typeof response?.id !== "string") throw new Error("Could not create the workspace");
        created.current = { id: response.id, trialRequired: response.trialRequired !== false };
      }
      const { id, trialRequired } = created.current;
      await setActiveWorkspace(id);
      await organizations.refetch();
      setOrganizationId(id);
      setBillingEnabled(trialRequired);
      setStep(trialRequired ? "trial" : "prompt");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the workspace");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function startTrial() {
    setError(null);
    setIsSubmitting(true);
    try {
      const result = (await postSignupJson("/api/mcp-signup/trial", { flow: "web" })) as { url?: unknown } | null;
      if (typeof result?.url === "string" && result.url) {
        window.location.assign(result.url);
        return;
      }
      // Billing is off, or the trial is already running.
      setStep("prompt");
      setIsSubmitting(false);
    } catch (cause) {
      setIsSubmitting(false);
      setError(cause instanceof Error ? cause.message : "Could not start checkout");
    }
  }

  const signedInAs = (
    <p className="authTerms">
      Signed in as {email}.{" "}
      {step === "prompt" ? null : (
        <button
          className="oauthSwitchAccount"
          disabled={isSubmitting}
          onClick={() => void authClient.signOut()}
          type="button"
        >
          Use a different account
        </button>
      )}
    </p>
  );

  if (step === "name") {
    return (
      <NameWorkspaceStep
        description="Telemetry from your apps lands here. Your coding agent sets it up with the prompt you get at the end."
        error={error}
        footer={signedInAs}
        isSubmitting={isSubmitting}
        onSubmit={(event) => void createWorkspace(event)}
        pill={pill}
      />
    );
  }

  if (step === "trial") {
    return (
      <StartTrialStep
        error={error}
        footer={signedInAs}
        isSubmitting={isSubmitting}
        onStart={() => void startTrial()}
        pill={pill}
      />
    );
  }

  const prompt = token ? agentSetupPrompt(window.location.origin, token) : null;
  return (
    <>
      <div className="authIntro">
        <SignupPill tone="done">{billingEnabled ? "Trial started" : "Workspace created"}</SignupPill>
        <h1>Paste this into your coding agent</h1>
        <p>It installs OpenTelemetry in your project and sends your logs, traces, and metrics to {workspaceName}.</p>
      </div>
      <div className="authForm">
        {prompt ? (
          <pre className="agentSignupPrompt">{prompt}</pre>
        ) : isSubmitting ? (
          <CardContentSkeleton label="Creating the ingest key…" />
        ) : null}
        {error ? <p className="authError oauthError">{error}</p> : null}
        {prompt ? (
          <CopyPromptButton className="button button--primary authSubmit agentSignupCopy" prompt={() => prompt} />
        ) : isSubmitting ? null : (
          <button
            className="button button--primary authSubmit"
            disabled={!organizationId}
            onClick={() => organizationId && void createKey(organizationId)}
            type="button"
          >
            Create a new key
          </button>
        )}
      </div>
      <p className="authTerms">
        {prompt
          ? `The ingest key is shown once. It can only send telemetry to ${workspaceName}. `
          : "This browser already showed this workspace's key. Create a new one to get the prompt again. "}
        <a className="oauthSwitchAccount" href="/telemetry">Open Superlog</a>
      </p>
    </>
  );
}

// A coding agent's setup session: the agent opened this page with
// ?session=<id> and polls for an ingest key. The person picks or creates a
// workspace, starts its trial when it needs one, and sends the key after
// checking that the code matches the agent's.
type SessionStep = "approve" | "cancelled" | "choose" | "done" | "name" | "trial";

async function trialState(): Promise<"active" | "needed" | "none"> {
  const response = await fetch("/api/mcp-signup/trial", { credentials: "include" });
  // Workspaces not billed per GB have no trial.
  if (response.status === 404) return "none";
  const payload = (await response.json().catch(() => null)) as { active?: unknown } | null;
  if (!response.ok) throw new Error(oauthErrorMessage(payload));
  return payload?.active === true ? "active" : "needed";
}

function AgentSession({
  activeOrganizationId,
  email,
  sessionId,
}: {
  activeOrganizationId: string | null;
  email: string;
  sessionId: string;
}) {
  const organizations = authClient.useListOrganizations();
  const workspaces = organizations.data ?? [];
  const [summary, setSummary] = useState<AgentSetupSummary | null | undefined>(undefined);
  const [chosenStep, setStep] = useState<SessionStep | null>(() =>
    trialStartedOnReturn(window.location.search) && activeOrganizationId ? "approve" : null,
  );
  const [selected, setSelected] = useState<string | null>(activeOrganizationId);
  // The workspace this page created, so a retry after a later failure doesn't
  // create another one.
  const createdWorkspace = useRef<{ id: string; trialRequired: boolean } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchAgentSetupSummary(sessionId)
      .then((loaded) => { if (!cancelled) setSummary(loaded); })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setSummary(null);
        setError(cause instanceof Error ? cause.message : "Could not load the setup session");
      });
    return () => { cancelled = true; };
  }, [sessionId]);

  // Until the person moves on, start on the list when they have workspaces.
  const step: SessionStep | null =
    chosenStep ?? (organizations.isPending ? null : workspaces.length > 0 ? "choose" : "name");

  const agent = agentSetupClientLabel(summary?.client ?? null);
  const pill = summary?.client ? `Connecting ${summary.client}` : "Set up with your coding agent";
  const workspaceName = workspaces.find((workspace) => workspace.id === (selected ?? activeOrganizationId))?.name ?? "your workspace";

  async function continueWith(organizationId: string) {
    setError(null);
    setIsSubmitting(true);
    try {
      await setActiveWorkspace(organizationId);
      setSelected(organizationId);
      setStep((await trialState()) === "needed" ? "trial" : "approve");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not choose the workspace");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function createWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const name = String(new FormData(event.currentTarget).get("organizationName") ?? "").trim();
    const slug = workspaceSlug(name);
    if (!slug) {
      setError("Use at least one letter or number in the workspace name");
      return;
    }
    setIsSubmitting(true);
    try {
      if (!createdWorkspace.current) {
        const response = (await postSignupJson("/api/mcp-signup/workspace", { flow: "web", name, slug })) as {
          id?: unknown;
          trialRequired?: unknown;
        } | null;
        if (typeof response?.id !== "string") throw new Error("Could not create the workspace");
        createdWorkspace.current = { id: response.id, trialRequired: response.trialRequired !== false };
      }
      const { id, trialRequired } = createdWorkspace.current;
      await setActiveWorkspace(id);
      await organizations.refetch();
      setSelected(id);
      setStep(trialRequired ? "trial" : "approve");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the workspace");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function startTrial() {
    setError(null);
    setIsSubmitting(true);
    try {
      const result = (await postSignupJson("/api/mcp-signup/trial", { flow: "web", session: sessionId })) as {
        url?: unknown;
      } | null;
      if (typeof result?.url === "string" && result.url) {
        window.location.assign(result.url);
        return;
      }
      setStep("approve");
      setIsSubmitting(false);
    } catch (cause) {
      setIsSubmitting(false);
      setError(cause instanceof Error ? cause.message : "Could not start checkout");
    }
  }

  async function decide(send: boolean) {
    if (!summary) return;
    setError(null);
    setIsSubmitting(true);
    try {
      if (send) {
        await approveAgentSetup(sessionId, summary.code);
        setStep("done");
      } else {
        await denyAgentSetup(sessionId);
        setStep("cancelled");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not finish the setup");
    } finally {
      setIsSubmitting(false);
    }
  }

  const signedInAs = (
    <p className="authTerms">
      Signed in as {email}.{" "}
      {step === "done" || step === "cancelled" ? null : (
        <button className="oauthSwitchAccount" disabled={isSubmitting} onClick={() => void authClient.signOut()} type="button">
          Use a different account
        </button>
      )}
    </p>
  );

  if (summary === undefined || step === null) return <CardContentSkeleton label="Loading the setup session…" />;
  if (summary === null) {
    return (
      <div className="authIntro">
        <h1>This setup link isn't valid</h1>
        <p>{error ?? "Ask your agent to start again; it will open a new link."}</p>
      </div>
    );
  }
  if (step === "done") {
    return (
      <>
        <div className="authIntro">
          <SignupPill tone="done">Key sent</SignupPill>
          <h1>Done</h1>
          <p>Go back to {agent}. It has the keys for {workspaceName} and continues the setup.</p>
        </div>
        {signedInAs}
      </>
    );
  }
  if (step === "cancelled") {
    return (
      <div className="authIntro">
        <h1>Setup cancelled</h1>
        <p>{agent === "your agent" ? "Your agent" : agent} didn't get a key. Ask it to start again if you change your mind.</p>
      </div>
    );
  }
  const closed = agentSetupClosedReason(summary);
  if (closed) {
    return (
      <div className="authIntro">
        <h1>This setup link can't be used</h1>
        <p>{closed}</p>
      </div>
    );
  }

  if (step === "choose") {
    return (
      <>
        <div className="authIntro">
          <SignupPill tone="client">{pill}</SignupPill>
          <h1>Choose a workspace</h1>
          <p>{agent === "your agent" ? "Your agent" : agent} gets keys to send telemetry to it and to set up its dashboards and alerts.</p>
        </div>
        <fieldset className="workspaceList oauthWorkspaceList">
          <legend className="srOnly">Workspace</legend>
          {workspaces.map((workspace) => (
            <label className="workspaceChoice" key={workspace.id}>
              <input
                checked={selected === workspace.id}
                className="srOnly"
                disabled={isSubmitting}
                name="workspace"
                onChange={() => setSelected(workspace.id)}
                type="radio"
                value={workspace.id}
              />
              <span>{workspace.name}</span>
            </label>
          ))}
        </fieldset>
        {error ? <p className="authError oauthError">{error}</p> : null}
        <div className="oauthActions">
          <button
            className="button button--primary authSubmit"
            disabled={isSubmitting || !selected}
            onClick={() => selected && void continueWith(selected)}
            type="button"
          >
            {isSubmitting ? "Please wait…" : "Continue"}
          </button>
          <button
            className="button button--secondary authSubmit oauthSecondary"
            disabled={isSubmitting}
            onClick={() => { setError(null); setStep("name"); }}
            type="button"
          >
            Create a new workspace
          </button>
        </div>
        {signedInAs}
      </>
    );
  }

  if (step === "name") {
    return (
      <NameWorkspaceStep
        description={`Telemetry from your apps lands here. ${agent === "your agent" ? "Your agent" : agent} gets keys for it at the end.`}
        error={error}
        footer={signedInAs}
        isSubmitting={isSubmitting}
        onBack={workspaces.length > 0 ? () => { setError(null); setStep("choose"); } : undefined}
        onSubmit={(event) => void createWorkspace(event)}
        pill={pill}
      />
    );
  }

  if (step === "trial") {
    return (
      <StartTrialStep error={error} footer={signedInAs} isSubmitting={isSubmitting} onStart={() => void startTrial()} pill={pill} />
    );
  }

  return (
    <>
      <div className="authIntro">
        <SignupPill tone="client">{pill}</SignupPill>
        <h1>Check the code</h1>
        <p>Only continue if {agent} shows this code. It gets a key to send telemetry to {workspaceName}, and for the next 24 hours a key to manage it as you: dashboards, alerts, and Slack notifications.</p>
      </div>
      <div className="authForm">
        <p aria-label="Setup code" className="agentSetupCode">{summary.code}</p>
        {error ? <p className="authError oauthError">{error}</p> : null}
        <button className="button button--primary authSubmit" disabled={isSubmitting} onClick={() => void decide(true)} type="button">
          {isSubmitting ? "Please wait…" : `Send keys to ${agent}`}
        </button>
        <button
          className="button button--secondary authSubmit oauthSecondary"
          disabled={isSubmitting}
          onClick={() => { setError(null); setStep(workspaces.length > 0 ? "choose" : "name"); }}
          type="button"
        >
          Choose another workspace
        </button>
        <button
          className="button button--secondary authSubmit oauthSecondary"
          disabled={isSubmitting}
          onClick={() => void decide(false)}
          type="button"
        >
          Cancel
        </button>
      </div>
      {signedInAs}
    </>
  );
}

// People arrive here new, so a signed-out visitor starts on account
// creation, which the sign-in form reads from ?signup.
function startOnAccountCreation(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (url.searchParams.has("signup") || url.searchParams.has("step") || trialStartedOnReturn(url.search)) return;
  url.searchParams.set("signup", "");
  window.history.replaceState(window.history.state, "", url);
}

export function TelemetryStartPage() {
  useDocumentTitle("Set up Superlog with your coding agent");
  useState(startOnAccountCreation);
  const session = authClient.useSession();
  const screen = useSessionScreen(session);

  // The build prerenders this page; its document holds the loading state,
  // which is also what the browser's first render shows.
  if (typeof window === "undefined" || screen === "loading") return <SignUpSkeleton />;
  let content;
  if (screen === "unavailable") {
    content = (
      <>
        <div className="authIntro">
          <h1>Could not reach Superlog</h1>
          <p>Check your connection, then try again.</p>
        </div>
        <button className="button button--secondary authSubmit" onClick={() => void session.refetch()} type="button">
          Try again
        </button>
      </>
    );
  } else if (!session.data) {
    content = <SignIn allowLegacyHandoff={false} />;
  } else {
    const sessionId = agentSetupSessionId(window.location.search);
    content = sessionId ? (
      <AgentSession
        activeOrganizationId={session.data.session.activeOrganizationId ?? null}
        email={session.data.user.email}
        sessionId={sessionId}
      />
    ) : (
      <Start
        activeOrganizationId={session.data.session.activeOrganizationId ?? null}
        email={session.data.user.email}
      />
    );
  }
  return <AuthFrame>{content}</AuthFrame>;
}
