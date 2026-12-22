import { IconBell, IconCheck, IconCloud, IconLayoutDashboard, IconPlus } from "@tabler/icons-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { fetchSignalIntegrations } from "../agents-api";
import { authClient } from "../auth-client";
import { AppShell } from "../components/app-shell";
import { telemetryPricePerGb, telemetryTrialDays } from "../components/telemetry-trial";
import { copyToClipboard } from "../copy-to-clipboard";
import { Button } from "../design-system";
import { createIngestKey, defaultIngestKeyName } from "../ingest-keys-api";
import { chooseProduct, finishOnboarding, useOrganizationCapabilities, useWorkspaceProducts } from "../organization-capabilities";
import { homePath, productChoicePath, telemetryOnboardingPath } from "../primary-navigation";
import { connectionStartUrl } from "../signal/model";
import { ConnectionRow, SignalLogo } from "../signal/shared";
import {
  alertStep,
  collectorConfig,
  dashboardStep,
  movePrompt,
  otlpVariables,
  secondDsnPrompt,
  sendHeadings,
  shownTelemetrySteps,
  superlogDsn,
  telemetryOrigin,
  telemetryOrigins,
  telemetrySteps,
  type TelemetryOrigin,
  type TelemetryStep,
} from "../telemetry-onboarding";
import { telemetryNeedsCard, type TelemetryTrialState } from "../telemetry-trial-state";
import { useDocumentTitle } from "../use-document-title";
import { useTelemetryTrial } from "../use-telemetry-trial";
import { fetchTelemetryArrivals, startTelemetryCheckout, type TelemetryArrival } from "../workspace-home-api";
import { timeAgo } from "../workspace-home-presentation";
import { CloudSourceSetup } from "./telemetry-source";
import "../signal/signal.css";
import "./telemetry-onboarding.css";

const message = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

// Sets up Telemetry: where the data is today, the trial, sending it, and
// dashboards and alerts. A new workspace starts here, and one with Signal
// comes from Settings.
export function TelemetryOnboardingPage() {
  useDocumentTitle("Telemetry · Setup");
  const capabilities = useOrganizationCapabilities();
  const { offered } = useWorkspaceProducts();
  const organizationId = authClient.useSession().data?.session.activeOrganizationId;
  const trial = useTelemetryTrial();
  const on = capabilities.includes("telemetry");
  const onboarding = capabilities.includes("onboarding");
  if (onboarding && !on) return <Navigate replace to={productChoicePath} />;
  if (!on && !offered.includes("telemetry")) return <Navigate replace to={homePath(capabilities)} />;
  return (
    <AppShell active="telemetry-setup" redesigned>
      <div className="signal telemetryOnboarding">
        {trial.kind === "loading" ? <p className="signalLoading" role="status">Loading…</p>
          : trial.kind === "error" ? <p className="signalError" role="alert">{trial.message}. Reload the page to try again.</p>
          : <Wizard key={organizationId} onboarding={onboarding} on={on} trial={trial} />}
      </div>
    </AppShell>
  );
}

function Wizard({ on, onboarding, trial }: { on: boolean; onboarding: boolean; trial: TelemetryTrialState }) {
  const { step: stepParam = "source" } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const from = telemetryOrigin(searchParams.get("from"));
  const step = telemetrySteps.find((candidate) => candidate === stepParam);
  // Back from checkout, or later in the trial, the step it was still counts.
  const hasTrial = trial.kind === "needs-trial" || trial.kind === "cardless" ||
    (trial.kind === "active" && (trial.trialEndsAt !== null || searchParams.get("status") === "started"));
  const needsTrial = telemetryNeedsCard(trial);
  const steps = shownTelemetrySteps(hasTrial);
  const go = (target: TelemetryStep, origin = from) =>
    navigate(`${telemetryOnboardingPath}/${target}${origin ? `?from=${origin}` : ""}`);

  if (!step || (step === "trial" && !needsTrial)) {
    return <Navigate replace to={`${telemetryOnboardingPath}/${step ? "send" : "source"}${from ? `?from=${from}` : ""}`} />;
  }
  // Nothing can be sent before the trial, and what to send depends on where
  // the data is.
  if ((step === "trial" || step === "send") && !from) return <Navigate replace to={telemetryOnboardingPath} />;
  if (step !== "source" && step !== "trial" && needsTrial) {
    return <Navigate replace to={from ? `${telemetryOnboardingPath}/trial?from=${from}` : telemetryOnboardingPath} />;
  }

  return (
    <section className="signalSetup">
      <header className="signalWelcome">
        <h1>{onboarding ? "Welcome to Superlog" : "Set up Telemetry"}</h1>
        <p>Step {steps.indexOf(step) + 1} out of {steps.length}</p>
      </header>
      {step === "source" ? (
        <SourceStep
          initial={from ?? "datadog"}
          onBack={() => navigate(onboarding ? productChoicePath : "/settings/workspace")}
          onContinue={(origin) => go(needsTrial ? "trial" : "send", origin)}
        />
      ) : step === "trial" ? (
        <TrialStep canStart={trial.kind !== "needs-trial" || trial.canStart} from={from!} onBack={() => go("source")} />
      ) : step === "send" ? (
        <SendStep from={from!} on={on} onBack={() => go("source")} onContinue={() => go("finish")} />
      ) : (
        <FinishStep from={from} onBack={() => go(from ? "send" : "source")} onboarding={onboarding} />
      )}
    </section>
  );
}

function Intro({ description, title }: { description: string; title: string }) {
  return <div className="signalIntro"><h2>{title}</h2><p>{description}</p></div>;
}

const originIcons: Record<TelemetryOrigin, ReactNode> = {
  cloud: <IconCloud aria-hidden="true" size={22} stroke={1.5} />,
  datadog: <SignalLogo provider="datadog" />,
  grafana: <SignalLogo provider="grafana" />,
  nowhere: <IconPlus aria-hidden="true" size={22} stroke={1.5} />,
  opentelemetry: <SignalLogo provider="otel" />,
  sentry: <SignalLogo provider="sentry" />,
};

function SourceStep({ initial, onBack, onContinue }: {
  initial: TelemetryOrigin;
  onBack: () => void;
  onContinue: (origin: TelemetryOrigin) => void;
}) {
  const [chosen, setChosen] = useState<TelemetryOrigin>(initial);
  return (
    <form className="telemetryOnboarding__form" onSubmit={(event) => { event.preventDefault(); onContinue(chosen); }}>
      <Intro description="Pick one to move first. You can move the others after." title="Where is your telemetry today?" />
      <div aria-label="Where is your telemetry today?" className="signalConnections" role="radiogroup">
        {telemetryOrigins.map((origin) => (
          <label className="telemetryOrigin" key={origin.id}>
            <input checked={chosen === origin.id} name="origin" onChange={() => setChosen(origin.id)} type="radio" value={origin.id} />
            <span className="signalLogoSlot">{originIcons[origin.id]}</span>
            <span className="telemetryOrigin__copy"><strong>{origin.title}</strong><span>{origin.description}</span></span>
          </label>
        ))}
      </div>
      <footer className="signalSetupActions">
        <Button onClick={onBack} type="button">Back</Button>
        <Button type="submit" variant="primary">Continue</Button>
      </footer>
    </form>
  );
}

function TrialStep({ canStart, from, onBack }: { canStart: boolean; from: TelemetryOrigin; onBack: () => void }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function start() {
    setOpening(true);
    setError(null);
    try {
      const { url } = await startTelemetryCheckout(from);
      // Without a page to pay on, the plan is already active.
      window.location.assign(url ?? `${telemetryOnboardingPath}/send?status=started&from=${from}`);
    } catch (cause) {
      setError(message(cause, "Could not open checkout."));
      setOpening(false);
    }
  }
  const terms = [
    { detail: "No charge today. The trial starts as soon as the card is saved.", title: "Add a card" },
    { detail: "Logs, metrics, and traces. Dashboards, alerts, and error issues are included.", title: `Send everything free for ${telemetryTrialDays} days` },
    { detail: `${telemetryPricePerGb} per GB after the trial. Cancel any time in Settings.`, title: "Pay for what you send" },
  ];
  return (
    <>
      <Intro
        description="Superlog accepts your data as soon as the card is saved. We charge it only after the trial."
        title={`Start your ${telemetryTrialDays}-day free trial`}
      />
      {error ? <p className="signalError" role="alert">{error}</p> : null}
      <ol aria-label="How the trial works" className="signalSettingsCard signalFreeSteps">
        {terms.map((term, index) => (
          <li key={term.title}>
            <span className="signalFreeSteps__number">{index + 1}</span>
            <div><strong>{term.title}</strong><p>{term.detail}</p></div>
          </li>
        ))}
      </ol>
      <footer className="signalSetupActions">
        <Button onClick={onBack}>Back</Button>
        {canStart
          ? <Button disabled={opening} onClick={() => void start()} variant="primary">{opening ? "Opening…" : "Add card and start trial"}</Button>
          : <span className="signalSetupHint">Ask a workspace owner or admin to add a card.</span>}
      </footer>
    </>
  );
}

const pollMs = 4_000;

// The services that sent data in the last day, asked for until the page
// closes. Null until the first answer.
function useArrivals(enabled: boolean): TelemetryArrival[] | null {
  const [services, setServices] = useState<TelemetryArrival[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      const loaded = await fetchTelemetryArrivals().catch(() => null);
      if (!current) return;
      if (loaded) setServices(loaded.services);
      timer = setTimeout(() => void load(), pollMs);
    }
    void load();
    return () => { current = false; clearTimeout(timer); };
  }, [enabled]);
  return services;
}

// Telemetry added to a workspace with Signal turns on once its trial has
// started, which can take a few seconds after checkout.
function useTelemetryOn(on: boolean) {
  const { refresh } = useWorkspaceProducts();
  const [state, setState] = useState<{ attempt: number; error: string | null }>({ attempt: 0, error: null });
  useEffect(() => {
    if (on) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    async function turnOn() {
      try {
        const chosen = await chooseProduct("telemetry");
        if (!current) return;
        if (chosen.on) return void await refresh();
        if (tries >= 15) {
          setState((previous) => ({ ...previous, error: "Your card is still being confirmed. Try again in a minute." }));
          return;
        }
        tries += 1;
        timer = setTimeout(() => void turnOn(), 2_000);
      } catch (cause) {
        if (current) setState((previous) => ({ ...previous, error: message(cause, "Could not turn Telemetry on.") }));
      }
    }
    void turnOn();
    return () => { current = false; clearTimeout(timer); };
  }, [on, refresh, state.attempt]);
  return { error: state.error, retry: () => setState((previous) => ({ attempt: previous.attempt + 1, error: null })) };
}

function SendStep({ from, on, onBack, onContinue }: {
  from: TelemetryOrigin;
  on: boolean;
  onBack: () => void;
  onContinue: () => void;
}) {
  const turningOn = useTelemetryOn(on);
  const services = useArrivals(on);
  // The instructions stay reachable once data arrives, for the next
  // repository, with a new key each time.
  const [another, setAnother] = useState(false);
  const receiving = Boolean(services?.length);
  const heading = sendHeadings[from];
  const usesAgent = from === "datadog" || from === "nowhere";

  if (!on) {
    return (
      <>
        <Intro {...heading} />
        {turningOn.error
          ? <p className="signalError" role="alert">{turningOn.error} <button className="signalLinkButton" onClick={turningOn.retry} type="button">Try again</button></p>
          : <p className="signalLoading" role="status">Turning Telemetry on…</p>}
        <footer className="signalSetupActions"><Button onClick={onBack}>Back</Button></footer>
      </>
    );
  }
  if (services === null) return <><Intro {...heading} /><p className="signalLoading" role="status">Loading…</p></>;
  return (
    <>
      <Intro
        description={receiving && !another ? "Your data is arriving. Check that every service you moved is listed, then continue." : heading.description}
        title={heading.title}
      />
      {receiving && !another ? null : from === "cloud" ? <CloudPlatforms /> : <Instructions another={another} from={from} />}
      {receiving ? <Receiving services={services} /> : (
        <div className="telemetryStatus" role="status">
          <span className="signalWaiting"><i aria-hidden="true" /></span>
          <strong>Waiting for data</strong>
          <span>{from === "sentry"
            ? "This page updates when the first error, trace, or log arrives."
            : "This page updates when the first log, metric, or trace arrives."}</span>
        </div>
      )}
      {receiving && !another ? (
        <div className="signalSettingsCard signalSettingsCard--rows">
          <div className="signalSettingsRow">
            <div className="signalSettingsRow__label">
              <strong>{from === "cloud" ? "Connect another platform" : from === "sentry" ? "Move another app" : usesAgent ? "Move another repository" : "Move another service"}</strong>
              <span>{from === "cloud" ? "Add AWS, Google Cloud, Vercel, or Railway."
                : from === "sentry" ? "Creates a new key and a new DSN."
                : usesAgent ? "Creates a new key and a new prompt." : "Creates a new key."}</span>
            </div>
            <Button onClick={() => setAnother(true)}>
              {from === "cloud" ? "Show platforms" : from === "sentry" ? "New DSN" : usesAgent ? "New prompt" : "New key"}
            </Button>
          </div>
        </div>
      ) : null}
      {from === "sentry" ? <p className="signalNote">Session replays, profiles, and cron check-ins don&apos;t move to Superlog.</p> : null}
      <footer className="signalSetupActions">
        <Button onClick={onBack}>Back</Button>
        <Button onClick={onContinue} variant={receiving ? "primary" : "secondary"}>{receiving ? "Continue" : "Skip for now"}</Button>
      </footer>
    </>
  );
}

const count = (value: number) => value === 0 ? <span>0</span> : value.toLocaleString("en-US");

function Receiving({ services }: { services: TelemetryArrival[] }) {
  return (
    <div className="signalCard" role="status">
      <div className="telemetryStatus telemetryStatus--received">
        <span className="signalStepMarker signalStepMarker--success"><IconCheck aria-hidden="true" size={14} stroke={2.5} /></span>
        <strong>Receiving data</strong>
        <span>{services.length} {services.length === 1 ? "service sends" : "services send"} to Superlog.</span>
      </div>
      <table className="signalServices">
        <thead><tr><th>Service</th><th>Logs</th><th>Traces</th><th>Metrics</th><th>Last data</th></tr></thead>
        <tbody>
          {services.map((service) => (
            <tr key={service.name}>
              <td>{service.name}</td>
              <td>{count(service.logs)}</td>
              <td>{count(service.traces)}</td>
              <td>{count(service.metrics)}</td>
              <td>{timeAgo(service.lastSeenAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// The key each workspace's instructions show, kept while the page is open so
// going back a step doesn't make another.
const shownKeys = new Map<string, string>();
// Marks that a key was shown in this tab. A reload can't show it again, and
// asks before making a new one.
const keyShownStorageKey = (organizationId: string) => `superlog:telemetry-setup-key-shown:${organizationId}`;

function useIngestKey(organizationId: string, fresh: boolean) {
  const [token, setToken] = useState<string | null>(() => fresh ? null : shownKeys.get(organizationId) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(() =>
    !fresh && !shownKeys.has(organizationId) && sessionStorage.getItem(keyShownStorageKey(organizationId)) !== null);
  // StrictMode runs effects twice; one key at a time.
  const creating = useRef(false);

  const create = useCallback(async () => {
    if (creating.current) return;
    creating.current = true;
    setError(null);
    setAsking(false);
    try {
      const created = await createIngestKey({ name: defaultIngestKeyName() });
      shownKeys.set(organizationId, created.token);
      sessionStorage.setItem(keyShownStorageKey(organizationId), "1");
      setToken(created.token);
    } catch (cause) {
      setError(message(cause, "Could not create a key."));
    } finally {
      creating.current = false;
    }
  }, [organizationId]);

  useEffect(() => {
    if (token || asking || error) return;
    void Promise.resolve().then(create);
  }, [token, asking, error, create]);
  return { asking, create, error, token };
}

function Instructions({ another, from }: { another: boolean; from: Exclude<TelemetryOrigin, "cloud"> }) {
  const session = authClient.useSession();
  const workspace = authClient.useActiveOrganization().data?.name ?? "this workspace";
  const { asking, create, error, token } = useIngestKey(session.data?.session.activeOrganizationId ?? "", another);
  const origin = window.location.origin;

  if (error || asking) {
    return (
      <div className="signalSettingsCard signalSettingsCard--rows">
        <div className="signalSettingsRow">
          <div className="signalSettingsRow__label">
            <strong>{error ? "Could not create a key" : "Your key was shown once"}</strong>
            <span>{error ?? "The app you gave it to can keep using it. Create a new one to see the instructions again."}</span>
          </div>
          <Button onClick={() => void create()}>{error ? "Try again" : "Create a new key"}</Button>
        </div>
      </div>
    );
  }
  if (!token) return <p className="signalLoading" role="status">Creating a key…</p>;
  const keyNote = `is shown once. It can only send data to ${workspace}.`;

  if (from === "sentry") {
    const dsn = superlogDsn(origin, token);
    return (
      <>
        <Snippet action="Copy DSN" description="Use it in place of the Sentry DSN everywhere you call Sentry.init." primary text={dsn} title="Your Superlog DSN" />
        <div className="signalSettingsCard signalSettingsCard--rows">
          <div className="signalSettingsRow">
            <div className="signalSettingsRow__label">
              <strong>Send to both while you compare</strong>
              <span>This prompt tells your coding agent to add Superlog as a second DSN and keep Sentry running.</span>
            </div>
            <CopyButton label="Copy prompt" text={secondDsnPrompt(dsn)} />
          </div>
        </div>
      </>
    );
  }
  if (from === "grafana" || from === "opentelemetry") {
    return (
      <>
        <Snippet action="Copy variables" description="Set these variables where each service runs." text={otlpVariables(origin, token)} title="If your services send directly" />
        <Snippet action="Copy config" description="Add this exporter to your logs, metrics, and traces pipelines." text={collectorConfig(origin, token)} title="If you run an OpenTelemetry Collector" />
        <p className="signalNote">The key {keyNote}</p>
      </>
    );
  }
  return <Snippet action="Copy prompt" description={`The key in this prompt ${keyNote}`} primary text={movePrompt(from, origin, token)} />;
}

function Snippet({ action, description, primary = false, text, title }: {
  action: string;
  description: string;
  primary?: boolean;
  text: string;
  title?: string;
}) {
  return (
    <div className="signalCard">
      <div className="signalCard__header telemetrySnippet__header">
        <div>{title ? <h3>{title}</h3> : null}<p>{description}</p></div>
        <CopyButton label={action} primary={primary} text={text} />
      </div>
      <pre className="signalPromptBody">{text}</pre>
    </div>
  );
}

function CopyButton({ label, primary = false, text }: { label: string; primary?: boolean; text: string }) {
  const [state, setState] = useState<"copied" | "failed" | "idle">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 1_600);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <Button
      onClick={() => { copyToClipboard(text).then(() => setState("copied"), () => setState("failed")); }}
      variant={primary ? "primary" : "secondary"}
    >
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}</span>
    </Button>
  );
}

const platforms = [
  { description: "CloudWatch logs and metrics", id: "aws", name: "AWS" },
  { description: "Cloud Logging and Cloud Monitoring", id: "gcp", name: "Google Cloud" },
  { description: "Logs and traces of your deployments", id: "vercel", name: "Vercel" },
  { description: "Runtime logs of your environments", id: "railway", name: "Railway" },
] as const;

// Opens one platform's setup at a time, the same as on Add telemetry.
function CloudPlatforms() {
  const [open, setOpen] = useState<(typeof platforms)[number]["id"] | null>(null);
  return (
    <div className="signalConnections">
      {platforms.map((platform) => (
        <div className="telemetryPlatform" key={platform.id}>
          <div className="telemetryPlatform__head">
            <span className="signalLogoSlot"><SignalLogo provider={platform.id} /></span>
            <span className="telemetryOrigin__copy"><strong>{platform.name}</strong><span>{platform.description}</span></span>
            <Button aria-expanded={open === platform.id} aria-label={`${open === platform.id ? "Close" : "Connect"} ${platform.name}`}
              onClick={() => setOpen(open === platform.id ? null : platform.id)}>
              {open === platform.id ? "Close" : "Connect"}
            </Button>
          </div>
          {open === platform.id ? (
            <div className={`telemetrySetup telemetryPlatform__setup${platform.id === "aws" ? " telemetrySetup--aws" : ""}`}>
              <CloudSourceSetup provider={platform.id} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function useSlack() {
  const [slack, setSlack] = useState<{ connected: boolean; connectUrl: string | null } | null>(null);
  useEffect(() => {
    let current = true;
    fetchSignalIntegrations()
      .then((integrations) => {
        const found = integrations.find((integration) => integration.id === "slack");
        if (current) setSlack({ connected: found?.state === "connected", connectUrl: found?.connectUrl ?? null });
      })
      // The row stays, without its button working; Slack is optional here.
      .catch(() => { if (current) setSlack({ connected: false, connectUrl: null }); });
    return () => { current = false; };
  }, []);
  return slack;
}

function FinishStep({ from, onBack, onboarding }: { from: TelemetryOrigin | null; onBack: () => void; onboarding: boolean }) {
  const navigate = useNavigate();
  const { refresh } = useWorkspaceProducts();
  const [searchParams] = useSearchParams();
  const slack = useSlack();
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    searchParams.get("integration") === "slack" && searchParams.get("status") === "error" ? "Could not connect Slack. Try again." : null);
  const dashboards = dashboardStep(from, window.location.origin);
  const alerts = alertStep(from, window.location.origin);

  async function finish() {
    setFinishing(true);
    setError(null);
    try {
      if (onboarding) {
        await finishOnboarding();
        await refresh();
      }
      navigate("/app");
    } catch (cause) {
      setError(message(cause, "Could not finish setup."));
      setFinishing(false);
    }
  }

  const rows = [
    { ...dashboards, Icon: IconLayoutDashboard, title: "Dashboards" },
    { ...alerts, Icon: IconBell, title: "Alerts" },
  ];
  return (
    <>
      <Intro description="These are optional. You can do them later from Home." title="Set up dashboards and alerts" />
      {error ? <p className="signalError" role="alert">{error}</p> : null}
      <div className="signalConnections signalConnections--compact telemetryFinish">
        {rows.map(({ description, Icon, prompt, title }) => (
          <div aria-label={title} className="signalConnection" key={title} role="group">
            <span className="signalLogoSlot"><Icon aria-hidden="true" size={20} stroke={1.5} /></span>
            <div className="signalConnection__label"><div>{title}</div><p>{description}</p></div>
            <CopyButton label="Copy prompt" text={prompt} />
          </div>
        ))}
        <ConnectionRow
          connected={slack?.connected ?? false}
          description="Alerts and new errors post to a channel your team reads."
          disabled={!slack?.connectUrl}
          name="Slack"
          onConnect={() => {
            if (slack?.connectUrl) window.location.assign(connectionStartUrl(slack.connectUrl, `${telemetryOnboardingPath}/finish${from ? `?from=${from}` : ""}`));
          }}
          onManage={() => navigate("/settings")}
          provider="slack"
        />
      </div>
      <footer className="signalSetupActions">
        <Button onClick={onBack}>Back</Button>
        <Button disabled={finishing} onClick={() => void finish()} variant="primary">Finish setup</Button>
      </footer>
    </>
  );
}
