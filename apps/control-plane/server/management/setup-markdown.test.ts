import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { setupMarkdown } from "./setup-markdown.js";
import { telemetrySetupStacks } from "./telemetry-setup-guide.js";

const committed = new URL("../../public/setup.md", import.meta.url);

describe("setup.md", () => {
  it("matches the guide it is generated from (run `pnpm setup-md:generate`)", () => {
    expect(readFileSync(committed, "utf8")).toBe(setupMarkdown());
  });

  it("starts with the setup link and covers both regions and every stack", () => {
    const page = setupMarkdown();
    expect(page).toContain("curl -s -X POST https://superlog.sh/api/agent-setup/sessions");
    expect(page).toContain("curl -s -X POST https://us.superlog.sh/api/agent-setup/sessions");
    expect(page).toContain("apiKeyError");
    expect(page).toContain("https://superlog.sh/api/ingest");
    expect(page).toContain("POST $apiBase/dashboards");
    expect(page).toContain("POST $apiBase/alerts");
    for (const stack of telemetrySetupStacks) expect(page).toContain(`- **${stack}**:`);
    let fenced = false;
    const titles = page.split("\n").filter((line) => {
      if (line.startsWith("```")) fenced = !fenced;
      return !fenced && line.startsWith("# ");
    });
    expect(titles).toEqual(["# Set up Superlog"]);
  });

  it("doesn't tell the agent to ask the person or name MCP tools", () => {
    // The one mention is the instruction not to ask.
    const page = setupMarkdown().replace("Don't stop to ask the person what to set up", "");
    expect(page).not.toMatch(/\bask (the person|them|which)\b/iu);
    expect(page).not.toMatch(/\b(check_telemetry_setup|create_ingest_key|get_telemetry_setup_guide|add_telemetry_source|start_integration_connection)\b/u);
  });
});
