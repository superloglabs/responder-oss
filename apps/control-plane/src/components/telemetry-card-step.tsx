import { useState } from "react";
import { Button } from "../design-system";
import type { TelemetryTrialState } from "../telemetry-trial-state";
import { telemetryPricePerGb, telemetryTrialDays } from "./telemetry-trial";

// The card step of Add telemetry. A workspace billed per GB has its telemetry
// refused until its trial starts, so the source pages ask for the card first
// and checkout returns to the page it was opened from.

export function TelemetryCardStep({
  source,
  state,
}: {
  source?: string;
  state: Extract<TelemetryTrialState, { kind: "needs-trial" | "cardless" }>;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ended = state.kind === "cardless";

  async function open() {
    if (opening) return;
    setOpening(true);
    setError(null);
    try {
      const response = await fetch("/api/mcp-signup/trial", {
        body: JSON.stringify({ flow: "setup", ...(source ? { source } : {}) }),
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
      // Billing is off or the plan is already active: nothing to pay for.
      window.location.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start checkout");
      setOpening(false);
    }
  }

  return (
    <section aria-labelledby="telemetry-card-title" className="telemetrySetup__section telemetrySetup__card">
      <h2 id="telemetry-card-title">
        {ended ? "Add a card to turn telemetry back on" : `Add a card to start your ${telemetryTrialDays}-day free trial`}
      </h2>
      <p>
        {ended
          ? "Your free week has ended, so this workspace refuses telemetry until a card is added."
          : `This workspace accepts telemetry once the trial starts. You won't be charged during the ${telemetryTrialDays} days.`}{" "}
        After that, {telemetryPricePerGb} per GB of logs, traces and metrics, measured uncompressed.
      </p>
      {state.canStart ? (
        <div className="telemetrySetup__actions">
          <Button loading={opening} onClick={() => void open()} variant="primary">
            {ended ? "Add card" : "Add card and start trial"}
          </Button>
        </div>
      ) : (
        <p className="telemetrySetup__note">Ask a workspace owner or admin to add a card.</p>
      )}
      {error ? <p className="formError" role="alert">{error}</p> : null}
    </section>
  );
}
