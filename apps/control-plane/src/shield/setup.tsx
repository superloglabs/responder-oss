import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { authClient } from "../auth-client";
import { Button } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import { publishShieldSetupComplete } from "./setup-state";
import {
  bootstrapShieldKey,
  createShieldApiKey,
  fetchShieldSetupState,
  formatRelativeTime,
  simulateShieldProbe,
  updateShieldSettings,
  type ShieldSetupStateResponse,
  type ShieldUiMode,
} from "./shield-api";
import {
  buildShieldAgentPrompt,
  buildShieldSnippet,
  type ShieldFramework,
} from "./snippets";

const PRIMARY_FRAMEWORKS: Array<{ label: string; value: ShieldFramework }> = [
  { label: "Hono", value: "hono" },
  { label: "Express", value: "express" },
  { label: "Next.js", value: "nextjs" },
  { label: "FastAPI", value: "fastapi" },
];

const BLOCK_DURATIONS = [
  { label: "15 minutes", value: 900 },
  { label: "1 hour", value: 3600 },
  { label: "24 hours", value: 86400 },
  { label: "7 days", value: 604800 },
];

function SlackMark() {
  return (
    <svg aria-hidden="true" height="22" viewBox="0 0 24 24" width="22">
      <path d="M6 15a2 2 0 1 1-2-2h2v2Zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5Z" fill="#E01E5A" />
      <path d="M9 6a2 2 0 1 1 2-2v2H9Zm0 1a2 2 0 1 1 0 4H4a2 2 0 1 1 0-4h5Z" fill="#36C5F0" />
      <path d="M18 9a2 2 0 1 1 2 2h-2V9Zm-1 0a2 2 0 1 1-4 0V4a2 2 0 1 1 4 0v5Z" fill="#2EB67D" />
      <path d="M15 18a2 2 0 1 1-2 2v-2h2Zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5Z" fill="#ECB22E" />
    </svg>
  );
}

export function ShieldSetup() {
  useDocumentTitle("Shield · Setup");
  const { step: stepParam } = useParams();
  const navigate = useNavigate();
  const session = authClient.useSession();
  const activeOrg = authClient.useActiveOrganization();
  const organizationId = session.data?.session.activeOrganizationId;

  const step: 1 | 2 = stepParam === "policy" || stepParam === "2" ? 2 : 1;

  const [state, setState] = useState<ShieldSetupStateResponse | null>(null);
  const [secretKey, setSecretKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [framework, setFramework] = useState<ShieldFramework>("hono");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [rotatingKey, setRotatingKey] = useState(false);
  const [simulating, setSimulating] = useState(false);

  // Step 2 policy draft
  const [modeDraft, setModeDraft] = useState<ShieldUiMode>("watch");
  const [ttlDraft, setTtlDraft] = useState<number>(3600);
  const [rulesDraft, setRulesDraft] = useState<string[]>([]);
  const [addingRule, setAddingRule] = useState(false);
  const [newRuleText, setNewRuleText] = useState("");
  const [slackChannel, setSlackChannel] = useState("");
  const [mentionTarget, setMentionTarget] = useState("");
  const [groupByUser, setGroupByUser] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([fetchShieldSetupState(), bootstrapShieldKey().catch(() => null)])
      .then(([loaded, boot]) => {
        if (!active) return;
        setState(loaded);
        setModeDraft(loaded.uiMode);
        setTtlDraft(loaded.settings.banTtlSeconds);
        setRulesDraft(loaded.settings.neverBlockRules);
        setSlackChannel(loaded.settings.alertSettings.slackChannel ?? "");
        const loadedMention = loaded.settings.alertSettings.mentionOnSignedInBlock;
        setMentionTarget(loadedMention && loadedMention !== "No one" ? loadedMention : "");
        setGroupByUser(loaded.settings.alertSettings.groupByUser);
        if (boot?.secretKey) {
          setSecretKey(boot.secretKey);
        }
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "Could not load Shield setup.");
      });
    return () => {
      active = false;
    };
  }, []);

  // Live poll on Step 1 while waiting for the first SDK request
  useEffect(() => {
    if (step !== 1 || !state || state.hasReceivedEvents) return;
    const timer = window.setInterval(() => {
      fetchShieldSetupState()
        .then((next) => setState(next))
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [step, state]);

  async function copyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1600);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  async function handleMintFreshKey() {
    setRotatingKey(true);
    setError(null);
    try {
      const created = await createShieldApiKey("API Key");
      setSecretKey(created.secretKey);
      const refreshed = await fetchShieldSetupState();
      setState(refreshed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create key.");
    } finally {
      setRotatingKey(false);
    }
  }

  async function handleSimulateFirstRequest() {
    setSimulating(true);
    setError(null);
    try {
      await simulateShieldProbe();
      const refreshed = await fetchShieldSetupState();
      setState(refreshed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send test requests.");
    } finally {
      setSimulating(false);
    }
  }

  function handleCommitRule() {
    const clean = newRuleText.trim();
    if (clean && !rulesDraft.includes(clean)) {
      setRulesDraft([...rulesDraft, clean]);
    }
    setNewRuleText("");
    setAddingRule(false);
  }

  async function handleSavePolicyAndFinish() {
    setSavingPolicy(true);
    setError(null);
    try {
      await updateShieldSettings({
        mode: modeDraft,
        setupComplete: true,
        banTtlSeconds: ttlDraft,
        neverBlockRules: rulesDraft,
        alertSettings: {
          slackChannel: slackChannel || null,
          mentionOnSignedInBlock: mentionTarget,
          groupByUser,
        },
      });
      if (organizationId) {
        publishShieldSetupComplete(organizationId, true);
      }
      navigate("/shield/overview");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save Shield settings.");
    } finally {
      setSavingPolicy(false);
    }
  }

  if (!state) {
    return error ? (
      <div className="shieldCenteredState">
        <p className="shieldErrorText" role="alert">
          {error}
        </p>
      </div>
    ) : (
      <p className="shieldLoading" role="status">
        Loading…
      </p>
    );
  }

  const primaryKeyPrefix = state.apiKeys[0]?.keyPrefix ?? null;
  const snippet = buildShieldSnippet(framework, {
    ingestEndpoint: state.ingestEndpoint,
    secretKey,
    keyPrefix: primaryKeyPrefix,
  });
  const agentPrompt = buildShieldAgentPrompt({
    ingestEndpoint: state.ingestEndpoint,
    secretKey,
    keyPrefix: primaryKeyPrefix,
  });

  if (step === 1) {
    const codeLines = snippet.code.split("\n");
    const keyEqIndex = snippet.envLine.indexOf("=");
    const envName = snippet.envLine.slice(0, keyEqIndex + 1);
    const envVal = snippet.envLine.slice(keyEqIndex + 1);

    return (
      <section className="shieldContainer shieldContainer--setup">
        <header className="shieldWelcome">
          <h1>Welcome to Shield</h1>
          <p>Step 1 out of 2</p>
        </header>

        <div className="shieldIntroBlock">
          <h2>Add Shield to your API</h2>
          <p>
            Shield watches the requests your API serves, spots abuse like probing and free-credit
            farming, and blocks it.
            <br />
            One middleware line. No DNS or frontend changes.
          </p>
        </div>

        {error ? (
          <p className="shieldErrorText" role="alert">
            {error}
          </p>
        ) : null}

        <div className="shieldAgentPromptCard">
          <div className="shieldAgentPromptCard__copy">
            <h3>Let your coding agent add it</h3>
            <p>
              Paste the prompt into Claude Code, Cursor, or Codex. It finds your server entry point,
              adds the middleware, and sets the key.
            </p>
          </div>
          <Button
            onClick={() => void copyText("agent-prompt", agentPrompt)}
            variant="primary"
          >
            {copiedId === "agent-prompt" ? (
              <>
                <IconCheck size={14} /> Copied
              </>
            ) : (
              <>
                <IconCopy size={14} /> Copy prompt
              </>
            )}
          </Button>
        </div>

        <div className="shieldFrameworkBar">
          <div className="shieldFrameworkBar__left">
            <span className="shieldFrameworkBar__label">Or add it yourself</span>
            <div aria-label="Backend framework" className="shieldFrameworkTabs" role="tablist">
              {PRIMARY_FRAMEWORKS.map((item) => (
                <button
                  aria-selected={framework === item.value}
                  key={item.value}
                  onClick={() => setFramework(item.value)}
                  role="tab"
                  type="button"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <button
            className="shieldSubtleLink"
            onClick={() => setFramework(framework === "http" ? "hono" : "http")}
            type="button"
          >
            {framework === "http"
              ? "Back to framework SDKs"
              : "Something else? Use the HTTP API."}
          </button>
        </div>

        <div className="shieldInstallSteps">
          {snippet.install ? (
            <div className="shieldStepCard">
              <div className="shieldStepCard__head">
                <div className="shieldStepCard__title">
                  <span className="shieldStepCard__num">1</span>
                  <span>Install the package</span>
                </div>
                <span className="shieldStepCard__meta">{snippet.runtimeBadge}</span>
              </div>
              <div className="shieldStepCard__commandRow">
                <span>
                  <span className="shieldStepCard__dollar">$</span>
                  {snippet.install}
                </span>
                <button
                  className="shieldCopyInline"
                  onClick={() => void copyText("install", snippet.install!)}
                  type="button"
                >
                  {copiedId === "install" ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          ) : null}

          <div className="shieldStepCard">
            <div className="shieldStepCard__head">
              <div className="shieldStepCard__title">
                <span className="shieldStepCard__num">{snippet.install ? "2" : "1"}</span>
                <span>
                  {framework === "http"
                    ? "Send request batches from your server"
                    : "Add the middleware before your routes"}
                </span>
              </div>
              <div style={{ alignItems: "center", display: "flex", gap: 12 }}>
                <span className="shieldStepCard__meta">{snippet.fileLabel}</span>
                <button
                  className="shieldCopyInline"
                  onClick={() => void copyText("code", snippet.code)}
                  type="button"
                >
                  {copiedId === "code" ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            <div className="shieldCodeLines">
              <div aria-hidden="true" className="shieldCodeLines__nums">
                {codeLines.map((_, idx) => (
                  <span key={idx}>{idx + 1}</span>
                ))}
              </div>
              <pre>
                <code>{snippet.code}</code>
              </pre>
            </div>
          </div>

          <div className="shieldStepCard">
            <div className="shieldStepCard__head">
              <div className="shieldStepCard__title">
                <span className="shieldStepCard__num">{snippet.install ? "3" : "2"}</span>
                <span>Set the key where your API runs</span>
              </div>
              <span className="shieldStepCard__meta">Shown once · stored hashed</span>
            </div>
            <div className="shieldStepCard__commandRow">
              <span>
                {envName}
                <span className="shieldStepCard__secretValue">{envVal}</span>
              </span>
              <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                {!secretKey ? (
                  <button
                    className="shieldCopyInline"
                    disabled={rotatingKey}
                    onClick={() => void handleMintFreshKey()}
                    type="button"
                  >
                    {rotatingKey ? "Creating…" : "New key"}
                  </button>
                ) : null}
                {secretKey ? (
                  <button
                    className="shieldCopyInline"
                    onClick={() => void copyText("env", snippet.envLine)}
                    type="button"
                  >
                    {copiedId === "env" ? "Copied" : "Copy"}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>

        <footer className="shieldSetupFooter">
          <div className="shieldWaitIndicator">
            <span
              aria-hidden="true"
              className={`shieldPulseDot${state.hasReceivedEvents ? " shieldPulseDot--ready" : ""}`}
            />
            {state.hasReceivedEvents ? (
              <span>
                <strong style={{ color: "#121212" }}>Receiving requests</strong> from{" "}
                {state.serviceHost ?? "your API"}
                {state.lastEventAt ? ` (${formatRelativeTime(state.lastEventAt)})` : ""}.
              </span>
            ) : (
              <span>
                <strong style={{ color: "#121212" }}>Waiting for the first request.</strong> This
                page updates when your API sends one.{" "}
                <button
                  className="shieldSubtleLink"
                  disabled={simulating}
                  onClick={() => void handleSimulateFirstRequest()}
                  type="button"
                >
                  {simulating ? "Sending test traffic…" : "Send test traffic"}
                </button>
              </span>
            )}
          </div>

          <Button onClick={() => navigate("/shield/setup/policy")} variant="primary">
            Continue
          </Button>
        </footer>
      </section>
    );
  }

  const ctaLabel = state.setupComplete
    ? "Save changes"
    : modeDraft === "block"
      ? "Start blocking"
      : modeDraft === "off"
        ? "Save with Shield off"
        : "Start watching";
  const activeInstances = Math.max(1, state.instanceCount);
  const defaultChannels = ["#security", "#alerts", "#engineering"];
  const channelOptions =
    slackChannel && !defaultChannels.includes(slackChannel)
      ? [slackChannel, ...defaultChannels]
      : defaultChannels;

  return (
    <section className="shieldContainer shieldContainer--setup">
      <header className="shieldWelcome">
        <div style={{ alignItems: "center", display: "flex", justifyContent: "space-between" }}>
          <h1>Welcome to Shield</h1>
          <Link className="shieldSubtleLink" to="/shield/setup">
            ← Step 1: SDK & keys
          </Link>
        </div>
        <p>Step 2 out of 2</p>
      </header>

      {error ? (
        <p className="shieldErrorText" role="alert">
          {error}
        </p>
      ) : null}

      <div className="shieldReceivingBanner">
        <div className="shieldReceivingBanner__left">
          <div className="shieldReceivingBanner__host">
            {state.serviceHost ?? "your API"} ·{" "}
            <span className="shieldReceivingBanner__live">
              {state.hasReceivedEvents ? "Receiving" : "Ready"}
            </span>
          </div>
          <div className="shieldReceivingBanner__sub">
            {state.hasReceivedEvents ? (
              <>
                {state.recentRequests5m.toLocaleString()}{" "}
                {state.recentRequests5m === 1 ? "request" : "requests"} from {activeInstances}{" "}
                {activeInstances === 1 ? "instance" : "instances"} in the last 5 minutes
                {state.recentRequests5m === 0 && state.eventsScoredTotal > 0
                  ? ` (${state.eventsScoredTotal.toLocaleString()} total received).`
                  : "."}
                {state.lastEventAt ? ` Last one ${formatRelativeTime(state.lastEventAt)}.` : ""}
              </>
            ) : (
              <>
                No live traffic yet.{" "}
                <button
                  className="shieldSubtleLink"
                  disabled={simulating}
                  onClick={() => void handleSimulateFirstRequest()}
                  type="button"
                >
                  {simulating ? "Sending test traffic…" : "Send sample requests"}
                </button>
              </>
            )}
          </div>
        </div>
        <span className="shieldReceivingBanner__sdk">{state.sdkLabel}</span>
      </div>

      <section className="shieldSettingsSection">
        <div className="shieldSettingsSection__head">
          <h2>What Shield does</h2>
          <p>Shield scores each user’s recent requests and acts when it sees abuse.</p>
        </div>

        <div className="shieldSettingsRows">
          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>When Shield spots abuse</strong>
              <span>
                Start with Watch only. Shield lists who it would block so you can check before
                blocking anyone.
              </span>
            </div>
            <div aria-label="When Shield spots abuse" className="shieldSegGroup" role="group">
              {(
                [
                  { label: "Off", value: "off" },
                  { label: "Watch only", value: "watch" },
                  { label: "Block", value: "block" },
                ] as const
              ).map((opt) => (
                <button
                  aria-pressed={modeDraft === opt.value}
                  key={opt.value}
                  onClick={() => setModeDraft(opt.value)}
                  type="button"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>Block for</strong>
              <span>
                A block covers the person, not just the IP: their session and every IP they switch
                to.
              </span>
            </div>
            <select
              aria-label="Block duration"
              className="shieldSelect"
              onChange={(event) => setTtlDraft(Number(event.target.value))}
              value={ttlDraft}
            >
              {BLOCK_DURATIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>Never block</strong>
              <span>Your office, uptime checks, and routes that only machines call.</span>
            </div>
            <div className="shieldRuleChips">
              {rulesDraft.map((rule) => (
                <span className="shieldRuleChip" key={rule}>
                  <code>{rule}</code>
                  <button
                    aria-label={`Remove ${rule}`}
                    onClick={() => setRulesDraft(rulesDraft.filter((r) => r !== rule))}
                    type="button"
                  >
                    ×
                  </button>
                </span>
              ))}
              {addingRule ? (
                <form
                  className="shieldAddRuleInline"
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleCommitRule();
                  }}
                >
                  <input
                    aria-label="CIDR or route prefix"
                    autoFocus
                    onBlur={handleCommitRule}
                    onChange={(event) => setNewRuleText(event.target.value)}
                    placeholder="203.0.113.0/24"
                    value={newRuleText}
                  />
                </form>
              ) : (
                <button
                  className="shieldSubtleLink"
                  onClick={() => setAddingRule(true)}
                  style={{ fontWeight: 500 }}
                  type="button"
                >
                  + Add rule
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="shieldSettingsSection">
        <div className="shieldSettingsSection__head">
          <h2>
            Alerts <span className="shieldSettingsSection__optional">· Optional</span>
          </h2>
          <p>
            Get a Slack message when Shield blocks someone. You can skip this and check the Users
            page instead.
          </p>
        </div>

        <div className="shieldSettingsRows">
          <div className="shieldSettingRow">
            <div style={{ alignItems: "center", display: "flex", gap: 12 }}>
              <SlackMark />
              <div className="shieldSettingRow__copy">
                <strong>Slack</strong>
                <span>{activeOrg.data?.name ?? "Workspace"}</span>
              </div>
            </div>
            <Link className="shieldNavButton" to="/settings">
              Change workspace
            </Link>
          </div>

          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>Security channel</strong>
              <span>Every block, or would-be block in Watch only, is posted here.</span>
            </div>
            <select
              aria-label="Security channel"
              className="shieldSelect"
              onChange={(event) => setSlackChannel(event.target.value)}
              value={slackChannel}
            >
              <option value="">Off</option>
              {channelOptions.map((ch) => (
                <option key={ch} value={ch}>
                  {ch.startsWith("#") ? `# ${ch.slice(1)}` : ch}
                </option>
              ))}
            </select>
          </div>

          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>Mention when a signed-in user is blocked</strong>
              <span>A signed-in account abusing your API usually needs a person to look.</span>
            </div>
            <select
              aria-label="Mention target"
              className="shieldSelect"
              onChange={(event) => setMentionTarget(event.target.value)}
              value={mentionTarget}
            >
              <option value="">No one</option>
              <option value="@here">@here</option>
              <option value="@oncall">@oncall</option>
            </select>
          </div>

          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>Group by user</strong>
              <span>
                One message per person. New IPs and sessions they switch to go in its thread.
              </span>
            </div>
            <button
              aria-checked={groupByUser}
              aria-label="Group alerts by user"
              className="shieldToggle"
              onClick={() => setGroupByUser((v) => !v)}
              role="switch"
              type="button"
            >
              <span />
            </button>
          </div>
        </div>
      </section>

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button
          loading={savingPolicy}
          onClick={() => void handleSavePolicyAndFinish()}
          variant="primary"
        >
          {ctaLabel}
        </Button>
      </div>
    </section>
  );
}
