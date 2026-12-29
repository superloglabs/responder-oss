import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  AssumeRoleCommand,
  GetCallerIdentityCommand,
  STSClient,
  type Credentials,
} from "@aws-sdk/client-sts";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";

export const AWS_INVESTIGATION_ROLE_NAME = "ResponderInvestigationRole";
export const AWS_MANAGED_MCP_ENDPOINT =
  "https://aws-mcp.us-east-1.api.aws/mcp";
export const AWS_MCP_SIGNING_REGION = "us-east-1";
// The AWS-managed read-only policy the stack attaches to the customer's role.
export const AWS_INVESTIGATION_POLICY_ARN =
  "arn:aws:iam::aws:policy/AIOpsAssistantPolicy";
// Secret values the role may not read. The stack denies the same actions.
export const AWS_INVESTIGATION_DENIED_ACTIONS = [
  "kms:Decrypt",
  "secretsmanager:BatchGetSecretValue",
  "secretsmanager:GetSecretValue",
  "ssm:GetParameter",
  "ssm:GetParameters",
  "ssm:GetParametersByPath",
  "ssm:GetParameterHistory",
] as const;
const AWS_COMMERCIAL_REGION_PATTERN =
  /^(?:af|ap|ca|eu|il|me|mx|sa|us)-(?!gov-|iso)[a-z]+(?:-[a-z]+)?-\d$/;

export function isAwsCommercialRegion(region: string): boolean {
  return AWS_COMMERCIAL_REGION_PATTERN.test(region);
}

export interface SnsTopic {
  accountId: string;
  name: string;
  region: string;
}

export function parseSnsTopicArn(topicArn: string): SnsTopic | null {
  const match = /^arn:aws:sns:([a-z0-9-]+):(\d{12}):([A-Za-z0-9_-]{1,256})$/.exec(
    topicArn,
  );
  if (!match?.[1] || !match[2] || !match[3]) return null;
  if (!isAwsCommercialRegion(match[1])) return null;
  return { region: match[1], accountId: match[2], name: match[3] };
}

export const awsAccountIdSchema = z.string().length(12).regex(/^\d{12}$/);
export const awsConnectionCredentialsSchema = z.object({
  accountId: awsAccountIdSchema,
  externalId: z.string().min(32).max(256),
  roleArn: z.string().regex(
    /^arn:aws:iam::\d{12}:role\/ResponderInvestigationRole$/,
  ),
});

export type AwsConnectionCredentials = z.infer<
  typeof awsConnectionCredentialsSchema
>;

export class AwsIntegrationConfigurationError extends Error {}

export function awsIntegrationPrincipalArn(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const roleArn = environment.AWS_INTEGRATION_PRINCIPAL_ARN;
  if (!roleArn || !/^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]+$/.test(roleArn)) {
    throw new AwsIntegrationConfigurationError(
      "AWS account connections are not configured for this deployment",
    );
  }
  return roleArn;
}

export function awsInvestigationRoleArn(accountId: string): string {
  return `arn:aws:iam::${awsAccountIdSchema.parse(accountId)}:role/${AWS_INVESTIGATION_ROLE_NAME}`;
}

export function createAwsExternalId(): string {
  return `responder_${randomBytes(32).toString("base64url")}`;
}

const cloudFormationTemplate = readFileSync(
  new URL("./aws-cloudformation.yaml", import.meta.url),
  "utf8",
);

// The same stack with the role Superlog Firewall uses (ADR 0018). It is a
// second template, not a parameter of the first: CloudFormation's console
// keeps a parameter's current value on an update, so a stack that already had
// an empty FirewallPrincipalArn could not get the role without typing its ARN.
const firewallCloudFormationTemplate = readFileSync(
  new URL("./aws-cloudformation-firewall.yaml", import.meta.url),
  "utf8",
);

export function awsCloudFormationTemplate(options: { firewall?: boolean } = {}): string {
  return options.firewall ? firewallCloudFormationTemplate : cloudFormationTemplate;
}

function requireSnsTopicArn(topicArn: string): SnsTopic {
  const topic = parseSnsTopicArn(topicArn);
  if (!topic) {
    throw new AwsIntegrationConfigurationError(
      "The AWS registration topic must be an SNS topic ARN in a commercial region",
    );
  }
  return topic;
}

const roleArnSchema = z.string().regex(
  /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]+$/,
);

export function awsParameterizedCloudFormationTemplate(input: {
  externalId: string;
  // Adds the Firewall role, trusted by this broker.
  firewallPrincipalArn?: string | null;
  logSubscriptionPrincipalArn?: string | null;
  principalArn: string;
  registrationTopicArn?: string;
}): string {
  const externalId = z.string().min(32).max(256).parse(input.externalId);
  const principalArn = roleArnSchema.parse(input.principalArn);
  if (input.registrationTopicArn) requireSnsTopicArn(input.registrationTopicArn);
  const source = input.firewallPrincipalArn ? firewallCloudFormationTemplate : cloudFormationTemplate;
  let template = input.registrationTopicArn
    ? source.replace(
        "    Default: \"\"\n    Description: SNS topic that tells Responder which account ran this stack",
        `    Default: '${input.registrationTopicArn}'\n    Description: SNS topic that tells Responder which account ran this stack`,
      )
    : source;
  if (input.firewallPrincipalArn) {
    const firewallPrincipalArn = roleArnSchema.parse(input.firewallPrincipalArn);
    template = template.replace(
      "    Default: \"\"\n    Description: Superlog's Firewall broker role ARN",
      `    Default: '${firewallPrincipalArn}'\n    Description: Superlog's Firewall broker role ARN`,
    );
  }
  if (input.logSubscriptionPrincipalArn) {
    const logSubscriptionPrincipalArn = roleArnSchema.parse(input.logSubscriptionPrincipalArn);
    template = template.replace(
      "    Default: \"\"\n    Description: Superlog's log subscription broker role ARN",
      `    Default: '${logSubscriptionPrincipalArn}'\n    Description: Superlog's log subscription broker role ARN`,
    );
  }
  return template
    .replace(
      "    Description: Responder's AWS integration broker role ARN",
      `    Description: Responder's AWS integration broker role ARN\n    Default: '${principalArn}'`,
    )
    .replace(
      "    Description: Unique identifier for this Responder workspace and AWS account",
      `    Description: Unique identifier for this Responder workspace and AWS account\n    Default: '${externalId}'`,
    );
}

// A link to a hosted template that lasts 15 minutes. `firewall` picks the one
// with the Firewall role.
export async function createAwsCloudFormationTemplateUrl(
  environment: NodeJS.ProcessEnv = process.env,
  options: { firewall?: boolean } = {},
): Promise<string | null> {
  const bucket = environment.AWS_INTEGRATION_TEMPLATE_BUCKET?.trim();
  const key = (options.firewall
    ? environment.AWS_INTEGRATION_FIREWALL_TEMPLATE_KEY
    : environment.AWS_INTEGRATION_TEMPLATE_KEY)?.trim();
  const region = environment.AWS_INTEGRATION_TEMPLATE_REGION?.trim();
  if (!bucket || !key || !region || !isAwsCommercialRegion(region)) {
    return null;
  }

  return getSignedUrl(
    new S3Client({ region }),
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn: 15 * 60 },
  );
}

function isSupportedCloudFormationTemplateUrl(templateUrl: URL): boolean {
  if (templateUrl.protocol !== "https:") return false;
  if (templateUrl.hostname === "s3.amazonaws.com") return true;
  const region = templateUrl.hostname.match(
    /^(?:[a-z0-9][a-z0-9.-]*\.)?s3[.-]([a-z0-9-]+)\.amazonaws\.com$/,
  )?.[1];
  return region !== undefined && isAwsCommercialRegion(region);
}

export function awsCloudFormationQuickCreateUrl(input: {
  externalId: string;
  // Adds the Firewall role, trusted by this broker.
  firewallPrincipalArn?: string | null;
  logSubscriptionPrincipalArn?: string | null;
  principalArn: string;
  registrationTopicArn?: string;
  templateUrl: string;
}): string {
  const templateUrl = new URL(input.templateUrl);
  if (!isSupportedCloudFormationTemplateUrl(templateUrl)) {
    throw new AwsIntegrationConfigurationError(
      "AWS CloudFormation quick-create templates must use an Amazon S3 URL",
    );
  }
  const parameters = new URLSearchParams({
    templateURL: templateUrl.toString(),
    stackName: "ResponderInvestigationAccess",
    param_ResponderPrincipalArn: input.principalArn,
    param_ExternalId: input.externalId,
  });
  if (input.logSubscriptionPrincipalArn) {
    parameters.set("param_LogSubscriptionPrincipalArn", roleArnSchema.parse(input.logSubscriptionPrincipalArn));
  }
  if (input.firewallPrincipalArn) {
    parameters.set("param_FirewallPrincipalArn", roleArnSchema.parse(input.firewallPrincipalArn));
  }
  if (!input.registrationTopicArn) {
    return `https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?${parameters}`;
  }
  // A custom resource's SNS ServiceToken must be in the stack's own region,
  // so the console opens in the topic's region.
  const { region } = requireSnsTopicArn(input.registrationTopicArn);
  parameters.set("param_RegistrationTopicArn", input.registrationTopicArn);
  return `https://${region}.console.aws.amazon.com/cloudformation/home?region=${region}#/stacks/create/review?${parameters}`;
}

interface StsTemporaryCredentials {
  accessKeyId: string;
  expiration: Date;
  secretAccessKey: string;
  sessionToken: string;
}

// The process's own AWS credentials (the ECS task role in production), from
// the SDK's default provider chain, which caches and refreshes them.
export function awsTaskCredentials(
  environment: NodeJS.ProcessEnv = process.env,
): () => Promise<{ accessKeyId: string; expiration?: Date; secretAccessKey: string; sessionToken?: string }> {
  const client = new STSClient({ region: environment.AWS_REGION ?? AWS_MCP_SIGNING_REGION });
  return () => client.config.credentials();
}

export async function assumeAwsIntegrationBroker(
  options: {
    environment?: NodeJS.ProcessEnv;
    sessionName?: string;
  } = {},
): Promise<AwsTemporaryCredentials> {
  const principalArn = awsIntegrationPrincipalArn(options.environment);
  const sessionSuffix = (options.sessionName ?? randomBytes(8).toString("hex"))
    .replace(/[^A-Za-z0-9+=,.@_-]/g, "-")
    .slice(0, 64);
  const brokerResult = await new STSClient({
    region: AWS_MCP_SIGNING_REGION,
  }).send(
    new AssumeRoleCommand({
      DurationSeconds: 3600,
      RoleArn: principalArn,
      RoleSessionName: sessionSuffix,
    }),
  );
  return temporaryCredentials(brokerResult.Credentials, "broker");
}

function temporaryCredentials(
  credentials: Credentials | undefined,
  stage: string,
): StsTemporaryCredentials {
  if (
    !credentials?.AccessKeyId ||
    !credentials.SecretAccessKey ||
    !credentials.SessionToken ||
    !credentials.Expiration
  ) {
    throw new Error(`AWS did not return credentials while assuming the ${stage} role`);
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    expiration: credentials.Expiration,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
}

export interface AwsTemporaryCredentials {
  accessKeyId: string;
  expiration: Date;
  secretAccessKey: string;
  sessionToken: string;
}

/**
 * Session policies for every session on a customer's role. AWS gives a
 * session only what both the role and its session policies allow, so the
 * session stays read-only even when the role was given more than the stack
 * grants. The inline policy holds only denies: session policies add up, and
 * an allow in it would widen what the managed policy allows.
 */
export function awsInvestigationSessionPolicies(): {
  Policy: string;
  PolicyArns: Array<{ arn: string }>;
} {
  return {
    Policy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [{
        Sid: "DenySecretValueAccess",
        Effect: "Deny",
        Action: AWS_INVESTIGATION_DENIED_ACTIONS,
        Resource: "*",
      }],
    }),
    PolicyArns: [{ arn: AWS_INVESTIGATION_POLICY_ARN }],
  };
}

export async function assumeAwsInvestigationRole(
  connection: AwsConnectionCredentials,
  options: {
    environment?: NodeJS.ProcessEnv;
    sessionName?: string;
  } = {},
): Promise<AwsTemporaryCredentials> {
  const parsed = awsConnectionCredentialsSchema.parse(connection);
  const sessionSuffix = (options.sessionName ?? randomBytes(8).toString("hex"))
    .replace(/[^A-Za-z0-9+=,.@_-]/g, "-")
    .slice(0, 40);
  const broker = await assumeAwsIntegrationBroker({
    environment: options.environment,
    sessionName: `responder-broker-${sessionSuffix}`,
  });
  const customerResult = await new STSClient({
    credentials: {
      accessKeyId: broker.accessKeyId,
      secretAccessKey: broker.secretAccessKey,
      sessionToken: broker.sessionToken,
    },
    region: AWS_MCP_SIGNING_REGION,
  }).send(
    new AssumeRoleCommand({
      DurationSeconds: 3600,
      ExternalId: parsed.externalId,
      RoleArn: parsed.roleArn,
      RoleSessionName: `responder-investigation-${sessionSuffix}`,
      ...awsInvestigationSessionPolicies(),
    }),
  );
  const customer = temporaryCredentials(customerResult.Credentials, "investigation");
  return {
    accessKeyId: customer.accessKeyId,
    expiration: customer.expiration,
    secretAccessKey: customer.secretAccessKey,
    sessionToken: customer.sessionToken,
  };
}

export async function verifyAwsInvestigationRole(
  connection: AwsConnectionCredentials,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const parsed = awsConnectionCredentialsSchema.parse(connection);
  const credentials = await assumeAwsInvestigationRole(parsed, { environment });
  const identity = await new STSClient({
    credentials,
    region: AWS_MCP_SIGNING_REGION,
  }).send(new GetCallerIdentityCommand({}));
  if (identity.Account !== parsed.accountId) {
    throw new Error("The assumed AWS role belongs to a different account");
  }
}
