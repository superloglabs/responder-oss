import { describe, expect, it } from "vitest";
import { formatCompactNumber } from "./shield-api";
import { buildShieldAgentPrompt, buildShieldSnippet } from "./snippets";

describe("buildShieldSnippet", () => {
  it("omits endpoint configuration for the default hosted endpoint", () => {
    const hono = buildShieldSnippet("hono", {
      ingestEndpoint: "https://superlog.sh/api/shield/v2/",
      secretKey: "shk_live_demo123",
    });
    expect(hono.install).toBe("npm install @superlog/shield");
    expect(hono.envLine).toBe("SHIELD_KEY=shk_live_demo123");
    expect(hono.code).toContain('import { createShield } from "@superlog/shield/hono";');
    expect(hono.code).toContain("const shield = createShield({ key: process.env.SHIELD_KEY! });");
    expect(hono.code).toContain("app.use(shield.middleware({");
    expect(hono.code).not.toContain("endpoint:");
    // The snippet reads process.env, which Cloudflare Workers does not have.
    expect(hono.runtimeBadge).not.toContain("Workers");

    const express = buildShieldSnippet("express", {
      ingestEndpoint: "https://superlog.sh/api/shield/v2",
      keyPrefix: "shk_live_abc",
    });
    expect(express.code).toContain('import { createShield } from "@superlog/shield/express";');
    expect(express.envLine).toContain("shk_live_abc");
    expect(express.code).not.toContain("endpoint:");

    const nextjs = buildShieldSnippet("nextjs", {
      ingestEndpoint: "https://superlog.sh/api/shield/v2",
    });
    expect(nextjs.fileLabel).toBe("middleware.ts");
    expect(nextjs.code).toContain("export default shield.middleware({");
    expect(nextjs.code).toContain("actor: async (request) => {");
    // Pages stay covered (probes hit them); Next's static assets do not.
    expect(nextjs.code).toContain(
      'export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };',
    );

    const flask = buildShieldSnippet("flask", {
      ingestEndpoint: "https://superlog.sh/api/shield/v2",
    });
    expect(flask.code).toContain("from superlog_shield.wsgi import ShieldMiddleware");
    expect(flask.code).toContain("def actor(environ):");
    expect(flask.code).toContain(
      'app.wsgi_app = ShieldMiddleware(app.wsgi_app, key=os.environ["SHIELD_KEY"], actor=actor)',
    );
    expect(flask.code).not.toContain("endpoint=");

    const defaultPrompt = buildShieldAgentPrompt({
      ingestEndpoint: "https://superlog.sh/api/shield/v2",
      secretKey: "shk_live_demo123",
    });
    expect(defaultPrompt).toContain("SHIELD_KEY=shk_live_demo123");
    expect(defaultPrompt).toContain("app.use(shield.middleware({ actor }))");
    expect(defaultPrompt).toContain(".middleware({ actor })` from `@superlog/shield/next`");
    expect(defaultPrompt).toContain('SUPERLOG_SHIELD = {"key": os.environ["SHIELD_KEY"], "actor":');
    expect(defaultPrompt).not.toContain("Pass `endpoint:");
  });

  it("includes explicit endpoint configuration for regional or self-hosted endpoints", () => {
    const fastapi = buildShieldSnippet("fastapi", {
      ingestEndpoint: "https://us.superlog.sh/api/shield/v2",
    });
    expect(fastapi.install).toBe("pip install superlog-shield");
    expect(fastapi.code).toContain("from superlog_shield.asgi import ShieldMiddleware");
    expect(fastapi.code).toContain('endpoint="https://us.superlog.sh/api/shield/v2"');
    expect(fastapi.envLine).toBe("SHIELD_KEY=shk_live_your_key_here");
    // The actor hook must only use names the snippet defines or imports.
    expect(fastapi.code).not.toContain("current_user");
    expect(fastapi.code).toContain('user = scope.get("user")');

    const hono = buildShieldSnippet("hono", {
      ingestEndpoint: "https://us.superlog.sh/api/shield/v2",
    });
    expect(hono.code).toContain('endpoint: "https://us.superlog.sh/api/shield/v2"');

    const prompt = buildShieldAgentPrompt({
      ingestEndpoint: "https://us.superlog.sh/api/shield/v2",
      secretKey: "shk_live_abc",
    });
    expect(prompt).toContain("SHIELD_KEY=shk_live_abc");
    expect(prompt).toContain("https://us.superlog.sh/api/shield/v2");
  });

  it("formats compact numbers cleanly across the 1k/1M rounding boundary", () => {
    expect(formatCompactNumber(999)).toBe("999");
    expect(formatCompactNumber(999_949)).toBe("999.9k");
    expect(formatCompactNumber(999_950)).toBe("1M");
    expect(formatCompactNumber(1_000_000)).toBe("1M");
  });
});
