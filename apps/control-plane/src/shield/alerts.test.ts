import { describe, expect, it } from "vitest";
import type { AgentOptions } from "../agents-api";
import { alertChannelAvailable, alertChannelDescription, alertMention, slackAccountNames } from "./alerts";

const options: AgentOptions = {
  accounts: [
    { id: "acct-slack", provider: "slack", displayName: "Example Co" },
    { id: "acct-gh", provider: "github", displayName: "example" },
  ],
  resources: [
    { id: "r1", integrationAccountId: "acct-slack", kind: "slack_channel", externalId: "C1", displayName: "abuse" },
    { id: "r2", integrationAccountId: "acct-sentry", kind: "sentry_project", externalId: "C2", displayName: "web" },
  ],
  repositories: [],
  secrets: [],
};

describe("Shield alert settings", () => {
  it("keeps only mentions Slack can post", () => {
    expect(alertMention("@here")).toBe("@here");
    expect(alertMention("@channel")).toBe("@channel");
    expect(alertMention("@oncall")).toBe("");
    expect(alertMention("No one")).toBe("");
    expect(alertMention(undefined)).toBe("");
  });

  it("names the connected Slack workspaces", () => {
    expect(slackAccountNames(options)).toBe("Example Co");
    expect(slackAccountNames(null)).toBe("");
  });

  it("knows whether the saved channel is still available", () => {
    expect(alertChannelAvailable(options, { integrationAccountId: "acct-slack", channelId: "C1" })).toBe(true);
    expect(alertChannelAvailable(options, { integrationAccountId: "acct-slack", channelId: "C9" })).toBe(false);
    expect(alertChannelAvailable(options, { integrationAccountId: "acct-sentry", channelId: "C2" })).toBe(false);
    expect(alertChannelAvailable(options, null)).toBe(false);
    expect(alertChannelAvailable(null, { integrationAccountId: "acct-slack", channelId: "C1" })).toBe(false);
  });

  it("says alerts are off when no channel is chosen", () => {
    const base = { refreshError: false, hasChannels: true, channelAvailable: false };
    expect(alertChannelDescription({ ...base, slack: null })).toBe(
      "Alerts are off. Choose a channel to get a message for every block.",
    );
    expect(
      alertChannelDescription({ ...base, slack: { integrationAccountId: "a", channelId: "C1" }, channelAvailable: true }),
    ).toBe("Every block is posted here. In Watch, would-be blocks are posted too.");
    expect(alertChannelDescription({ ...base, slack: { integrationAccountId: "a", channelId: "C9" } })).toContain(
      "can no longer post",
    );
  });
});
