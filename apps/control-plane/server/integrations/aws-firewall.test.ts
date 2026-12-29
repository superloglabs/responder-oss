import { beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenant } from "../tenant.js";
import { createAwsFirewallRoutes, type AwsFirewallDependencies } from "./aws-firewall.js";

vi.mock("../tenant.js", () => ({ getActiveTenant: vi.fn() }));

const organizationId = "10000000-0000-4000-8000-000000000000";
const integrationAccountId = "20000000-0000-4000-8000-000000000000";
const principalArn = "arn:aws:iam::111122223333:role/ResponderFirewallBroker";
const templateUrl = "https://bucket.s3.eu-west-3.amazonaws.com/firewall.yaml?X-Amz-Signature=x";

function dependencies(overrides: Partial<AwsFirewallDependencies> = {}): AwsFirewallDependencies {
  return {
    connection: vi.fn(async () => ({
      credentials: { accountId: "123456789012", externalId: "e".repeat(40), roleArn: "arn:aws:iam::123456789012:role/ResponderInvestigationRole" },
    })),
    locateStack: vi.fn(async () => ({
      parameterKeys: ["ResponderPrincipalArn", "ExternalId", "LogSubscriptionPrincipalArn", "FirewallPrincipalArn"],
      region: "us-east-1",
      stackId: "arn:aws:cloudformation:us-east-1:123456789012:stack/RenamedStack/abc",
    })),
    principalArn: () => principalArn,
    templateUrl: vi.fn(async () => templateUrl),
    topicArn: () => "arn:aws:sns:eu-west-3:111122223333:ResponderAwsRegistration",
    ...overrides,
  };
}

const request = (deps: AwsFirewallDependencies, id = integrationAccountId) =>
  createAwsFirewallRoutes(deps).request(`/${id}/stack-update`);

describe("adding the Firewall role to a stack", () => {
  beforeEach(() => {
    vi.mocked(getActiveTenant).mockResolvedValue({
      ok: true, organizationId, role: "owner", user: { email: "o@example.com", id: "user-1", name: "O" },
    });
  });

  it("opens the stack's update page with the Firewall template", async () => {
    const response = await request(dependencies());
    expect(response.status).toBe(200);
    const body = await response.json() as { command: string; consoleUrl: string };
    expect(body.consoleUrl).toContain("region=us-east-1#/stacks/update/template?");
    expect(body.consoleUrl).toContain(encodeURIComponent(templateUrl));
    expect(body.command).toContain("--stack-name RenamedStack");
    expect(body.command).toContain("ParameterKey=LogSubscriptionPrincipalArn,UsePreviousValue=true");
    expect(body.command).toContain(`ParameterKey=FirewallPrincipalArn,ParameterValue=${principalArn}`);
    expect(body.command).not.toContain("ParameterKey=FirewallPrincipalArn,UsePreviousValue");
  });

  it("falls back to the stacks list when the stack cannot be found", async () => {
    const body = await (await request(dependencies({ locateStack: vi.fn().mockRejectedValue(new Error("denied")) }))).json() as { consoleUrl: string };
    expect(body.consoleUrl).toBe("https://eu-west-3.console.aws.amazon.com/cloudformation/home?region=eu-west-3#/stacks");
  });

  it("answers only for this workspace's connections, where Firewall is offered", async () => {
    expect((await request(dependencies({ connection: vi.fn(async () => null) }))).status).toBe(404);
    expect((await request(dependencies(), "not-a-uuid")).status).toBe(404);
    expect((await request(dependencies({ principalArn: () => null }))).status).toBe(404);
    vi.mocked(getActiveTenant).mockResolvedValue({ error: "Authentication required", ok: false, status: 401 });
    expect((await request(dependencies())).status).toBe(401);
  });
});
