import { describe, expect, it } from "vitest";
import type { IntegrationAccount } from "../agents-api";
import { accountSummary, manageableAccounts, manageView } from "./manage-model";

function account(input: Partial<IntegrationAccount>): IntegrationAccount {
  return { id: "account-1", displayName: "Acme", status: "connected", resourceCount: 0, updatedAt: "2026-11-07T10:00:00Z", ...input };
}

describe("Signal manage pages", () => {
  it("shows the Datadog site and who owns the keys, with a way to replace them", () => {
    const view = manageView("datadog", "Datadog", account({
      details: { site: "datadoghq.eu", siteName: "EU", userHandle: "signal@acme.com", serviceAccount: true },
    }));
    expect(view.connectedTo).toBe("Acme on Datadog EU");
    expect(view.rows).toEqual([
      { label: "Organization", value: "Acme" },
      { label: "Site", value: "EU", note: "app.datadoghq.eu" },
      { label: "Keys", value: "Owned by signal@acme.com", note: "service account", action: "Replace keys" },
    ]);
  });

  it("offers a new token for self-hosted Grafana and a new sign-in for Grafana Cloud", () => {
    const cloud = manageView("grafana", "Grafana", account({ details: { deployment: "cloud", url: "https://acme.grafana.net" } }));
    expect(cloud.connectedTo).toBe("acme.grafana.net");
    expect(cloud.rows.at(-1)).toEqual({ label: "Deployment", value: "Grafana Cloud", action: "Reconnect" });
    const selfHosted = manageView("grafana", "Grafana", account({
      details: { deployment: "self_hosted", url: "https://grafana.acme.dev", organizationName: "Main Org." },
    }));
    expect(selfHosted.rows.map((row) => row.label)).toEqual(["Grafana URL", "Organization", "Deployment"]);
    expect(selfHosted.rows.at(-1)?.action).toBe("Replace token");
  });

  it("builds the AWS role ARN only once the account is known", () => {
    expect(manageView("aws", "AWS", account({
      displayName: "AWS · 123456789012",
      details: { awsAccountId: "123456789012", roleName: "ResponderInvestigationRole" },
    })).rows).toEqual([
      { label: "Account", value: "123456789012" },
      { label: "Role", value: "arn:aws:iam::123456789012:role/ResponderInvestigationRole", code: true },
    ]);
    expect(manageView("aws", "AWS", account({ details: { roleName: "ResponderInvestigationRole" } })).rows).toEqual([]);
  });

  it("names Google Cloud roles the way the console does", () => {
    const view = manageView("gcp", "Google Cloud", account({
      displayName: "GCP · acme-prod",
      projectId: "acme-prod",
      details: {
        projectName: "Acme Production",
        serviceAccountEmail: "responder-investigation@acme-prod.iam.gserviceaccount.com",
        roles: ["roles/logging.viewer", "roles/monitoring.viewer", "roles/custom.role"],
      },
    }));
    expect(view.connectedTo).toBe("acme-prod");
    expect(view.rows.find((row) => row.label === "Roles")?.value).toBe("Logs Viewer, Monitoring Viewer, roles/custom.role");
    expect(view.disconnect).toContain("delete responder-investigation@acme-prod.iam.gserviceaccount.com");
  });

  it("counts Sentry projects and says disconnecting leaves the Sentry app installed", () => {
    const view = manageView("sentry", "Sentry", account({ displayName: "acme", resourceCount: 12, details: { organizationSlug: "acme" } }));
    expect(view.connectedTo).toBe("the acme organization");
    expect(view.rows[1]).toEqual({ label: "Projects", value: "12 projects" });
    expect(view.disconnect).toContain("uninstall it in Sentry");
  });

  it("shows a Railway connection's access and what disconnecting stops", () => {
    const view = manageView("railway", "Railway", account({ displayName: "Acme · redeploy", details: { accessLevel: "redeploy" } }));
    expect(view.connectedTo).toBe("Acme");
    expect(view.rows).toEqual([{ label: "Access", value: "Read and redeploy", action: "Reconnect" }]);
    expect(view.disconnect).toContain("stops reading its environments' logs");
    expect(manageView("railway", "Railway", account({ details: { accessLevel: "read_only" } })).rows[0]?.value).toBe("Read only");
  });

  it("shows a Render key's user and what disconnecting stops", () => {
    const view = manageView("render", "Render", account({ displayName: "dev@example.com" }));
    expect(view.connectedTo).toBe("dev@example.com");
    expect(view.rows).toEqual([{ label: "API key", value: "Stored encrypted, used only to read", action: "Replace key" }]);
    expect(view.disconnect).toContain("stops reading Render logs");
  });

  it("shows a Vercel team, its projects, and that disconnecting removes the drains", () => {
    const view = manageView("vercel", "Vercel", account({ displayName: "Acme", resourceCount: 3, details: { scope: "team" } }));
    expect(view.connectedTo).toBe("Acme");
    expect(view.rows).toEqual([
      { label: "Team", value: "Acme", action: "Reconnect" },
      { label: "Projects", value: "3 projects" },
    ]);
    expect(view.disconnect).toContain("removes the drains");
    expect(manageView("vercel", "Vercel", account({ details: { scope: "personal" } })).rows).toEqual([
      { label: "Account", value: "Acme", action: "Reconnect" },
    ]);
    expect(accountSummary("vercel", account({ resourceCount: 1 }))).toBe("Acme · 1 project");
  });

  it("shows that Signal only reads Axiom and what disconnecting stops", () => {
    const view = manageView("axiom", "Axiom", account({ displayName: "Axiom" }));
    expect(view.connectedTo).toBe("Axiom");
    expect(view.rows).toEqual([{ label: "Signal's access", value: "Read only", action: "Reconnect" }]);
    expect(view.disconnect).toContain("stops reading Axiom");
  });

  it("shows the Langfuse project and deployment, and how to stop its keys", () => {
    const view = manageView("langfuse", "Langfuse", account({
      displayName: "Acme / Voice agent",
      details: { organizationName: "Acme", projectName: "Voice agent", url: "https://cloud.langfuse.com" },
    }));
    expect(view.connectedTo).toBe("Acme / Voice agent");
    expect(view.rows).toEqual([
      { label: "Project", value: "Voice agent", note: "Acme" },
      { label: "Deployment", value: "cloud.langfuse.com" },
      { label: "Keys", value: "Stored encrypted", action: "Replace keys" },
    ]);
    expect(view.disconnect).toContain("stops reading Langfuse");
  });

  it("shows the Braintrust organization and data plane, and how to stop its key", () => {
    const view = manageView("braintrust", "Braintrust", account({
      displayName: "Acme",
      details: { organizationName: "Acme", url: "https://api-eu.braintrust.dev" },
    }));
    expect(view.connectedTo).toBe("Acme");
    expect(view.rows).toEqual([
      { label: "Organization", value: "Acme" },
      { label: "Data plane", value: "api-eu.braintrust.dev" },
      { label: "API key", value: "Stored encrypted", action: "Replace key" },
    ]);
    expect(view.disconnect).toContain("stops reading Braintrust");
  });

  it("leaves accounts that are still connecting off the page", () => {
    expect(manageableAccounts([
      account({ id: "a", status: "connected" }),
      account({ id: "b", status: "pending" }),
      account({ id: "c", status: "error" }),
    ]).map((candidate) => candidate.id)).toEqual(["a", "c"]);
  });

  it("sums up each connected account in one line", () => {
    expect(accountSummary("datadog", account({ displayName: "acme-prod", details: { site: "datadoghq.com" } }))).toBe("acme-prod · US1");
    expect(accountSummary("sentry", account({ resourceCount: 9, details: { organizationSlug: "acme" } }))).toBe("acme · 9 projects");
    expect(accountSummary("grafana", account({ details: { url: "https://acme.grafana.net" } }))).toBe("acme.grafana.net");
    expect(accountSummary("aws", account({ details: { awsAccountId: "123456789012" } }))).toBe("Account 123456789012");
    expect(accountSummary("gcp", account({ displayName: "GCP · acme-prod" }))).toBe("acme-prod");
    expect(accountSummary("linear", account({}))).toBe("Acme");
  });
});
