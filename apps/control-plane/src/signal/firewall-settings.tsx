import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { IconPlus, IconX } from "@tabler/icons-react";
import { fetchAgentOptions, type AgentOptions } from "../agents-api";
import { Button, SegmentedControl, Switch } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import { useFirewall } from "./firewall-context";
import {
  firewallBlockHours,
  firewallReasons,
  saveFirewallSettings,
  type Firewall,
  type FirewallBlockHours,
  type FirewallMode,
  type FirewallReason,
  type FirewallSettingsPatch,
} from "./firewall-model";
import { FirewallHeader, PausedNotice } from "./firewall-parts";
import { firewallBlockHoursLabels, firewallReasonLabels, listNames, neverBlockError } from "./firewall-presentation";
import { ChannelSelect } from "./setup-shared";
import { SettingsGroup, SettingsRow } from "./shared";
import { useSettingsSaver } from "./use-settings-saver";

const reasonDescriptions: Record<FirewallReason, string> = {
  exploits: "Requests that match known attacks, like a search for exposed .env files or a WordPress scan.",
  errors: "Refused more than 50 times in 10 minutes, on many paths or on sign-in.",
  requests: "At least 10 times more requests than the next busiest address.",
};

const page = "settings";

export function FirewallSettings() {
  useDocumentTitle("Signal · Firewall settings");
  const { firewall, setFirewall } = useFirewall();
  const saver = useSettingsSaver<Firewall>(firewall, setFirewall, (_saved, patch) => saveFirewallSettings(patch));
  if (!firewall.setupComplete) return <Navigate replace to="/signal/firewall/setup" />;
  const status = saver.status(page);
  return <section className="signalFirewall">
    <FirewallHeader />
    <PausedNotice firewall={firewall} />
    {!firewall.canManage && <p className="signalNote">Only owners and admins can change these settings.</p>}
    {status?.state === "error" && <p className="signalError" role="alert">Could not save. {status.message}</p>}
    <span className="srOnly" role="status">{status?.state === "saving" ? "Saving…" : status?.state === "saved" ? "Saved" : ""}</span>
    <SettingsGroups firewall={firewall} save={(patch) => saver.save(patch, page)} />
  </section>;
}

function SettingsGroups({ firewall, save }: { firewall: Firewall; save: (patch: FirewallSettingsPatch) => void }) {
  const navigate = useNavigate();
  const readOnly = !firewall.canManage;
  const problems = firewall.targets.filter((target) => target.problem);
  return <div className="signalSettingsPage">
    <SettingsGroup title="Protection">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <SettingsRow label="Watch for bad addresses"
          description={firewall.accountNames.length ? `Superlog reads the access logs of ${listNames(firewall.accountNames)}.` : "Superlog reads your access logs."}>
          <OnOff label="Watch for bad addresses" checked={firewall.enabled} disabled={readOnly} onChange={(enabled) => save({ enabled })} />
        </SettingsRow>
        <SettingsRow label="What to protect" description={<>
          {firewall.targets.length ? listNames(firewall.targets.map((target) => target.name)) : "Nothing yet. Choose a load balancer, site, or project."}
          {problems.map((target) => <span className="signalFirewallProblem" key={target.arn}>{target.name}: {target.problem}</span>)}
        </>}>
          {!readOnly && <Button aria-label="Change what to protect" onClick={() => navigate("/signal/firewall/setup/protect")}>Change</Button>}
        </SettingsRow>
      </div>
    </SettingsGroup>

    <SettingsGroup title="Mode">
      <div className="signalSettingsCard signalSettingsCard--rows">
        <SettingsRow label="When an address is caught" description={firewall.slack
          ? "Monitor posts to Slack with a Block button. Block blocks first and posts an Unblock button."
          : "Monitor waits for you to block it in the feed. Block blocks first, and you can unblock it on its page."}>
          <span className="signalSeverityChoice">
            <SegmentedControl<FirewallMode> aria-label="When an address is caught" value={firewall.mode} onChange={(mode) => save({ mode })}
              options={[{ label: "Monitor", value: "monitor", disabled: readOnly }, { label: "Block", value: "block", disabled: readOnly }]} />
          </span>
        </SettingsRow>
        <SettingsRow label="Block for" description="The address can come back after this.">
          <select className="signalSettingsSelect" aria-label="Block for" disabled={readOnly} value={firewall.blockHours}
            onChange={(e) => save({ blockHours: Number(e.target.value) as FirewallBlockHours })}>
            {firewallBlockHours.map((hours) => <option key={hours} value={hours}>{firewallBlockHoursLabels[hours]}</option>)}
          </select>
        </SettingsRow>
        <SettingsRow label="Post to" description={firewall.slack ? "Every caught address is posted here, in both modes." : "Choose a channel to get every caught address in Slack too."}>
          <PostTo firewall={firewall} disabled={readOnly} save={save} />
        </SettingsRow>
      </div>
    </SettingsGroup>

    <SettingsGroup title="Reasons to block">
      <div className="signalSettingsCard signalSettingsCard--rows">
        {firewallReasons.map((reason) => <SettingsRow key={reason} label={firewallReasonLabels[reason]} description={reasonDescriptions[reason]}>
          <OnOff label={firewallReasonLabels[reason]} checked={firewall.reasons[reason]} disabled={readOnly}
            onChange={(on) => save({ reasons: { ...firewall.reasons, [reason]: on } })} />
        </SettingsRow>)}
        <SettingsRow label="Never block these addresses" description="Your office, partners, and monitoring services.">
          <NeverBlock addresses={firewall.neverBlock} disabled={readOnly} onChange={(neverBlock) => save({ neverBlock })} />
        </SettingsRow>
      </div>
    </SettingsGroup>
  </div>;
}

function OnOff({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return <Switch className="signalSwitch" aria-label={label} checked={checked} disabled={disabled} label={checked ? "On" : "Off"} onCheckedChange={onChange} />;
}

function PostTo({ firewall, disabled, save }: { firewall: Firewall; disabled: boolean; save: (patch: FirewallSettingsPatch) => void }) {
  const [options, setOptions] = useState<AgentOptions | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    fetchAgentOptions()
      .then((loaded) => { if (current) { setOptions(loaded); setFailed(false); } })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt]);
  if (!options) {
    return failed
      ? <span className="signalNote">Could not load your channels. <button type="button" className="signalLinkButton" onClick={() => setAttempt((value) => value + 1)}>Try again</button></span>
      : <span className="signalNote" role="status">Loading channels…</span>;
  }
  return <ChannelSelect id="signal-firewall-channel" label="Post to" options={options} value={firewall.slack} disabled={disabled} onChange={(slack) => save({ slack })} />;
}

function NeverBlock({ addresses, disabled, onChange }: { addresses: string[]; disabled: boolean; onChange: (addresses: string[]) => void }) {
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");

  function close() {
    setAdding(false);
    setValue("");
    setError("");
  }

  function add(event: FormEvent) {
    event.preventDefault();
    const address = value.trim();
    const problem = neverBlockError(address, addresses);
    if (problem) { setError(problem); return; }
    onChange([...addresses, address]);
    setValue("");
    setError("");
  }

  return <div className="signalSkipped">
    <div className="signalChips">
      {addresses.map((address) => <span className="signalChip" key={address}>
        <code>{address}</code>
        {!disabled && <button type="button" aria-label={`Remove ${address}`} onClick={() => onChange(addresses.filter((other) => other !== address))}><IconX size={12} stroke={2} /></button>}
      </span>)}
      {disabled ? addresses.length === 0 && <span className="signalNote">None</span> : adding
        ? <form className="signalChipForm" onSubmit={add}>
          <input aria-label="Address to never block" autoFocus placeholder="203.0.113.0/24" value={value}
            aria-invalid={error ? true : undefined}
            onChange={(e) => { setValue(e.target.value); setError(""); }}
            onKeyDown={(e) => { if (e.key === "Escape") close(); }} />
          <Button type="submit" size="small">Add</Button>
        </form>
        : <button type="button" className="signalChipAdd" onClick={() => setAdding(true)}><IconPlus size={12} stroke={2} />Add address</button>}
    </div>
    {error && <p className="signalError" role="alert">{error}</p>}
  </div>;
}
