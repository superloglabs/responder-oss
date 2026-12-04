import { type FormEvent, useEffect, useState } from "react";
import { authClient } from "../auth-client";
import { AuthFrame, SignIn } from "../components/auth-gate";
import { CopyPromptButton } from "../components/copy-prompt-button";
import { NameWorkspaceStep, SignupPill, StartTrialStep } from "../components/mcp-signup";
import { postSignupJson } from "../mcp-signup-api";
import { CardContentSkeleton } from "../components/screen-skeletons";
import { useSessionScreen } from "../components/session-screen";
import { workspaceSlug } from "../components/workspace";
import { agentSetupKeyName, agentSetupPrompt, createIngestKey } from "../ingest-keys-api";
import { oauthErrorMessage, trialStartedOnReturn } from "../oauth-authorization";
import { useDocumentTitle } from "../use-document-title";

// The web agent sign-up: create an account, name a new workspace, start its
// telemetry trial, and leave with a prompt for a coding agent that holds a
// new ingest key. The agent then follows this cell's /setup.md. The
// workspace is the same one an MCP client's sign-in creates.

type StartStep = "name" | "trial" | "prompt";

// The prompt step survives a reload: checkout returns with trial=started, and
// the page marks the URL itself when it gets there without checkout.
function returnsToPrompt(search: string): boolean {
  return trialStartedOnReturn(search) || new URLSearchParams(search).get("step") === "prompt";
}

function markPromptStep(): void {
  const url = new URL(window.location.href);
  if (returnsToPrompt(url.search)) return;
  url.search = "?step=prompt";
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
  const [step, setStep] = useState<StartStep>(() =>
    returnsToPrompt(window.location.search) && activeOrganizationId ? "prompt" : "name",
  );
  const [organizationId, setOrganizationId] = useState<string | null>(() =>
    returnsToPrompt(window.location.search) ? activeOrganizationId : null,
  );
  const [billingEnabled, setBillingEnabled] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspaceName =
    (organizations.data ?? []).find((workspace) => workspace.id === organizationId)?.name ?? "your workspace";

  async function createKey(id: string) {
    setError(null);
    setIsSubmitting(true);
    try {
      const created = await createIngestKey({ name: agentSetupKeyName });
      sessionStorage.setItem(shownKeyStorageKey(id), "1");
      setToken(created.token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the ingest key");
    } finally {
      setIsSubmitting(false);
    }
  }

  // Arriving at the prompt creates its key, unless this browser already
  // showed one for the workspace.
  useEffect(() => {
    if (step !== "prompt" || !organizationId || token) return;
    markPromptStep();
    if (sessionStorage.getItem(shownKeyStorageKey(organizationId))) return;
    void Promise.resolve().then(() => createKey(organizationId));
  }, [step, organizationId, token]);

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
      const created = (await postSignupJson("/api/mcp-signup/workspace", { flow: "web", name, slug })) as {
        id?: unknown;
        trialRequired?: unknown;
      } | null;
      if (typeof created?.id !== "string") throw new Error("Could not create the workspace");
      await setActiveWorkspace(created.id);
      await organizations.refetch();
      setOrganizationId(created.id);
      const trialRequired = created.trialRequired !== false;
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

// People arrive here new, so a signed-out visitor starts on account
// creation, which the sign-in form reads from ?signup.
function startOnAccountCreation(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.has("signup") || returnsToPrompt(url.search)) return;
  url.searchParams.set("signup", "");
  window.history.replaceState(window.history.state, "", url);
}

export function TelemetryStartPage() {
  useDocumentTitle("Set up Superlog with your coding agent");
  useState(startOnAccountCreation);
  const session = authClient.useSession();
  const screen = useSessionScreen(session);

  let content;
  if (screen === "loading") {
    content = <CardContentSkeleton label="Loading Superlog…" />;
  } else if (screen === "unavailable") {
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
    content = (
      <Start
        activeOrganizationId={session.data.session.activeOrganizationId ?? null}
        email={session.data.user.email}
      />
    );
  }
  return <AuthFrame>{content}</AuthFrame>;
}
