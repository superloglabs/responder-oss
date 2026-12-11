import { describe, expect, it, vi } from "vitest";
import type { MCPServer } from "@openai/agents";
import type { RuntimeBraintrustConnection } from "@responder/core/db/investigations";
import {
  BRAINTRUST_CONTEXT_MCP_TOOLS,
  ScopedBraintrustMcpServer,
} from "./braintrust.js";

const connection: RuntimeBraintrustConnection = {
  accountId: "account-1",
  apiKey: "sk-example-braintrust-key",
  apiUrl: "https://api.braintrust.dev",
  displayName: "Example",
  orgId: "org-1",
  orgName: "Example",
};

function fakeServer(): MCPServer {
  return {
    cacheToolsList: true,
    name: "braintrust-upstream",
    useStructuredContent: true,
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    invalidateToolsCache: vi.fn().mockResolvedValue(undefined),
    listTools: vi.fn().mockResolvedValue([
      { name: "sql_query", inputSchema: { type: "object" } },
      { name: "create_prompt", inputSchema: { type: "object" } },
    ]),
    callTool: vi.fn().mockResolvedValue(
      Object.assign(
        [{ type: "text", text: "key sk-example-braintrust-key" }],
        { structuredContent: { token: "provider-token", rows: 1 } },
      ),
    ),
  } as unknown as MCPServer;
}

describe("Braintrust investigation context", () => {
  it("contains only tools that read", () => {
    expect(BRAINTRUST_CONTEXT_MCP_TOOLS).toContain("sql_query");
    expect(BRAINTRUST_CONTEXT_MCP_TOOLS).toContain("infer_schema");
    for (const name of ["create_prompt", "edit_dataset_rows", "run_eval", "create_log_alert", "set_automation_status"]) {
      expect(BRAINTRUST_CONTEXT_MCP_TOOLS).not.toContain(name);
    }
  });

  it("filters tool discovery and rejects direct write calls", async () => {
    const server = new ScopedBraintrustMcpServer(fakeServer(), connection);
    expect(server.name).toBe("braintrust-account-1");
    await expect(server.listTools()).resolves.toEqual([
      { name: "sql_query", inputSchema: { type: "object" } },
    ]);
    await expect(server.callTool("create_prompt", {})).rejects.toThrow(
      "not available during investigations",
    );
  });

  it("redacts the API key and credential fields from results", async () => {
    const server = new ScopedBraintrustMcpServer(fakeServer(), connection);
    const result = await server.callTool("sql_query", {
      query: "SELECT id FROM project_logs('project-1') LIMIT 10",
    });
    expect(result[0]).toMatchObject({ text: "key [redacted]" });
    expect(result.structuredContent).toEqual({ rows: 1, token: "[redacted]" });
  });
});
