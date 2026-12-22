import {
  BraintrustMcpUnavailableError,
  braintrustOrganization,
  verifyBraintrustMcpConnection,
} from "@responder/core/integrations/braintrust";

// Signs the API key in, picks its organization, and checks that the
// organization's data plane serves the MCP query tool.
export async function braintrustAccount(
  input: { apiKey: string; orgName?: string },
  options: {
    fetch?: typeof fetch;
    verifyMcp?: typeof verifyBraintrustMcpConnection;
  } = {},
) {
  const organization = await braintrustOrganization(input, { fetch: options.fetch });
  try {
    await (options.verifyMcp ?? verifyBraintrustMcpConnection)({
      apiKey: input.apiKey,
      apiUrl: organization.apiUrl,
    });
  } catch (error) {
    if (error instanceof BraintrustMcpUnavailableError) throw error;
    throw new Error("Unable to verify the Braintrust MCP endpoint");
  }
  return {
    apiUrl: organization.apiUrl,
    displayName: organization.name,
    externalAccountId: organization.id,
    metadata: {
      apiUrl: organization.apiUrl,
      organizationId: organization.id,
      organizationName: organization.name,
    },
    orgId: organization.id,
    orgName: organization.name,
  };
}
