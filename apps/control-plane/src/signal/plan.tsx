import { Button } from "../design-system";
import type { SignalBilling, SignalPlan } from "./model";
import { dollars, useSignalBilling } from "./use-billing";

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
