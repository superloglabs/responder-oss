import { useCallback, useEffect, useState } from "react";
import { telemetryTrialState, type TelemetryTrialState } from "./telemetry-trial-state";

// The workspace's trial state. Loading until billing answers; a workspace
// whose telemetry is not billed per GB answers "not-billed".
export function useTelemetryTrial(): TelemetryTrialState {
  const [state, setState] = useState<TelemetryTrialState>({ kind: "loading" });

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

  return state;
}
