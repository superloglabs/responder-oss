import {
  MCPServerStreamableHttp,
  type CallToolResultContent,
  type MCPCallToolOptions,
  type MCPServer,
} from "@openai/agents";
import type { RuntimeBraintrustConnection } from "@responder/core/db/investigations";
import {
  braintrustAuthorization,
  braintrustMcpUrl,
} from "@responder/core/integrations/braintrust";
import { safeCustomMcpFetch } from "@responder/core/integrations/custom-mcp";
import { sanitizedMcpString, sanitizeMcpResult } from "./mcp-output.js";

// Braintrust's MCP server acts with every permission of the person who made
// the API key, including writing prompts, datasets, evaluators, and alerts.
// Investigations get only these tools, which read.
export const BRAINTRUST_CONTEXT_MCP_TOOLS = [
  "generate_permalink",
  "get_monitoring_view",
  "get_project_settings",
  "infer_schema",
  "list_automations",
  "list_monitoring_views",
  "list_recent_objects",
  "resolve_object",
  "search_docs",
  "search_patterns",
  "sql_query",
  "summarize_experiment",
] as const;

const BRAINTRUST_CONTEXT_MCP_TOOL_SET = new Set<string>(
  BRAINTRUST_CONTEXT_MCP_TOOLS,
);

// The allowlist is reviewed by hand, so a tool on it is kept even when its
// name, such as resolve_object, sounds like a write.
export function isBraintrustContextTool(tool: { name?: string }): boolean {
  return tool.name !== undefined && BRAINTRUST_CONTEXT_MCP_TOOL_SET.has(tool.name);
}

export class ScopedBraintrustMcpServer implements MCPServer {
  readonly cacheToolsList = true;
  readonly name: string;
  readonly useStructuredContent = true;

  constructor(
    private readonly server: MCPServer,
    private readonly connection: RuntimeBraintrustConnection,
  ) {
    this.name = `braintrust-${connection.accountId}`;
  }

  connect(): Promise<void> {
    return this.server.connect();
  }

  close(): Promise<void> {
    return this.server.close();
  }

  async listTools(): ReturnType<MCPServer["listTools"]> {
    const tools = await this.server.listTools();
    return tools.filter((tool) => BRAINTRUST_CONTEXT_MCP_TOOL_SET.has(tool.name));
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown> | null,
    meta?: Record<string, unknown> | null,
    options?: MCPCallToolOptions,
  ): Promise<CallToolResultContent> {
    if (!BRAINTRUST_CONTEXT_MCP_TOOL_SET.has(toolName)) {
      throw new Error(`Braintrust tool ${toolName} is not available during investigations`);
    }
    const secrets = [this.connection.apiKey];
    try {
      const result = await this.server.callTool(toolName, args, meta, options);
      return sanitizeMcpResult(result, secrets);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(sanitizedMcpString(message, secrets));
    }
  }

  invalidateToolsCache(): Promise<void> {
    return this.server.invalidateToolsCache();
  }
}

export function createBraintrustMcpServer(
  connection: RuntimeBraintrustConnection,
): MCPServer {
  const server = new MCPServerStreamableHttp({
    cacheToolsList: true,
    clientSessionTimeoutSeconds: 300,
    fetch: safeCustomMcpFetch,
    name: `braintrust-upstream-${connection.accountId}`,
    requestInit: {
      headers: { authorization: braintrustAuthorization(connection) },
    },
    timeout: 30_000,
    toolFilter: {
      allowedToolNames: [...BRAINTRUST_CONTEXT_MCP_TOOLS],
    },
    url: braintrustMcpUrl(connection.apiUrl),
    useStructuredContent: true,
  });
  return new ScopedBraintrustMcpServer(server, connection);
}
