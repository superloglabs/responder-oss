import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { IconAlertCircle, IconCheck, IconEye, IconEyeOff } from "@tabler/icons-react";
import { Button, CodeBlock } from "../design-system";
import { connectVercelSource } from "../telemetry-sources-api";
import { useDocumentTitle } from "../use-document-title";
import { AccessList, Actions, AwsStackSteps, External, Intro } from "./connect";
import { useFirewall } from "./firewall-context";
import {
  fetchFirewallAccounts,
  fetchFirewallStackUpdate,
  fetchFirewallTargets,
  maxFirewallProjects,
  saveFirewallTargets,
  saveFirewallToken,
  turnOnFirewall,
  type FirewallAccount,
  type FirewallMode,
  type FirewallProvider,
  type FirewallTarget,
} from "./firewall-model";
import { defaultFirewallChannel, firewallChannelName, initialTargets, listNames, modeDescriptions, targetItems, targetNoun } from "./firewall-presentation";
import { connectionStartUrl } from "./model";
import { useSetupData } from "./setup-data";
import { Checklist } from "./setup-shared";
import { SignalLogo } from "./shared";
import { awsEndpoint, useAwsStackSetup } from "./use-aws-stack-setup";

const steps = ["permission", "protect", "mode"] as const;
type Step = (typeof steps)[number];

const root = "/signal/firewall";
const stepPath = (step: Step) => `${root}/setup/${step}`;
const blockers: Record<FirewallProvider, string> = { aws: "AWS WAF", vercel: "Vercel Firewall" };
const purpose = (providers: readonly FirewallProvider[]) =>
  `Superlog reads your access logs, catches bad addresses, and blocks them with ${providers.map((provider) => blockers[provider]).join(" or ") || "your firewall"}.`;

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
      : <header className="signalWelcome"><h1>Set up Firewall</h1><p>{blocker ? purpose(firewall.providers) : `Step ${steps.indexOf(step) + 1} out of 3`}</p></header>}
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

// The connected accounts, checked every 5 seconds while one waits for AWS or
// for a launched stack. A Vercel team only changes on this page, which then
// checks again with `reload`.
function useFirewallAccounts(stackConnected: boolean) {
  const [accounts, setAccounts] = useState<FirewallAccount[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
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
        settled = !next.some((account) => account.status === "needs_update" || account.status === "error")
          && (!stackConnected || next.some((account) => account.provider === "aws"));
      } catch (failure) {
        if (cancelled) return;
        setError(message(failure, "Could not check your accounts."));
      }
      if (!settled) timer = window.setTimeout(() => void load(), 5_000);
    };
    void load();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [stackConnected, attempt]);
  return { accounts, error, reload };
}

function PermissionStep() {
  const { firewall, organizationId } = useFirewall();
  const [searchParams] = useSearchParams();
  const setup = useSetupData(organizationId);
  const connectUrl = (provider: FirewallProvider) =>
    setup.data?.integrations.find((integration) => integration.id === provider)?.connectUrl ?? null;
  const awsUrl = connectUrl("aws");
  const stack = useAwsStackSetup({
    connectUrl: awsUrl,
    storageKey: `signal-firewall-aws-setup:${organizationId}`,
    request: { returnTo: stepPath("permission"), firewall: true },
  });
  const { accounts, error, reload } = useFirewallAccounts(stack.state.status === "connected");
  const [connectingAws, setConnectingAws] = useState(false);
  const awsConnected = accounts?.some((account) => account.provider === "aws") ?? false;
  const { finish } = stack;
  useEffect(() => { if (awsConnected) finish(); }, [awsConnected, finish]);

  const failure = error && <p className="signalError" role="alert">{error} Retrying…</p>;
  if (setup.error) return <LoadFailed error={setup.error} onRetry={() => setup.reload()} />;
  if (!accounts || !setup.data) return failure || <p className="signalLoading" role="status">Loading…</p>;
  const missing = firewall.providers.filter((provider) => !accounts.some((account) => account.provider === provider));
  if (missing.includes("aws") && stack.setupId) {
    return <>
      <Intro provider="aws" title="Connect AWS">Finish creating the stack in AWS. This page updates on its own.</Intro>
      {stack.pollFailed ? <p className="signalError" role="alert">Could not check the stack. Retrying…</p> : failure}
      <AwsStackSteps state={stack.state} launchUrl={stack.launchUrl}
        verify={{ title: "Verify the roles", description: "Superlog assumes each role once to check it works." }} />
      <Actions onBack={stack.startOver}><Button variant="primary" disabled>Continue</Button></Actions>
    </>;
  }
  const onlyAws = accounts.length === 0 && missing.length === 1 && missing[0] === "aws";
  if (missing.includes("aws") && (connectingAws || onlyAws)) {
    return <ConnectAws connectUrl={awsUrl} stack={stack} onBack={onlyAws ? null : () => setConnectingAws(false)} />;
  }
  const refused = searchParams.get("status") === "error" && searchParams.get("integration") === "vercel" && missing.includes("vercel");
  return <Accounts accounts={accounts} onChanged={reload} failure={<>
    {failure}
    {refused && <p className="signalError" role="alert">Could not connect Vercel. Try again{searchParams.get("reason") ? ` (${searchParams.get("reason")})` : ""}.</p>}
  </>}>
    {missing.map((provider) => <ConnectRow key={provider} provider={provider} connectUrl={connectUrl(provider)}
      onConnectAws={() => setConnectingAws(true)} />)}
  </Accounts>;
}

function ConnectAws({ connectUrl, stack, onBack }: {
  connectUrl: string | null;
  stack: Pick<ReturnType<typeof useAwsStackSetup>, "error" | "launch" | "launching">;
  // Null where nothing else can be connected.
  onBack: (() => void) | null;
}) {
  return <>
    <div className="signalFirewallConnect">
      <Intro provider="aws" title="Connect AWS">{purpose(["aws"])}</Intro>
      <p>Want to review it first? <a href={`${awsEndpoint(connectUrl ?? "/api/integrations/aws/connect", "/cloudformation-template")}?firewall=true`} target="_blank" rel="noreferrer">Download the template</a></p>
    </div>
    {stack.error && <p className="signalError" role="alert">{stack.error}</p>}
    <AccessList title="The stack creates IAM roles and nothing else"
      allowed={[
        "Firewall role: reads access logs, edits one AWS WAF block list, and adds the rule that uses it",
        "Read-only role: reads CloudWatch logs, metrics, alarms, and resources, so Signal works too",
      ]}
      denied="Cannot change your apps or data" />
    <footer className={`signalSetupActions${onBack ? "" : " signalSetupActions--end"}`}>
      {onBack && <Button onClick={onBack}>Back</Button>}
      <Button variant="primary" loading={stack.launching} disabled={!connectUrl} onClick={() => void stack.launch()}><External>Launch stack in AWS</External></Button>
    </footer>
  </>;
}

const connectRows: Record<FirewallProvider, { name: string; description: string }> = {
  aws: { name: "AWS", description: "Protects load balancers and CloudFront sites with AWS WAF" },
  vercel: { name: "Vercel", description: "Protects projects with Vercel Firewall. Needs a Pro or Enterprise team, since Superlog reads requests from a log drain" },
};

// A provider Firewall works with that is not connected yet.
function ConnectRow({ provider, connectUrl, onConnectAws }: { provider: FirewallProvider; connectUrl: string | null; onConnectAws: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const { name, description } = connectRows[provider];

  function connect() {
    if (provider === "aws") { onConnectAws(); return; }
    setLeaving(true);
    // Connecting creates the drains Firewall reads requests from.
    const start = new URL(connectUrl!, window.location.origin);
    start.searchParams.set("mode", "drains");
    window.location.assign(connectionStartUrl(`${start.pathname}${start.search}`, stepPath("permission")));
  }

  return <div className="signalFirewallAccount" role="group" aria-label={name}>
    <div className="signalConnection">
      <span className="signalLogoSlot"><SignalLogo provider={provider} /></span>
      <div className="signalConnection__label"><div>{name}</div><p>{description}</p></div>
      <div className="signalConnection__actions">
        <Button aria-label={`Connect ${name}`} loading={leaving} disabled={!connectUrl} onClick={connect}>Connect</Button>
      </div>
    </div>
  </div>;
}

function Accounts({ accounts, failure, onChanged, children }: {
  accounts: FirewallAccount[];
  failure: ReactNode;
  onChanged: () => void;
  children: ReactNode;
}) {
  const { firewall } = useFirewall();
  const navigate = useNavigate();
  const ready = accounts.some((account) => account.status === "ready");
  const hint = accounts.length === 0 ? "Connect where your app runs to continue."
    : accounts.every((account) => account.status === "needs_update") ? "Update your stack to continue." : "Finish one of these to continue.";
  return <>
    <StepIntro title="Give Superlog permission">{purpose(firewall.providers)}</StepIntro>
    {failure}
    <div className="signalConnections signalConnections--compact">
      {accounts.map((account) => account.provider === "vercel"
        ? <VercelRow key={account.integrationAccountId} account={account} onChanged={onChanged} />
        : <AwsRow key={account.integrationAccountId} account={account} />)}
      {children}
    </div>
    <footer className="signalSetupActions signalSetupActions--end">
      {!ready && <span className="signalSetupHint">{hint}</span>}
      {firewall.setupComplete && <Button onClick={() => navigate(`${root}/settings`)}>Back to settings</Button>}
      <Button variant="primary" disabled={!ready} onClick={() => navigate(stepPath("protect"))}>Continue</Button>
    </footer>
  </>;
}

const vercelDescriptions: Partial<Record<FirewallAccount["status"], string>> = {
  ready: "Superlog can read request logs and edit one firewall rule in each project you choose",
  needs_drains: "Superlog gets no request logs from this team. Create a log drain to send them. Vercel bills drains by volume",
  needs_token: "Superlog needs an access token to add its rule to your projects' firewalls",
};

// A Vercel team, with what it still needs: a log drain, then an access token.
function VercelRow({ account, onChanged }: { account: FirewallAccount; onChanged: () => void }) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [replacing, setReplacing] = useState(false);
  const ready = account.status === "ready";

  async function createDrains() {
    setCreating(true);
    setError("");
    try {
      await connectVercelSource(account.integrationAccountId);
      onChanged();
    } catch (failure) {
      setError(message(failure, "Could not create the drains."));
    } finally {
      setCreating(false);
    }
  }

  return <div className="signalFirewallAccount" role="group" aria-label={account.name}>
    <div className="signalConnection">
      <span className="signalLogoSlot"><SignalLogo provider="vercel" /></span>
      <div className="signalConnection__label">
        <div>{account.name}</div>
        <p>{vercelDescriptions[account.status] ?? "Superlog could not check this team. Trying again."}</p>
      </div>
      <div className="signalConnection__actions">
        {ready && !replacing && <button type="button" className="signalLinkButton" onClick={() => setReplacing(true)}>Replace token</button>}
        {ready && <span className="signalConnected"><IconCheck aria-hidden="true" size={14} />Ready</span>}
        {account.status === "needs_drains" && <Button loading={creating} onClick={() => void createDrains()}>Create drains</Button>}
      </div>
    </div>
    {account.status === "needs_drains" && error && <p className="signalError" role="alert">{error}</p>}
    {(account.status === "needs_token" || (ready && replacing)) && <TokenForm account={account}
      onCancel={ready ? () => setReplacing(false) : null}
      onSaved={() => { setReplacing(false); onChanged(); }} />}
  </div>;
}

function TokenForm({ account, onCancel, onSaved }: { account: FirewallAccount; onCancel: (() => void) | null; onSaved: () => void }) {
  const id = useId();
  const [token, setToken] = useState("");
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await saveFirewallToken(account.integrationAccountId, token.trim());
      onSaved();
    } catch (failure) {
      setError(message(failure, "Could not save the token."));
      setSaving(false);
    }
  }

  return <form className="signalFirewallToken" onSubmit={(event) => void save(event)}>
    <ol className="signalSteps">
      <li><span>Open <a href="https://vercel.com/account/settings/tokens" target="_blank" rel="noreferrer">Account Tokens in Vercel</a> and name a new token Superlog Firewall.</span></li>
      <li><span>Set its scope to <strong>{account.name}</strong>, all projects, and choose how long it lasts. When it expires, Superlog can no longer block or unblock.</span></li>
      <li><span>Paste it here.</span></li>
    </ol>
    <div className={`signalInput${error ? " signalInput--error" : ""}`}>
      <label htmlFor={id}>Access token</label>
      <div className="signalFirewallToken__field">
        <div className="signalSecret">
          <input id={id} type={shown ? "text" : "password"} autoComplete="off" spellCheck={false} placeholder="vcp_…" required value={token}
            aria-invalid={error ? true : undefined} onChange={(event) => { setToken(event.target.value); setError(""); }} />
          <button type="button" aria-label={shown ? "Hide token" : "Show token"} onClick={() => setShown(!shown)}>{shown ? <IconEyeOff size={14} /> : <IconEye size={14} />}</button>
        </div>
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        <Button type="submit" loading={saving} disabled={saving || !token.trim()}>Save token</Button>
      </div>
      {error && <p className="signalFieldError" role="alert"><IconAlertCircle size={14} />{error}</p>}
      <p>Vercel has no token for the firewall alone, so this one can change anything in the team that its owner can. Superlog stores it encrypted and uses it only to list your projects and edit its own firewall rule.</p>
    </div>
  </form>;
}

// An AWS account, with its stack to update until Superlog has the role.
function AwsRow({ account }: { account: FirewallAccount }) {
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
        setSelected(chosen.length || editing ? chosen.map((target) => target.arn) : initialTargets(loaded));
      })
      .catch((failure: unknown) => { if (current) setLoadError(message(failure, "Could not look for what can be protected.")); });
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

  const providers = firewall.providers.filter((provider) => targets?.some((target) => target.provider === provider));
  const aws = providers.includes("aws");
  const intro = <StepIntro title="Choose what to protect">{!targets || providers.length === 0 ? "Superlog watches each one and blocks bad addresses in front of it."
    : !aws ? "Superlog adds one rule to the Vercel Firewall of each project."
    : `${providers.length > 1 ? "Each load balancer and site" : "Each one"} needs access logs and AWS WAF turned on.`}</StepIntro>;
  if (!targets) {
    return <>
      {intro}
      {loadError ? <LoadFailed error={loadError} onRetry={reload} />
        : <p className="signalLoading" role="status">Looking for {targetNoun(firewall.providers)}…</p>}
    </>;
  }
  const noneReady = aws && !targets.some((target) => target.state === "ready" || target.state === "no_requests");
  const quiet = targets.some((target) => target.state === "no_requests");
  // Watched now but not found, such as when an access token expired.
  const unseen = editing ? firewall.targets.filter((watched) => !targets.some((target) => target.arn === watched.arn)) : [];
  const crowded = [...new Set(targets.map((target) => target.integrationAccountId))].some((account) =>
    targets.filter((target) => target.provider === "vercel" && target.integrationAccountId === account && selected.includes(target.arn)).length > maxFirewallProjects);
  return <>
    {intro}
    {error && <p className="signalError" role="alert">{error}</p>}
    {unseen.length > 0 && <p className="signalError" role="alert">
      Superlog can't see {listNames(unseen.map((target) => target.name))} right now, and saving would stop protecting {unseen.length === 1 ? "it" : "them"}. <Link to={stepPath("permission")}>Check the permission of your accounts</Link> first.
    </p>}
    <Checklist noun={targetNoun(providers.length > 0 ? providers : firewall.providers)} items={targetItems(targets, selected)} selected={selected} onChange={setSelected}
      empty={`Superlog found no ${targetNoun(firewall.providers)} in your accounts.`} />
    {crowded && <p className="signalError" role="alert">Choose at most {maxFirewallProjects} projects in one Vercel team.</p>}
    {noneReady && <p className="signalNote">None of them is ready yet. Turn on access logs and AWS WAF for at least one in AWS, then <button type="button" className="signalLinkButton" onClick={reload}>check again</button>.</p>}
    {quiet && <p className="signalNote">Requests show up here a few minutes after you connect Vercel. If a project with visitors stays without any, turn on IP Address Visibility in your Vercel team's Security & Privacy settings.</p>}
    {(aws || editing) && <p className="signalNote">
      {aws && "Superlog adds one rule to the AWS WAF web ACL of each load balancer and site. AWS charges about $1 a month for a rule. "}
      {editing && <>Missing one? <Link to={stepPath("permission")}>Check the permission of your accounts</Link>.</>}
    </p>}
    <footer className="signalSetupActions">
      <Button onClick={() => navigate(editing ? `${root}/settings` : stepPath("permission"))}>Back</Button>
      <Button variant="primary" loading={saving} disabled={saving || crowded || selected.length === 0} onClick={() => void save()}>{editing ? "Save" : "Continue"}</Button>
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
