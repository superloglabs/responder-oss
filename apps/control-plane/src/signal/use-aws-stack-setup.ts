import { useEffect, useState } from "react";
import { errorMessage, postJson } from "./connect-request";

export interface AwsSetupState {
  status: "waiting" | "verifying" | "connected";
  awsAccountId?: string;
  integrationAccountId?: string;
  roleArn?: string;
}

export function awsEndpoint(connectUrl: string, path: string) {
  return connectUrl.replace(/\/connect(?:\?.*)?$/u, path);
}

// Launching the CloudFormation stack in a new tab and waiting for it. The
// pending setup is kept in this browser session under `storageKey`, so the
// page can be left and opened again. `request` is what the connect endpoint
// needs to prepare the stack.
export function useAwsStackSetup({ connectUrl, storageKey, request }: {
  connectUrl: string | null | undefined;
  storageKey: string;
  request: Record<string, unknown>;
}) {
  const [setupId, setSetupId] = useState<string | null>(() => sessionStorage.getItem(storageKey));
  const [launchUrl, setLaunchUrl] = useState<string | null>(null);
  const [state, setState] = useState<AwsSetupState>({ status: "waiting" });
  const [error, setError] = useState("");
  const [launching, setLaunching] = useState(false);
  const [pollFailed, setPollFailed] = useState(false);

  useEffect(() => {
    if (!setupId || !connectUrl || state.status === "connected") return;
    let cancelled = false;
    const poll = async () => {
      try {
        const response = await fetch(awsEndpoint(connectUrl, `/setup/${encodeURIComponent(setupId)}`));
        if (cancelled) return;
        if (response.status === 404) {
          sessionStorage.removeItem(storageKey);
          setSetupId(null);
          setPollFailed(false);
          return;
        }
        const body = (await response.json().catch(() => null)) as AwsSetupState | null;
        setPollFailed(!response.ok || !body?.status);
        if (response.ok && body?.status) setState(body);
      } catch {
        // The next tick tries again; say so if it keeps failing.
        if (!cancelled) setPollFailed(true);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 3_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [connectUrl, setupId, state.status, storageKey]);

  async function launch() {
    if (!connectUrl || launching) return;
    setError("");
    setPollFailed(false);
    setLaunching(true);
    // Opened before the request so the browser does not block it as a pop-up.
    const tab = window.open("about:blank", "_blank");
    try {
      const body = await postJson(connectUrl, request, "Unable to prepare the AWS connection");
      if (typeof body.accountId !== "string" || typeof body.cloudFormationUrl !== "string") {
        throw new Error("One-click AWS setup is not available here yet.");
      }
      sessionStorage.setItem(storageKey, body.accountId);
      setSetupId(body.accountId);
      setLaunchUrl(body.cloudFormationUrl);
      setState({ status: "waiting" });
      if (tab) { tab.opener = null; tab.location.href = body.cloudFormationUrl; }
      else window.open(body.cloudFormationUrl, "_blank", "noopener");
    } catch (failure) {
      tab?.close();
      setError(errorMessage(failure, "Unable to prepare the AWS connection"));
    } finally {
      setLaunching(false);
    }
  }

  return {
    setupId,
    launchUrl,
    state,
    error,
    launching,
    pollFailed: pollFailed && state.status !== "connected",
    launch,
    // Forgets the setup once it is done; the page still shows it.
    finish: () => sessionStorage.removeItem(storageKey),
    // Goes back to launching a stack.
    startOver() {
      sessionStorage.removeItem(storageKey);
      setSetupId(null);
      setPollFailed(false);
    },
  };
}
