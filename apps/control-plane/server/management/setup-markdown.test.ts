import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { setupMarkdown } from "./setup-markdown.js";
import { telemetrySetupStacks } from "./telemetry-setup-guide.js";

const committed = new URL("../../public/setup.md", import.meta.url);

describe("setup.md", () => {
  it("matches the guide it is generated from (run `pnpm setup-md:generate`)", () => {
    expect(readFileSync(committed, "utf8")).toBe(setupMarkdown());
  });

  it("covers OTEL ingest setup, both regions, the Superlog MCP, and every stack", () => {
    const page = setupMarkdown();
    expect(page).toContain("SUPERLOG_INGEST_KEY");
    expect(page).toContain("sl_ingest_");
    expect(page).toContain("https://superlog.sh/api/ingest");
    expect(page).toContain("https://us.superlog.sh/api/ingest");
    expect(page).toContain("https://superlog.sh/api/mcp");
    expect(page).toContain("https://us.superlog.sh/api/mcp");
    expect(page).toContain("create_ingest_key");
    expect(page).toContain("create_dashboard");
    expect(page).toContain("create_alert");
    expect(page).toContain("check_telemetry_setup");
    for (const stack of telemetrySetupStacks) expect(page).toContain(`- **${stack}**:`);
    let fenced = false;
    const titles = page.split("\n").filter((line) => {
      if (line.startsWith("```")) fenced = !fenced;
      return !fenced && line.startsWith("# ");
    });
    expect(titles).toEqual(["# Set up Superlog"]);
  });

  it("doesn't use the REST API or tell the agent to ask the person what to set up", () => {
    // The one mention is the instruction not to ask.
    const page = setupMarkdown().replace("Don't stop to ask the person what to set up", "");
    expect(page).not.toMatch(/\bask (the person|them|which)\b/iu);
    expect(page).not.toContain("$apiBase");
    expect(page).not.toContain("/api/v1/");
    expect(page).not.toContain("/api/agent-setup/sessions");
    expect(page).not.toContain("slk_");
  });
});
