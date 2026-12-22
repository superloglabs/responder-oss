import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { IconAlertCircle, IconCheck, IconEye, IconEyeOff } from "@tabler/icons-react";
import { Button, Switch } from "../design-system";
import {
  fetchJiraIssueTypes,
  fetchJiraProjects,
  fetchLinearTeams,
  savePagerDutyKey,
  saveReplicasWebhook,
  sendPagerDutyTestPage,
  type SignalJiraIssueType,
  type SignalJiraMode,
  type SignalJiraProject,
  type SignalJiraSettings,
  type SignalLinearMode,
  type SignalLinearSettings,
  type SignalPagerDuty,
  type SignalSettings,
  type SignalSeverity,
} from "./model";
import { signalSettingsPath } from "../settings-menu";
import type { SaveSettings, SettingsPageProps } from "./settings";
import { sourceActions, type SourceActions } from "./setup-data";
import { CodingAgentRows, TestMessageButton, TestMessageResult } from "./coding-agents";
import { useTestMessage } from "./coding-agents-model";
import { DiscordWebhook } from "./discord";
import { fixPullRequestsDescription } from "./settings-model";
import { ChannelSelect } from "./setup-shared";
import { SettingsGroup, SettingsPage, SettingsRow, SourceRow } from "./shared";

export function SettingsNotifications({ data, save, saved, setSettings, status }: SettingsPageProps) {
  const navigate = useNavigate();
  const { integrations, options, settings } = data;
  const actions = sourceActions({ integrations, otelServices: null, listPath: `${signalSettingsPath}/notifications`, navigate });
  const connected = actions.connected("slack");
  const workspace = actions.accounts("slack").map((account) => account.displayName).join(", ");
  const { test, send } = useTestMessage();
  return <SettingsPage title="Notifications" description="Where findings are posted and filed." status={status}>
    <SettingsGroup title="Slack">
      <div className="signalSettingsCard">
        <SourceRow provider="slack" name="Slack"
          description={connected ? workspace || "Connected" : "Connect your workspace to post findings."}
          action={connected
            ? <Button aria-label="Manage Slack" onClick={() => actions.manage("slack")}>Manage</Button>
            : <Button disabled={!actions.summary("slack")?.connectUrl} onClick={() => actions.connect("slack")}>Connect Slack</Button>} />
        <div className="signalSettingsCard--rows">
          <SettingsRow label="Findings channel" description="Findings are posted here.">
            <ChannelSelect options={options} value={settings.slack}
              onChange={(slack) => save({ slack })} />
          </SettingsRow>
        </div>
      </div>
    </SettingsGroup>
    <SettingsGroup title="Discord">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <DiscordWebhook label="Discord channel" connected={settings.discord.connected} delivery={settings.delivery}
          connectedDescription="Findings are posted to your Discord channel. Feedback, Jira, and coding agents are on each finding's page."
          // Only the webhook fields change, so changes still saving are kept.
          onSaved={(next) => saved({ discord: next.discord, delivery: next.delivery })} />
      </div>
    </SettingsGroup>
    <SettingsGroup title="Email">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <SettingsRow label="Email every finding"
          description={settings.email
            ? "Findings Signal posts are emailed to this workspace's members."
            : "Owners and admins get SEV-1 and SEV-2 findings by email. Turn this on to email every posted finding to every member."}>
          <Switch className="signalSwitch" aria-label="Email every finding" checked={settings.email}
            label={settings.email ? "On" : "Off"} onCheckedChange={(email) => save({ email })} />
        </SettingsRow>
      </div>
    </SettingsGroup>
    <SettingsGroup title="PagerDuty">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <PagerDutyKey value={settings.pagerduty}
          onSeverityChange={(severities) => save({ pagerduty: { ...settings.pagerduty, severities } })}
          // Only the PagerDuty fields change, so changes still saving are kept.
          onSaved={(next) => saved({ pagerduty: next.pagerduty })} />
      </div>
    </SettingsGroup>
    {actions.summary("jira") && <JiraSettings actions={actions} value={settings.jira} save={save} />}
    {actions.summary("linear") && <LinearSettings actions={actions} value={settings.linear ?? null} save={save} />}
    <SettingsGroup title="Coding agents"
      // A save still running could leave the test with the old buttons.
      action={<TestMessageButton disabled={!settings.slack} saving={status?.state === "saving"} test={test} send={() => void send()} />}>
      <p className="signalSettingsGroup__description">
        Buttons under each finding in Slack open the agent with the fix prompt filled in. Agents get a button while
        they fit on one line with the other buttons; the rest go in the ⋯ menu. Drag to reorder.
      </p>
      <div className="signalSettingsCard">
        <CodingAgentRows value={settings.codingAgents} onChange={(codingAgents) => save({ codingAgents })} />
      </div>
      <TestMessageResult test={test} />
      <div className="signalSettingsCard signalSettingsCard--rows">
        <ReplicasWebhook connected={settings.replicas.connected} onSaved={(next) => setSettings(next, true)} />
      </div>
    </SettingsGroup>
    <SettingsGroup title="Fix pull requests">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <SettingsRow label="Open a fix PR" description={fixPullRequestsDescription(settings)}>
          <Switch className="signalSwitch" aria-label="Open a fix PR" checked={settings.fixPullRequests}
            label={settings.fixPullRequests ? "On" : "Off"} onCheckedChange={(fixPullRequests) => save({ fixPullRequests })} />
        </SettingsRow>
      </div>
    </SettingsGroup>
  </SettingsPage>;
}


const jiraPath = `${signalSettingsPath}/sources/jira`;

const modeDescriptions: Record<SignalJiraMode | "off", string> = {
  off: "Findings are not filed in Jira.",
  button: "Members file a finding with Create Jira issue on its page or To Jira on its Slack message.",
  automatic: "Signal files every finding it posts, starting now. Findings kept below the minimum severity are not filed.",
};

type Loaded<T> = { key: string; items: T[] } | { key: string; error: string };

// Projects, issue types, or teams for `key`, loaded again when it changes.
// Null skips loading. `onLoad` hears of each list that is still current: an
// answer for an earlier key is dropped.
function useLoadedList<T>(
  key: string | null,
  load: () => Promise<T[]>,
  failure: string,
  onLoad?: (key: string, items: T[]) => void,
) {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  const latestOnLoad = useRef(onLoad);
  useEffect(() => { latestOnLoad.current = onLoad; });
  useEffect(() => {
    if (key === null) return;
    let current = true;
    load()
      .then((items) => {
        if (!current) return;
        setLoaded({ key, items });
        latestOnLoad.current?.(key, items);
      })
      .catch((error: unknown) => {
        if (current) setLoaded({ key, error: error instanceof Error ? error.message : failure });
      });
    return () => { current = false; };
    // `load` is rebuilt each render; `key` names what it loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return key !== null && loaded?.key === key ? loaded : null;
}

// The issue type findings get by default: Bug when the project has one.
function defaultIssueType(types: SignalJiraIssueType[]) {
  return types.find((type) => type.name.toLowerCase() === "bug") ?? types[0] ?? null;
}

function JiraSettings({ actions, value, save }: {
  actions: SourceActions;
  value: SignalJiraSettings | null;
  save: SaveSettings;
}) {
  const navigate = useNavigate();
  const accounts = actions.accounts("jira");
  const connected = actions.connected("jira") && accounts.length > 0;
  // The connection in use, else the first one.
  const accountId = accounts.find((account) => account.id === value?.integrationAccountId)?.id ?? accounts[0]?.id ?? null;
  // The mode chosen while turning Jira on, before a project lets it be saved.
  const [draftMode, setDraftMode] = useState<SignalJiraMode | null>(null);
  // A project chosen but not saved yet. Its issue types load once, and it is
  // saved with its default type then, unless something newer replaced it.
  const [pending, setPending] = useState<SignalJiraProject | null>(null);
  const mode = value?.mode ?? draftMode ?? "off";
  const projectId = pending?.id ?? value?.projectId ?? null;
  const projects = useLoadedList(mode !== "off" && accountId ? accountId : null, () => fetchJiraProjects(accountId!), "Could not load from Jira.");
  const issueTypes = useLoadedList(
    mode !== "off" && accountId && projectId ? `${accountId}/${projectId}` : null,
    () => fetchJiraIssueTypes(accountId!, projectId!),
    "Could not load from Jira.",
    // A chosen project is saved with its default type once its own types
    // load. Choosing another project or Off first drops this answer.
    (key, types) => {
      const issueType = defaultIssueType(types);
      if (!pending || !accountId || mode === "off" || key !== `${accountId}/${pending.id}` || !issueType) return;
      saveJira({ integrationAccountId: accountId, projectId: pending.id, projectKey: pending.key, issueTypeId: issueType.id, mode });
    },
  );

  function saveJira(next: SignalJiraSettings | null) {
    setDraftMode(null);
    setPending(null);
    save({ jira: next });
  }

  function chooseMode(next: SignalJiraMode | "off") {
    if (next === "off") { saveJira(null); return; }
    if (value) { saveJira({ ...value, mode: next }); return; }
    setDraftMode(next);
  }

  function chooseProject(id: string) {
    const project = projects && "items" in projects ? projects.items.find((candidate) => candidate.id === id) : undefined;
    if (!project || !accountId || mode === "off") return;
    setPending(project.id === value?.projectId ? null : project);
  }

  function chooseIssueType(issueTypeId: string) {
    const project = pending ?? (value ? { id: value.projectId, key: value.projectKey } : null);
    if (!project || !accountId || mode === "off") return;
    saveJira({ integrationAccountId: accountId, projectId: project.id, projectKey: project.key, issueTypeId, mode });
  }

  const site = accounts.map((account) => account.details?.url?.replace(/^https:\/\//u, "") ?? account.displayName).join(", ");
  const issueTypeId = pending ? "" : value?.issueTypeId ?? "";
  return <SettingsGroup title="Jira">
    <div className="signalSettingsCard">
      <SourceRow provider="jira" name="Jira"
        description={connected ? site || "Connected" : "Connect Jira Cloud to file findings as issues."}
        action={connected
          ? <Button aria-label="Manage Jira" onClick={() => navigate(jiraPath)}>Manage</Button>
          : <Button disabled={actions.unavailable("jira")} onClick={() => navigate(`${jiraPath}?next=notifications`)}>Connect Jira</Button>} />
      {connected && <div className="signalSettingsCard--rows">
        <SettingsRow label="File findings in Jira" description={modeDescriptions[mode]}>
          <select className="signalSettingsSelect" aria-label="File findings in Jira" value={mode}
            onChange={(e) => chooseMode(e.target.value as SignalJiraMode | "off")}>
            <option value="off">Off</option>
            <option value="button">With a button</option>
            <option value="automatic">Every finding</option>
          </select>
        </SettingsRow>
        {mode !== "off" && <>
          <SettingsRow label="Project" description={projects && "error" in projects ? projects.error
            : value ? `Issues are created in ${value.projectKey}.` : "Choose where issues are created."}>
            <select className="signalSettingsSelect" aria-label="Jira project" value={projectId ?? ""}
              disabled={!projects || "error" in projects}
              onChange={(e) => chooseProject(e.target.value)}>
              {!projectId && <option value="">{projects ? "Choose a project" : "Loading…"}</option>}
              {projects && "items" in projects
                ? projects.items.map((project) => <option key={project.id} value={project.id}>{project.name} ({project.key})</option>)
                : value && <option value={value.projectId}>{value.projectKey}</option>}
            </select>
          </SettingsRow>
          {projectId && <SettingsRow label="Issue type" description={issueTypes && "error" in issueTypes ? issueTypes.error : "The type each issue is created with."}>
            <select className="signalSettingsSelect" aria-label="Jira issue type" value={issueTypeId}
              disabled={!issueTypes || "error" in issueTypes}
              onChange={(e) => chooseIssueType(e.target.value)}>
              {!issueTypeId && <option value="">{issueTypes ? "Choose an issue type" : "Loading…"}</option>}
              {issueTypes && "items" in issueTypes && issueTypes.items.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
            </select>
          </SettingsRow>}
        </>}
      </div>}
    </div>
  </SettingsGroup>;
}

const linearPath = `${signalSettingsPath}/sources/linear`;

const linearModeDescriptions: Record<SignalLinearMode | "off", string> = {
  off: "Findings are not filed in Linear.",
  button: "Members file a finding with Create Linear issue on its page or To Linear on its Slack message.",
  automatic: "Signal files every finding it posts, starting now. Findings kept below the minimum severity are not filed.",
};

function LinearSettings({ actions, value, save }: {
  actions: SourceActions;
  value: SignalLinearSettings | null;
  save: SaveSettings;
}) {
  const navigate = useNavigate();
  const accounts = actions.accounts("linear");
  const connected = actions.connected("linear") && accounts.length > 0;
  // The connection in use, else the first one.
  const accountId = accounts.find((account) => account.id === value?.integrationAccountId)?.id ?? accounts[0]?.id ?? null;
  // The mode chosen while turning Linear on, before a team lets it be saved.
  const [draftMode, setDraftMode] = useState<SignalLinearMode | null>(null);
  const mode = value?.mode ?? draftMode ?? "off";
  const teams = useLoadedList(mode !== "off" && accountId ? accountId : null, () => fetchLinearTeams(accountId!), "Could not load from Linear.");

  function saveLinear(next: SignalLinearSettings | null) {
    setDraftMode(null);
    save({ linear: next });
  }

  function chooseMode(next: SignalLinearMode | "off") {
    if (next === "off") { saveLinear(null); return; }
    if (value) { saveLinear({ ...value, mode: next }); return; }
    setDraftMode(next);
  }

  function chooseTeam(id: string) {
    const team = teams && "items" in teams ? teams.items.find((candidate) => candidate.id === id) : undefined;
    if (!team || !accountId || mode === "off") return;
    saveLinear({ integrationAccountId: accountId, teamId: team.id, teamKey: team.key, mode });
  }

  const workspaces = accounts.map((account) => account.displayName).join(", ");
  return <SettingsGroup title="Linear">
    <div className="signalSettingsCard">
      <SourceRow provider="linear" name="Linear"
        description={connected ? workspaces || "Connected" : "Connect Linear to file findings as issues."}
        action={connected
          ? <Button aria-label="Manage Linear" onClick={() => navigate(linearPath)}>Manage</Button>
          : <Button disabled={actions.unavailable("linear")} onClick={() => navigate(`${linearPath}?next=notifications`)}>Connect Linear</Button>} />
      {connected && <div className="signalSettingsCard--rows">
        <SettingsRow label="File findings in Linear" description={linearModeDescriptions[mode]}>
          <select className="signalSettingsSelect" aria-label="File findings in Linear" value={mode}
            onChange={(e) => chooseMode(e.target.value as SignalLinearMode | "off")}>
            <option value="off">Off</option>
            <option value="button">With a button</option>
            <option value="automatic">Every finding</option>
          </select>
        </SettingsRow>
        {mode !== "off" && <SettingsRow label="Team" description={teams && "error" in teams ? teams.error
          : value ? `Issues are created in ${value.teamKey}. When an issue is done, Signal resolves its finding; when it is canceled, Signal marks it irrelevant.`
          : "Choose where issues are created."}>
          <select className="signalSettingsSelect" aria-label="Linear team" value={value?.teamId ?? ""}
            disabled={!teams || "error" in teams}
            onChange={(e) => chooseTeam(e.target.value)}>
            {!value && <option value="">{teams ? "Choose a team" : "Loading…"}</option>}
            {teams && "items" in teams
              ? teams.items.map((team) => <option key={team.id} value={team.id}>{team.name} ({team.key})</option>)
              : value && <option value={value.teamId}>{value.teamKey}</option>}
          </select>
        </SettingsRow>}
      </div>}
    </div>
  </SettingsGroup>;
}

// The webhook URL of a Replicas automation.
function ReplicasWebhook({ connected, onSaved }: { connected: boolean; onSaved: (settings: SignalSettings) => void }) {
  return <WebhookRow connected={connected} onSaved={onSaved} save={saveReplicasWebhook}
    label="Send to Replicas"
    connectedDescription="Findings posted to Slack from now on have a Send to Replicas button. It starts your Replicas automation with the finding's prompt."
    description="Add a Send to Replicas button to findings in Slack. In Replicas, create an automation with a custom webhook trigger, then paste its URL here."
    inputLabel="Replicas webhook URL"
    placeholder="https://api.replicas.dev/v1/automations/webhook/whtok_…"
    note="Stored encrypted. Anyone with the URL can start the automation."
    connectLabel="Connect Replicas" />;
}

// The integration key of a PagerDuty Events API v2 integration, which
// SEV-1 findings page.
function PagerDutyKey({ value, onSaved, onSeverityChange }: {
  value: SignalPagerDuty;
  onSaved: (settings: SignalSettings) => void;
  onSeverityChange: (severities: SignalSeverity[]) => void;
}) {
  const [test, setTest] = useState<{ state: "sending" } | { state: "sent" } | { state: "failed"; error: string } | null>(null);

  async function sendTest() {
    setTest({ state: "sending" });
    try {
      await sendPagerDutyTestPage();
      setTest({ state: "sent" });
    } catch (failure) {
      setTest({ state: "failed", error: failure instanceof Error ? failure.message : "Could not send the test page." });
    }
  }

  const connectedDescription = test?.state === "failed"
    ? <span className="signalError" role="alert">{test.error}</span>
    : test?.state === "sent"
      ? <span role="status">Test page sent. Check your PagerDuty service for an incident named "[TEST] Superlog Signal test page", then resolve it.</span>
      : value.error
        ? <span className="signalError" role="alert">
          PagerDuty refused the last page on {new Date(value.error.since).toLocaleDateString(undefined, { month: "short", day: "numeric" })}: {value.error.message}. Replace the key to page again.
        </span>
        : "Findings Signal posts page your PagerDuty service. Acknowledge and resolve incidents in PagerDuty.";
  return <>
  <WebhookRow connected={value.connected}
    onSaved={(next) => { setTest(null); onSaved(next); }}
    save={savePagerDutyKey}
    secretName="key"
    label="PagerDuty service"
    connectedDescription={connectedDescription}
    // A test page and a change of key wait for each other, so a test result
    // is never shown for a key that has been replaced.
    locked={test?.state === "sending"}
    connectedActions={(busy) => <Button disabled={busy || test?.state === "sending"} loading={test?.state === "sending"}
      onClick={() => void sendTest()}>Send test page</Button>}
    description="Page your on-call team when Signal finds a severe problem."
    instructions={<ol className="signalInstructions" aria-label="Steps to connect PagerDuty">
      <li>In PagerDuty, open Services › Service Directory and choose the service your on-call team is paged on.</li>
      <li>
        <span>On its Integrations tab, click Add another integration, choose Events API V2, then click Add. This needs the
          Admin, Global Admin, or Account Owner role, or Manager on the service's team. <a href="https://docs.pagerduty.com/incident-management/services/services-and-integrations"
          target="_blank" rel="noreferrer">PagerDuty's guide</a></span>
      </li>
      <li>Copy the Integration Key shown next to the new integration and paste it below.</li>
    </ol>}
    inputLabel="PagerDuty integration key"
    placeholder="32-character integration key"
    note="Stored encrypted. Anyone with the key can page this service."
    connectLabel="Connect PagerDuty" />
  {value.connected && <PagerDutySeverities value={value.severities} onChange={onSeverityChange} />}
  </>;
}

const pagerDutySeverityOptions: Array<{ value: SignalSeverity; description: string }> = [
  { value: "SEV-1", description: "Broad outages, data loss, and security breaches." },
  { value: "SEV-2", description: "Features broken or badly degraded for real users." },
  { value: "SEV-3", description: "Smaller problems." },
];

// The severities whose findings page PagerDuty. With none checked, nothing
// pages.
function PagerDutySeverities({ value, onChange }: { value: SignalSeverity[]; onChange: (value: SignalSeverity[]) => void }) {
  return <SettingsRow stacked label="Page for" description={value.length
    ? "Findings Signal posts with a checked severity page your PagerDuty service."
    : "Nothing pages PagerDuty while no severity is checked."}>
    <fieldset className="signalFieldset">
      <legend className="srOnly">Severities that page PagerDuty</legend>
      <div className="signalOptions">
        {pagerDutySeverityOptions.map((option) => {
          const checked = value.includes(option.value);
          return <label key={option.value} className="signalOption signalOption--checkbox">
            <span className="signalRepoCheckbox">
              <input type="checkbox" checked={checked}
                onChange={(e) => onChange(pagerDutySeverityOptions
                  .map((candidate) => candidate.value)
                  .filter((severity) => severity === option.value ? e.target.checked : value.includes(severity)))} />
              <IconCheck aria-hidden="true" size={12} />
            </span>
            <span><strong>{option.value}</strong><small>{option.description}</small></span>
          </label>;
        })}
      </div>
    </fieldset>
  </SettingsRow>;
}

// A webhook URL or key. It is a secret, so once saved it can only be
// removed or replaced, not shown.
function WebhookRow({
  connected, onSaved, save, label, connectedDescription, connectedActions, locked = false, description, instructions, inputLabel,
  placeholder, note, connectLabel, secretName = "URL",
}: {
  connected: boolean;
  onSaved: (settings: SignalSettings) => void;
  save: (secret: string | null) => Promise<SignalSettings>;
  label: string;
  connectedDescription: ReactNode;
  // Buttons shown before Replace and Remove while connected, told whether
  // a save is running.
  connectedActions?: (busy: boolean) => ReactNode;
  // Keeps Replace and Remove disabled, while another action runs.
  locked?: boolean;
  description: string;
  // Steps to get the secret, shown above the field.
  instructions?: ReactNode;
  inputLabel: string;
  placeholder: string;
  note: string;
  connectLabel: string;
  secretName?: "URL" | "key";
}) {
  const [url, setUrl] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [replacing, setReplacing] = useState(false);

  async function submit(webhookUrl: string | null) {
    setBusy(true);
    setError("");
    try {
      onSaved(await save(webhookUrl));
      setUrl("");
      setReplacing(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  function connect(event: FormEvent) {
    event.preventDefault();
    void submit(url.trim());
  }

  if (connected && !replacing) {
    return <SettingsRow label={label}
      description={error ? <span className="signalError" role="alert">{error}</span> : connectedDescription}>
      <span className="signalReplicasActions">
        {connectedActions?.(busy)}
        <Button disabled={busy || locked} onClick={() => setReplacing(true)}>Replace {secretName}</Button>
        <Button disabled={busy || locked} loading={busy} onClick={() => void submit(null)}>Remove</Button>
      </span>
    </SettingsRow>;
  }

  return <SettingsRow stacked label={label} description={description}>
    <form className="signalReplicasForm" onSubmit={connect}>
      {instructions}
      <div className={`signalInput${error ? " signalInput--error" : ""}`}>
        <div className="signalSecret">
          <input aria-label={inputLabel} type={show ? "text" : "password"} autoComplete="off" spellCheck={false}
            disabled={busy} placeholder={placeholder} value={url}
            onChange={(e) => { setUrl(e.target.value); setError(""); }} />
          <button type="button" aria-label={show ? `Hide ${secretName}` : `Show ${secretName}`} onClick={() => setShow(!show)}>
            {show ? <IconEyeOff size={14} /> : <IconEye size={14} />}
          </button>
        </div>
        {error ? <p className="signalFieldError" role="alert"><IconAlertCircle size={14} />{error}</p> : <p>{note}</p>}
      </div>
      <span className="signalReplicasActions">
        {replacing && <Button disabled={busy} onClick={() => { setReplacing(false); setUrl(""); setError(""); }}>Cancel</Button>}
        <Button type="submit" variant="primary" loading={busy} disabled={busy || !url.trim()}>{connectLabel}</Button>
      </span>
    </form>
  </SettingsRow>;
}
