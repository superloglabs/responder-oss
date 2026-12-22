import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { authClient } from "../auth-client";
import { type BillingAccount, fetchBillingAccount, openBillingPortal } from "../billing-account-api";
import {
  billingDate,
  cardDescription,
  invoiceAmount,
  invoiceDate,
  invoiceStatus,
  noInvoicesNote,
  telemetrySent,
} from "../billing-presentation";
import { SettingsShell } from "../components/settings-shell";
import { SpendChart } from "../components/spend-chart";
import { Button } from "../design-system";
import { useOrganizationCapabilities } from "../organization-capabilities";
import { usesAutomations } from "../primary-navigation";
import { cancelSignalPlan, canStartFreeFindings, onFreeFindings, resumeSignalPlan } from "../signal/model";
import { PlanCards } from "../signal/plan";
import { useSignalSetupState } from "../signal/setup-state";
import { SettingsPage, SettingsRow } from "../signal/shared";
import { dollars, failureMessage, freeFindingsUsed, useSignalBilling } from "../signal/use-billing";
import { useDocumentTitle } from "../use-document-title";
import {
  cancelTelemetryPlan,
  fetchTelemetryUsage,
  resumeTelemetryPlan,
  saveSpendLimit,
  startCardCheckout,
  type TelemetryUsage,
} from "../workspace-home-api";
import {
  formatBytes,
  formatDollars,
  freeWeek,
  freeWeekEnd,
  monthLabel,
  planSummary,
  recentMonths,
} from "../workspace-home-presentation";
import { AutomationBillingSection } from "./automation-billing";
import "../signal/signal.css";
import "./workspace-home.css";
import "./billing.css";

// Every plan of the workspace, and the card and invoices they share. A
// workspace sees the products it has.
export function BillingPage() {
  useDocumentTitle("Billing");
  const capabilities = useOrganizationCapabilities();
  const signal = capabilities.includes("signal");
  const telemetry = capabilities.includes("telemetry");
  const onboarding = capabilities.includes("onboarding");
  const automations = usesAutomations(capabilities);
  const [account, setAccount] = useState<BillingAccount | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    fetchBillingAccount().then(
      (loaded) => { if (current) setAccount(loaded); },
      (cause: unknown) => { if (current) setAccountError(failureMessage(cause, "Could not load your card and invoices.")); },
    );
    return () => { current = false; };
  }, []);
  // Members see the plans, and nothing can be changed until the answer
  // arrives. Without one the actions show, and the server refuses members.
  const checking = !account && accountError === null;
  const canManage = account?.canManage ?? !checking;

  return (
    <SettingsShell active="billing">
      <div className="signal billingPage">
        <SettingsPage description="Your plans, usage, card, and invoices." title="Billing">
          {signal ? <SignalSection canManage={canManage} checking={checking} /> : null}
          {telemetry ? <TelemetrySection canManage={canManage} /> : null}
          {!signal && !telemetry && onboarding ? (
            <p className="signalNote">Nothing to bill yet. Choose Signal or Telemetry to start.</p>
          ) : null}
        </SettingsPage>
      </div>
      {automations ? <AutomationBillingSection canManage={account?.canManage ?? true} /> : null}
      {signal || telemetry ? (
        <div className="signal billingPage">
          <PaymentSection account={account} error={accountError} signal={signal} telemetry={telemetry} />
        </div>
      ) : null}
    </SettingsShell>
  );
}

function Section({ action, children, description, title }: {
  action?: ReactNode;
  children: ReactNode;
  description?: string;
  title: string;
}) {
  return (
    <section aria-label={title} className="signalSettingsGroup">
      <div className="billingSection__head">
        <div><h3>{title}</h3>{description ? <p>{description}</p> : null}</div>
        {action}
      </div>
      {children}
    </section>
  );
}

// A row that ends or keeps a plan. Ending asks once more in place.
function CancelRow({ action, canceling, description, keepLabel, label, onCancel, onKeep }: {
  action: string;
  // Whether the plan is already set to end.
  canceling: boolean;
  description: string;
  keepLabel: string;
  label: string;
  onCancel: () => Promise<unknown>;
  onKeep: () => Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(change: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await change();
      setConfirming(false);
    } catch (cause) {
      setError(failureMessage(cause, "Could not change the plan."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsRow
      description={error ? <span className="signalError" role="alert">{error}</span> : description}
      label={canceling ? keepLabel : label}
    >
      {canceling ? (
        <Button disabled={busy} onClick={() => void run(onKeep)}>{busy ? "Saving…" : "Keep plan"}</Button>
      ) : confirming ? (
        <span className="signalRowActions">
          <Button disabled={busy} onClick={() => setConfirming(false)}>Keep it</Button>
          <Button disabled={busy} onClick={() => void run(onCancel)} variant="danger">{busy ? "Canceling…" : "Confirm cancellation"}</Button>
        </span>
      ) : (
        <Button className="billingCancel" onClick={() => setConfirming(true)}>{action}</Button>
      )}
    </SettingsRow>
  );
}

function Meter({ label, max, value }: { label: string; max: number; value: number }) {
  return (
    <div aria-label={label} aria-valuemax={max} aria-valuemin={0} aria-valuenow={Math.min(value, max)} className="signalMeter" role="meter">
      <span style={{ width: `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%` }} />
    </div>
  );
}

const keepState = () => undefined;

function SignalSection({ canManage, checking }: { canManage: boolean; checking: boolean }) {
  const { billing, busy, choose, reload, startFree, status } = useSignalBilling(keepState, "/settings/billing");
  const setup = useSignalSetupState(authClient.useSession().data?.session.activeOrganizationId, true);
  const title = "Signal";
  if (!billing) return <Section title={title}>{status}</Section>;
  if (!billing.enabled) {
    return <Section title={title}><p className="signalNote">This deployment does not bill for Signal.</p></Section>;
  }
  const plan = billing.plan;
  const ends = billing.resetsAt ? billingDate(billing.resetsAt) : null;

  if (plan) {
    const overage = billing.plans.find((candidate) => candidate.id === plan.id)?.overagePrice ?? null;
    const extra = billing.overageAllowed ? Math.max(0, billing.used - billing.included) : 0;
    const terms = billing.overageAllowed
      ? `${billing.included} findings included${overage === null ? "" : `, then ${dollars(overage)} each`}`
      : `up to ${billing.included} findings`;
    return (
      <Section description="Only posted findings count." title={title}>
        {status}
        <div className="signalSettingsCard billingCard">
          <div aria-label="Signal plan" className="billingPlan" role="group">
            <div className="signalCurrentPlan__summary">
              <div className="billingPlan__facts">
                <p><strong>{plan.name}</strong>${plan.price} / month · {terms}</p>
                <p>
                  <b>{billing.used} of {billing.included}</b> findings used
                  {extra > 0 ? ` · ${extra} extra` : ""}
                  {ends ? ` · ${plan.cancelsAtPeriodEnd ? "ends" : "renews"} ${ends}` : ""}
                </p>
              </div>
              {canManage ? billing.plans.filter((other) => other.id !== plan.id).map((other) => (
                <Button disabled={busy !== null} key={other.id} onClick={() => void choose(other)}>
                  {busy === other.id ? "Switching…" : `Switch to ${other.name} ($${other.price})`}
                </Button>
              )) : null}
            </div>
            <Meter label="Findings used this month" max={billing.included} value={billing.used} />
          </div>
          {canManage ? (
            <CancelRow
              action="Cancel plan"
              canceling={plan.cancelsAtPeriodEnd}
              description={plan.cancelsAtPeriodEnd
                ? `Signal ${plan.name} ends ${ends ?? "at the end of this month"}. Keep it to go on getting full findings.`
                : `Signal keeps posting full findings until ${ends ?? "the end of this month"}.`}
              keepLabel={`Keep Signal ${plan.name}`}
              label="Cancel Signal plan"
              onCancel={async () => { await cancelSignalPlan(); reload(); }}
              onKeep={async () => { await resumeSignalPlan(); reload(); }}
            />
          ) : null}
        </div>
      </Section>
    );
  }

  const free = onFreeFindings(billing);
  const { count, used } = freeFindingsUsed(billing);
  const startsFree = !free && canStartFreeFindings(billing);
  const description = free ? "After the free findings, you need a plan to read new ones."
    : startsFree ? `Your first ${count} findings are free.` : "Only posted findings count.";
  return (
    <Section description={description} title={title}>
      {status}
      {free ? (
        <div aria-label="Free findings" className="signalSettingsCard billingCard" role="group">
          <div className="billingPlan">
            <div className="billingPlan__facts">
              <p><strong>Free</strong>{count} findings · no time limit</p>
              <p><b>{used} of {count}</b> free findings used</p>
            </div>
            <Meter label="Free findings used" max={count} value={used} />
          </div>
        </div>
      ) : startsFree ? (
        <div className="signalSettingsCard signalSettingsCard--rows">
          <SettingsRow
            description={`${setup === "complete" ? "Add a card" : "Finish Signal's setup and add a card"} to get them. The card is charged only when you choose a plan.`}
            label={`${count} free findings`}
          >
            {setup !== "complete" ? <Link className="dsButton dsButton--secondary" to="/signal/setup/plan">Continue setup</Link>
              : canManage ? <Button disabled={busy !== null} onClick={() => void startFree()}>{busy === "free" ? "Opening…" : "Add card"}</Button> : null}
          </SettingsRow>
        </div>
      ) : billing.included > 0 ? (
        <p className="signalNote">{billing.used} of {billing.included} findings used this month{ends ? `. Resets ${ends}` : ""}.</p>
      ) : null}
      {canManage || checking
        ? <PlanCards billing={billing} choose={(chosen) => void choose(chosen)} disabled={checking || busy !== null} />
        : <p className="signalNote">Ask a workspace admin to choose a plan.</p>}
    </Section>
  );
}

const telemetrySignals = [
  { key: "logs", label: "Logs", opacity: 1 },
  { key: "traces", label: "Traces", opacity: 0.55 },
  { key: "metrics", label: "Metrics", opacity: 0.3 },
] as const;

function TelemetrySection({ canManage }: { canManage: boolean }) {
  const [months] = useState(() => recentMonths(new Date()));
  const [month, setMonth] = useState(months[0]!);
  const [usage, setUsage] = useState<TelemetryUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    fetchTelemetryUsage(month).then(
      (loaded) => { if (current) { setUsage(loaded); setError(null); } },
      (cause: unknown) => { if (current) setError(failureMessage(cause, "Could not load usage.")); },
    );
    return () => { current = false; };
  }, [month, reload]);

  const picker = (
    <select aria-label="Month" className="billingMonth" onChange={(event) => setMonth(event.target.value)} value={month}>
      {months.map((option) => <option key={option} value={option}>{monthLabel(option)}</option>)}
    </select>
  );
  return (
    <Section action={picker} description="Billed by the gigabytes you send." title="Telemetry">
      {error ? <p className="signalError" role="alert">{error}</p> : null}
      {usage?.summary.month === month ? (
        <TelemetryPlanCard
          canManage={canManage}
          currentMonth={months[0]!}
          onLimit={(spendLimitCents) => setUsage({ ...usage, spendLimitCents })}
          onPlanChanged={() => setReload((value) => value + 1)}
          usage={usage}
        />
      ) : error ? null : <p className="signalLoading" role="status">Loading…</p>}
    </Section>
  );
}

function TelemetryPlanCard({ canManage, currentMonth, onLimit, onPlanChanged, usage }: {
  canManage: boolean;
  currentMonth: string;
  onLimit: (cents: number | null) => void;
  onPlanChanged: () => void;
  usage: TelemetryUsage;
}) {
  const sent = telemetrySent(usage, currentMonth);
  const largest = Math.max(1, ...telemetrySignals.map((entry) => usage.summary.signals[entry.key].bytes));
  const plan = usage.account?.plan ?? null;
  const billed = usage.metered && usage.billingEnabled;
  const ends = plan?.status === "trialing" ? plan.trialEndsAt : plan?.currentPeriodEnd ?? null;
  const endsText = ends ? billingDate(ends) : "the end of this period";
  const cancelDescription = plan?.status === "canceling"
    ? `Telemetry is accepted until ${endsText}, then refused. Keep it to go on sending.`
    : plan?.status === "trialing"
      ? `Telemetry is accepted until the trial ends on ${endsText}, then refused.`
      : `Telemetry is accepted until ${endsText}, then refused. You pay for what you send until then.`;

  return (
    <div className="signalSettingsCard billingCard">
      <div aria-label="Telemetry usage" className="billingPlan" role="group">
        <div className="signalCurrentPlan__summary">
          <div className="billingPlan__facts">
            {billed
              ? <p><strong>Pay as you go</strong>${usage.pricePerGb} per GB of logs, traces, and metrics</p>
              : <p><strong>Not billed</strong>{usage.billingEnabled ? "This workspace isn't billed per GB." : "Billing is off in this deployment."}</p>}
            <p><b>{sent.amount}</b> {sent.detail}</p>
          </div>
          <p className="billingPlan__total">{formatDollars(usage.summary.telemetryCost)}</p>
        </div>
        {billed ? <TrialStatus canManage={canManage} usage={usage} /> : null}
        <SpendChart label="Spend" summary={usage.summary} />
      </div>
      <ul aria-label="What you sent" className="billingSignals">
        {telemetrySignals.map(({ key, label, opacity }) => {
          const entry = usage.summary.signals[key];
          return (
            <li key={key}>
              <strong>{label}</strong>
              <span className="billingSignals__bar"><span style={{ opacity, width: `${(entry.bytes / largest) * 100}%` }} /></span>
              <span className="billingSignals__bytes">{formatBytes(entry.bytes)}</span>
              <span className="billingSignals__cost">{formatDollars(entry.cost)}</span>
            </li>
          );
        })}
      </ul>
      <SpendLimitRow canManage={canManage} limitCents={usage.spendLimitCents} onSaved={onLimit} />
      {canManage && billed && plan && plan.status !== "none" ? (
        <CancelRow
          action="Cancel"
          canceling={plan.status === "canceling"}
          description={cancelDescription}
          keepLabel="Keep pay as you go"
          label="Cancel pay as you go"
          onCancel={async () => { await cancelTelemetryPlan(); onPlanChanged(); }}
          onKeep={async () => { await resumeTelemetryPlan(); onPlanChanged(); }}
        />
      ) : null}
    </div>
  );
}

// The free trial's days left, or how to start it.
function TrialStatus({ canManage, usage }: { canManage: boolean; usage: TelemetryUsage }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plan = usage.account?.plan ?? null;
  if (usage.accountUnavailable) {
    return <p className="signalError" role="alert">Billing couldn&apos;t be reached. Reload the page to try again.</p>;
  }
  if (plan?.status === "trialing" && plan.trialEndsAt) {
    const trial = planSummary(plan, usage.trialDays);
    return (
      <div className="billingTrial">
        <Meter label="Free trial used" max={100} value={Math.round((trial.progress ?? 0) * 100)} />
        <p><span><b>{trial.value}</b> in your free trial</span><span>Billing starts {billingDate(plan.trialEndsAt)}</span></p>
      </div>
    );
  }
  if (plan && plan.status !== "none") return null;

  const week = freeWeek(usage.cardlessEndsAt);
  const heading = !week ? `Start your ${usage.trialDays}-day free trial`
    : week.ended ? "Telemetry is paused" : `Free until ${freeWeekEnd(week)}`;
  const detail = !week ? "Superlog accepts your data as soon as the card is saved. We charge it only after the trial."
    : week.ended ? "Your free week ended, so data from your services is refused. Add a card to turn it back on."
      : "Add a card to keep sending after that.";
  async function addCard() {
    setOpening(true);
    setError(null);
    try {
      const { url } = await startCardCheckout();
      if (url) window.location.assign(url);
      else window.location.reload();
    } catch (cause) {
      setError(failureMessage(cause, "Could not open checkout."));
      setOpening(false);
    }
  }
  return (
    <div className="billingStart">
      <div>
        <strong>{heading}</strong>
        <p>{detail}</p>
        {error ? <p className="signalError" role="alert">{error}</p> : null}
      </div>
      {canManage ? (
        <Button disabled={opening} onClick={() => void addCard()} variant="primary">
          {opening ? "Opening…" : week ? "Add card" : "Add card and start trial"}
        </Button>
      ) : null}
    </div>
  );
}

function SpendLimitRow({ canManage, limitCents, onSaved }: {
  canManage: boolean;
  limitCents: number | null;
  onSaved: (cents: number | null) => void;
}) {
  // The amount being typed, while editing.
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function save(limit: number | null) {
    setSaving(true);
    setError(null);
    try {
      onSaved((await saveSpendLimit(limit)).spendLimitCents);
      setValue(null);
    } catch (cause) {
      setError(failureMessage(cause, "Could not save the limit."));
    } finally {
      setSaving(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const limit = Number(value);
    if (!Number.isFinite(limit) || limit <= 0) {
      setError("Enter a monthly limit in dollars.");
      return;
    }
    void save(limit);
  }
  const description = limitCents
    ? `${dollars(limitCents / 100)} a month. Owners and admins get an email at 80% and 100%.`
    : "None. Owners and admins get an email at 80% and 100% of a limit.";
  return (
    <SettingsRow
      description={error ? <span className="signalError" role="alert">{error}</span> : description}
      label="Spend limit"
    >
      {!canManage ? null : value === null ? (
        <span className="signalRowActions">
          {limitCents ? <Button disabled={saving} onClick={() => void save(null)}>Remove</Button> : null}
          <Button disabled={saving} onClick={() => { setError(null); setValue(limitCents ? String(limitCents / 100) : ""); }}>
            {limitCents ? "Change limit" : "Add limit"}
          </Button>
        </span>
      ) : (
        <form className="billingLimit" noValidate onSubmit={submit}>
          <input aria-label="Monthly limit in dollars" autoFocus inputMode="decimal" onChange={(event) => setValue(event.target.value)} placeholder="50" value={value} />
          <Button disabled={saving} onClick={() => { setValue(null); setError(null); }}>Cancel</Button>
          <Button disabled={saving} type="submit" variant="primary">{saving ? "Saving…" : "Save"}</Button>
        </form>
      )}
    </SettingsRow>
  );
}

function PaymentSection({ account: loaded, error, signal, telemetry }: {
  account: BillingAccount | null;
  error: string | null;
  signal: boolean;
  telemetry: boolean;
}) {
  const [opening, setOpening] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  // Nothing to pay where the deployment does not bill.
  if (loaded && !loaded.account) return null;
  async function manage() {
    setOpening(true);
    setPortalError(null);
    try {
      window.location.assign((await openBillingPortal()).url);
    } catch (cause) {
      setPortalError(failureMessage(cause, "Could not open billing."));
      setOpening(false);
    }
  }
  const account = loaded?.account;
  const description = signal && telemetry ? "One card for both. Each is invoiced on its own date." : undefined;
  if (!loaded || !account) {
    return (
      <Section description={description} title="Payment">
        {error ? <p className="signalError" role="alert">{error}</p> : <p className="signalLoading" role="status">Loading…</p>}
      </Section>
    );
  }
  return (
    <Section description={description} title="Payment">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <SettingsRow
          description={portalError ? <span className="signalError" role="alert">{portalError}</span> : cardDescription(account)}
          label="Card and billing details"
        >
          {loaded.canManage ? <Button disabled={opening} onClick={() => void manage()}>{opening ? "Opening…" : "Manage"}</Button> : null}
        </SettingsRow>
        {account.invoices.length === 0 ? (
          <SettingsRow description={noInvoicesNote({ signal, telemetry })} label="Invoices" />
        ) : (
          <div className="billingInvoices">
            <strong id="billing-invoices">Invoices</strong>
            <ul aria-labelledby="billing-invoices">
              {account.invoices.map((invoice) => (
                <li key={invoice.id}>
                  <span>{invoiceDate(invoice.createdAt)}</span>
                  <span className="billingInvoices__product">{invoice.product}</span>
                  <span className="billingInvoices__status">{invoiceStatus(invoice.status)}</span>
                  <b>{invoiceAmount(invoice)}</b>
                  {invoice.url ? (
                    <a aria-label={`View the ${invoice.product} invoice of ${invoiceDate(invoice.createdAt)}`} href={invoice.url} rel="noreferrer" target="_blank">View</a>
                  ) : <span />}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}
