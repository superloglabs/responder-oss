import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AppShell } from "../components/app-shell";
import { CardContentSkeleton } from "../components/screen-skeletons";
import { TelemetryTrialPrice, telemetryTrialDays } from "../components/telemetry-trial";
import { cardlessEndsAtLabel, telemetryTrialState, trialEndsLabel, type TelemetryTrialState } from "../telemetry-trial-state";
import { useDocumentTitle } from "../use-document-title";
import "../components/telemetry.css";

// Where a workspace made from an MCP client's sign-in starts its telemetry
// trial if checkout was left unfinished there. Until the trial starts,
// ingest refuses the workspace's telemetry, and agents send people here.

export function TelemetryTrialPage() {
  useDocumentTitle("Start your telemetry trial");
  const [state, setState] = useState<TelemetryTrialState>({ kind: "loading" });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/mcp-signup/trial", { credentials: "include" });
      const body: unknown = await response.json().catch(() => null);
      setState(telemetryTrialState({ body, status: response.status }, window.location.search));
    } catch {
      setState({ kind: "error", message: "Unable to load billing" });
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  async function startTrial() {
    setError(null);
    setIsSubmitting(true);
    try {
      const response = await fetch("/api/mcp-signup/trial", {
        body: JSON.stringify({}),
        credentials: "include",
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const body = (await response.json().catch(() => null)) as { error?: unknown; url?: unknown } | null;
      if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "Unable to start checkout");
      if (typeof body?.url === "string" && body.url) {
        window.location.assign(body.url);
        return;
      }
      setState({ kind: "active", trialEndsAt: null });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start checkout");
    }
    setIsSubmitting(false);
  }

  return (
    <AppShell active="telemetry-overview" redesigned>
      <div className="telemetryTrial">
        {state.kind === "loading" ? (
          <CardContentSkeleton label="Loading billing…" />
        ) : state.kind === "error" ? (
          <div className="automationRuns__message" role="alert">
            <p>{state.message}</p>
            <button onClick={() => { setState({ kind: "loading" }); void load(); }} type="button">Retry</button>
          </div>
        ) : state.kind === "not-billed" ? (
          <section className="telemetryTrial__intro">
            <h1>No trial needed</h1>
            <p>This workspace's telemetry is not billed per GB. <Link to="/telemetry">Go to telemetry</Link></p>
          </section>
        ) : state.kind === "active" ? (
          <section className="telemetryTrial__intro">
            <h1>Your trial is running</h1>
            <p>{trialEndsLabel(state.trialEndsAt)} <Link to="/telemetry">Go to telemetry</Link></p>
          </section>
        ) : (
          <>
            {state.kind === "cardless" && state.ended ? (
              <section className="telemetryTrial__intro">
                <h1>Add a card to turn telemetry back on</h1>
                <p>
                  Your free week ended on {cardlessEndsAtLabel(state.cardlessEndsAt)}, so data from your services is
                  refused. Add a card and it's accepted again right away. Then pay only for what you send.
                </p>
              </section>
            ) : state.kind === "cardless" ? (
              <section className="telemetryTrial__intro">
                <h1>Add a card to keep your telemetry</h1>
                <p>
                  Telemetry is free until {cardlessEndsAtLabel(state.cardlessEndsAt)}. Add a card to keep it flowing
                  after that. You won't be charged before then.
                </p>
              </section>
            ) : (
              <section className="telemetryTrial__intro">
                <h1>Start your {telemetryTrialDays}-day free trial</h1>
                <p>
                  This workspace receives telemetry once the trial starts. Then pay only for what you send. Add a
                  card now; you won't be charged until the trial ends.
                </p>
              </section>
            )}
            <TelemetryTrialPrice />
            {error ? <p className="authError" role="alert">{error}</p> : null}
            {(state.kind === "needs-trial" || state.kind === "cardless") && !state.canStart ? (
              <p>Ask a workspace owner or admin to {state.kind === "cardless" ? "add a card" : "start the trial"}.</p>
            ) : (
              <button
                className="button button--primary telemetryTrial__start"
                disabled={isSubmitting}
                onClick={() => void startTrial()}
                type="button"
              >
                {isSubmitting ? "Opening checkout…" : state.kind === "cardless" ? "Add card" : "Add card and start trial"}
              </button>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
