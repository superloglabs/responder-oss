import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { safeCustomMcpFetch } from "./custom-mcp.js";

// Braintrust signs every API key in at its control plane. The login answer
// names each organization the key reaches and the API URL of the data plane
// that holds its data: US, EU, or the organization's own.
export const braintrustAppUrl = "https://www.braintrust.dev";

export const braintrustCredentialsSchema = z.object({
  authType: z.literal("api_key"),
  apiKey: z.string().min(1),
  apiUrl: z.string().url(),
  orgId: z.string().min(1),
  orgName: z.string().min(1),
});

export type BraintrustCredentials = z.infer<typeof braintrustCredentialsSchema>;

const REQUIRED_BRAINTRUST_MCP_TOOLS = new Set(["sql_query"]);
const MAX_TOOL_PAGES = 10;

export function normalizeBraintrustApiUrl(input: string): string {
  const url = new URL(input);
  if (url.protocol !== "https:") {
    throw new Error("Braintrust API URLs must use HTTPS");
  }
  if (url.username || url.password) {
    throw new Error("Braintrust API URLs cannot contain credentials");
  }
  if (url.search || url.hash) {
    throw new Error("Braintrust API URLs cannot contain a query or fragment");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/u, "")}`;
}

export function braintrustMcpUrl(apiUrl: string): string {
  return `${normalizeBraintrustApiUrl(apiUrl)}/mcp`;
}

export function braintrustAuthorization(input: { apiKey: string }): string {
  return `Bearer ${input.apiKey}`;
}

export function parseBraintrustCredentials(
  value: Record<string, unknown>,
): BraintrustCredentials {
  const credentials = braintrustCredentialsSchema.parse(value);
  return {
    ...credentials,
    apiUrl: normalizeBraintrustApiUrl(credentials.apiUrl),
  };
}

const braintrustLoginSchema = z.object({
  org_info: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().trim().min(1),
      api_url: z.string().url().nullish(),
    }),
  ),
});

export class BraintrustCredentialsError extends Error {
  constructor() {
    super("Braintrust rejected the API key");
    this.name = "BraintrustCredentialsError";
  }
}

// The key reaches several organizations, or none by the given name.
export class BraintrustOrganizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BraintrustOrganizationError";
  }
}

export class BraintrustMcpUnavailableError extends Error {
  constructor() {
    super("This Braintrust data plane does not provide the MCP query tool");
    this.name = "BraintrustMcpUnavailableError";
  }
}

export interface BraintrustOrganization {
  apiUrl: string;
  id: string;
  name: string;
}

// Signs the key in and picks the organization it reaches. A key scoped to
// several organizations needs the organization's name.
export async function braintrustOrganization(
  input: { apiKey: string; orgName?: string | null },
  options: { fetch?: typeof fetch } = {},
): Promise<BraintrustOrganization> {
  const fetchFn = options.fetch ?? safeCustomMcpFetch;
  const response = await fetchFn(`${braintrustAppUrl}/api/apikey/login`, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: braintrustAuthorization(input),
      "content-type": "application/json",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) {
    throw new BraintrustCredentialsError();
  }
  if (!response.ok) throw new Error("Unable to sign in to Braintrust");

  const organizations = braintrustLoginSchema
    .parse(await response.json())
    .org_info.filter((organization) => organization.api_url);
  const orgName = input.orgName?.trim();
  const matches = orgName
    ? organizations.filter(
        (organization) => organization.name.toLowerCase() === orgName.toLowerCase(),
      )
    : organizations;
  if (matches.length === 0) {
    throw new BraintrustOrganizationError(
      orgName
        ? `This API key does not reach a Braintrust organization named ${orgName}`
        : "This API key does not reach any Braintrust organization",
    );
  }
  if (matches.length > 1) {
    throw new BraintrustOrganizationError(
      "This API key reaches several Braintrust organizations. Enter the organization name.",
    );
  }
  const organization = matches[0]!;
  return {
    apiUrl: normalizeBraintrustApiUrl(organization.api_url!),
    id: organization.id,
    name: organization.name,
  };
}

// Reads every page of the server's tools, since a tool can be on any page.
export async function braintrustMcpOffersRequiredTools(
  listPage: (cursor?: string) => Promise<{
    nextCursor?: string;
    tools: Array<{ name: string }>;
  }>,
): Promise<boolean> {
  const names = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  do {
    if (pages === MAX_TOOL_PAGES) {
      throw new Error(`The Braintrust MCP server listed tools on more than ${MAX_TOOL_PAGES} pages`);
    }
    const page = await listPage(cursor);
    pages += 1;
    for (const tool of page.tools) names.add(tool.name);
    cursor = page.nextCursor;
  } while (cursor);
  return [...REQUIRED_BRAINTRUST_MCP_TOOLS].every((name) => names.has(name));
}

export async function verifyBraintrustMcpConnection(input: {
  apiKey: string;
  apiUrl: string;
}): Promise<void> {
  const transport = new StreamableHTTPClientTransport(
    new URL(braintrustMcpUrl(input.apiUrl)),
    {
      fetch: safeCustomMcpFetch,
      requestInit: {
        headers: { authorization: braintrustAuthorization(input) },
      },
    },
  );
  const client = new Client({ name: "responder-connection-check", version: "1" });
  try {
    await client.connect(transport);
    const offered = await braintrustMcpOffersRequiredTools((cursor) =>
      client.listTools(cursor ? { cursor } : undefined),
    );
    if (!offered) throw new BraintrustMcpUnavailableError();
  } finally {
    await client.close().catch(() => undefined);
  }
}
