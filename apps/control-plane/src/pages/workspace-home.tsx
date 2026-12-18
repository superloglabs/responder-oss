import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchAlerts, fetchAlertSlackChannels, type TelemetryAlertSlackChannel, type TelemetryAlertSummary } from "../alerts-api";
import { AppShell } from "../components/app-shell";
import { CopyPromptButton } from "../components/copy-prompt-button";
import { DetailsLink, HomeCard, HomeRows, SpendChart } from "../components/spend-chart";
import { fetchErrorIssues, type ErrorIssueListItem } from "../error-issues-api";
import { useOrganizationCapabilities } from "../organization-capabilities";
import { fetchFindings, fetchSignalBilling, onFreeFindings, type SignalBilling, type SignalFindingSummary } from "../signal/model";
import { useDocumentTitle } from "../use-document-title";
import {
  dismissSetup,
  fetchTelemetryUsage,
  startCardCheckout,
  fetchWorkspaceHome,
  type TelemetryUsage,
  type WorkspaceHome,
} from "../workspace-home-api";
import {
  cardLabel,
  cardStep,
  formatBytes,
  freeWeek as freeWeekFrom,
  freeWeekEnd,
  freeWeekPlan,
  formatDollars,
  newErrorDays,
  planSummary,
  setupSteps,
  shortAge,
  timeAgo,
  type FreeWeek,
  type SetupStepId,
} from "../workspace-home-presentation";
import "./workspace-home.css";

type Loaded<T> = { error?: string; value?: T };

function useLoaded<T>(load: (() => Promise<T>) | null, deps: unknown[] = []): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({});
  useEffect(() => {
    if (!load) return;
    let current = true;
    load().then(
      (value) => { if (current) setState({ value }); },
      (error: unknown) => { if (current) setState({ error: error instanceof Error ? error.message : "Could not load" }); },
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

function agentPrompt(step: SetupStepId): string {
  const guide = `${window.location.origin}/setup.md`;
  if (step === "dashboard") return `Build Superlog dashboards for every service in this project. Follow ${guide}, step 4.`;
  if (step === "alert") return `Add Superlog alerts for every fault in this project a person or an agent should look at. Follow ${guide}, step 4.`;
  if (step === "production") return `Send this project's telemetry to Superlog from every deploy environment: set the OTEL_EXPORTER_OTLP_* variables there, with a separate ingest key per environment. Follow ${guide}, step 6.`;
  return `Set up Superlog in this project: follow ${guide}`;
}

function StepActions({ step }: { step: SetupStepId }) {
  const copy = (label: string) => <CopyPromptButton className="homeStep__action" label={label} prompt={() => agentPrompt(step)} />;
  if (step === "send") return <>{copy("Copy the setup prompt")}<Link className="homeStep__action" to="/telemetry/setup">Connect a platform</Link></>;
  if (step === "dashboard") return <>{copy("Ask your agent to build them")}<Link className="homeStep__action" to="/dashboards">Create one</Link></>;
  if (step === "alert") return <>{copy("Ask your agent to add them")}<Link className="homeStep__action" to="/alerts/new">Create one</Link></>;
  if (step === "slack") return <Link className="homeStep__action" to="/settings">Connect Slack</Link>;
  return <><Link className="homeStep__action" to="/telemetry/setup/opentelemetry">Copy the settings</Link>{copy("Ask your agent to do it")}</>;
}

// The free week, which turns to ended when it runs out while the page is
// open, as ingest stops accepting telemetry then.
function useFreeWeek(cardlessEndsAt: string | null | undefined): FreeWeek | null {
  const [now, setNow] = useState(() => Date.now());
  const week = freeWeekFrom(cardlessEndsAt, now);
  const endsIn = week && !week.ended ? week.endsAt - now : null;
  useEffect(() => {
    // Timers past about 24 days fire at once, so longer waits are skipped.
    if (endsIn === null || endsIn > 2 ** 31 - 1) return;
    const timer = window.setTimeout(() => setNow(Date.now()), endsIn + 1_000);
    return () => window.clearTimeout(timer);
  }, [endsIn]);
  return week;
}

// Opens checkout for a card. Only owners and admins can add one.
function useCardCheckout() {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function open() {
    setError(null);
    setOpening(true);
    try {
      const { url } = await startCardCheckout();
      if (url) {
        window.location.assign(url);
        return;
      }
      window.location.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't open checkout");
      setOpening(false);
    }
  }
  return { error, open, opening };
}

type CardPrompt = { canManage: boolean; pricePerGb: number; week: FreeWeek };

// The first step while a Freebuff workspace has no card. It can't be
// dismissed, since telemetry stops without it.
function CardSetup({ card, facts }: { card: CardPrompt; facts: WorkspaceHome["setup"]["facts"] }) {
  const checkout = useCardCheckout();
  const progress = facts ? setupSteps(facts) : null;
  const done = progress?.done ?? 0;
  const total = (progress?.steps.length ?? 0) + 1;
  const step = cardStep(card.week, card.pricePerGb);
  return (
    <section aria-labelledby="home-setup" className="homeRail__section">
      <div className="homeSection__head">
        <div><h2 id="home-setup">Set up</h2><p>{done} of {total} done</p></div>
      </div>
      <div className="homeStep">
        <p className="homeStep__title">Step {done + 1} <span>·</span> {step.title}</p>
        <p className="homeStep__detail">{step.detail}</p>
        <div className="homeStep__actions">
          {card.canManage ? (
            <button className="homeStep__action" disabled={checkout.opening} onClick={() => void checkout.open()} type="button">
              {checkout.opening ? "Opening checkout…" : "Add card"}
            </button>
          ) : <p className="homeStep__note">Ask a workspace owner or admin to add a card.</p>}
        </div>
        {checkout.error ? <p className="homeStep__note" role="alert">{checkout.error}</p> : null}
      </div>
    </section>
  );
}

// The red line along the top of the sheet once the free week has ended.
function PausedAlert({ card }: { card: CardPrompt }) {
  const checkout = useCardCheckout();
  return (
    <div className="sheetAlert" role="alert">
      <p><strong>Telemetry is paused.</strong> Your free week ended on {freeWeekEnd(card.week)}, so data from your services is refused.</p>
      {card.canManage ? (
        <button className="sheetAlert__action" disabled={checkout.opening} onClick={() => void checkout.open()} type="button">
          {checkout.opening ? "Opening checkout…" : "Add card"}
        </button>
      ) : <p className="sheetAlert__note">Ask a workspace owner or admin to add a card.</p>}
      {checkout.error ? <p className="sheetAlert__note">{checkout.error}</p> : null}
    </div>
  );
}

function Setup({ home, onDismiss }: { home: WorkspaceHome; onDismiss: () => void }) {
  if (home.setup.dismissed || !home.setup.facts) return null;
  const progress = setupSteps(home.setup.facts);
  if (!progress.next) return null;
  return (
    <section aria-labelledby="home-setup" className="homeRail__section">
      <div className="homeSection__head">
        <div><h2 id="home-setup">Set up</h2><p>{progress.done} of {progress.steps.length} done</p></div>
      </div>
      <div className="homeStep">
        <p className="homeStep__title">Step {progress.next.number} <span>·</span> {progress.next.title}</p>
        <p className="homeStep__detail">{progress.next.detail}</p>
        <div className="homeStep__actions"><StepActions step={progress.next.id} /></div>
      </div>
      <button className="homeButton homeButton--block" onClick={onDismiss} type="button">Dismiss</button>
    </section>
  );
}

// What a rail section says while its data loads or after it failed.
function loadState<T>(loaded: Loaded<T>, what: string): string | null {
  if (loaded.error) return `Couldn't load ${what}`;
  if (loaded.value === undefined) return "Loading…";
  return null;
}

function NewErrors({ loaded }: { loaded: Loaded<{ issues: ErrorIssueListItem[] } | null> }) {
  const issues = loaded.value?.issues ?? [];
  const state = loadState(loaded, "errors");
  const now = new Date();
  const days = newErrorDays(issues, now, 34);
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const recent = issues.filter((issue) => Date.parse(issue.firstSeenAt) >= weekAgo);
  const latest = [...recent].sort((a, b) => Date.parse(b.firstSeenAt) - Date.parse(a.firstSeenAt)).slice(0, 2);
  const peak = Math.max(1, ...days);
  return (
    <section aria-labelledby="home-errors" className="homeRail__section homeRail__section--ruled">
      <div className="homeSection__head">
        <div><h2 id="home-errors">New errors</h2><p>{state ?? (recent.length === 0 ? "None in the last 7 days" : `${recent.length} in the last 7 days`)}</p></div>
        <DetailsLink to="/errors" />
      </div>
      {loaded.error ? <p className="homeError" role="alert">{loaded.error}</p> : null}
      <div aria-label={`New errors per day for the last ${days.length} days`} className="homeBars" role="img">
        {days.map((count, index) => (
          <span className={count > 0 ? "isActive" : undefined} key={index} style={count > 0 ? { height: `${Math.max(25, (count / peak) * 100)}%` } : undefined} />
        ))}
      </div>
      {latest.length > 0 ? (
        <ul className="homeList">
          {latest.map((issue) => (
            <li key={issue.id}>
              <Link to={`/errors/${issue.id}`}>
                <i className="homeDot homeDot--error" />
                <span className="homeList__title">{issue.title}</span>
                <span className="homeList__meta">{issue.service ?? "unknown"} · {shortAge(issue.firstSeenAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Alerts({ channels, loaded }: { channels: TelemetryAlertSlackChannel[]; loaded: Loaded<TelemetryAlertSummary[] | null> }) {
  const alerts = loaded.value ?? [];
  const state = loadState(loaded, "alerts");
  const firing = alerts.filter((alert) => alert.enabled && alert.firingGroups > 0).length;
  const watching = alerts.filter((alert) => alert.enabled).length;
  const channelIds = [...new Set(alerts.map((alert) => alert.slack?.channelId).filter((id): id is string => Boolean(id)))];
  const channelNames = channelIds.map((id) => channels.find((channel) => channel.channelId === id)?.name).filter(Boolean);
  const summary = state ?? (alerts.length === 0
    ? "None yet"
    : [`${watching} watching`, firing > 0 ? `${firing} firing` : "all OK", ...(channelNames.length > 0 ? [`#${channelNames[0]}${channelNames.length > 1 ? ` and ${channelNames.length - 1} more` : ""}`] : [])].join(" · "));
  return (
    <section aria-labelledby="home-alerts" className="homeRail__section homeRail__section--ruled">
      <div className="homeSection__head">
        <div><h2 id="home-alerts">Alerts</h2><p>{summary}</p></div>
        <DetailsLink to="/alerts" />
      </div>
      {loaded.error ? <p className="homeError" role="alert">{loaded.error}</p> : null}
      {alerts.length > 0 ? (
        <ul className="homeList">
          {[...alerts].sort((a, b) => b.firingGroups - a.firingGroups).slice(0, 4).map((alert) => (
            <li key={alert.id}>
              <Link to={`/alerts/${alert.id}`}>
                <i className={`homeDot ${!alert.enabled ? "homeDot--off" : alert.firingGroups > 0 ? "homeDot--error" : "homeDot--ok"}`} />
                <span className="homeList__title">{alert.name}</span>
                <span className="homeList__meta">{!alert.enabled ? "Off" : alert.firingGroups > 0 ? "Firing" : "OK"}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

// Findings Home reads to count those waiting for review.
const FINDINGS_READ = 100;

function SignalCard({ billing: loaded, findings: findingsLoad }: {
  // A null value is a workspace without Signal.
  billing: Loaded<SignalBilling | null>;
  findings: Loaded<{ findings: SignalFindingSummary[]; total: number }>;
}) {
  const billing = loaded.value;
  if (billing === undefined) {
    return (
      <HomeCard subtitle={loaded.error ? "Couldn't load" : "Loading…"} title="Signal" to="/signal/findings">
        {loaded.error ? <p className="homeError" role="alert">{loaded.error}</p> : <div />}
      </HomeCard>
    );
  }
  // On its free findings, the workspace has no plan but Signal is on.
  const free = billing ? onFreeFindings(billing) : false;
  if (!billing || (!billing.plan && !free)) {
    return (
      <HomeCard subtitle="Off" title="Signal" to="/signal/setup">
        <div className="homeCard__empty">
          <span className="homeCard__emptyIcon" aria-hidden="true">
            <svg fill="none" height="14" viewBox="0 0 24 24" width="14"><path d="M5 21V5m0 0c5-5 9 5 14 0v11c-5 5-9-5-14 0" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" /></svg>
          </span>
          <strong>Investigate new errors</strong>
          <span>Signal finds the cause of new errors in your telemetry and posts it to Slack.</span>
        </div>
      </HomeCard>
    );
  }
  const findings = findingsLoad.value;
  const findingsState = findingsLoad.error ? "Couldn't load" : findings ? null : "Loading…";
  const list = findings?.findings ?? [];
  const waiting = list.filter((finding) => finding.status === "new").length;
  // Past the findings read, the count is a lower bound.
  const more = findings !== undefined && findings.total > list.length;
  const latest = list[0];
  const included = free ? billing.freeFindings?.count ?? 0 : billing.included;
  const usedCount = free ? Math.min(billing.used, included) : billing.used;
  const used = Math.min(1, included > 0 ? usedCount / included : 0);
  return (
    <HomeCard subtitle={billing.plan?.name ?? "Free"} title="Signal" to="/signal/findings">
      <div className="homeCard__body">
        <p className="homeCard__figure">{usedCount} <span>of {included} {free ? "free findings" : "findings"}</span></p>
        <div className="homeMeter" role="presentation"><span style={{ width: `${used * 100}%` }} /></div>
        <HomeRows rows={[
          { label: "Waiting for review", value: findingsState ?? `${waiting}${more ? "+" : ""}` },
          { label: "Latest", value: findingsState ?? (latest ? timeAgo(latest.postedAt) : "None yet") },
        ]} />
        {findingsLoad.error ? <p className="homeError" role="alert">{findingsLoad.error}</p> : null}
      </div>
    </HomeCard>
  );
}

function BillingCard({ error, signalPrice, usage, week }: {
  error: string | undefined;
  signalPrice: number | null;
  usage: TelemetryUsage | undefined;
  week: FreeWeek | null;
}) {
  if (!usage) {
    return (
      <HomeCard subtitle={error ? "Couldn't load" : "Loading…"} title="Billing" to="/settings/usage">
        {error ? <p className="homeError" role="alert">{error}</p> : <div />}
      </HomeCard>
    );
  }
  const plan = week
    ? freeWeekPlan(week)
    : planSummary(usage.accountUnavailable ? "unavailable" : usage.account?.plan ?? null, usage.trialDays);
  const rate = signalPrice ? `$${signalPrice}/mo + $${usage.pricePerGb}/GB` : `$${usage.pricePerGb} per GB`;
  const card = cardLabel(usage.account?.card ?? null);
  const billed = usage.metered && usage.billingEnabled;
  return (
    <HomeCard subtitle={usage.metered ? "Pay as you go" : "Not billed per GB"} title="Billing" to="/settings/usage">
      <div className="homeCard__body">
        {billed ? (
          <div className="homeCard__lead"><span>{plan.label}</span><strong>{plan.value}</strong></div>
        ) : null}
        <HomeRows rows={[
          { label: billed && (plan.label === "Free trial" || (week && !week.ended)) ? "Then" : "Rate", value: rate },
          ...(card ? [{ label: "Card", value: card }] : week ? [{ label: "Card", value: "Not added" }] : []),
        ]} />
        <p className="homeCard__note">
          {usage.spendLimitCents ? <>Limit {formatDollars(usage.spendLimitCents / 100)} a month</> : <>No spend limit <span>·</span> <u>Add limit</u></>}
        </p>
      </div>
    </HomeCard>
  );
}

export function WorkspaceHomePage() {
  useDocumentTitle("Home");
  const capabilities = useOrganizationCapabilities();
  const signal = capabilities.includes("signal");
  const [dismissed, setDismissed] = useState(false);
  const home = useLoaded(fetchWorkspaceHome);
  const usage = useLoaded(() => fetchTelemetryUsage());
  const errors = useLoaded(() => fetchErrorIssues({ range: "30d", sort: "firstSeen", status: "all" }));
  const alerts = useLoaded(fetchAlerts);
  const channels = useLoaded(fetchAlertSlackChannels);
  const signalBilling = useLoaded(signal ? fetchSignalBilling : null, [signal]);
  const findings = useLoaded(signal ? () => fetchFindings({ days: 30, limit: FINDINGS_READ, offset: 0, search: "" }) : null, [signal]);

  const signalPrice = signalBilling.value?.plan?.price ?? null;
  const summary = usage.value?.summary;
  const spend = summary ? { ...summary, daily: summary.daily.map((day) => ({ ...day, cumulative: day.cumulative + (signalPrice ?? 0) })), forecast: summary.forecast === null ? null : summary.forecast + (signalPrice ?? 0), totalCost: summary.totalCost + (signalPrice ?? 0) } : null;
  const status = home.value?.status;
  const receiving = Boolean(status?.lastSeenAt);
  const trialing = usage.value?.account?.plan.status === "trialing";
  const cardlessEndsAt = usage.value?.metered && usage.value.billingEnabled ? usage.value.cardlessEndsAt : null;
  const week = useFreeWeek(cardlessEndsAt);
  const card: CardPrompt | null = week && usage.value
    ? { canManage: usage.value.canManage, pricePerGb: usage.value.pricePerGb, week }
    : null;

  return (
    <AppShell active="home" redesigned sheetAlert={card?.week.ended ? <PausedAlert card={card} /> : null} wide>
      <div className="home">
        <div className="home__main">
          {card?.week.ended ? null : <Link className="homeStatus" to="/telemetry">
            <div>
              <p className="homeStatus__title">Telemetry <span>·</span> <em className={receiving ? "isOk" : "isIdle"}>{receiving ? "Receiving" : "Waiting for data"}</em></p>
              <p className="homeStatus__detail">
                {receiving && status?.lastSeenAt
                  ? `${status.services} ${status.services === 1 ? "service sends" : "services send"} logs, traces, and metrics. Last data ${timeAgo(status.lastSeenAt)}.`
                  : "Nothing arrived in the last day. Send telemetry from your code or connect a platform."}
              </p>
            </div>
            <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16"><path d="M8 3v10M3 8h10" stroke="currentColor" strokeLinecap="round" strokeWidth="1.3" /></svg>
          </Link>}

          <section aria-labelledby="home-spend" className="homeSpend">
            <div className="homeSpend__head">
              <div>
                <p className="homeSpend__total" id="home-spend">{spend ? formatDollars(spend.totalCost) : "—"}</p>
                <p className="homeSpend__label">
                  Workspace usage this month
                  {signalPrice && summary ? <> <span>·</span> Signal {formatDollars(signalPrice)}, telemetry {formatDollars(summary.telemetryCost)}</> : null}
                  {trialing ? <> <span>·</span> free during your trial</> : null}
                  {week && !week.ended ? <> <span>·</span> free until {freeWeekEnd(week)}</> : null}
                </p>
              </div>
              <DetailsLink to="/settings/usage">Usage details</DetailsLink>
            </div>
            {spend ? <SpendChart summary={spend} /> : <div className="spendChart spendChart--loading" />}
            {usage.error ? <p className="homeError" role="alert">{usage.error}</p> : null}
          </section>

          <div className="homeCards">
            <HomeCard subtitle="What your services sent" title="Telemetry" to="/telemetry">
              <div className="homeCard__body">
                <p className="homeCard__figure">{summary ? formatBytes(summary.totalBytes) : "—"}</p>
                <HomeRows rows={(["logs", "traces", "metrics"] as const).map((key) => ({
                  label: key.charAt(0).toUpperCase() + key.slice(1),
                  value: summary ? formatBytes(summary.signals[key].bytes) : "—",
                }))} />
              </div>
            </HomeCard>
            <SignalCard billing={signal ? signalBilling : { value: null }} findings={findings} />
            <BillingCard error={usage.error} signalPrice={signalPrice} usage={usage.value} week={week} />
          </div>
        </div>

        <aside aria-label="Setup and activity" className="home__rail">
          {card ? <CardSetup card={card} facts={home.value?.setup.facts ?? null} /> : home.value && !dismissed ? (
            <Setup home={home.value} onDismiss={() => { setDismissed(true); void dismissSetup(); }} />
          ) : null}
          <NewErrors loaded={errors} />
          <Alerts channels={channels.value ?? []} loaded={alerts} />
        </aside>
      </div>
    </AppShell>
  );
}
