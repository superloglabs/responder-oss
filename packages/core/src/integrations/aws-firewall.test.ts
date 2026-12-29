import { readFileSync } from "node:fs";
import type { AssumeRoleCommand } from "@aws-sdk/client-sts";
import { describe, expect, it, vi } from "vitest";
import {
  assumeAwsFirewallRole,
  awsFirewallPrincipalArn,
  AwsFirewallRoleUnavailableError,
} from "./aws-firewall.js";
import { awsCloudFormationQuickCreateUrl, awsCloudFormationTemplate, awsParameterizedCloudFormationTemplate } from "./aws.js";

const principalArn = "arn:aws:iam::111122223333:role/ResponderFirewallBroker";
const externalId = "responder_abcdefghijklmnopqrstuvwxyz1234567890";
const brokerArn = "arn:aws:iam::111122223333:role/ResponderAwsIntegrationBroker";
const firewallTemplate = readFileSync(new URL("./aws-cloudformation-firewall.yaml", import.meta.url), "utf8");

const issued = {
  Credentials: {
    AccessKeyId: "AKIATESTACCESSKEY",
    Expiration: new Date("2026-01-01T01:00:00Z"),
    SecretAccessKey: "secret",
    SessionToken: "session-token",
  },
};

describe("the Firewall role", () => {
  it("is offered only with a valid broker ARN", () => {
    expect(awsFirewallPrincipalArn({ AWS_FIREWALL_PRINCIPAL_ARN: principalArn })).toBe(principalArn);
    expect(awsFirewallPrincipalArn({})).toBeNull();
    expect(awsFirewallPrincipalArn({ AWS_FIREWALL_PRINCIPAL_ARN: "not-an-arn" })).toBeNull();
  });

  it("is assumed through the broker with the connection's external ID", async () => {
    const send = vi.fn().mockResolvedValue(issued);
    await assumeAwsFirewallRole({ accountId: "123456789012", externalId }, { principalArn, sts: () => ({ send }) });
    const inputs = send.mock.calls.map(([command]) => (command as AssumeRoleCommand).input);
    expect(inputs.map((input) => input.RoleArn)).toEqual([principalArn, "arn:aws:iam::123456789012:role/ResponderFirewallRole"]);
    expect(inputs[0]?.ExternalId).toBeUndefined();
    expect(inputs[1]?.ExternalId).toBe(externalId);
  });

  it("tells a missing role from other failures", async () => {
    const denied = Object.assign(new Error("not authorized to perform sts:AssumeRole"), { name: "AccessDenied" });
    const throttled = Object.assign(new Error("Rate exceeded"), { name: "Throttling" });
    const failing = (error: Error) => ({ send: vi.fn().mockResolvedValueOnce(issued).mockRejectedValueOnce(error) });
    const connection = { accountId: "123456789012", externalId };
    const deniedSts = failing(denied);
    await expect(assumeAwsFirewallRole(connection, { principalArn, sts: () => deniedSts })).rejects.toBeInstanceOf(AwsFirewallRoleUnavailableError);
    const throttledSts = failing(throttled);
    await expect(assumeAwsFirewallRole(connection, { principalArn, sts: () => throttledSts })).rejects.toBe(throttled);
    // Superlog's own broker failing is not the customer's to fix.
    await expect(assumeAwsFirewallRole(connection, { principalArn, sts: () => ({ send: vi.fn().mockRejectedValue(denied) }) })).rejects.toBe(denied);
  });
});

describe("the Firewall template", () => {
  it("is the connection template with the Firewall parts added", () => {
    const lines = firewallTemplate.split("\n");
    let position = 0;
    for (const line of awsCloudFormationTemplate().split("\n")) {
      // The template's description also names Firewall.
      if (line.startsWith("Description:")) continue;
      const found = lines.indexOf(line, position);
      expect(found, `missing or moved: ${line}`).toBeGreaterThanOrEqual(0);
      position = found + 1;
    }
  });

  it("writes only Superlog's IP sets and web ACLs, and reads only access logs", () => {
    const role = firewallTemplate.slice(firewallTemplate.indexOf("  FirewallRole:"), firewallTemplate.indexOf("  ResponderRegistration:"));
    const actions = [...role.matchAll(/^\s+(?:- |Action: )'?([a-z0-9-]*\*?|[a-z0-9-]+:[A-Za-z*?]+)'?$/gmu)].map((match) => match[1]!);
    const reads = /:(?:Describe|Get|List)/u;
    expect(actions.filter((action) => !reads.test(action)).sort()).toEqual([
      "sts:AssumeRole",
      "wafv2:CreateIPSet",
      "wafv2:DeleteIPSet",
      "wafv2:UpdateIPSet",
      "wafv2:UpdateWebACL",
    ]);
    expect(role).toContain("ipset/superlog-*/*'");
    expect(role).toContain("sts:ExternalId: !Ref ExternalId");
    expect(role).toContain("/AWSLogs/${AWS::AccountId}/elasticloadbalancing/*'");
  });

  it("is used only when a Firewall broker is given", () => {
    const base = { externalId, principalArn: brokerArn };
    expect(awsParameterizedCloudFormationTemplate(base)).not.toContain("FirewallRole");
    const template = awsParameterizedCloudFormationTemplate({ ...base, firewallPrincipalArn: principalArn });
    expect(template).toContain(`Default: '${principalArn}'`);
    expect(template).toContain(`Default: '${brokerArn}'`);
    const templateUrl = "https://responder-templates.s3.eu-west-3.amazonaws.com/template.yaml";
    expect(awsCloudFormationQuickCreateUrl({ ...base, templateUrl })).not.toContain("FirewallPrincipalArn");
    expect(awsCloudFormationQuickCreateUrl({ ...base, firewallPrincipalArn: principalArn, templateUrl }))
      .toContain(`param_FirewallPrincipalArn=${encodeURIComponent(principalArn)}`);
  });
});
