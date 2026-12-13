import { useState } from "react";
import { Link } from "react-router-dom";
import { refreshSlackAgentOptions, type AgentOptions } from "../agents-api";
import { Button } from "../design-system";
import { ChannelSelect } from "../signal/setup-shared";
import { slackChannels } from "../signal/setup-data";
import "../signal/signal.css";
import { alertChannelAvailable, slackAccountNames } from "./alerts";
import {
  sendShieldTestAlert,
  type ShieldAlertMention,
  type ShieldSlackChannel,
} from "./shield-api";

function SlackMark() {
  return (
    <svg aria-hidden="true" height="22" style={{ flexShrink: 0 }} viewBox="0 0 24 24" width="22">
      <path d="M6 15a2 2 0 1 1-2-2h2v2Zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5Z" fill="#E01E5A" />
      <path d="M9 6a2 2 0 1 1 2-2v2H9Zm0 1a2 2 0 1 1 0 4H4a2 2 0 1 1 0-4h5Z" fill="#36C5F0" />
      <path d="M18 9a2 2 0 1 1 2 2h-2V9Zm-1 0a2 2 0 1 1-4 0V4a2 2 0 1 1 4 0v5Z" fill="#2EB67D" />
      <path d="M15 18a2 2 0 1 1-2 2v-2h2Zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5Z" fill="#ECB22E" />
    </svg>
  );
}

type TestState = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "failed"; message: string };

// The Slack part of Shield's settings: the channel blocks are posted to, who
// is mentioned when a signed-in user is blocked, and whether each person's
// alerts share a thread.
export function ShieldAlertSettingsRows({
  options,
  optionsError,
  onOptions,
  slack,
  onSlack,
  mention,
  onMention,
  groupByUser,
  onGroupByUser,
}: {
  options: AgentOptions | null;
  optionsError: boolean;
  onOptions: (options: AgentOptions) => void;
  slack: ShieldSlackChannel | null;
  onSlack: (slack: ShieldSlackChannel | null) => void;
  mention: ShieldAlertMention;
  onMention: (mention: ShieldAlertMention) => void;
  groupByUser: boolean;
  onGroupByUser: (groupByUser: boolean) => void;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const [test, setTest] = useState<TestState>({ kind: "idle" });

  const workspace = slackAccountNames(options);
  const connected = workspace.length > 0;
  const hasChannels = options ? slackChannels(options).length > 0 : false;
  const channelAvailable = alertChannelAvailable(options, slack);

  async function refresh() {
    setRefreshing(true);
    setRefreshError(false);
    try {
      onOptions(await refreshSlackAgentOptions());
    } catch {
      setRefreshError(true);
    } finally {
      setRefreshing(false);
    }
  }

  async function sendTest() {
    if (!slack) return;
    setTest({ kind: "sending" });
    try {
      await sendShieldTestAlert(slack);
      setTest({ kind: "sent" });
    } catch (cause) {
      setTest({
        kind: "failed",
        message: cause instanceof Error ? cause.message : "Could not send the test message.",
      });
    }
  }

  function chooseChannel(next: ShieldSlackChannel | null) {
    setTest({ kind: "idle" });
    onSlack(next);
  }

  const channelDescription = refreshError
    ? "Could not reload Slack's channels. Try again."
    : !hasChannels
      ? "The Slack app is not in any channel yet. In Slack, open the channel and invite the app, then refresh."
      : slack && !channelAvailable
        ? "Shield can no longer post in the saved channel. Choose another, or invite the app back."
        : "Every block is posted here. In Watch, every would-be block.";

  return (
    <div className="shieldSettingsRows">
      <div className="shieldSettingRow">
        <div style={{ alignItems: "center", display: "flex", gap: 12 }}>
          <SlackMark />
          <div className="shieldSettingRow__copy">
            <strong>Slack</strong>
            <span>
              {optionsError
                ? "Could not load your Slack connection. Reload the page to try again."
                : !options
                  ? "Loading…"
                  : connected
                    ? workspace
                    : "Slack isn't connected. Connect it in Settings to get alerts."}
            </span>
          </div>
        </div>
        <Link className="shieldNavButton" to="/settings">
          {connected ? "Change workspace" : "Connect Slack"}
        </Link>
      </div>

      {connected && (
        <div className="shieldSettingRow">
          <div className="shieldSettingRow__copy">
            <strong>Alert channel</strong>
            <span role={refreshError || !hasChannels ? "alert" : undefined}>{channelDescription}</span>
            {test.kind === "sent" && <span role="status">Sent. Check the channel.</span>}
            {test.kind === "failed" && (
              <span className="shieldErrorText" role="alert">
                {test.message}
              </span>
            )}
          </div>
          <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
            {hasChannels && options ? (
              <>
                <ChannelSelect
                  id="shield-alert-channel"
                  label="Alert channel"
                  onChange={chooseChannel}
                  options={options}
                  value={slack}
                />
                {slack && (
                  <Button size="small" variant="secondary" onClick={() => chooseChannel(null)}>
                    Turn off
                  </Button>
                )}
                <Button
                  disabled={!slack || !channelAvailable || test.kind === "sending"}
                  loading={test.kind === "sending"}
                  onClick={() => void sendTest()}
                  size="small"
                  variant="secondary"
                >
                  Send test message
                </Button>
              </>
            ) : null}
            <Button
              disabled={refreshing}
              loading={refreshing}
              onClick={() => void refresh()}
              size="small"
              variant="secondary"
            >
              Refresh channels
            </Button>
          </div>
        </div>
      )}

      <div className="shieldSettingRow">
        <div className="shieldSettingRow__copy">
          <strong>Mention when a signed-in user is blocked</strong>
          <span>A signed-in account abusing your API usually needs a person to look.</span>
        </div>
        <select
          aria-label="Mention target"
          className="shieldSelect"
          onChange={(event) => onMention(event.target.value as ShieldAlertMention)}
          value={mention}
        >
          <option value="">No one</option>
          <option value="@here">@here</option>
          <option value="@channel">@channel</option>
        </select>
      </div>

      <div className="shieldSettingRow">
        <div className="shieldSettingRow__copy">
          <strong>Group by user</strong>
          <span>One message per person. New IPs and sessions they switch to go in its thread.</span>
        </div>
        <button
          aria-checked={groupByUser}
          aria-label="Group alerts by user"
          className="shieldToggle"
          onClick={() => onGroupByUser(!groupByUser)}
          role="switch"
          type="button"
        >
          <span />
        </button>
      </div>
    </div>
  );
}
