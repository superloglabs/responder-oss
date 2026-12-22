import { MCPServerStreamableHttp } from "@openai/agents";
import type { RuntimeAxiomConnection } from "@responder/core/db/investigations";
import {
  axiomReadOnlyArguments,
  axiomToolWithoutSaveResults,
  isAxiomReadOnlyTool,
} from "@responder/core/integrations/axiom";
import { safeCustomMcpFetch } from "@responder/core/integrations/custom-mcp";

export { AXIOM_READ_ONLY_MCP_TOOLS } from "@responder/core/integrations/axiom";

export function axiomReadOnlyToolFilter(
  _context: unknown,
  tool: unknown,
): Promise<boolean> {
  const name = (tool as { name?: unknown }).name;
  return Promise.resolve(
    typeof name === "string" && isAxiomReadOnlyTool(name),
  );
}

// Whether an Axiom tool stays available to an observer. Axiom marks its query
// tools as able to write; a read-only server calls them without saving.
export function isAxiomObservationTool(tool: { name?: string }): boolean {
  return tool.name !== undefined && isAxiomReadOnlyTool(tool.name);
}

type ListedTool = Awaited<ReturnType<MCPServerStreamableHttp["listTools"]>>[number];
type CallToolResultArgs = Parameters<MCPServerStreamableHttp["callToolResult"]>;

// Calls Axiom's query tools without saving their results.
class ReadOnlyAxiomMcpServer extends MCPServerStreamableHttp {
  override async listTools(): Promise<ListedTool[]> {
    return (await super.listTools()).map(axiomToolWithoutSaveResults);
  }

  override callToolResult(...[name, args, ...rest]: CallToolResultArgs) {
    return super.callToolResult(name, axiomReadOnlyArguments(name, args), ...rest);
  }
}

// Tag mode may call every Axiom tool. Alert investigations and scans only read.
export function createAxiomMcpServer(
  connection: RuntimeAxiomConnection,
  access: { readOnly: boolean },
): MCPServerStreamableHttp {
  const options = {
    cacheToolsList: true,
    clientSessionTimeoutSeconds: 300,
    fetch: safeCustomMcpFetch,
    name: "axiom",
    requestInit: {
      headers: { authorization: `Bearer ${connection.accessToken}` },
    },
    timeout: 30_000,
    url: connection.mcpUrl,
    useStructuredContent: true,
  };
  return access.readOnly
    ? new ReadOnlyAxiomMcpServer({ ...options, toolFilter: axiomReadOnlyToolFilter })
    : new MCPServerStreamableHttp(options);
}
