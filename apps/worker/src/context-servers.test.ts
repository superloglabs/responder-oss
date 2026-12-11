import type { MCPServer } from "@openai/agents";
import { describe, expect, it, vi } from "vitest";

vi.mock("@responder/core/db/investigations", () => {
  const none = vi.fn().mockResolvedValue(null);
  const empty = vi.fn().mockResolvedValue([]);
  return {
    getRuntimeAwsConnections: empty,
    getRuntimeAxiomConnection: none,
    getRuntimeClickStackConnection: none,
    getRuntimeCloudflareConnections: empty,
    getRuntimeDash0Connections: empty,
    getRuntimeDatadogConnection: vi.fn().mockRejectedValue(new Error("Datadog grant could not be refreshed")),
    getRuntimeGcpConnections: empty,
    getRuntimeGrafanaConnections: empty,
    getRuntimeHoneycombConnections: empty,
    getRuntimeBraintrustConnections: empty,
    getRuntimeLangfuseConnections: empty,
    getRuntimeLinearConnection: none,
    getRuntimePostHogConnections: empty,
    getRuntimeRailwayConnections: empty,
    getRuntimeSentryConnection: none,
    getRuntimeSupabaseConnections: empty,
    getRuntimeUpstashConnection: none,
    getRuntimeVercelConnections: empty,
  };
});

const { datadogObservationUrl, isObservationTool, ObservationMcpServer, openWorkspaceContext } = await import("./context-servers.js");
const { awsReadOnlyToolFilter } = await import("./aws.js");
const { axiomReadOnlyToolFilter, isAxiomObservationTool } = await import("./axiom.js");
const { isAwsSessionLimitedMcpTool } = await import("@responder/core/integrations/aws-mcp");
const { isBraintrustContextTool } = await import("./braintrust.js");

const tool = (name: string, annotations?: Record<string, unknown>) =>
  ({ name, description: name, inputSchema: { type: "object", properties: {} }, ...(annotations ? { annotations } : {}) }) as never;

describe("observation tools", () => {
  it("keeps read-only tools and drops ones that write", () => {
    expect(isObservationTool(tool("search_datadog_logs"))).toBe(true);
    expect(isObservationTool(tool("get_issue_details", { readOnlyHint: true }))).toBe(true);
    // Declared read-only wins over a name that sounds like a write.
    expect(isObservationTool(tool("start_query", { readOnlyHint: true }))).toBe(true);
    expect(isObservationTool(tool("create_datadog_monitor"))).toBe(false);
    expect(isObservationTool(tool("update_issue"))).toBe(false);
    expect(isObservationTool(tool("delete-notebook"))).toBe(false);
    expect(isObservationTool(tool("createMonitor"))).toBe(false);
    expect(isObservationTool(tool("updateIssue"))).toBe(false);
    expect(isObservationTool(tool("getAlert"))).toBe(true);
    expect(isObservationTool(tool("list_things", { readOnlyHint: false }))).toBe(false);
    expect(isObservationTool(tool("get_things", { destructiveHint: true, readOnlyHint: true }))).toBe(false);
  });

  it("applies the provider's filter and refuses tools it left out", async () => {
    const callTool = vi.fn().mockResolvedValue([{ type: "text", text: "ok" }]);
    const server = {
      name: "grafana-1",
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      listTools: vi.fn().mockResolvedValue([tool("query_loki_logs"), tool("list_datasources"), tool("create_alert_rule")]),
      callTool,
      toolFilter: async (_context: unknown, candidate: { name: string }) => candidate.name !== "list_datasources",
    } as unknown as MCPServer;
    const observed = new ObservationMcpServer(server, String);
    await observed.connect();
    expect((await observed.listTools()).map((candidate) => candidate.name)).toEqual(["query_loki_logs"]);
    await expect(observed.callTool("create_alert_rule", {})).rejects.toThrow("not available");
    await observed.callTool("query_loki_logs", { query: "{app=\"x\"}" });
    expect(callTool).toHaveBeenCalledWith("query_loki_logs", { query: "{app=\"x\"}" });
  });

  it("keeps AWS's script runner, which the read-only role session limits", async () => {
    const callTool = vi.fn().mockResolvedValue([{ type: "text", text: "ok" }]);
    // The tools AWS's managed server lists, with the annotations it gives them.
    const listed = [
      tool("aws___get_presigned_url", { readOnlyHint: false, destructiveHint: false }),
      tool("aws___get_tasks", { readOnlyHint: true, destructiveHint: false }),
      tool("aws___run_script", { readOnlyHint: false, destructiveHint: true }),
      tool("aws___list_regions", { readOnlyHint: true, destructiveHint: false }),
      tool("aws___search_documentation", { readOnlyHint: true, destructiveHint: false }),
    ];
    const server = (name: string) => ({
      name,
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      listTools: vi.fn().mockResolvedValue(listed),
      callTool,
      toolFilter: awsReadOnlyToolFilter,
    }) as unknown as MCPServer;

    const aws = new ObservationMcpServer(server("aws-1"), String, isAwsSessionLimitedMcpTool);
    await aws.connect();
    expect((await aws.listTools()).map((candidate) => candidate.name)).toEqual([
      "aws___get_tasks", "aws___run_script", "aws___list_regions", "aws___search_documentation",
    ]);
    await aws.callTool("aws___run_script", { code: "result = 1" });
    expect(callTool).toHaveBeenCalledWith("aws___run_script", { code: "result = 1" });
    await expect(aws.callTool("aws___get_presigned_url", {})).rejects.toThrow("not available");

    // Another provider's tool marked as able to write is still left out.
    const other = new ObservationMcpServer(server("other"), String);
    await other.connect();
    expect((await other.listTools()).map((candidate) => candidate.name)).not.toContain("aws___run_script");
  });

  it("keeps Axiom's query tools, which a read-only server calls without saving", async () => {
    const callTool = vi.fn().mockResolvedValue([{ type: "text", text: "ok" }]);
    // Axiom marks its query tools as able to write, because they can save a result.
    const listed = [
      tool("queryDataset", { readOnlyHint: false, destructiveHint: false }),
      tool("queryMetrics", { readOnlyHint: false, destructiveHint: false }),
      tool("listDatasets", { readOnlyHint: true, destructiveHint: false }),
      tool("createMonitor", { readOnlyHint: false, destructiveHint: false }),
      tool("listTokens", { readOnlyHint: true, destructiveHint: false }),
    ];
    const server = {
      name: "axiom",
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      listTools: vi.fn().mockResolvedValue(listed),
      callTool,
      toolFilter: axiomReadOnlyToolFilter,
    } as unknown as MCPServer;

    const axiom = new ObservationMcpServer(server, String, isAxiomObservationTool);
    await axiom.connect();
    expect((await axiom.listTools()).map((candidate) => candidate.name)).toEqual([
      "queryDataset", "queryMetrics", "listDatasets",
    ]);
    await axiom.callTool("queryDataset", { apl: "['logs'] | take 1" });
    expect(callTool).toHaveBeenCalledWith("queryDataset", { apl: "['logs'] | take 1" });
    await expect(axiom.callTool("createMonitor", {})).rejects.toThrow("not available");

    // Without Axiom's rule, its query tools are left out.
    const plain = new ObservationMcpServer(server, String);
    await plain.connect();
    expect((await plain.listTools()).map((candidate) => candidate.name)).toEqual(["listDatasets"]);
  });

  it("keeps Braintrust's reviewed read tools whose names sound like writes", async () => {
    const server = {
      name: "braintrust-account-1",
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      listTools: vi.fn().mockResolvedValue([tool("sql_query"), tool("resolve_object"), tool("create_prompt")]),
      callTool: vi.fn(),
    } as unknown as MCPServer;

    const braintrust = new ObservationMcpServer(server, String, isBraintrustContextTool);
    await braintrust.connect();
    expect((await braintrust.listTools()).map((candidate) => candidate.name)).toEqual([
      "sql_query", "resolve_object",
    ]);
  });

  it("reports a server it could not reach instead of failing", async () => {
    const server = {
      name: "datadog",
      connect: vi.fn().mockRejectedValue(new Error("401 for key dd-secret")),
      close: vi.fn(),
      listTools: vi.fn(),
    } as unknown as MCPServer;
    const observed = new ObservationMcpServer(server, (error) => String((error as Error).message).replace("dd-secret", "[redacted]"));
    await observed.connect();
    expect(observed.unavailable).toBe("401 for key [redacted]");
    expect(await observed.listTools()).toEqual([]);
  });

  it("asks Datadog for every toolset", () => {
    expect(datadogObservationUrl("https://mcp.datadoghq.eu/v1/mcp")).toBe("https://mcp.datadoghq.eu/v1/mcp?toolsets=all%2Capm");
  });

  it("reports a provider whose connection cannot be loaded and opens the rest", async () => {
    const context = await openWorkspaceContext({ organizationId: "organization-1", label: "test" });
    expect(context.unavailable).toEqual(["datadog: Datadog grant could not be refreshed"]);
    expect(context.servers).toEqual([]);
    await context.close();
  });
});
