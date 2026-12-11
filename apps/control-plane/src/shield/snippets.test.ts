import { describe, expect, it } from "vitest";
import { buildShieldAgentPrompt, buildShieldSnippet } from "./snippets";

describe("buildShieldSnippet", () => {
  it("matches the Paper Design 1-line middleware syntax on the default hosted endpoint", () => {
    const hono = buildShieldSnippet("hono", {
      ingestEndpoint: "https://superlog.sh/api/shield/v1/",
      secretKey: "shk_live_demo123",
    });
    expect(hono.install).toBe("npm install @superlog/shield");
    expect(hono.envLine).toBe("SHIELD_KEY=shk_live_demo123");
    expect(hono.code).toContain('import { shield } from "@superlog/shield/hono";');
    expect(hono.code).toContain('app.use("*", shield({ key: process.env.SHIELD_KEY }));');
    expect(hono.code).not.toContain("endpoint:");
  });

  it("includes explicit endpoint configuration for local or self-hosted endpoints", () => {
    const fastapi = buildShieldSnippet("fastapi", {
      ingestEndpoint: "http://localhost:8787/api/shield/v1",
    });
    expect(fastapi.install).toBe("pip install superlog-shield");
    expect(fastapi.code).toContain('endpoint="http://localhost:8787/api/shield/v1"');
    expect(fastapi.envLine).toBe("SHIELD_KEY=shk_live_your_key_here");

    const prompt = buildShieldAgentPrompt({
      ingestEndpoint: "http://localhost:8787/api/shield/v1",
      secretKey: "shk_live_abc",
    });
    expect(prompt).toContain("SHIELD_KEY=shk_live_abc");
    expect(prompt).toContain("http://localhost:8787/api/shield/v1");
  });
});
