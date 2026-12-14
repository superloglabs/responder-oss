import { type FormEvent, useEffect, useMemo, useState } from "react";
import { AppShell } from "../components/app-shell";
import { MemberListSkeleton } from "../components/screen-skeletons";
import { SettingsHeading } from "../components/settings-heading";
import { SelectField, Switch, TextAreaField, TextField } from "../design-system";
import {
  fetchLogMasking,
  type LogMaskingConfig,
  type LogMaskingDetectorId,
  type LogMaskingRule,
  type LogMaskingState,
  maskingChanged,
  previewLogMasking,
  ruleSummary,
  saveLogMasking,
} from "../log-masking-api";
import { useDocumentTitle } from "../use-document-title";

type RuleKind = LogMaskingRule["kind"];

const kindOptions = [
  { description: "Replaces each match in log text and attribute values.", label: "Text pattern", value: "pattern" as const },
  { description: "Replaces the whole value of matching attributes.", label: "Attribute key", value: "attribute" as const },
];

const defaultReplacement = "[REDACTED]";

const sampleText = "User jane@example.com signed in from 203.0.113.7 with password=hunter2";

export function LogMaskingSettingsPage() {
  useDocumentTitle("Log masking");
  // Undefined while loading; null when this workspace cannot send telemetry to this cell.
  const [state, setState] = useState<LogMaskingState | null | undefined>(undefined);
  const [draft, setDraft] = useState<LogMaskingConfig>({ detectors: [], rules: [] });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [kind, setKind] = useState<RuleKind>("pattern");
  const [name, setName] = useState("");
  const [match, setMatch] = useState("");
  const [replacement, setReplacement] = useState("");
  const [sample, setSample] = useState(sampleText);
  const [preview, setPreview] = useState<{ error: string | null; masked: string } | null>(null);

  useEffect(() => {
    fetchLogMasking()
      .then((loaded) => {
        setState(loaded);
        if (loaded) setDraft({ detectors: loaded.settings.detectors, rules: loaded.settings.rules });
      })
      .catch((cause: unknown) => {
        setState(null);
        setError(cause instanceof Error ? cause.message : "Unable to load log masking");
      });
  }, []);

  // The sample masked with the rules on the page, saved or not.
  useEffect(() => {
    if (!state || !sample) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      previewLogMasking(draft, sample, controller.signal)
        .then((masked) => setPreview({ error: null, masked }))
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          setPreview({ error: cause instanceof Error ? cause.message : "Could not mask the sample", masked: "" });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [draft, sample, state]);

  const canEdit = state?.canEdit ?? false;
  const changed = useMemo(
    () => (state ? maskingChanged({ detectors: state.settings.detectors, rules: state.settings.rules }, draft) : false),
    [draft, state],
  );

  function toggleDetector(id: LogMaskingDetectorId, on: boolean) {
    setNotice(null);
    setDraft((current) => ({
      ...current,
      detectors: on ? [...current.detectors.filter((value) => value !== id), id] : current.detectors.filter((value) => value !== id),
    }));
  }

  function addRule(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    const base = { id: crypto.randomUUID(), name: name.trim(), replacement: replacement || defaultReplacement };
    const rule: LogMaskingRule = kind === "pattern"
      ? { ...base, kind, pattern: match }
      : { ...base, key: match.trim(), kind };
    setDraft((current) => ({ ...current, rules: [...current.rules, rule] }));
    setName("");
    setMatch("");
    setReplacement("");
  }

  function removeRule(id: string) {
    setNotice(null);
    setDraft((current) => ({ ...current, rules: current.rules.filter((rule) => rule.id !== id) }));
  }

  async function save() {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const settings = await saveLogMasking(draft);
      setState((current) => (current ? { ...current, settings } : current));
      setDraft({ detectors: settings.detectors, rules: settings.rules });
      setNotice("Saved. Logs received from now on are masked with these rules.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save log masking");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell active="settings" density="settings" redesigned>
      <SettingsHeading active="log-masking" />

      <section className="workspaceSettings">
        <p className="memberAccessNote">
          Superlog replaces sensitive values in your logs before it stores them, so the originals are never
          kept. Rules apply to log bodies, log attributes and resource attributes, including nested values.
          Logs already stored don't change. Traces and metrics are stored as sent.
          {state && !canEdit ? " Owners and admins can change these rules." : null}
        </p>

        {error ? <p className="settingsNotice settingsNotice--error">{error}</p> : null}
        {notice ? <p className="settingsNotice settingsNotice--success">{notice}</p> : null}

        {state === undefined ? <MemberListSkeleton /> : state === null ? (
          <p className="settingsEmpty">This workspace cannot receive telemetry in this region yet.</p>
        ) : (
          <>
            <div className="memberSection">
              <div className="memberSection__heading">
                <h3>Built-in detectors</h3>
                <span>{draft.detectors.length} on</span>
              </div>
              <div className="logMasking__detectors">
                {state.detectors.map((detector) => (
                  <Switch
                    checked={draft.detectors.includes(detector.id)}
                    description={`${detector.description} Replaced with ${detector.replacement}.`}
                    disabled={!canEdit || saving}
                    key={detector.id}
                    label={detector.name}
                    onCheckedChange={(on) => toggleDetector(detector.id, on)}
                  />
                ))}
              </div>
            </div>

            <div className="memberSection">
              <div className="memberSection__heading">
                <h3>Custom rules</h3>
                <span>{draft.rules.length}</span>
              </div>
              {draft.rules.length === 0 ? (
                <p className="settingsEmpty">No custom rules yet.</p>
              ) : (
                <div className="memberList">
                  {draft.rules.map((rule) => (
                    <div className="memberRow" key={rule.id}>
                      <div className="memberIdentity">
                        <strong>{rule.name}</strong>
                        <span><code>{ruleSummary(rule)}</code></span>
                      </div>
                      {canEdit ? (
                        <div className="invitationActions">
                          <button
                            className="memberAction memberAction--danger"
                            disabled={saving}
                            onClick={() => removeRule(rule.id)}
                            type="button"
                          >
                            Remove
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
              {canEdit ? (
                <form className="logMasking__ruleForm" onSubmit={addRule}>
                  <SelectField label="Type" onChange={setKind} options={kindOptions} value={kind} />
                  <TextField
                    label="Name"
                    maxLength={80}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Customer IDs"
                    required
                    value={name}
                  />
                  <TextField
                    className="logMasking__code"
                    hint={kind === "pattern"
                      ? "A regular expression in RE2 syntax, such as cus_[A-Za-z0-9]{14}. Lookarounds and backreferences aren't supported."
                      : "Matched without regard to case. * matches any characters, as in http.request.header.*."}
                    label={kind === "pattern" ? "Pattern" : "Attribute key"}
                    maxLength={kind === "pattern" ? 500 : 256}
                    onChange={(event) => setMatch(event.target.value)}
                    placeholder={kind === "pattern" ? "cus_[A-Za-z0-9]{14}" : "user.ssn"}
                    required
                    spellCheck={false}
                    value={match}
                  />
                  <TextField
                    label="Replace with"
                    maxLength={100}
                    onChange={(event) => setReplacement(event.target.value)}
                    placeholder={defaultReplacement}
                    value={replacement}
                  />
                  <div className="sandboxSettings__actions">
                    <button className="button button--secondary" disabled={saving} type="submit">Add rule</button>
                  </div>
                </form>
              ) : null}
            </div>

            <div className="memberSection">
              <div className="memberSection__heading">
                <h3>Try it</h3>
              </div>
              <TextAreaField
                className="logMasking__code"
                hint="Masked with the detectors and text patterns above, including changes not saved yet. Attribute key rules apply only to attributes."
                label="Sample log line"
                onChange={(event) => setSample(event.target.value)}
                rows={3}
                spellCheck={false}
                value={sample}
              />
              {preview && sample ? (
                preview.error ? (
                  <p className="settingsNotice settingsNotice--error">{preview.error}</p>
                ) : (
                  <pre className="logMasking__preview" aria-label="Masked sample">{preview.masked}</pre>
                )
              ) : null}
            </div>

            {canEdit ? (
              <div className="sandboxSettings__actions">
                <button
                  className="button button--primary"
                  disabled={!changed || saving}
                  onClick={() => void save()}
                  type="button"
                >
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </AppShell>
  );
}
