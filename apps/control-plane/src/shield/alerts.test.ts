import { describe, expect, it } from "vitest";
import type { AgentOptions } from "../agents-api";
import { alertChannelAvailable, alertMention, slackAccountNames } from "./alerts";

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
});
