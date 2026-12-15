export const productIntegrationIds = [
  "aws",
  "gcp",
  "github",
  "slack",
  "sentry",
  "datadog",
  "dash0",
  "posthog",
  "grafana",
  "cloudflare",
  "railway",
  "axiom",
  "upstash",
  "langfuse",
  "braintrust",
  "supabase",
  "vercel",
  "custom_mcp",
  "clickstack",
  "linear",
  "discord",
  "devrev",
  "signoz",
  "honeycomb",
  "betterstack",
  "jira",
  "render",
] as const;

export type ProductIntegrationId = (typeof productIntegrationIds)[number];

// Only automations use these, so they are offered only with automations on.
export const automationOnlyIntegrationIds: ReadonlySet<ProductIntegrationId> = new Set([
  "devrev",
  "discord",
  "signoz",
  "honeycomb",
  "betterstack",
]);

// Only Signal uses these, so they are offered only with Signal on.
export const signalOnlyIntegrationIds: ReadonlySet<ProductIntegrationId> = new Set([
  "jira",
  "render",
]);

interface IntegrationDefinition {
  id: ProductIntegrationId;
  name: string;
  description: string;
  implemented: boolean;
  requiredEnvironment: string[];
}

export const integrationCatalog: IntegrationDefinition[] = [
  {
    id: "aws",
    name: "AWS",
    description: "Read-only infrastructure, telemetry, and service context.",
    implemented: true,
    requiredEnvironment: ["AWS_INTEGRATION_PRINCIPAL_ARN"],
  },
  {
    id: "gcp",
    name: "Google Cloud",
    description: "Read-only infrastructure, logs, metrics, and alert context.",
    implemented: true,
    requiredEnvironment: [
      "AWS_INTEGRATION_PRINCIPAL_ARN",
      "GCP_OAUTH_CLIENT_ID",
      "GCP_OAUTH_CLIENT_SECRET",
    ],
  },
  {
    id: "github",
    name: "GitHub",
    description: "Repository context and optional pull request creation.",
    implemented: true,
    requiredEnvironment: [
      "GITHUB_APP_ID",
      "GITHUB_APP_SLUG",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
    ],
  },
  {
    id: "slack",
    name: "Slack",
    description: "Channel and mention triggers with investigation reporting.",
    implemented: true,
    requiredEnvironment: [
      "SLACK_CLIENT_ID",
      "SLACK_CLIENT_SECRET",
      "SLACK_SIGNING_SECRET",
    ],
  },
  {
    id: "discord",
    name: "Discord",
    description: "Channel slash-command triggers for unattended automations.",
    implemented: true,
    requiredEnvironment: [
      "DISCORD_APPLICATION_ID",
      "DISCORD_BOT_TOKEN",
      "DISCORD_CLIENT_SECRET",
      "DISCORD_PUBLIC_KEY",
    ],
  },
  {
    id: "devrev",
    name: "DevRev",
    description: "New-ticket triggers for automations, with results commented on the ticket.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "sentry",
    name: "Sentry",
    description: "Issue triggers with event, trace, and project context.",
    implemented: true,
    requiredEnvironment: [
      "SENTRY_APP_SLUG",
      "SENTRY_CLIENT_ID",
      "SENTRY_CLIENT_SECRET",
    ],
  },
  {
    id: "datadog",
    name: "Datadog",
    description: "Monitor triggers with logs, metrics, and trace context.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "signoz",
    name: "SigNoz",
    description: "Alert triggers with logs, metrics, and trace context for automations.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "honeycomb",
    name: "Honeycomb",
    description: "Trigger and SLO alerts with event and trace context for automations.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "betterstack",
    name: "Better Stack",
    description: "Incident triggers with monitor, log, and error context for automations.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "dash0",
    name: "Dash0",
    description: "Failed-check triggers with logs, metrics, and trace context.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "posthog",
    name: "PostHog",
    description: "Product alerts, errors, logs, replays, traces, and analytics.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "grafana",
    name: "Grafana",
    description: "Dashboards, alerts, metrics, logs, traces, and profiles.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    description: "Workers logs and analytics, deployments, and the Cloudflare API.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "railway",
    name: "Railway",
    description: "Deployments, logs, and metrics, with optional redeploys.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "render",
    name: "Render",
    description: "Service logs read with an API key, so Signal sees each new error.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "axiom",
    name: "Axiom",
    description: "OAuth-connected logs, traces, metrics, and event context.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "upstash",
    name: "Upstash",
    description:
      "Redis, Vector, Search, QStash, and Workflow investigation context.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "langfuse",
    name: "Langfuse",
    description: "Traces, observations, scores, metrics, prompts, and alerts.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "braintrust",
    name: "Braintrust",
    description: "LLM logs, traces, scores, experiments, and datasets.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "supabase",
    name: "Supabase",
    description: "Project logs and configurable PostgreSQL data access.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "vercel",
    name: "Vercel",
    description: "Projects, deployments, domains, logs, and platform context.",
    implemented: true,
    requiredEnvironment: [
      "VERCEL_INTEGRATION_SLUG",
      "VERCEL_CLIENT_ID",
      "VERCEL_CLIENT_SECRET",
    ],
  },
  {
    id: "custom_mcp",
    name: "Custom MCP",
    description: "Connect any remote MCP server as investigation context.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "clickstack",
    name: "ClickStack / HyperDX",
    description: "Logs, traces, metrics, and service context through MCP.",
    implemented: true,
    requiredEnvironment: [],
  },
  {
    id: "linear",
    name: "Linear",
    description: "Issue and project context with optional ticket creation.",
    implemented: true,
    requiredEnvironment: ["LINEAR_CLIENT_ID", "LINEAR_CLIENT_SECRET"],
  },
  {
    id: "jira",
    name: "Jira",
    description: "Jira Cloud issues for Signal findings, and known issues as context.",
    implemented: true,
    requiredEnvironment: [],
  },
];

export function integrationIsConfigured(definition: IntegrationDefinition): boolean {
  return definition.requiredEnvironment.every((key) => Boolean(process.env[key]));
}

export function getIntegrationDefinition(
  id: string,
): IntegrationDefinition | undefined {
  return integrationCatalog.find((definition) => definition.id === id);
}
