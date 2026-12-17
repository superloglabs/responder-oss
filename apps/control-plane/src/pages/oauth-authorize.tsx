import { type FormEvent, useEffect, useRef, useState } from "react";
import { authClient } from "../auth-client";
import { AuthFrame, SignIn } from "../components/auth-gate";
import { CardContentSkeleton, WorkspaceListSkeleton } from "../components/screen-skeletons";
import { useSessionScreen } from "../components/session-screen";
import { workspaceSlug } from "../components/workspace";
import { CopyPromptButton } from "../components/copy-prompt-button";
import { McpSetupSteps } from "../components/telemetry-trial";
import { NameWorkspaceStep, SignupPill, StartTrialStep } from "../components/mcp-signup";
import { postSignupJson } from "../mcp-signup-api";
import {
  mcpClientLabel,
  mcpSetupPrompt,
  oauthAuthorizationRequest,
  oauthClientDisplayName,
  oauthErrorMessage,
  oauthNextUrl,
  oauthRequestExpired,
  signedOAuthQuery,
  trialNeededBeforeConsent,
  trialStartedOnReturn,
} from "../oauth-authorization";
import { useDocumentTitle } from "../use-document-title";

// The active workspace's trial status, or null when it has none or it can't
// be read: ingest still refuses an untrialed workspace's telemetry.
async function workspaceTrialStatus(): Promise<unknown> {
  try {
    const response = await fetch("/api/mcp-signup/trial?signal=1", { credentials: "include" });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

// Workspace changes on this page use plain fetch. The auth client adds the
// signed OAuth query to its requests here, and a request that sets the
// session cookie would continue the OAuth flow in its place.
async function postAuth(path: string, body: Record<string, unknown>) {
  const response = await fetch(`/api/auth${path}`, {
    body: JSON.stringify(body),
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(oauthErrorMessage(payload));
  return payload;
}

function useClientName(clientId: string): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetch(
      `/api/auth/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`,
      { credentials: "include" },
    )
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
      .then((client: unknown) => {
        if (cancelled) return;
        setName(
          oauthClientDisplayName(
            (client as { client_name?: unknown } | null)?.client_name,
          ),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [clientId]);
  return name;
}

// The steps of the page once the person is signed in. Choosing an existing
// workspace is the plain consent. Creating one goes through the MCP sign-up:
// name it, start the telemetry trial, then the "all set" screen, whose
// button approves the client.
type ConsentStep = "choose" | "name" | "trial" | "ready";

function Consent({
  activeOrganizationId,
  clientId,
  email,
  redirectHost,
}: {
  activeOrganizationId: string | null;
  clientId: string;
  email: string;
  redirectHost: string | null;
}) {
  const clientName = useClientName(clientId);
  const client = mcpClientLabel(clientName);
  const organizations = authClient.useListOrganizations();
  const [selected, setSelected] = useState<string | null>(activeOrganizationId);
  // The workspace this page created, so a retry after a later failure doesn't
  // create another one.
  const createdWorkspace = useRef<{ id: string; trialRequired: boolean } | null>(null);
  const [step, setStep] = useState<ConsentStep>(() =>
    trialStartedOnReturn(window.location.search) ? "ready" : "choose",
  );
  const [billingEnabled, setBillingEnabled] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspaces = organizations.data ?? [];
  const selectedWorkspace =
    workspaces.find((workspace) => workspace.id === selected) ??
    (workspaces.length === 1 ? workspaces[0] : undefined);
  const oauthQuery = signedOAuthQuery(window.location.search);

  // Before workspaces load, the list is empty, so the naming step only
  // shows once the person is known to have none.
  const shownStep: ConsentStep =
    step === "choose" && !organizations.isPending && workspaces.length === 0 ? "name" : step;

  // Approves or denies the client. Approving from the choose step first
  // checks the chosen workspace: one billed per GB that hasn't started its
  // trial, such as one made here whose checkout was left unfinished, goes to
  // the trial step instead, unless it pays for Signal.
  async function decide(accept: boolean) {
    setError(null);
    setIsSubmitting(true);
    try {
      if (accept) {
        if (!selectedWorkspace) throw new Error("Choose a workspace");
        if (selectedWorkspace.id !== activeOrganizationId) {
          await postAuth("/organization/set-active", {
            organizationId: selectedWorkspace.id,
          });
        }
        if (step === "choose" && trialNeededBeforeConsent(await workspaceTrialStatus())) {
          setStep("trial");
          setIsSubmitting(false);
          return;
        }
      }
      const result = await authClient.oauth2.consent({ accept });
      const nextUrl = oauthNextUrl(result.data);
      if (result.error || !nextUrl) {
        throw new Error(oauthErrorMessage(result.error));
      }
      console.info(
        JSON.stringify({
          event: accept ? "mcp_oauth_consent_granted" : "mcp_oauth_consent_denied",
          organizationId: accept ? selectedWorkspace?.id : undefined,
        }),
      );
      window.location.assign(nextUrl);
    } catch (cause) {
      setIsSubmitting(false);
      setError(cause instanceof Error ? cause.message : oauthErrorMessage(null));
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
    if (!oauthQuery) {
      setError(oauthErrorMessage(null));
      return;
    }
    setIsSubmitting(true);
    try {
      if (!createdWorkspace.current) {
        const response = (await postSignupJson("/api/mcp-signup/workspace", { name, oauthQuery, slug })) as {
          id?: unknown;
          trialRequired?: unknown;
        } | null;
        if (typeof response?.id !== "string") throw new Error("Could not create the workspace");
        createdWorkspace.current = { id: response.id, trialRequired: response.trialRequired !== false };
      }
      const { id, trialRequired } = createdWorkspace.current;
      await postAuth("/organization/set-active", { organizationId: id });
      await organizations.refetch();
      setSelected(id);
      setBillingEnabled(trialRequired);
      setStep(trialRequired ? "trial" : "ready");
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
      const result = (await postSignupJson("/api/mcp-signup/trial", { oauthQuery })) as { url?: unknown } | null;
      if (typeof result?.url === "string" && result.url) {
        window.location.assign(result.url);
        return;
      }
      // Billing is off, or the trial is already running.
      setStep("ready");
      setIsSubmitting(false);
    } catch (cause) {
      setIsSubmitting(false);
      setError(cause instanceof Error ? cause.message : "Could not start checkout");
    }
  }

  const signedInAs = (
    <p className="authTerms">
      Signed in as {email}.{" "}
      {shownStep === "ready" && redirectHost ? <>You will return to {redirectHost}.</> : null}
      {shownStep === "ready" ? null : (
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
  const errorLine = error ? <p className="authError oauthError">{error}</p> : null;

  if (shownStep === "name") {
    return (
      <NameWorkspaceStep
        description={`Telemetry from your apps lands here. ${client === "your agent" ? "Your agent" : client} will work in it as you.`}
        error={error}
        footer={signedInAs}
        isSubmitting={isSubmitting}
        onBack={workspaces.length > 0 ? () => setStep("choose") : undefined}
        onSubmit={(event) => void createWorkspace(event)}
        pill={`Connecting ${client}`}
      />
    );
  }

  if (shownStep === "trial") {
    return (
      <StartTrialStep
        error={error}
        footer={signedInAs}
        isSubmitting={isSubmitting}
        onStart={() => void startTrial()}
        pill={`Connecting ${client}`}
      />
    );
  }

  if (shownStep === "ready") {
    const expired = oauthRequestExpired(window.location.search);
    const workspaceName = selectedWorkspace?.name ?? "Your workspace";
    return (
      <>
        <div className="authIntro">
          <SignupPill tone="done">{billingEnabled ? "Trial started" : "Workspace created"}</SignupPill>
          <h1>{workspaceName} is ready</h1>
          <p>
            Go back to {client === "your agent" ? "your agent" : client}. It will set up Superlog in your
            project with you and explain each step.
          </p>
        </div>
        <div className="authForm">
          <McpSetupSteps />
          <div className="mcpSignupPrompt">
            <span>If it doesn't start on its own, send it this:</span>
            <div className="mcpSignupPrompt__box">
              <code>{mcpSetupPrompt(clientName)}</code>
              <CopyPromptButton className="mcpSignupPrompt__copy" label="Copy" prompt={() => mcpSetupPrompt(clientName)} />
            </div>
          </div>
          {errorLine}
          {expired ? (
            <p className="authError oauthError">
              This sign-in expired during checkout. Connect Superlog again from {client} and choose{" "}
              {workspaceName}.
            </p>
          ) : (
            <button
              className="button button--primary authSubmit"
              disabled={isSubmitting || !selectedWorkspace}
              onClick={() => void decide(true)}
              type="button"
            >
              {isSubmitting ? "Please wait…" : `Return to ${client}`}
            </button>
          )}
        </div>
        {signedInAs}
      </>
    );
  }

  return (
    <>
      <div className="authIntro">
        <span className="invitationLabel oauthLabel">MCP connection</span>
        <h1>Connect {clientName ?? "an MCP client"}</h1>
        <p>
          It will act as you in the workspace you choose. It can read and change
          automations, their runs, tag mode, model access, and dashboards, and
          read logs, traces, and metrics.
        </p>
      </div>
      {organizations.isPending ? (
        <WorkspaceListSkeleton />
      ) : (
        <fieldset className="workspaceList oauthWorkspaceList">
          <legend className="srOnly">Workspace</legend>
          {workspaces.map((workspace) => (
            <label className="workspaceChoice" key={workspace.id}>
              <input
                checked={selectedWorkspace?.id === workspace.id}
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
          <button
            className="oauthCreateWorkspace"
            disabled={isSubmitting}
            onClick={() => setStep("name")}
            type="button"
          >
            Create a new workspace
          </button>
        </fieldset>
      )}
      {errorLine}
      <div className="oauthActions">
        <button
          className="button button--primary authSubmit"
          disabled={isSubmitting || !selectedWorkspace}
          onClick={() => void decide(true)}
          type="button"
        >
          {isSubmitting ? "Please wait…" : "Allow"}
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
      <p className="authTerms">
        Signed in as {email}.{" "}
        {redirectHost ? <>You will return to {redirectHost}. </> : null}
        <button
          className="oauthSwitchAccount"
          disabled={isSubmitting}
          onClick={() => void authClient.signOut()}
          type="button"
        >
          Use a different account
        </button>
      </p>
    </>
  );
}

export function OAuthAuthorizePage() {
  useDocumentTitle("Connect an MCP client");
  const session = authClient.useSession();
  const screen = useSessionScreen(session);
  const [request] = useState(() => oauthAuthorizationRequest(window.location.search));

  let content;
  if (!request) {
    content = (
      <div className="authIntro">
        <h1>Start from your MCP client</h1>
        <p>
          This link is incomplete or has expired. Connect Superlog again from
          the app you are using.
        </p>
      </div>
    );
  } else if (screen === "loading") {
    content = <CardContentSkeleton label="Loading Superlog…" />;
  } else if (screen === "unavailable") {
    content = (
      <>
        <div className="authIntro">
          <h1>Could not reach Superlog</h1>
          <p>Check your connection, then try again.</p>
        </div>
        <button
          className="button button--secondary authSubmit"
          onClick={() => void session.refetch()}
          type="button"
        >
          Try again
        </button>
      </>
    );
  } else if (!session.data) {
    content = <SignIn allowRegionChoice={false} />;
  } else {
    content = (
      <Consent
        activeOrganizationId={session.data.session.activeOrganizationId ?? null}
        clientId={request.clientId}
        email={session.data.user.email}
        redirectHost={request.redirectHost}
      />
    );
  }
  return <AuthFrame>{content}</AuthFrame>;
}
