import { describe, expect, it } from "vitest";
import { signupSourceFromPageUrl } from "./signup-sources.js";

const origins = ["https://app.example.test", "https://www.example.test"];

describe("signupSourceFromPageUrl", () => {
  it("reads an ad landing's campaign tags", () => {
    expect(
      signupSourceFromPageUrl(
        "https://app.example.test/app?utm_source=AdNetwork&utm_medium=cpc&utm_campaign=launch-1&bfcid=abc",
        origins,
      ),
    ).toEqual({
      entry: "web",
      entryPath: "/app",
      utmCampaign: "launch-1",
      utmMedium: "cpc",
      utmSource: "adnetwork",
    });
  });

  it("marks a sign-up from an MCP client's sign-in page", () => {
    expect(
      signupSourceFromPageUrl("https://app.example.test/oauth/authorize?client_id=x&sig=y", origins),
    ).toMatchObject({ entry: "mcp", entryPath: "/oauth/authorize", utmSource: null });
  });

  it("marks an invitation without keeping its id", () => {
    expect(
      signupSourceFromPageUrl(
        "https://www.example.test/invite/0b8f5c4e-1111-4222-8333-944455556666",
        origins,
      ),
    ).toMatchObject({ entry: "invitation", entryPath: "/invite" });
  });

  it("ignores pages on other sites", () => {
    expect(signupSourceFromPageUrl("https://accounts.provider.test/?utm_source=x", origins)).toEqual({
      entry: "unknown",
      entryPath: null,
      utmCampaign: null,
      utmMedium: null,
      utmSource: null,
    });
  });

  it("returns unknown without a page or for an unparseable one", () => {
    expect(signupSourceFromPageUrl(null, origins).entry).toBe("unknown");
    expect(signupSourceFromPageUrl("http://[bad", origins).entry).toBe("unknown");
  });

  it("drops campaign tags that are not short labels", () => {
    expect(
      signupSourceFromPageUrl(
        `https://app.example.test/app?utm_source=${encodeURIComponent("a b<script>")}&utm_campaign=${"x".repeat(65)}`,
        origins,
      ),
    ).toMatchObject({ utmCampaign: null, utmSource: null });
  });
});
