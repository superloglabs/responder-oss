import { describe, expect, it } from "vitest";
import { formatCompactNumber } from "./shield-api";
import { buildShieldAgentPrompt, buildShieldSnippet } from "./snippets";

describe("buildShieldSnippet", () => {
  it("omits endpoint configuration for the default hosted endpoint", () => {
    const hono = buildShieldSnippet("hono", {
      ingestEndpoint: "https://superlog.sh/api/shield/v1/",
      secretKey: "shk_live_demo123",
    });
    expect(hono.install).toBe("npm install @superlog/shield");
    expect(hono.envLine).toBe("SHIELD_KEY=shk_live_demo123");
    expect(hono.code).toContain('import { shield } from "@superlog/shield/hono";');
    expect(hono.code).toContain('app.use("*", shield({ key: process.env.SHIELD_KEY }));');
    expect(hono.code).not.toContain("endpoint:");

    const express = buildShieldSnippet("express", {
      ingestEndpoint: "https://superlog.sh/api/shield/v1",
      keyPrefix: "shk_live_abc",
    });
    expect(express.code).toContain('import { shield } from "@superlog/shield/express";');
    expect(express.envLine).toContain("shk_live_abc");
    expect(express.code).not.toContain("endpoint:");

    const nextjs = buildShieldSnippet("nextjs", {
      ingestEndpoint: "https://superlog.sh/api/shield/v1",
    });
    expect(nextjs.fileLabel).toBe("app/api/users/route.ts");
    expect(nextjs.code).toContain("const protect = shield({ key: process.env.SHIELD_KEY });");

    const http = buildShieldSnippet("http", {
      ingestEndpoint: "https://superlog.sh/api/shield/v1",
    });
    expect(http.install).toBeNull();
    expect(http.code).toContain("https://superlog.sh/api/shield/v1/events");

    const defaultPrompt = buildShieldAgentPrompt({
      ingestEndpoint: "https://superlog.sh/api/shield/v1",
      secretKey: "shk_live_demo123",
    });
    expect(defaultPrompt).toContain("SHIELD_KEY=shk_live_demo123");
    expect(defaultPrompt).not.toContain("Pass `endpoint:");
  });

  it("includes explicit endpoint configuration for regional or self-hosted endpoints", () => {
    const fastapi = buildShieldSnippet("fastapi", {
      ingestEndpoint: "https://us.superlog.sh/api/shield/v1",
    });
    expect(fastapi.install).toBe("pip install superlog-shield");
    expect(fastapi.code).toContain('endpoint="https://us.superlog.sh/api/shield/v1"');
    expect(fastapi.envLine).toBe("SHIELD_KEY=shk_live_your_key_here");

    const prompt = buildShieldAgentPrompt({
      ingestEndpoint: "https://us.superlog.sh/api/shield/v1",
      secretKey: "shk_live_abc",
    });
    expect(prompt).toContain("SHIELD_KEY=shk_live_abc");
    expect(prompt).toContain("https://us.superlog.sh/api/shield/v1");
  });

  it("formats compact numbers cleanly across the 1k/1M rounding boundary", () => {
    expect(formatCompactNumber(999)).toBe("999");
    expect(formatCompactNumber(999_949)).toBe("999.9k");
    expect(formatCompactNumber(999_950)).toBe("1M");
    expect(formatCompactNumber(1_000_000)).toBe("1M");
  });
});
