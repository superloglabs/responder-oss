import { type FormEvent, useEffect, useRef, useState } from "react";
import { AppShell } from "../components/app-shell";
import { MemberListSkeleton } from "../components/screen-skeletons";
import { SettingsHeading } from "../components/settings-heading";
import {
  changeLogMasking,
  fetchLogMasking,
  type LogMaskingChange,
  type LogMaskingConfig,
  type LogMaskingDetectorId,
  type LogMaskingRule,
  type LogMaskingState,
  previewLogMasking,
} from "../log-masking-api";
import { useDocumentTitle } from "../use-document-title";
import "./log-masking-settings.css";

type RuleKind = LogMaskingRule["kind"];

const defaultReplacement = "[REDACTED]";
const sampleText = "User jane@example.com signed in from 203.0.113.7 with password=hunter2";

// Which row is saving, or saved a moment ago. Toggles and rule changes save
// as soon as they are made.
type RowStatus = { id: string; state: "saved" | "saving" } | null;

export function LogMaskingSettingsPage() {
  useDocumentTitle("Log masking");
  // Undefined while loading; null when this workspace cannot send telemetry to this cell.
  const [state, setState] = useState<LogMaskingState | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<RowStatus>(null);
  const [adding, setAdding] = useState(false);
  const [sample, setSample] = useState(sampleText);
  const [preview, setPreview] = useState<{ error: string | null; masked: string } | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    fetchLogMasking()
      .then(setState)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "Unable to load log masking");
      });
    return () => clearTimeout(savedTimer.current);
  }, []);

  const config: LogMaskingConfig | null = state ? { detectors: state.settings.detectors, rules: state.settings.rules } : null;

  // The sample masked with the saved rules.
  useEffect(() => {
    if (!config || !sample) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      previewLogMasking(config, sample, controller.signal)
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
    // The saved settings change only when a save finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.settings, sample]);

  const canEdit = state?.canEdit ?? false;
  const busy = status?.state === "saving";

  // Saves one change. The page then shows the rules as stored, including
  // changes made elsewhere meanwhile. On failure it keeps what was saved
  // before, so a toggle flips back, and returns why; the page shows it unless
  // the caller does.
  async function persist(change: LogMaskingChange, rowId: string, showError = true): Promise<string | null> {
    clearTimeout(savedTimer.current);
    setStatus({ id: rowId, state: "saving" });
    setError(null);
    try {
      const settings = await changeLogMasking(change);
      setState((current) => (current ? { ...current, settings } : current));
      setStatus({ id: rowId, state: "saved" });
      savedTimer.current = setTimeout(() => setStatus(null), 2_000);
      return null;
    } catch (cause) {
      setStatus(null);
      const message = cause instanceof Error ? cause.message : "Could not save log masking. Try again.";
      if (showError) setError(message);
      return message;
    }
  }

  function toggleDetector(id: LogMaskingDetectorId) {
    if (!config) return;
    const on = config.detectors.includes(id);
    void persist({ change: "detector", enabled: !on, id }, id);
  }

  function removeRule(rule: LogMaskingRule) {
    if (!config || !window.confirm(`Remove ${rule.name}? Logs received after this keep the values it masked.`)) return;
    void persist({ change: "remove_rule", id: rule.id }, rule.id);
  }

  // The form shows why a rule was not saved.
  async function addRule(rule: LogMaskingRule): Promise<string | null> {
    return persist({ change: "add_rule", rule }, rule.id, false);
  }

  function rowStatus(id: string) {
    if (status?.id !== id) return null;
    return <span className="logMasking__status" role="status">{status.state === "saving" ? "Saving…" : "Saved"}</span>;
  }

  return (
    <AppShell active="settings" density="settings" redesigned>
      <SettingsHeading active="log-masking" />

      <section className="workspaceSettings">
        {state === undefined && error ? (
          <p className="settingsNotice settingsNotice--error" role="alert">{error}</p>
        ) : state === undefined ? <MemberListSkeleton /> : state === null ? (
          <p className="settingsEmpty">This workspace cannot receive telemetry in this region yet.</p>
        ) : (
          <div className="logMasking">
            <p className="logMasking__intro">
              Superlog replaces sensitive values in your logs before it stores them, so the originals are never kept.
              Rules cover log bodies and attributes, including nested values. Logs already stored don't change, and
              traces and metrics are stored as sent.
              {canEdit ? null : " Only workspace owners and admins can change these rules."}
            </p>

            {error ? <p className="settingsNotice settingsNotice--error" role="alert">{error}</p> : null}

            <section className="logMasking__section" aria-labelledby="log-masking-detectors">
              <div className="logMasking__head">
                <h2 id="log-masking-detectors">Built-in detectors</h2>
                <p>Turn on the kinds of values to mask. Changes apply to logs received within a minute.</p>
              </div>
              <div className="logMasking__panel">
                {state.detectors.map((detector) => {
                  const on = state.settings.detectors.includes(detector.id);
                  return (
                    <div className="logMasking__row" key={detector.id}>
                      <div className="logMasking__label">
                        <strong id={`detector-${detector.id}`}>{detector.name}</strong>
                        <span>{detector.description} Replaced with <code>{detector.replacement}</code>.</span>
                      </div>
                      <div className="logMasking__lane">
                        {rowStatus(detector.id)}
                        {canEdit ? (
                          <button
                            aria-checked={on}
                            aria-labelledby={`detector-${detector.id}`}
                            className="logMasking__toggle"
                            disabled={busy}
                            onClick={() => toggleDetector(detector.id)}
                            role="switch"
                            type="button"
                          >
                            <span aria-hidden="true" className="logMasking__track"><span className="logMasking__thumb" /></span>
                            <span aria-hidden="true">{on ? "On" : "Off"}</span>
                          </button>
                        ) : (
                          <span className="logMasking__value">{on ? "On" : "Off"}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="logMasking__section" aria-labelledby="log-masking-rules">
              <div className="logMasking__head">
                <h2 id="log-masking-rules">Custom rules</h2>
                <p>
                  Mask values the detectors don't know about, such as your own customer IDs. Text patterns run after
                  the detectors. An attribute key rule replaces the attribute's whole value.
                </p>
              </div>
              {state.settings.rules.length > 0 ? (
                <div className="logMasking__panel">
                  {state.settings.rules.map((rule) => (
                    <div className="logMasking__row" key={rule.id}>
                      <div className="logMasking__label">
                        <strong>{rule.name}</strong>
                        <span>
                          {rule.kind === "pattern"
                            ? <>Text matching <code>{rule.pattern}</code></>
                            : <>Value of attribute <code>{rule.key}</code></>}
                          {" "}becomes <code>{rule.replacement}</code>
                        </span>
                      </div>
                      <div className="logMasking__lane">
                        {rowStatus(rule.id)}
                        {canEdit ? (
                          <button
                            aria-label={`Remove ${rule.name}`}
                            className="logMasking__button logMasking__button--danger"
                            disabled={busy}
                            onClick={() => removeRule(rule)}
                            type="button"
                          >
                            Remove
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              {canEdit && state.settings.rules.length >= state.maxRules ? (
                <p className="logMasking__helper">A workspace can have up to {state.maxRules} rules. Remove one to add another.</p>
              ) : canEdit ? (
                adding ? (
                  <RuleForm busy={busy} onAdd={addRule} onClose={() => setAdding(false)} />
                ) : (
                  <div className="logMasking__add">
                    <button className="logMasking__quiet" onClick={() => setAdding(true)} type="button">
                      <svg aria-hidden="true" height="16" viewBox="0 0 16 16" width="16">
                        <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.3" />
                      </svg>
                      Add rule
                    </button>
                    {state.settings.rules.length === 0 ? (
                      <span className="logMasking__helper">A text pattern or an attribute key</span>
                    ) : null}
                  </div>
                )
              ) : state.settings.rules.length === 0 ? (
                <p className="logMasking__helper">No custom rules.</p>
              ) : null}
            </section>

            <section className="logMasking__section" aria-labelledby="log-masking-try">
              <div className="logMasking__head">
                <h2 id="log-masking-try">Try it</h2>
                <p>Paste a log line to see what Superlog would store with the saved rules. Attribute key rules apply only to attributes.</p>
              </div>
              <div className="logMasking__panel">
                <div className="logMasking__row logMasking__row--stacked">
                  <label className="logMasking__field">
                    <span>Log line</span>
                    <textarea
                      className="logMasking__textarea"
                      onChange={(event) => setSample(event.target.value)}
                      rows={3}
                      spellCheck={false}
                      value={sample}
                    />
                  </label>
                  {preview && sample ? (
                    <div className="logMasking__output">
                      <span>Stored as</span>
                      {preview.error
                        ? <p className="logMasking__error">{preview.error}</p>
                        : <pre aria-label="Masked log line">{preview.masked}</pre>}
                    </div>
                  ) : null}
                </div>
              </div>
            </section>
          </div>
        )}
      </section>
    </AppShell>
  );
}

// A new custom rule. Its fields belong together, so it saves with its own
// Save and Cancel.
function RuleForm({ busy, onAdd, onClose }: {
  busy: boolean;
  onAdd: (rule: LogMaskingRule) => Promise<string | null>;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<RuleKind>("pattern");
  const [name, setName] = useState("");
  const [match, setMatch] = useState("");
  const [replacement, setReplacement] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setProblem("Name the rule.");
    if (!match.trim()) return setProblem(kind === "pattern" ? "Enter a pattern." : "Enter an attribute key.");
    setProblem(null);
    const base = { id: crypto.randomUUID(), name: name.trim(), replacement: replacement || defaultReplacement };
    const rule: LogMaskingRule = kind === "pattern"
      ? { ...base, kind, pattern: match }
      : { ...base, key: match.trim(), kind };
    const failure = await onAdd(rule);
    if (failure) setProblem(failure);
    else onClose();
  }

  return (
    <form aria-label="New rule" className="logMasking__panel" onSubmit={(event) => void submit(event)}>
      <div className="logMasking__row logMasking__row--stacked">
        <div className="logMasking__fields">
          <div className="logMasking__field logMasking__field--wide">
            <span id="log-masking-kind">Type</span>
            <div aria-labelledby="log-masking-kind" className="logMasking__segment" role="radiogroup">
              {([["pattern", "Text pattern"], ["attribute", "Attribute key"]] as const).map(([value, label]) => (
                <button aria-checked={kind === value} key={value} onClick={() => setKind(value)} role="radio" type="button">
                  {label}
                </button>
              ))}
            </div>
          </div>
          <label className="logMasking__field">
            <span>Name</span>
            <input
              className="logMasking__input"
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              placeholder="Customer IDs"
              required
              value={name}
            />
          </label>
          <label className="logMasking__field">
            <span>Replace with</span>
            <input
              className="logMasking__input logMasking__input--mono"
              maxLength={100}
              onChange={(event) => setReplacement(event.target.value)}
              placeholder={defaultReplacement}
              spellCheck={false}
              value={replacement}
            />
          </label>
          <div className="logMasking__field logMasking__field--wide">
            <label htmlFor="log-masking-match">{kind === "pattern" ? "Pattern" : "Attribute key"}</label>
            <input
              aria-describedby="log-masking-match-hint"
              className="logMasking__input logMasking__input--mono"
              id="log-masking-match"
              maxLength={kind === "pattern" ? 500 : 256}
              onChange={(event) => setMatch(event.target.value)}
              placeholder={kind === "pattern" ? "cus_[A-Za-z0-9]{14}" : "user.ssn"}
              required
              spellCheck={false}
              value={match}
            />
            <small id="log-masking-match-hint">
              {kind === "pattern"
                ? "A regular expression in RE2 syntax. Lookarounds and backreferences aren't supported."
                : "Matched without regard to case. * matches any characters, as in http.request.header.*."}
            </small>
          </div>
        </div>
        {problem ? <p className="logMasking__error" role="alert">{problem}</p> : null}
        <div className="logMasking__actions">
          <button className="logMasking__button" disabled={busy} onClick={onClose} type="button">Cancel</button>
          <button className="logMasking__button logMasking__button--primary" disabled={busy} type="submit">
            {busy ? "Saving…" : "Save rule"}
          </button>
        </div>
      </div>
    </form>
  );
}
