import { randomBytes } from "node:crypto";
import { AssumeRoleCommand, STSClient, type Credentials } from "@aws-sdk/client-sts";
import { awsAccountIdSchema, AWS_MCP_SIGNING_REGION, type AwsConnectionCredentials, type AwsTemporaryCredentials } from "./aws.js";

// Superlog Firewall reads a customer's access logs and blocks addresses in
// AWS WAF through the customer's ResponderFirewallRole (ADR 0018). Only the
// service that runs Firewall can assume it, through the Firewall broker;
// investigation agents never receive these credentials.

export const AWS_FIREWALL_ROLE_NAME = "ResponderFirewallRole";
export const AWS_FIREWALL_PRINCIPAL_PARAMETER = "FirewallPrincipalArn";

// The broker that customers' Firewall roles trust, or null when this
// installation does not offer Firewall.
export function awsFirewallPrincipalArn(environment: NodeJS.ProcessEnv = process.env): string | null {
  const principalArn = environment.AWS_FIREWALL_PRINCIPAL_ARN?.trim();
  return principalArn && /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]+$/u.test(principalArn) ? principalArn : null;
}

export function awsFirewallRoleArn(accountId: string): string {
  return `arn:aws:iam::${awsAccountIdSchema.parse(accountId)}:role/${AWS_FIREWALL_ROLE_NAME}`;
}

// AWS refused to let the broker assume the customer's role: the stack has no
// Firewall role yet, it was removed, or its trust does not match. Other
// failures, such as throttling, are passed through.
export class AwsFirewallRoleUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`Superlog could not assume ${AWS_FIREWALL_ROLE_NAME} in this AWS account. Update the Superlog stack.`, { cause });
  }
}

type StsFactory = (credentials?: AwsTemporaryCredentials) => Pick<STSClient, "send">;

const defaultSts: StsFactory = (credentials) =>
  new STSClient({ region: AWS_MCP_SIGNING_REGION, ...(credentials ? { credentials } : {}) });

function temporaryCredentials(credentials: Credentials | undefined, stage: string): AwsTemporaryCredentials {
  if (!credentials?.AccessKeyId || !credentials.SecretAccessKey || !credentials.SessionToken || !credentials.Expiration) {
    throw new Error(`AWS did not return credentials while assuming the ${stage} role`);
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    expiration: credentials.Expiration,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
}

function isAccessDenied(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  return name === "AccessDenied" || name === "AccessDeniedException";
}

export async function assumeAwsFirewallRole(
  connection: Pick<AwsConnectionCredentials, "accountId" | "externalId">,
  options: { principalArn: string; sessionName?: string; sts?: StsFactory },
): Promise<AwsTemporaryCredentials> {
  const sts = options.sts ?? defaultSts;
  const suffix = (options.sessionName ?? randomBytes(8).toString("hex")).replace(/[^A-Za-z0-9+=,.@_-]/gu, "-").slice(0, 36);
  const broker = temporaryCredentials((await sts().send(new AssumeRoleCommand({
    DurationSeconds: 900,
    RoleArn: options.principalArn,
    RoleSessionName: `superlog-firewall-broker-${suffix}`,
  }))).Credentials, "Firewall broker");
  try {
    const customer = await sts(broker).send(new AssumeRoleCommand({
      DurationSeconds: 3600,
      ExternalId: connection.externalId,
      RoleArn: awsFirewallRoleArn(connection.accountId),
      RoleSessionName: `superlog-firewall-${suffix}`,
    }));
    return temporaryCredentials(customer.Credentials, "Firewall");
  } catch (error) {
    if (isAccessDenied(error)) throw new AwsFirewallRoleUnavailableError(error);
    throw error;
  }
}
