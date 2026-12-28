import { useEffect, useState } from "react";
import {
  type BillingSummary,
  limitNote,
  planDates,
  planEnd,
  planTerms,
  type UsageRow,
  usageRows,
} from "../automation-billing-presentation";
import { UsageChart } from "../components/usage-chart";
import { UsageChoiceGroup, UsageRangeControl } from "../components/usage-history-view";
import "../components/usage-history.css";
import { Button } from "../design-system";
import { SettingsRow } from "../signal/shared";
import { failureMessage } from "../signal/use-billing";
import {
  usageChart,
  usageMetricLabels,
  type UsageHistory,
  type UsageHistoryDays,
  type UsageMetric,
} from "../usage-history-presentation";
import { useUsageHistory } from "../use-usage-history";
import { CancelRow, Section } from "./billing-parts";

async function json<T>(url: string, fallback: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? fallback);
  return body;
}

function loadSummary(): Promise<BillingSummary> {
  return json("/api/billing", "Could not load usage.");
}

function loadUsage(days: UsageHistoryDays): Promise<UsageHistory> {
  return json(`/api/billing/usage?days=${days}`, "Could not load usage.");
}

function UsageRows({ rows }: { rows: UsageRow[] }) {
  return (
    <ul aria-label="Included usage" className="billingSignals billingSignals--usage">
      {rows.map((row) => (
        <li key={row.label}>
          <strong>{row.label}</strong>
          {row.included > 0 ? (
            <span
              aria-label={`${row.label} used`}
              aria-valuemax={row.included}
              aria-valuemin={0}
              aria-valuenow={Math.min(row.used, row.included)}
              aria-valuetext={row.text}
              className="billingSignals__bar"
              role="meter"
            >
              <span style={{ width: `${Math.min(100, (row.used / row.included) * 100)}%` }} />
            </span>
          ) : <span className="billingSignals__noBar" />}
          <span className="billingSignals__bytes">{row.text}</span>
          {row.cost ? <span className="billingSignals__cost">{row.cost}</span> : null}
        </li>
      ))}
    </ul>
  );
}

const usageMetricOptions = (["machineHours", "aiCharge"] as const).map((value) => ({
  label: usageMetricLabels[value],
  value,
}));

// Daily usage split by the automation or feature that used it. Left out for
// a workspace that used nothing in the range it opens with.
function UsageBySource() {
  const [days, setDays] = useState<UsageHistoryDays>(30);
  const [changed, setChanged] = useState(false);
  const [metric, setMetric] = useState<UsageMetric>("machineHours");
  const { error, history, loading } = useUsageHistory(loadUsage, days);
  if (!error && (!history || (!changed && history.points.length === 0))) return null;
  return (
    <div aria-busy={loading} aria-label="Usage by source" className="billingSources" role="group">
      <div className="billingSources__controls">
        <UsageChoiceGroup label="Metric" onChange={setMetric} options={usageMetricOptions} value={metric} />
        <UsageRangeControl onChange={(value) => { setChanged(true); setDays(value); }} value={days} />
      </div>
      {error ? <p className="signalError" role="alert">{error}</p> : null}
      {history && !error ? (
        <UsageChart
          chart={usageChart(history, metric)}
          label={`${usageMetricLabels[metric]} per day by source`}
          legend
          metric={metric}
        />
      ) : null}
    </div>
  );
}

// Plan and usage of automations and investigations, on the Billing page of
// workspaces that have them. Automation plans are no longer sold: a workspace
// that has one can keep or cancel it.
export function AutomationBillingSection({ canManage }: { canManage: boolean }) {
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    let current = true;
    loadSummary().then(
      (loaded) => { if (current) setSummary(loaded); },
      (cause: unknown) => { if (current) setError(failureMessage(cause, "Could not load usage.")); },
    );
    return () => { current = false; };
  }, []);

  async function startPayAsYouGo() {
    setOpening(true);
    setError(null);
    try {
      const { url } = await json<{ url: string }>("/api/billing/checkout", "Could not open checkout.", { method: "POST" });
      window.location.assign(url);
    } catch (cause) {
      setError(failureMessage(cause, "Could not open checkout."));
      setOpening(false);
    }
  }

  async function changePlan(planId: "free" | "resume") {
    await json("/api/billing/automations/plan", "Could not change the plan.", {
      body: JSON.stringify({ planId }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    setSummary(await loadSummary());
  }

  const title = "Automations";
  if (!summary) {
    return (
      <Section title={title}>
        {error ? <p className="signalError" role="alert">{error}</p> : <p className="signalLoading" role="status">Loading…</p>}
      </Section>
    );
  }
  if (!summary.enabled) {
    return <Section title={title}><p className="signalNote">This deployment does not bill for automations.</p></Section>;
  }

  const plan = summary.automations;
  const dates = plan ? planDates(plan) : null;
  return (
    <Section description="AI models and machine time your runs use." title={title}>
      {error ? <p className="signalError" role="alert">{error}</p> : null}
      <div className="signalSettingsCard billingCard">
        {plan ? (
          <div aria-label="Automations plan" className="billingPlan" role="group">
            <div className="billingPlan__facts">
              <p>
                <strong>{plan.runBilling ? plan.runBilling.planName ?? "Pay per run" : plan.planName}</strong>
                {planTerms(plan)}
              </p>
              <p>{dates ? `${dates}. ` : ""}{limitNote(plan)}</p>
              {plan.sandboxTimeBilled && plan.breakdown && !plan.runBilling ? (
                <p>{`Used so far: $${plan.breakdown.inference.toFixed(2)} on AI models, $${plan.breakdown.sandbox.toFixed(2)} on machine time.`}</p>
              ) : null}
              {!plan.configured ? <p className="signalError">Billing needs an Autumn secret key before usage can be shown.</p> : null}
            </div>
          </div>
        ) : null}
        <UsageRows rows={usageRows(summary)} />
        {plan ? <UsageBySource /> : null}
        {!summary.usageBased ? (
          <SettingsRow
            description={summary.payAsYouGo
              ? `On. $${summary.overagePrice.toFixed(2)} for each investigation past the ${summary.included} included.`
              : `Off. Turned on, each investigation past the ${summary.included} included is $${summary.overagePrice.toFixed(2)}.`}
            label="Pay as you go for investigations"
          >
            {canManage && !summary.payAsYouGo ? (
              <Button disabled={opening || !summary.configured} onClick={() => void startPayAsYouGo()}>
                {opening ? "Opening…" : "Turn on"}
              </Button>
            ) : null}
          </SettingsRow>
        ) : null}
        {canManage && plan?.paid ? (
          <CancelRow
            action="Cancel plan"
            canceling={plan.cancelsAtPeriodEnd}
            description={plan.cancelsAtPeriodEnd
              ? `Automations ${plan.planName} ends ${planEnd(plan)}, then the workspace moves to Free.`
              : "The workspace moves to Free after this billing period. This plan is no longer sold, so you can't buy it again."}
            keepLabel={`Keep Automations ${plan.planName}`}
            label="Cancel Automations plan"
            onCancel={() => changePlan("free")}
            onKeep={() => changePlan("resume")}
          />
        ) : null}
      </div>
    </Section>
  );
}
