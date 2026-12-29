import { Hono } from "hono";
import { z } from "zod";
import {
  createAwsCloudFormationTemplateUrl,
  parseSnsTopicArn,
  type AwsConnectionCredentials,
} from "../../../../packages/core/src/integrations/aws.js";
import { awsFirewallPrincipalArn } from "../../../../packages/core/src/integrations/aws-firewall.js";
import { awsRegistrationTopicArn } from "../../../../packages/core/src/integrations/aws-registration.js";
import { awsStackName, awsStackUpdateConsoleUrl, type AwsStackLocation } from "../../../../packages/core/src/integrations/aws-stack.js";
import { getActiveTenant } from "../tenant.js";
import { awsStackUpdateCommand, loadConnection, locateAwsStack } from "./aws-log-subscriptions.js";

// How a workspace adds the Firewall role to the stack of an AWS account it
// already connected (ADR 0018). Everything else about Firewall is served by
// the extension that runs it.

export interface AwsFirewallDependencies {
  connection: (input: { integrationAccountId: string; organizationId: string }) => Promise<{ credentials: AwsConnectionCredentials | null } | null>;
  locateStack: (connection: AwsConnectionCredentials, preferredRegion: string | null) => Promise<AwsStackLocation | null>;
  principalArn: () => string | null;
  templateUrl: () => Promise<string | null>;
  topicArn: () => string | null;
}

const defaultDependencies: AwsFirewallDependencies = {
  connection: loadConnection,
  locateStack: locateAwsStack,
  principalArn: () => awsFirewallPrincipalArn(),
  templateUrl: () => createAwsCloudFormationTemplateUrl(process.env, { firewall: true }),
  topicArn: () => awsRegistrationTopicArn(),
};

export function createAwsFirewallRoutes(deps: AwsFirewallDependencies = defaultDependencies) {
  return new Hono()
    // A link to the stack's update page in AWS with the template chosen, and
    // the equivalent command. The template link lasts 15 minutes.
    .get("/:integrationAccountId/stack-update", async (context) => {
      const tenant = await getActiveTenant(context.req.raw.headers);
      if (!tenant.ok) return context.json({ error: tenant.error }, tenant.status);
      const firewallPrincipalArn = deps.principalArn();
      if (!firewallPrincipalArn) return context.json({ error: "Firewall is not available here" }, 404);
      const input = { integrationAccountId: context.req.param("integrationAccountId"), organizationId: tenant.organizationId };
      const connection = z.uuid().safeParse(input.integrationAccountId).success ? await deps.connection(input) : null;
      if (!connection) return context.json({ error: "AWS connection not found" }, 404);

      const topicArn = deps.topicArn();
      const topicRegion = topicArn ? parseSnsTopicArn(topicArn)?.region ?? null : null;
      const [templateUrl, stack] = await Promise.all([
        deps.templateUrl().catch(() => null),
        connection.credentials ? deps.locateStack(connection.credentials, topicRegion).catch(() => null) : null,
      ]);
      const region = stack?.region ?? topicRegion;
      return context.json({
        command: awsStackUpdateCommand({
          firewallPrincipalArn,
          parameterKeys: stack?.parameterKeys ?? null,
          region,
          stackName: stack ? awsStackName(stack.stackId) : null,
          templateUrl,
        }),
        consoleUrl: region ? awsStackUpdateConsoleUrl({ region, stackId: stack?.stackId ?? null, templateUrl }) : null,
      });
    });
}

export const awsFirewallRoutes = createAwsFirewallRoutes();
