import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { IconCheck } from "@tabler/icons-react";
import { Button, CodeBlock } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import { AccessList, Actions, AwsStackSteps, External, Intro } from "./connect";
import { useFirewall } from "./firewall-context";
import {
  fetchFirewallAccounts,
  fetchFirewallStackUpdate,
  fetchFirewallTargets,
  saveFirewallTargets,
  turnOnFirewall,
  type FirewallAccount,
  type FirewallMode,
  type FirewallTarget,
} from "./firewall-model";
import { defaultFirewallChannel, firewallChannelName, modeDescriptions, targetItems } from "./firewall-presentation";
import { useSetupData } from "./setup-data";
import { Checklist } from "./setup-shared";
import { SignalLogo } from "./shared";
import { awsEndpoint, useAwsStackSetup } from "./use-aws-stack-setup";

const steps = ["permission", "protect", "mode"] as const;
type Step = (typeof steps)[number];

const root = "/signal/firewall";
const stepPath = (step: Step) => `${root}/setup/${step}`;
const purpose = "Superlog reads your access logs, catches bad addresses, and blocks them with AWS WAF.";

const message = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

// Three steps that end with Firewall on. The first two can be opened again
// from its settings, to protect something else.
export function FirewallSetup() {
  useDocumentTitle("Signal · Set up Firewall");
  const { firewall } = useFirewall();
  const { step: requested = "permission" } = useParams();
  const step = steps.find((candidate) => candidate === requested);
  if (!step) return <Navigate replace to={stepPath("permission")} />;
  if (firewall.setupComplete && (step === "mode" || !firewall.canManage)) return <Navigate replace to={root} />;
  if (!firewall.setupComplete && step === "mode" && firewall.targets.length === 0) return <Navigate replace to={stepPath("protect")} />;

  const blocker = !firewall.available ? "Firewall is not available in this deployment yet."
    : !firewall.canManage ? "Ask an owner or admin of this workspace to set up Firewall." : null;
  return <section className={`signalSetup${step === "protect" ? " signalSetup--repositories" : ""}`}>
    {firewall.setupComplete
      ? <nav className="workspaceBreadcrumb" aria-label="Breadcrumb"><Link to={root}>Firewall</Link><span aria-hidden="true">›</span><Link to={`${root}/settings`}>Settings</Link><span aria-hidden="true">›</span><span>What to protect</span></nav>
      : <header className="signalWelcome"><h1>Set up Firewall</h1><p>{blocker ? purpose : `Step ${steps.indexOf(step) + 1} out of 3`}</p></header>}
    {blocker ? <p>{blocker}</p>
      : step === "permission" ? <PermissionStep />
      : step === "protect" ? <ProtectStep />
      : <ModeStep />}
  </section>;
}

function StepIntro({ title, children }: { title: string; children: ReactNode }) {
  return <div className="signalIntro"><h2>{title}</h2><p>{children}</p></div>;
}

function LoadFailed({ error, onRetry }: { error: string; onRetry: () => void }) {
  return <div className="signalEmpty"><p className="signalError" role="alert">{error}</p><Button onClick={onRetry}>Try again</Button></div>;
}

// --- Step 1: permission -----------------------------------------------------

// The connected AWS accounts, checked every 5 seconds until Superlog has the
// permission in all of them. Without an account they are checked again only
// once a stack `connected`.
function useFirewallAccounts(connected: boolean) {
  const [accounts, setAccounts] = useState<FirewallAccount[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      let settled = false;
      try {
        const next = await fetchFirewallAccounts();
        if (cancelled) return;
        setAccounts(next);
        setError("");
        settled = next.length > 0 ? next.every((account) => account.status === "ready") : !connected;
      } catch (failure) {
        if (cancelled) return;
        setError(message(failure, "Could not check your AWS accounts."));
      }
      if (!settled) timer = window.setTimeout(() => void load(), 5_000);
    };
    void load();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [connected]);
  return { accounts, error };
}

function PermissionStep() {
  const { organizationId } = useFirewall();
  const setup = useSetupData(organizationId);
  const connectUrl = setup.data?.integrations.find((integration) => integration.id === "aws")?.connectUrl ?? null;
  const stack = useAwsStackSetup({
    connectUrl,
    storageKey: `signal-firewall-aws-setup:${organizationId}`,
    request: { returnTo: stepPath("permission"), firewall: true },
  });
  const { accounts, error } = useFirewallAccounts(stack.state.status === "connected");
  const connected = Boolean(accounts?.length);
  const { finish } = stack;
  useEffect(() => { if (connected) finish(); }, [connected, finish]);

  const failure = error && <p className="signalError" role="alert">{error} Retrying…</p>;
  if (accounts?.length) return <Accounts accounts={accounts} failure={failure} />;
  if (setup.error) return <LoadFailed error={setup.error} onRetry={() => setup.reload()} />;
  if (!accounts || !setup.data) return failure || <p className="signalLoading" role="status">Loading…</p>;
  if (stack.setupId) {
    return <>
      <Intro provider="aws" title="Connect AWS">Finish creating the stack in AWS. This page updates on its own.</Intro>
      {stack.pollFailed ? <p className="signalError" role="alert">Could not check the stack. Retrying…</p> : failure}
      <AwsStackSteps state={stack.state} launchUrl={stack.launchUrl}
        verify={{ title: "Verify the roles", description: "Superlog assumes each role once to check it works." }} />
      <Actions onBack={stack.startOver}><Button variant="primary" disabled>Continue</Button></Actions>
    </>;
  }
  return <>
    <div className="signalFirewallConnect">
      <Intro provider="aws" title="Connect AWS">{purpose}</Intro>
      <p>Want to review it first? <a href={`${awsEndpoint(connectUrl ?? "/api/integrations/aws/connect", "/cloudformation-template")}?firewall=true`} target="_blank" rel="noreferrer">Download the template</a></p>
    </div>
    {stack.error && <p className="signalError" role="alert">{stack.error}</p>}
    <AccessList title="The stack creates IAM roles and nothing else"
      allowed={[
        "Firewall role: reads access logs, edits one AWS WAF block list, and adds the rule that uses it",
        "Read-only role: reads CloudWatch logs, metrics, alarms, and resources, so Signal works too",
      ]}
      denied="Cannot change your apps or data" />
    <footer className="signalSetupActions signalSetupActions--end">
      <Button variant="primary" loading={stack.launching} disabled={!connectUrl} onClick={() => void stack.launch()}><External>Launch stack in AWS</External></Button>
    </footer>
  </>;
}

function Accounts({ accounts, failure }: { accounts: FirewallAccount[]; failure: ReactNode }) {
  const { firewall } = useFirewall();
  const navigate = useNavigate();
  const ready = accounts.some((account) => account.status === "ready");
  return <>
    <StepIntro title="Give Superlog permission">{purpose}</StepIntro>
    {failure}
    <div className="signalConnections signalConnections--compact">
      {accounts.map((account) => <AccountRow key={account.integrationAccountId} account={account} />)}
    </div>
    <footer className="signalSetupActions signalSetupActions--end">
      {!ready && <span className="signalSetupHint">Update your stack to continue.</span>}
      {firewall.setupComplete && <Button onClick={() => navigate(`${root}/settings`)}>Back to settings</Button>}
      <Button variant="primary" disabled={!ready} onClick={() => navigate(stepPath("protect"))}>Continue</Button>
    </footer>
  </>;
}

// An AWS account, with its stack to update until Superlog has the role.
function AccountRow({ account }: { account: FirewallAccount }) {
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState("");
  // Run by hand when the stack's page in AWS is not known, or the browser
  // blocks its tab.
  const [manual, setManual] = useState<{ reason: string; command: string } | null>(null);
  const ready = account.status === "ready";

  async function update() {
    setOpening(true);
    setError("");
    // Opened before the request so the browser does not block it as a pop-up.
    const tab = window.open("about:blank", "_blank");
    try {
      // Asked for every time, since the link in it expires.
      const stack = await fetchFirewallStackUpdate(account.integrationAccountId);
      if (stack.consoleUrl) {
        if (tab) { tab.opener = null; tab.location.href = stack.consoleUrl; }
        setManual(tab ? null : { reason: "Your browser blocked the AWS page. Allow pop-ups and try again, or run this command to update the stack.", command: stack.command });
      } else {
        tab?.close();
        setManual({ reason: "Superlog could not find the stack in this account. Run this command to update it.", command: stack.command });
      }
      setOpened(true);
    } catch (failure) {
      tab?.close();
      setError(message(failure, "Could not prepare the stack update."));
    } finally {
      setOpening(false);
    }
  }

  return <div className="signalFirewallAccount" role="group" aria-label={account.name}>
    <div className="signalConnection">
      <span className="signalLogoSlot"><SignalLogo provider="aws" /></span>
      <div className="signalConnection__label">
        <div>{account.name}</div>
        <p>{ready ? "Superlog can read access logs, edit one block list, and add its rule to AWS WAF"
          : account.status === "error" ? "Superlog could not check this account. Trying again."
          : "Adds a role that can read access logs, edit one block list, and add its rule to AWS WAF"}</p>
      </div>
      <div className="signalConnection__actions">
        {ready ? <span className="signalConnected"><IconCheck aria-hidden="true" size={14} />Ready</span> : <>
          {opened && <span className="signalWaiting" role="status"><i aria-hidden="true" />Waiting for the update</span>}
          <Button loading={opening} onClick={() => void update()}>Update stack</Button>
        </>}
      </div>
    </div>
    {!ready && error && <p className="signalError" role="alert">{error}</p>}
    {!ready && manual && <div className="signalFirewallAccount__command">
      <p>{manual.reason}</p>
      <CodeBlock code={manual.command} language="bash" />
    </div>}
  </div>;
}

// --- Step 2: what to protect ------------------------------------------------

function ProtectStep() {
  const { firewall, setFirewall } = useFirewall();
  const navigate = useNavigate();
  const [targets, setTargets] = useState<FirewallTarget[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const editing = firewall.setupComplete;
  useEffect(() => {
    let current = true;
    fetchFirewallTargets()
      .then((loaded) => {
        if (!current) return;
        const chosen = loaded.filter((target) => target.selected);
        setTargets(loaded);
        // At first everything that is ready is chosen.
        setSelected((chosen.length || editing ? chosen : loaded.filter((target) => target.state === "ready")).map((target) => target.arn));
      })
      .catch((failure: unknown) => { if (current) setLoadError(message(failure, "Could not look for load balancers and sites.")); });
    return () => { current = false; };
    // Finishing setup must not search again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  function reload() {
    setTargets(null);
    setLoadError("");
    setAttempt((value) => value + 1);
  }

  async function save() {
    setSaving(true);
    setError("");
    try {
      setFirewall(await saveFirewallTargets((targets ?? [])
        .filter((target) => selected.includes(target.arn))
        .map(({ integrationAccountId, arn }) => ({ integrationAccountId, arn }))));
      navigate(editing ? `${root}/settings` : stepPath("mode"));
    } catch (failure) {
      setError(message(failure, "Could not save."));
      setSaving(false);
    }
  }

  const intro = <StepIntro title="Choose what to protect">Each one needs access logs and AWS WAF turned on.</StepIntro>;
  if (!targets) {
    return <>
      {intro}
      {loadError ? <LoadFailed error={loadError} onRetry={reload} />
        : <p className="signalLoading" role="status">Looking for load balancers and sites in AWS…</p>}
    </>;
  }
  const noneReady = targets.length > 0 && !targets.some((target) => target.state === "ready");
  return <>
    {intro}
    {error && <p className="signalError" role="alert">{error}</p>}
    <Checklist noun="load balancers and sites" items={targetItems(targets, selected)} selected={selected} onChange={setSelected}
      empty="Superlog found no load balancers or CloudFront sites in your AWS accounts." />
    {noneReady && <p className="signalNote">None of them is ready yet. Turn on access logs and AWS WAF for at least one in AWS, then <button type="button" className="signalLinkButton" onClick={reload}>check again</button>.</p>}
    <p className="signalNote">
      Superlog adds one rule to the AWS WAF web ACL of each. AWS charges about $1 a month for a rule.
      {editing && <> Missing one? <Link to={stepPath("permission")}>Check the permission of your AWS accounts</Link>.</>}
    </p>
    <footer className="signalSetupActions">
      <Button onClick={() => navigate(editing ? `${root}/settings` : stepPath("permission"))}>Back</Button>
      <Button variant="primary" loading={saving} disabled={saving || selected.length === 0} onClick={() => void save()}>{editing ? "Save" : "Continue"}</Button>
    </footer>
  </>;
}

// --- Step 3: mode -----------------------------------------------------------

const modeNames: Record<FirewallMode, string> = { monitor: "Monitor", block: "Block" };

function ModeStep() {
  const { firewall, organizationId, setFirewall } = useFirewall();
  const navigate = useNavigate();
  const setup = useSetupData(organizationId);
  const [mode, setMode] = useState<FirewallMode>("monitor");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!setup.data) {
    return setup.error ? <LoadFailed error={setup.error} onRetry={() => setup.reload()} /> : <p className="signalLoading" role="status">Loading…</p>;
  }
  const { options, settings } = setup.data;
  const slack = firewall.slack ?? defaultFirewallChannel(options, settings.slack);
  const descriptions = modeDescriptions(slack && firewallChannelName(options, slack), firewall.blockHours);

  async function turnOn() {
    setSaving(true);
    setError("");
    try {
      setFirewall(await turnOnFirewall({ mode, slack }));
      navigate(root, { replace: true });
    } catch (failure) {
      setError(message(failure, "Could not turn on Firewall."));
      setSaving(false);
    }
  }

  return <>
    <StepIntro title="What should happen when an address is caught?">Pick one. You can change it later in Firewall › Settings.</StepIntro>
    {error && <p className="signalError" role="alert">{error}</p>}
    <div className="signalDestinations signalFirewallModes" role="radiogroup" aria-label="What should happen when an address is caught?">
      {(["monitor", "block"] as const).map((option) => <div key={option} className={`signalDestination${mode === option ? " signalDestination--selected" : ""}`}>
        <label className="signalDestination__option">
          <input type="radio" name="signal-firewall-mode" value={option} className="srOnly" checked={mode === option}
            onChange={() => setMode(option)} aria-describedby={`signal-firewall-mode-${option}`} />
          <span className="signalRadio" aria-hidden="true" />
          <span className="signalDestination__label"><strong>{modeNames[option]}</strong><span id={`signal-firewall-mode-${option}`}>{descriptions[option]}</span></span>
        </label>
      </div>)}
    </div>
    <footer className="signalSetupActions">
      <Button onClick={() => navigate(stepPath("protect"))}>Back</Button>
      <Button variant="primary" loading={saving} disabled={saving} onClick={() => void turnOn()}>Turn on Firewall</Button>
    </footer>
  </>;
}
