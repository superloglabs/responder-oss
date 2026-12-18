import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../design-system";
import {
  canStartFreeFindings,
  canTurnOnSignal,
  fetchSignalBilling,
  findingsDestinationText,
  onFreeFindings,
  openSignalBillingPortal,
  shortDate,
  startSignalCheckout,
  startSignalFreeFindings,
  type SignalBilling,
  type SignalPlan,
  type SignalSettings,
} from "./model";
import { SettingsGroup, SettingsPage, SettingsRow } from "./shared";

// Checkout can return before the plan is recorded, and the card page before
// the card is. The page checks again this many times, a second apart.
const confirmAttempts = 10;

function failureMessage(failure: unknown, fallback: string) {
  return failure instanceof Error ? failure.message : fallback;
}

// Loads the plan, waits for one after checkout, and starts checkout, the
// free findings, or the billing portal. `onChosen` runs once a plan is
// chosen or the free findings are granted, also after checkout or the card
// page comes back. Checkout returns to `returnTo`, or to setup.
function useBilling(onChosen: () => void, returnTo?: `/signal/findings/${string}`) {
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
  return { billing, busy, choose, startFree, manage, status };
}

function PlanCards({ billing, disabled, choose }: { billing: SignalBilling; disabled: boolean; choose: (plan: SignalPlan) => void }) {
  const current = billing.plan;
  const lastPlan = billing.plans.at(-1);
  const teamPlan = billing.plans.find((plan) => plan.includesTeammates);
  return <div className="signalPlans">
    {billing.plans.map((plan) => <article className="signalPlan" key={plan.id} aria-label={plan.name}>
      <h3>{plan.name}</h3>
      <p className="signalPlanPrice">${plan.price}<span> / month</span></p>
      <div className="signalPlanTerms">
        <p>{plan.overagePrice === null ? `Up to ${plan.included} investigated findings` : `${plan.included} findings included`}</p>
        {plan.overagePrice !== null && <p>{dollars(plan.overagePrice)} per extra finding</p>}
        <p>{plan.includesTeammates
          ? "Unlimited seats: invite teammates"
          : `1 seat. Teammates need ${teamPlan ? `${teamPlan.name} ($${teamPlan.price})` : "another plan"}`}</p>
      </div>
      <div className="signalPlanAction">
        {current?.id === plan.id
          ? <Button disabled>Current plan</Button>
          : <Button variant={!current && plan.id === lastPlan?.id ? "primary" : "secondary"} disabled={disabled} onClick={() => choose(plan)}>
            {current ? "Switch to" : "Choose"} {plan.name} (${plan.price})
          </Button>}
      </div>
    </article>)}
  </div>;
}

// "Pro ($100/month) or Team ($200/month)".
function planChoices(plans: SignalPlan[]) {
  const names = plans.map((plan) => `${plan.name} ($${plan.price}/month)`);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0] ?? "a plan";
}

function freeFindingsUsed(billing: SignalBilling) {
  const count = billing.freeFindings?.count ?? 0;
  return { count, used: Math.min(billing.used, count) };
}

// The step's heading and what it says, from where the workspace is.
function planStepIntro(billing: SignalBilling | null, choosingPlan: boolean) {
  if (billing && canStartFreeFindings(billing) && !choosingPlan) {
    const { count } = freeFindingsUsed(billing);
    return {
      heading: `Start with ${count} free findings`,
      description: `Add a card to turn Signal on. Your first ${count} findings are free. We charge the card only when you choose a plan.`,
    };
  }
  if (billing && onFreeFindings(billing)) {
    const { count, used } = freeFindingsUsed(billing);
    return used < count
      ? { heading: "Your free findings", description: `${used} of ${count} free findings used. Choose a plan any time to keep getting full findings after them.` }
      : { heading: "Choose your plan", description: `Your ${count} free findings are used. Choose a plan to read locked findings and keep getting new ones.` };
  }
  return { heading: "Choose your plan", description: "Start a monthly subscription to receive investigated findings." };
}

function FreeFindingsSteps({ billing }: { billing: SignalBilling }) {
  const { count } = freeFindingsUsed(billing);
  const steps = [
    { title: "Add a card", detail: "No charge today. Signal turns on as soon as the card is saved." },
    { title: `Get ${count} findings free`, detail: "Full investigations, with root cause, evidence and a prompt for your coding agent." },
    {
      title: "Choose a plan to keep going",
      detail: `From finding ${count + 1}, Signal still tells you what it found, but you need ${planChoices(billing.plans)} to read it.`,
    },
  ];
  return <ol className="signalSettingsCard signalFreeSteps" aria-label="Free findings">
    {steps.map((step, index) => <li key={step.title}>
      <span className="signalFreeSteps__number">{index + 1}</span>
      <div><strong>{step.title}</strong><p>{step.detail}</p></div>
    </li>)}
  </ol>;
}

// The last setup step: add a card for the free findings, or choose a plan.
// Either turns Signal on once it goes through.
export function SignalPlanStep({ settings, destinationChosen, saving, onBack, onTurnOn, onTurnOff }: {
  settings: SignalSettings;
  destinationChosen: boolean;
  saving: boolean;
  onBack: () => void;
  onTurnOn: () => Promise<void>;
  onTurnOff: () => Promise<void>;
}) {
  // Signal turns on by itself only when a plan finishes setup.
  const turnOnAfterCheckout = !settings.enabled && !settings.setupComplete && destinationChosen;
  const onChosen = useCallback(() => { if (turnOnAfterCheckout) void onTurnOn(); }, [turnOnAfterCheckout, onTurnOn]);
  const { billing, busy, choose, startFree, manage, status } = useBilling(onChosen);
  const [choosingPlan, setChoosingPlan] = useState(false);
  const current = billing?.plan ?? null;
  const ready = billing ? canTurnOnSignal(billing) : false;
  const offerFree = billing ? canStartFreeFindings(billing) && !choosingPlan : false;
  const intro = planStepIntro(billing, choosingPlan);

  return <>
    <div className="signalIntro"><h2>{intro.heading}</h2><p>{intro.description}</p></div>
    {status}
    {billing && offerFree && <FreeFindingsSteps billing={billing} />}
    {billing?.enabled && !offerFree && <PlanCards billing={billing} disabled={busy !== null || saving || (!current && !destinationChosen)} choose={(plan) => void choose(plan)} />}

    {billing && !offerFree && <PlanStatus billing={billing} settings={settings} destinationChosen={destinationChosen} />}
    {billing && offerFree && !destinationChosen && <p className="signalNote">Choose where findings go before adding a card.</p>}

    <footer className="signalSetupActions">
      <Button onClick={onBack}>Back</Button>
      {billing && offerFree && <div className="signalSetupChoice">
        <Button disabled={busy !== null || saving} onClick={() => setChoosingPlan(true)}>Choose a plan instead</Button>
        <Button variant="primary" disabled={busy !== null || saving || !destinationChosen} onClick={() => void startFree()}>
          {busy === "free" ? "Opening…" : "Add card and turn on Signal"}
        </Button>
      </div>}
      {billing && !offerFree && (current || ready || settings.enabled) && <div className="signalSetupChoice">
        {current && <Button disabled={busy !== null} onClick={() => void manage()}>Manage billing</Button>}
        {/* Turning off never needs a plan, so a workspace whose plan ended can still stop Signal. */}
        {settings.enabled
          ? <Button disabled={saving || busy !== null} onClick={() => void onTurnOff()}>Turn off Signal</Button>
          : ready && <Button variant="primary" disabled={saving || busy !== null || !destinationChosen} onClick={() => void onTurnOn()}>Turn on Signal</Button>}
      </div>}
    </footer>
  </>;
}

const keepState = () => undefined;

// The plan page of Signal's settings, once setup is complete. Changing the
// plan leaves Signal on or off as it is; that switch is on the General page.
export function SignalPlanSettings({ settings }: { settings: SignalSettings }) {
  const { billing, busy, choose, manage, status } = useBilling(keepState);
  const current = billing?.plan ?? null;
  const resets = billing?.resetsAt ? shortDate(new Date(billing.resetsAt)) : null;
  const others = billing?.plans.filter((plan) => plan.id !== current?.id) ?? [];
  const overagePrice = billing?.plans.find((plan) => plan.id === current?.id)?.overagePrice ?? null;
  const extra = billing?.overageAllowed ? Math.max(0, billing.used - billing.included) : 0;
  return <SettingsPage title="Plan" description="Only posted findings count. Findings past the included ones are billed per finding.">
    {status}
    {billing && !billing.enabled && <p className="signalNote">This deployment does not bill for Signal.</p>}
    {billing && settings.enabled && !canTurnOnSignal(billing) && <p className="signalError" role="alert">
      Signal has no plan, so it does not investigate. Choose a plan, or turn Signal off on the General page.
    </p>}
    {billing?.enabled && current && <SettingsGroup title="Current plan">
      <div className="signalSettingsCard signalCurrentPlan" aria-label="Current plan" role="group">
        <div className="signalCurrentPlan__summary">
          <div>
            <p><strong>{current.name}</strong> ${current.price} / month · {billing.overageAllowed
              ? `${billing.included} findings included${overagePrice === null ? "" : `, then ${dollars(overagePrice)} each`}`
              : `up to ${billing.included} findings`}</p>
            <p><strong>{billing.used} of {billing.included}</strong> findings used{extra > 0 ? ` · ${extra} extra` : ""}{resets ? ` · ${current.cancelsAtPeriodEnd ? "ends" : "resets"} ${resets}` : ""}</p>
          </div>
          {others.map((plan) => <Button key={plan.id} disabled={busy !== null} onClick={() => void choose(plan)}>Switch to {plan.name} (${plan.price})</Button>)}
        </div>
        <div className="signalMeter" role="meter" aria-label="Findings used this month" aria-valuemin={0} aria-valuemax={billing.included} aria-valuenow={Math.min(billing.used, billing.included)}>
          <span style={{ width: `${Math.min(100, billing.included ? billing.used / billing.included * 100 : 0)}%` }} />
        </div>
        {!billing.overageAllowed && billing.remaining < 1 && resets && !current.cancelsAtPeriodEnd && <p className="signalNote">Signal starts investigating again on {resets}.</p>}
      </div>
    </SettingsGroup>}
    {billing && onFreeFindings(billing) && <SettingsGroup title="Free findings">
      <FreeFindingsMeter billing={billing} />
    </SettingsGroup>}
    {billing?.enabled && !current && <SettingsGroup title="Choose a plan">
      {billing.included > 0 && !onFreeFindings(billing) && <p className="signalNote">{billing.used} of {billing.included} findings used this month{resets ? `. Resets on ${resets}` : ""}.</p>}
      <PlanCards billing={billing} disabled={busy !== null} choose={(plan) => void choose(plan)} />
    </SettingsGroup>}
    {billing?.enabled && current && <SettingsGroup title="Billing">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <SettingsRow label="Payment and invoices" description="Change the payment method, see invoices, or cancel the plan.">
          <Button disabled={busy !== null} onClick={() => void manage()}>Manage billing</Button>
        </SettingsRow>
      </div>
    </SettingsGroup>}
  </SettingsPage>;
}

function FreeFindingsMeter({ billing }: { billing: SignalBilling }) {
  const { count, used } = freeFindingsUsed(billing);
  return <div className="signalSettingsCard signalCurrentPlan" aria-label="Free findings" role="group">
    <p><strong>Free</strong> · {used} of {count} free findings used</p>
    <div className="signalMeter" role="meter" aria-label="Free findings used" aria-valuemin={0} aria-valuemax={count} aria-valuenow={used}>
      <span style={{ width: `${count ? used / count * 100 : 0}%` }} />
    </div>
    <p className="signalNote">{used < count
      ? "Choose a plan any time to keep getting full findings after the free ones."
      : "Your free findings are used. Signal still tells you what it finds, but you need a plan to read it."}</p>
  </div>;
}

// Whole dollars where the amount is whole, otherwise cents.
function dollars(amount: number) {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

function PlanStatus({ billing, settings, destinationChosen }: {
  billing: SignalBilling;
  settings: SignalSettings;
  destinationChosen: boolean;
}) {
  const resets = billing.resetsAt ? shortDate(new Date(billing.resetsAt)) : null;
  const where = findingsDestinationText(settings);
  const lines: string[] = [];
  if (onFreeFindings(billing)) {
    const { count, used } = freeFindingsUsed(billing);
    lines.push(`${used} of ${count} free findings used.`);
  } else if (billing.enabled && billing.included > 0) {
    const plan = billing.plan ? `${billing.plan.name} plan: ` : "";
    lines.push(`${plan}${billing.used} of ${billing.included} findings used this month.`);
    if (billing.plan?.cancelsAtPeriodEnd && resets) lines.push(`The plan ends on ${resets}.`);
    else if (!billing.overageAllowed && billing.remaining < 1 && resets) lines.push(`Signal starts investigating again on ${resets}.`);
    else if (resets) lines.push(`Resets on ${resets}.`);
  }
  if (!canTurnOnSignal(billing)) {
    if (settings.enabled) lines.push("Signal has no plan, so it does not investigate. Choose a plan or turn Signal off.");
    else if (!destinationChosen) lines.push("Choose where findings go before choosing a plan.");
  } else if (settings.enabled) {
    lines.push(where ? `Signal is on and sends findings to ${where}.` : "Signal is on but has nowhere to send findings. Choose where they go in Setup › Notifications.");
  } else {
    lines.push(!destinationChosen ? "Choose where findings go before turning Signal on."
      : where ? `Signal will send findings to ${where}.` : "Signal will send findings where you chose.");
  }
  if (lines.length === 0) return null;
  return <p className="signalNote">{lines.join(" ")}</p>;
}

// The plans on a locked finding's page. Choosing one opens the finding: at
// once with a card on file, or after checkout, which returns to it.
export function LockedFindingPlans({ findingId, onChosen }: { findingId: string; onChosen: () => void }) {
  const { billing, busy, choose, status } = useBilling(onChosen, `/signal/findings/${findingId}`);
  return <>
    {status}
    {billing?.enabled && <div className="signalLockedPlans">
      {billing.plans.map((plan) => <div className="signalLockedPlan" key={plan.id}>
        <div>
          <p><strong>{plan.name}</strong> <span>${plan.price} / month</span></p>
          <p>{plan.overagePrice === null
            ? `Up to ${plan.included} findings`
            : `${plan.included} findings included, then ${dollars(plan.overagePrice)} per finding`}</p>
        </div>
        <Button variant={plan.id === billing.plans.at(-1)?.id ? "primary" : "secondary"} disabled={busy !== null} onClick={() => void choose(plan)}>
          Choose {plan.name}
        </Button>
      </div>)}
    </div>}
  </>;
}
