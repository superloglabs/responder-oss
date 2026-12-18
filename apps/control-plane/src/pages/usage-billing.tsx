import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { AppShell } from "../components/app-shell";
import { SpendChart } from "../components/spend-chart";
import { useOrganizationCapabilities } from "../organization-capabilities";
import { fetchSignalBilling, onFreeFindings, type SignalBilling } from "../signal/model";
import { useDocumentTitle } from "../use-document-title";
import {
  cancelTelemetryPlan,
  fetchTelemetryUsage,
  openTelemetryBillingPortal,
  resumeTelemetryPlan,
  saveSpendLimit,
  type TelemetryUsage,
} from "../workspace-home-api";
import {
  cardLabel,
  formatBytes,
  formatDollars,
  monthLabel,
  planSummary,
  recentMonths,
} from "../workspace-home-presentation";
import "./workspace-home.css";

const signals = [
  { key: "logs", label: "Logs", opacity: 1 },
  { key: "traces", label: "Traces", opacity: .6 },
  { key: "metrics", label: "Metrics", opacity: .35 },
] as const;

function Breakdown({ usage }: { usage: TelemetryUsage }) {
  const { summary } = usage;
  const largest = Math.max(1, ...signals.map((signal) => summary.signals[signal.key].bytes));
  return (
    <section aria-labelledby="usage-sent" className="usageBreakdown">
      <div className="usageBreakdown__head">
        <div>
          <h2 id="usage-sent">What you sent</h2>
          <p>{formatBytes(summary.totalBytes)} in {monthLabel(summary.month).split(" ")[0]}, measured uncompressed, at ${usage.pricePerGb} per GB</p>
        </div>
      </div>
      <ul className="usageTable">
        {signals.map((signal) => {
          const entry = summary.signals[signal.key];
          return (
            <li key={signal.key}>
              <span className="usageTable__name">{signal.label}</span>
              <span className="usageTable__bar"><span style={{ opacity: signal.opacity, width: `${(entry.bytes / largest) * 100}%` }} /></span>
              <span className="usageTable__bytes">{formatBytes(entry.bytes)}</span>
              <span className="usageTable__cost">{formatDollars(entry.cost)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const limitInput = (cents: number | null) => (cents ? String(cents / 100) : "");

function SpendLimit({ usage, onSaved }: { usage: TelemetryUsage; onSaved: (cents: number | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(limitInput(usage.spendLimitCents));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function save(dollars: number | null) {
    setSaving(true);
    setError(null);
    try {
      const saved = await saveSpendLimit(dollars);
      onSaved(saved.spendLimitCents);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the limit");
    } finally {
      setSaving(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const dollars = Number(value);
    if (!Number.isFinite(dollars) || dollars <= 0) {
      setError("Enter a monthly limit in dollars");
      return;
    }
    void save(dollars);
  }
  const limit = usage.spendLimitCents;
  return (
    <section aria-labelledby="usage-limit" className="homeRail__section homeRail__section--ruled">
      <div className="homeSection__head">
        <div>
          <h2 id="usage-limit">Spend limit</h2>
          <p>{limit ? `${formatDollars(limit / 100)} a month. Owners and admins get an email at 80% and 100%.` : "None. Owners and admins get an email at 80% and 100%."}</p>
        </div>
      </div>
      {usage.canManage ? (
        editing ? (
          <form className="usageLimitForm" onSubmit={submit}>
            <input aria-label="Monthly limit in dollars" autoFocus inputMode="decimal" min="0.01" onChange={(event) => setValue(event.target.value)} placeholder="50" step="0.01" type="number" value={value} />
            <button className="homeButton" disabled={saving} type="submit">{saving ? "Saving…" : "Save"}</button>
            <button className="homeButton" disabled={saving} onClick={() => setEditing(false)} type="button">Cancel</button>
          </form>
        ) : (
          <div className="usageLimitForm">
            <button className="homeButton homeButton--block" onClick={() => { setValue(limitInput(limit)); setError(null); setEditing(true); }} type="button">{limit ? "Change limit" : "Add limit"}</button>
            {limit ? <button className="homeButton" disabled={saving} onClick={() => void save(null)} type="button">Remove</button> : null}
          </div>
        )
      ) : null}
      {error ? <p className="homeError" role="alert">{error}</p> : null}
    </section>
  );
}

function Billing({ usage }: { usage: TelemetryUsage }) {
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const card = cardLabel(usage.account?.card ?? null);
  const invoices = usage.account?.invoices ?? [];
  async function manage() {
    setOpening(true);
    setError(null);
    try {
      window.location.assign((await openTelemetryBillingPortal()).url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open billing");
      setOpening(false);
    }
  }
  return (
    <section aria-labelledby="usage-billing" className="homeRail__section homeRail__section--ruled">
      <h2 id="usage-billing">Billing</h2>
      <div>
        <div className="usageRow"><span>Card</span><span className={card ? undefined : "usageMuted"}>{card ?? "None yet"}</span></div>
        {invoices.length === 0 ? (
          <div className="usageRow"><span>Invoices</span><span className="usageMuted">None yet</span></div>
        ) : invoices.slice(0, 3).map((invoice) => (
          <div className="usageRow" key={invoice.id}>
            <span>{new Date(invoice.createdAt).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" })}</span>
            {invoice.url ? <a href={invoice.url} rel="noreferrer" target="_blank">{formatDollars(invoice.total)}</a> : <span>{formatDollars(invoice.total)}</span>}
          </div>
        ))}
        {usage.canManage && usage.billingEnabled ? (
          <div className="usageRow">
            <span>Card, invoices, tax ID</span>
            <button className="homeButton" disabled={opening} onClick={() => void manage()} type="button">{opening ? "Opening…" : "Manage"}</button>
          </div>
        ) : null}
      </div>
      {error ? <p className="homeError" role="alert">{error}</p> : null}
    </section>
  );
}

function Cancel({ usage, onChanged }: { usage: TelemetryUsage; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = usage.account?.plan.status;
  if (!usage.canManage || !usage.billingEnabled || !status || status === "none") return null;
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setConfirming(false);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not change the plan");
    } finally {
      setBusy(false);
    }
  }
  if (status === "canceling") {
    return (
      <div className="homeRail__section">
        <button className="homeLink" disabled={busy} onClick={() => void run(resumeTelemetryPlan)} type="button">Keep pay as you go</button>
        {error ? <p className="homeError" role="alert">{error}</p> : null}
      </div>
    );
  }
  return (
    <div className="homeRail__section">
      {confirming ? (
        <div className="usageConfirm">
          <p>Telemetry is accepted until the end of this {status === "trialing" ? "trial" : "billing period"}, then refused. You pay for what was sent until then.</p>
          <div>
            <button className="homeButton homeButton--danger" disabled={busy} onClick={() => void run(cancelTelemetryPlan)} type="button">{busy ? "Canceling…" : "Cancel pay as you go"}</button>
            <button className="homeButton" disabled={busy} onClick={() => setConfirming(false)} type="button">Keep it</button>
          </div>
        </div>
      ) : (
        <button className="homeLink homeLink--danger" onClick={() => setConfirming(true)} type="button">Cancel pay as you go</button>
      )}
      {error ? <p className="homeError" role="alert">{error}</p> : null}
    </div>
  );
}

export function UsageBillingPage() {
  useDocumentTitle("Usage and billing");
  const capabilities = useOrganizationCapabilities();
  const signal = capabilities.includes("signal");
  const [now] = useState(() => new Date());
  const months = recentMonths(now);
  const [month, setMonth] = useState(months[0]!);
  const [usage, setUsage] = useState<TelemetryUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [signalBilling, setSignalBilling] = useState<SignalBilling | null>(null);
  const [signalError, setSignalError] = useState(false);

  useEffect(() => {
    let current = true;
    fetchTelemetryUsage(month).then(
      (value) => { if (current) { setUsage(value); setError(null); } },
      (cause: unknown) => { if (current) setError(cause instanceof Error ? cause.message : "Could not load usage"); },
    );
    return () => { current = false; };
  }, [month, reload]);

  useEffect(() => {
    if (!signal) return;
    let current = true;
    fetchSignalBilling().then(
      (value) => { if (current) { setSignalBilling(value); setSignalError(false); } },
      () => { if (current) setSignalError(true); },
    );
    return () => { current = false; };
  }, [signal]);

  const plan = usage ? planSummary(usage.accountUnavailable ? "unavailable" : usage.account?.plan ?? null, usage.trialDays) : null;
  const trialing = usage?.account?.plan.status === "trialing";
  const currentMonth = usage?.summary.month === months[0];

  return (
    <AppShell active="usage-billing" redesigned wide>
      <div className="home">
        <div className="home__main">
          <section aria-labelledby="usage-total" className="homeSpend">
            <div className="homeSpend__head">
              <div>
                <p className="homeSpend__total" id="usage-total">{usage ? formatDollars(usage.summary.telemetryCost) : "—"}</p>
                <p className="homeSpend__label">
                  Telemetry in {monthLabel(month).split(" ")[0]}
                  {trialing && currentMonth ? <> <span>·</span> not charged, you're in your free trial</> : null}
                  {usage && !usage.metered ? <> <span>·</span> this workspace isn't billed per GB</> : null}
                </p>
              </div>
              <label className="usageMonth">
                <span className="srOnly">Month</span>
                <select onChange={(event) => setMonth(event.target.value)} value={month}>
                  {months.map((option) => <option key={option} value={option}>{monthLabel(option)}</option>)}
                </select>
              </label>
            </div>
            {usage ? <SpendChart summary={usage.summary} /> : <div className="spendChart spendChart--loading" />}
            {error ? <p className="homeError" role="alert">{error}</p> : null}
          </section>
          {usage ? <Breakdown usage={usage} /> : null}
        </div>

        <aside aria-label="Plan and billing" className="home__rail">
          {usage && plan ? (
            <section aria-labelledby="usage-plan" className="usagePlan">
              <div className="usagePlan__head">
                <h2 id="usage-plan">Pay as you go</h2>
                <p>${usage.pricePerGb} per GB of logs, traces, and metrics</p>
              </div>
              {usage.metered && usage.billingEnabled ? (
                <div>
                  <div className="homeCard__lead"><span>{plan.label}</span><strong>{plan.value}</strong></div>
                  {plan.progress !== null ? <div className="homeMeter" role="presentation"><span style={{ width: `${plan.progress * 100}%` }} /></div> : null}
                  <p className="usagePlan__note">{plan.note}</p>
                  {usage.account?.plan.status === "none" ? <Link className="homeButton homeButton--block" to="/telemetry/trial">Start the trial</Link> : null}
                </div>
              ) : (
                <p className="usagePlan__note">{usage.billingEnabled ? "This workspace isn't billed per GB." : "Billing is off in this deployment."}</p>
              )}
            </section>
          ) : null}
          {usage ? <SpendLimit onSaved={(cents) => setUsage({ ...usage, spendLimitCents: cents })} usage={usage} /> : null}
          {usage?.metered && usage.billingEnabled ? <Billing usage={usage} /> : null}
          {signal ? (
            <section aria-labelledby="usage-signal" className="homeRail__section homeRail__section--ruled">
              <div className="homeSection__head">
                <div>
                  <h2 id="usage-signal">Signal</h2>
                  <p>{signalBilling?.plan
                    ? `${signalBilling.plan.name}, ${formatDollars(signalBilling.plan.price)} a month`
                    : signalBilling && onFreeFindings(signalBilling)
                      ? `Free findings, ${Math.min(signalBilling.used, signalBilling.freeFindings?.count ?? 0)} of ${signalBilling.freeFindings?.count ?? 0} used. From $100 a month after.`
                      : signalBilling ? "Off. From $100 a month." : signalError ? "Couldn't load the plan. Reload the page to try again." : "Loading…"}</p>
                </div>
                {signalBilling ? <Link className="homeLink" to="/signal/setup/plan">{signalBilling.plan ? "Change" : "See plans"}</Link> : null}
              </div>
            </section>
          ) : null}
          {usage ? <Cancel onChanged={() => setReload((value) => value + 1)} usage={usage} /> : null}
        </aside>
      </div>
    </AppShell>
  );
}
