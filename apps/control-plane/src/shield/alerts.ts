import type { AgentOptions } from "../agents-api";
import type { ShieldAlertMention, ShieldSlackChannel } from "./shield-api";

const MENTIONS: readonly ShieldAlertMention[] = ["", "@here", "@channel"];

// Older settings could hold other mention labels; anything Shield cannot post
// counts as no mention.
export function alertMention(value: unknown): ShieldAlertMention {
  return MENTIONS.includes(value as ShieldAlertMention) ? (value as ShieldAlertMention) : "";
}

export function slackAccountNames(options: AgentOptions | null): string {
  return (options?.accounts ?? [])
    .filter((account) => account.provider === "slack")
    .map((account) => account.displayName)
    .join(", ");
}

// Whether the saved channel is still one the Slack app can post in. A channel
// the app left, or a Slack workspace that was disconnected, is not.
export function alertChannelAvailable(
  options: AgentOptions | null,
  slack: ShieldSlackChannel | null,
): boolean {
  if (!options || !slack) return false;
  return options.resources.some(
    (resource) =>
      resource.kind === "slack_channel" &&
      resource.integrationAccountId === slack.integrationAccountId &&
      resource.externalId === slack.channelId,
  );
}

// What the alert channel row says under its title.
export function alertChannelDescription(state: {
  refreshError: boolean;
  hasChannels: boolean;
  slack: ShieldSlackChannel | null;
  channelAvailable: boolean;
}): string {
  if (state.refreshError) return "Could not reload Slack's channels. Try again.";
  if (!state.hasChannels) {
    return "The Slack app is not in any channel yet. In Slack, open the channel and invite the app, then refresh.";
  }
  if (!state.slack) return "Alerts are off. Choose a channel to get a message for every block.";
  if (!state.channelAvailable) {
    return "Shield can no longer post in the saved channel. Choose another, or invite the app back.";
  }
  return "Every block is posted here. In Watch, would-be blocks are posted too.";
}
