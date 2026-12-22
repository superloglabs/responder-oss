import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../design-system";
import {
  canStartFreeFindings,
  canTurnOnSignal,
  findingsDestinationText,
  onFreeFindings,
  shortDate,
  type SignalBilling,
  type SignalPlan,
  type SignalSettings,
} from "./model";
import { dollars, freeFindingsUsed, useSignalBilling } from "./use-billing";

export function PlanCards({ billing, disabled, choose }: { billing: SignalBilling; disabled: boolean; choose: (plan: SignalPlan) => void }) {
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

// The step's heading and what it says, from where the workspace is.
function planStepIntro(billing: SignalBilling, choosingPlan: boolean) {
  if (canStartFreeFindings(billing) && !choosingPlan) {
    const { count } = freeFindingsUsed(billing);
    return {
      heading: `Start with ${count} free findings`,
      description: `Add a card to turn Signal on. Your first ${count} findings are free. We charge the card only when you choose a plan.`,
    };
  }
  if (onFreeFindings(billing)) {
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
  // Back from saving a card or paying, Signal is about to turn on, so the
  // plans don't show again on the way to findings.
  const [searchParams] = useSearchParams();
  const [turningOn, setTurningOn] = useState(() =>
    turnOnAfterCheckout && (searchParams.get("checkout") === "success" || searchParams.get("card") === "added"));
  const onChosen = useCallback(() => {
    if (!turnOnAfterCheckout) return;
    setTurningOn(true);
    void onTurnOn().finally(() => setTurningOn(false));
  }, [turnOnAfterCheckout, onTurnOn]);
  const { billing, busy, choose, failed, startFree, manage, status } = useSignalBilling(onChosen);
  const [choosingPlan, setChoosingPlan] = useState(false);
  const current = billing?.plan ?? null;
  const ready = billing ? canTurnOnSignal(billing) : false;
  const offerFree = billing ? canStartFreeFindings(billing) && !choosingPlan : false;
  // Free findings or plans: not known until billing loads.
  const intro = billing ? planStepIntro(billing, choosingPlan) : null;

  if (turningOn && !failed) return <p className="signalLoading" role="status">Turning Signal on…</p>;

  return <>
    {intro && <div className="signalIntro"><h2>{intro.heading}</h2><p>{intro.description}</p></div>}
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
    lines.push(where ? `Signal is on and sends findings to ${where}.` : "Signal is on but has nowhere to send findings. Choose where they go in Settings › Notifications.");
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
  const { billing, busy, choose, status } = useSignalBilling(onChosen, `/signal/findings/${findingId}`);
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
