import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  fetchSignalBilling,
  openSignalBillingPortal,
  startSignalCheckout,
  startSignalFreeFindings,
  type SignalBilling,
  type SignalCheckoutReturn,
  type SignalPlan,
} from "./model";

// Checkout can return before the plan is recorded, and the card page before
// the card is. The page checks again this many times, a second apart.
const confirmAttempts = 10;

export function failureMessage(failure: unknown, fallback: string) {
  return failure instanceof Error ? failure.message : fallback;
}

// Loads the plan, waits for one after checkout, and starts checkout, the
// free findings, or the billing portal. `onChosen` runs once a plan is
// chosen or the free findings are granted, also after checkout or the card
// page comes back. Checkout returns to `returnTo`, or to setup.
export function useSignalBilling(onChosen: () => void, returnTo?: SignalCheckoutReturn) {
  const [searchParams, setSearchParams] = useSearchParams();
  const returning = searchParams.get("checkout") === "success";
  const addingCard = searchParams.get("card") === "added";
  const [billing, setBilling] = useState<SignalBilling | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const confirmed = useRef(false);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let claimed = false;
    async function load() {
      try {
        // Back from adding a card: claim the free findings, once Stripe has
        // told billing about the card.
        if (addingCard && !claimed) {
          const { granted } = await startSignalFreeFindings();
          if (!current) return;
          if (!granted && tries < confirmAttempts) {
            tries += 1;
            timer = setTimeout(() => void load(), 1000);
            return;
          }
          claimed = true;
          if (!granted) setError("Your card is still being confirmed. Reload this page in a minute.");
        }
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
  }, [attempt, returning, addingCard]);

  // Back from checkout with a plan, or from the card page with the free
  // findings: act on it once.
  useEffect(() => {
    const chosen = (returning && billing?.plan) || (addingCard && billing?.freeFindings?.granted);
    if (!chosen || confirmed.current) return;
    confirmed.current = true;
    setSearchParams({}, { replace: true });
    onChosen();
  }, [returning, addingCard, billing, onChosen, setSearchParams]);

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
      const { granted, url } = await startSignalFreeFindings();
      if (url) {
        window.location.assign(url);
        return;
      }
      setBilling(await fetchSignalBilling());
      setBusy(null);
      if (granted) onChosen();
    } catch (failure) {
      setError(failureMessage(failure, "Could not add a card."));
      setBusy(null);
    }
  }

  async function manage() {
    setBusy("portal");
    setError("");
    try {
      window.location.assign((await openSignalBillingPortal()).url);
    } catch (failure) {
      setError(failureMessage(failure, "Could not open billing."));
      setBusy(null);
    }
  }

  const status = <>
    {error && <p className="signalError" role="alert">
      {error}{" "}
      {!billing && <button type="button" className="signalLinkButton" onClick={() => { setError(""); setAttempt(attempt + 1); }}>Try again</button>}
    </p>}
    {!billing && !error && <p className="signalLoading" role="status">
      {returning ? "Confirming your payment…" : addingCard ? "Confirming your card…" : "Loading plans…"}
    </p>}
  </>;
  return { billing, busy, choose, failed: Boolean(error), reload: () => setAttempt((value) => value + 1), startFree, manage, status };
}

export function freeFindingsUsed(billing: SignalBilling) {
  const count = billing.freeFindings?.count ?? 0;
  return { count, used: Math.min(billing.used, count) };
}

// Whole dollars where the amount is whole, otherwise cents.
export function dollars(amount: number) {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}
