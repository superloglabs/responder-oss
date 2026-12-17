import { describe, expect, it } from "vitest";
import {
  mcpClientLabel,
  mcpSetupPrompt,
  oauthAuthorizationRequest,
  oauthClientDisplayName,
  oauthErrorMessage,
  oauthNextUrl,
  oauthRequestExpired,
  signedOAuthQuery,
  trialStartedOnReturn,
  trialNeededBeforeConsent,
} from "./oauth-authorization";

describe("MCP OAuth page", () => {
  it("reads the client and return host from a signed request", () => {
    expect(
      oauthAuthorizationRequest(
        "?client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A6274%2Fcallback&sig=s",
      ),
    ).toEqual({ clientId: "abc", redirectHost: "localhost:6274" });
    expect(
      oauthAuthorizationRequest("?client_id=abc&redirect_uri=cursor%3A%2F%2Fauth&sig=s"),
    ).toEqual({ clientId: "abc", redirectHost: "cursor://auth" });
    expect(
      oauthAuthorizationRequest("?client_id=abc&redirect_uri=vscode%3A%2Fcallback&sig=s"),
    ).toEqual({ clientId: "abc", redirectHost: "vscode" });
  });

  it("treats an unsigned or incomplete request as missing", () => {
    expect(oauthAuthorizationRequest("?client_id=abc")).toBeNull();
    expect(oauthAuthorizationRequest("?sig=s")).toBeNull();
    expect(oauthAuthorizationRequest("")).toBeNull();
  });

  it("names clients that did not register a name", () => {
    expect(oauthClientDisplayName(" Claude Code ")).toBe("Claude Code");
    expect(oauthClientDisplayName("")).toBe("An MCP client");
    expect(oauthClientDisplayName(undefined)).toBe("An MCP client");
  });

  it("reads the next step and errors from the authorization server", () => {
    expect(oauthNextUrl({ redirect: true, url: "http://localhost/cb?code=1" })).toBe(
      "http://localhost/cb?code=1",
    );
    expect(oauthNextUrl({ redirect: true })).toBeNull();
    expect(oauthErrorMessage({ error_description: "invalid redirect uri" })).toBe(
      "invalid redirect uri",
    );
    expect(oauthErrorMessage(null)).toBe(
      "Could not finish connecting. Start again from your MCP client.",
    );
  });
});

describe("MCP sign-up helpers", () => {
  it("keeps only the signed part of the authorization request", () => {
    const search = "?client_id=abc&scope=mcp&exp=10&ba_param=ba_param&ba_param=client_id&ba_param=exp&ba_param=scope&sig=s&trial=started";
    expect(signedOAuthQuery(search)).toBe(
      "client_id=abc&scope=mcp&exp=10&ba_param=ba_param&ba_param=client_id&ba_param=exp&ba_param=scope&sig=s",
    );
    expect(signedOAuthQuery("?client_id=abc&sig=s")).toBeNull();
    expect(signedOAuthQuery("?client_id=abc&ba_param=client_id")).toBeNull();
  });

  it("tells when the signed request has expired", () => {
    expect(oauthRequestExpired("?exp=100", 101_000)).toBe(true);
    expect(oauthRequestExpired("?exp=100", 99_000)).toBe(false);
    expect(oauthRequestExpired("?client_id=abc", 99_000)).toBe(false);
  });

  it("reads the return from checkout", () => {
    expect(trialStartedOnReturn("?sig=s&trial=started")).toBe(true);
    expect(trialStartedOnReturn("?sig=s")).toBe(false);
  });

  it("offers Claude Code its slash command and others plain text", () => {
    expect(mcpSetupPrompt("Claude Code")).toBe("/mcp__superlog__setup");
    expect(mcpSetupPrompt("claude-code (Claude Code)")).toBe("/mcp__superlog__setup");
    expect(mcpSetupPrompt("Claude Code (superlog-local)")).toBe("/mcp__superlog-local__setup");
    expect(mcpSetupPrompt("Claude Code (my superlog)")).toBe("/mcp__my_superlog__setup");
    expect(mcpSetupPrompt("Cursor")).toBe("Set up Superlog in this project");
    expect(mcpSetupPrompt(null)).toBe("Set up Superlog in this project");
  });

  it("names the client in copy", () => {
    expect(mcpClientLabel("Codex")).toBe("Codex");
    expect(mcpClientLabel("Claude Code (superlog-local)")).toBe("Claude Code");
    expect(mcpClientLabel("claude-code (Claude Code)")).toBe("Claude Code");
    expect(mcpClientLabel("An MCP client")).toBe("your agent");
    expect(mcpClientLabel(null)).toBe("your agent");
  });
});

describe("trialNeededBeforeConsent", () => {
  it("asks for the trial only for a workspace without it and without a Signal plan", () => {
    expect(trialNeededBeforeConsent({ active: false, signalPlan: false })).toBe(true);
    expect(trialNeededBeforeConsent({ active: false })).toBe(true);
    expect(trialNeededBeforeConsent({ active: false, signalPlan: true })).toBe(false);
    expect(trialNeededBeforeConsent({ active: true })).toBe(false);
    // A workspace not billed per GB, or billing that can't be read, has no answer.
    expect(trialNeededBeforeConsent(null)).toBe(false);
  });
});
