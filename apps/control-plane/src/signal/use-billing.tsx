import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  fetchSignalBilling,
  startSignalCheckout,
  startSignalFreeFindings,
  type SignalBilling,
  type SignalCheckoutReturn,
  type SignalPlan,
} from "./model";

// Checkout can return before the plan is recorded. The page checks again
// this many times, a second apart.
const confirmAttempts = 10;

export function failureMessage(failure: unknown, fallback: string) {
  return failure instanceof Error ? failure.message : fallback;
}

// Loads the plan, waits for one after checkout, and starts checkout or the
// free findings. `onChosen` runs once a plan is chosen, also after checkout
// comes back to `returnTo`.
export function useSignalBilling(onChosen: () => void, returnTo: SignalCheckoutReturn) {
  const [searchParams, setSearchParams] = useSearchParams();
  const returning = searchParams.get("checkout") === "success";
  const [billing, setBilling] = useState<SignalBilling | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const confirmed = useRef(false);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    async function load() {
      try {
        const loaded = await fetchSignalBilling();
        if (!current) return;
        if (returning && !loaded.plan && tries < confirmAttempts) {
          tries += 1;
          timer = setTimeout(() => void load(), 1000);
          return;
        }
        setBilling(loaded);
        if (returning && !loaded.plan) setError("Your payment is still being confirmed. Reload this page in a minute.");
      } catch (failure) {
        if (current) setError(failureMessage(failure, "Could not load your plan."));
      }
    }
    void load();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [attempt, returning]);

  // Back from checkout with a plan: act on it once.
  useEffect(() => {
    if (!returning || !billing?.plan || confirmed.current) return;
    confirmed.current = true;
    setSearchParams({}, { replace: true });
    onChosen();
  }, [returning, billing, onChosen, setSearchParams]);

  async function choose(plan: SignalPlan) {
    setBusy(plan.id);
    setError("");
    try {
      const { url } = await startSignalCheckout(plan.id, returnTo);
      if (url) {
        window.location.assign(url);
        return;
      }
      // Changed without a payment page, for example with a card on file.
      setBilling(await fetchSignalBilling());
      setBusy(null);
      onChosen();
    } catch (failure) {
      setError(failureMessage(failure, "Could not start checkout."));
      setBusy(null);
    }
  }

  async function startFree() {
    setBusy("free");
    setError("");
    try {
      const { granted } = await startSignalFreeFindings();
      if (!granted) setError("Your free findings are still being added. Reload this page in a minute.");
      setBilling(await fetchSignalBilling());
    } catch (failure) {
      setError(failureMessage(failure, "Could not add your free findings."));
    } finally {
      setBusy(null);
    }
  }

  const status = <>
    {error && <p className="signalError" role="alert">
      {error}{" "}
      {!billing && <button type="button" className="signalLinkButton" onClick={() => { setError(""); setAttempt(attempt + 1); }}>Try again</button>}
    </p>}
    {!billing && !error && <p className="signalLoading" role="status">
      {returning ? "Confirming your payment…" : "Loading plans…"}
    </p>}
  </>;
  return { billing, busy, choose, reload: () => setAttempt((value) => value + 1), startFree, status };
}

export function freeFindingsUsed(billing: SignalBilling) {
  const count = billing.freeFindings?.count ?? 0;
  return { count, used: Math.min(billing.used, count) };
}

// Whole dollars where the amount is whole, otherwise cents.
export function dollars(amount: number) {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}
