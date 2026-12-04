import { z } from "zod";
import { organizationReceivesTelemetry } from "../../../../packages/core/src/db/organization-capabilities.js";
import { listTelemetryIngestKeys } from "../../../../packages/core/src/db/telemetry-ingest-keys.js";
import type { TelemetrySourceAccountProvider, TelemetrySourceSummary } from "../../../../packages/core/src/db/telemetry-sources.js";
import { getTelemetryClient, telemetryCollectorUrl } from "../../../../packages/core/src/telemetry/client.js";
import { telemetryWindow, TelemetryReadError, telemetryReadRanges, type TelemetryReadRange } from "../../../../packages/core/src/telemetry/reads.js";
import { telemetrySetupStatus } from "../../../../packages/core/src/telemetry/setup-status.js";
import { cellOrigin } from "../integrations/urls.js";
import type { createSourceActions, SourceResult } from "../telemetry/source-routes.js";
import { limitedTelemetryClient } from "../workspace-limits.js";
import {
  telemetrySetupGuide,
  telemetrySetupStackGuide,
  telemetrySetupStacks,
  telemetrySetupStackSummaries,
} from "./telemetry-setup-guide.js";
import { defineOperation, ManagementError, type ManagementContext, type ManagementErrorStatus } from "./operation.js";

// Tools that guide an agent through setting up a workspace's telemetry: the
// setup guide, a check of what arrived, and the cloud sources Superlog reads
// without code changes. They are tagged Telemetry, so a Signal workspace sees
// them too.

function ingestEndpoint(): string {
  return `${cellOrigin()}/api/ingest`;
}

async function requireTelemetry(context: ManagementContext): Promise<void> {
  if (!telemetryCollectorUrl() || !(await organizationReceivesTelemetry(context.organizationId))) {
    throw new ManagementError(404, "Sending telemetry is not available in this workspace.", "telemetry_unavailable");
  }
}

const stack = z.enum(telemetrySetupStacks);

const setupServiceSchema = z.object({
  errorLogs: z.number(),
  errorLogsWithoutException: z.number(),
  errorSpans: z.number(),
  logs: z.number().describe("Log records received in the window."),
  logsWithTrace: z.number().describe("Log records that carry a trace ID."),
  metrics: z.boolean().describe("Whether any metric points arrived."),
  missingResourceAttributes: z.array(z.string()),
  name: z.string(),
  problems: z.array(z.string()).describe("What the service's setup still needs, each as one instruction."),
  spans: z.number(),
  spansWithException: z.number(),
});

const sourceProvider = z.enum(["aws", "gcp", "posthog", "railway", "render", "vercel"]);
const choiceProvider = z.enum(["posthog", "railway", "render"]);

const sourceSchema = z.object({
  createdAt: z.string(),
  displayName: z.string(),
  externalId: z.string(),
  id: z.string(),
  integrationAccountId: z.string().nullable(),
  lastError: z.string().nullable(),
  lastReceivedAt: z.string().nullable().describe("When the source last sent data. Null until it does."),
  provider: sourceProvider,
  status: z.enum(["active", "failed", "pending"]),
});

const errorStatus: Record<SourceResult["status"], ManagementErrorStatus | null> = {
  200: null, 201: null, 204: null, 400: 400, 403: 403, 404: 404, 409: 409, 429: 503, 502: 502,
};

// The body of a source action, or the error it answered with.
function sourceBody(result: SourceResult): Record<string, unknown> {
  const status = errorStatus[result.status];
  if (status) {
    const error = typeof result.body.error === "string" ? result.body.error : "The source could not be added.";
    throw new ManagementError(status, error, typeof result.body.code === "string" ? result.body.code : "telemetry_source_failed");
  }
  return result.body;
}

// A source without its internal state.
function sourceOf(source: TelemetrySourceSummary): z.input<typeof sourceSchema> {
  return {
    createdAt: source.createdAt,
    displayName: source.displayName,
    externalId: source.externalId,
    id: source.id,
    integrationAccountId: source.integrationAccountId,
    lastError: source.lastError,
    lastReceivedAt: source.lastReceivedAt,
    provider: source.provider,
    status: source.status,
  };
}

function caller(context: ManagementContext) {
  return { organizationId: context.organizationId, role: context.role, userId: context.user.id };
}

// Loaded on first use: the source routes bind their database and provider
// clients when they load.
let sourceActions: ReturnType<typeof createSourceActions> | undefined;
async function sourcesFor(): Promise<ReturnType<typeof createSourceActions>> {
  sourceActions ??= (await import("../telemetry/source-routes.js")).createSourceActions();
  return sourceActions;
}

export const telemetrySetupOperations = [
  defineOperation({
    name: "get_telemetry_setup_guide",
    summary: "Get the telemetry setup guide",
    description:
      "Returns the steps to set up Superlog for a project: how to explain Superlog to the person, sending telemetry with OpenTelemetry or telemetry sources or both, verifying it, then Slack, dashboards, and alerts. Call it first when someone wants to set up Superlog or send telemetry, and follow it in order. With `stack`, returns the exact packages and code for that stack instead.",
    method: "GET",
    path: "/telemetry/setup-guide",
    tag: "Telemetry",
    effect: "read",
    input: z.object({
      stack: stack.optional().describe("A stack to get install instructions for. Omit for the general steps."),
    }),
    output: z.object({
      endpoint: z.string().describe("The OTLP/HTTP endpoint applications send to."),
      guide: z.string().describe("Markdown instructions to follow."),
      stacks: z.array(z.object({ id: stack, summary: z.string() })).describe("The stacks with their own instructions."),
    }),
    async run(_context, input) {
      const endpoint = ingestEndpoint();
      return {
        endpoint,
        guide: input.stack ? telemetrySetupStackGuide(input.stack, endpoint) : telemetrySetupGuide(endpoint),
        stacks: telemetrySetupStacks.map((id) => ({ id, summary: telemetrySetupStackSummaries[id] })),
      };
    },
  }),
  defineOperation({
    name: "check_telemetry_setup",
    summary: "Check the telemetry setup",
    description:
      "Reports what each service sent over a short window and what its setup still needs: missing traces, logs, or metrics, logs without trace IDs, error logs without exception details, and unset resource attributes. Also lists the ingest keys with when each last sent data. Call it after installing or changing instrumentation, and fix the problems it lists.",
    method: "GET",
    path: "/telemetry/setup-check",
    tag: "Telemetry",
    effect: "read",
    input: z.object({
      range: z
        .enum(Object.keys(telemetryReadRanges) as [TelemetryReadRange, ...TelemetryReadRange[]])
        .default("15m")
        .describe("How far back from now to check."),
      service: z.string().trim().min(1).max(200).optional().describe("Only this `service.name`."),
    }),
    output: z.object({
      ingestKeys: z.array(z.object({
        id: z.string(),
        lastUsedAt: z.string().nullable(),
        name: z.string(),
        prefix: z.string(),
      })),
      problems: z.array(z.string()).describe("Problems with the whole setup, such as nothing arriving."),
      services: z.array(setupServiceSchema),
      since: z.string(),
      until: z.string(),
    }),
    async run(context, input) {
      await requireTelemetry(context);
      const client = getTelemetryClient();
      if (!client) throw new ManagementError(404, "Telemetry is not available in this workspace.", "telemetry_unavailable");
      let range: { since: string; until: string };
      let services: Awaited<ReturnType<typeof telemetrySetupStatus>>;
      try {
        range = telemetryWindow({ range: input.range }, new Date());
        services = await telemetrySetupStatus(limitedTelemetryClient(client, context.organizationId), context.organizationId, range, input.service);
      } catch (error) {
        if (!(error instanceof TelemetryReadError)) throw error;
        throw new ManagementError(error.code === "telemetry_query_timeout" ? 503 : 400, error.message, error.code);
      }
      const keys = await listTelemetryIngestKeys(context.organizationId);
      return {
        ingestKeys: keys.map((key) => ({ id: key.id, lastUsedAt: key.lastUsedAt, name: key.name, prefix: key.prefix })),
        problems: setupCheckProblems({ keys, services, service: input.service }),
        services,
        ...range,
      };
    },
  }),
  defineOperation({
    name: "list_telemetry_sources",
    summary: "List telemetry sources",
    description:
      "Lists the cloud sources that send this workspace telemetry without code changes (Vercel drains, Railway environments, Render services, AWS stacks, Google Cloud projects, PostHog projects) with their status, and the connected integrations that can become a source. A source is pending until its first data arrives.",
    method: "GET",
    path: "/telemetry/sources",
    tag: "Telemetry",
    effect: "read",
    input: z.object({}),
    output: z.object({
      connections: z.array(z.object({
        displayName: z.string(),
        id: z.string().describe("The integrationAccountId that adds this connection as a source."),
        provider: z.enum(["gcp", "posthog", "railway", "render", "vercel"]),
      })).describe("Connected integrations that can send telemetry. Others are connected as integrations first."),
      providers: z.object({ gcp: z.boolean(), posthog: z.boolean(), railway: z.boolean(), vercel: z.boolean() })
        .describe("Whether this server can connect each provider."),
      sources: z.array(sourceSchema),
    }),
    async run(context) {
      await requireTelemetry(context);
      const sources = await sourcesFor();
      const body = sourceBody(await sources.list(caller(context))) as {
        accounts: Array<{ displayName: string; id: string; provider: TelemetrySourceAccountProvider }>;
        providers: { gcp: boolean; posthog: boolean; railway: boolean; vercel: boolean };
        sources: TelemetrySourceSummary[];
      };
      return { connections: body.accounts, providers: body.providers, sources: body.sources.map(sourceOf) };
    },
  }),
  defineOperation({
    name: "list_telemetry_source_choices",
    summary: "List what a connection can send",
    description:
      "Lists what one Railway, Render, or PostHog connection can send to the workspace: Railway environments, Render services and workspaces, or PostHog projects, and which are already sources. Ask the person which ones to read before adding them.",
    method: "GET",
    path: "/telemetry/sources/choices",
    tag: "Telemetry",
    effect: "read",
    openWorld: true,
    input: z.object({
      integrationAccountId: z.uuid().describe("The connection's ID, from the list of telemetry sources and connections."),
      provider: choiceProvider,
    }),
    output: z.object({
      choices: z.array(z.object({
        id: z.string().describe("The environmentId (Railway), resourceId (Render), or projectId (PostHog) to add."),
        name: z.string(),
      })),
      sources: z.array(sourceSchema).describe("Sources this connection already sends."),
    }),
    async run(context, input) {
      await requireTelemetry(context);
      const sources = await sourcesFor();
      const who = caller(context);
      if (input.provider === "railway") {
        const body = sourceBody(await sources.railwayChoices(who, input.integrationAccountId)) as {
          environments: Array<{ environmentId: string; environmentName: string; projectName: string; workspaceName: string }>;
          sources: TelemetrySourceSummary[];
        };
        return {
          choices: body.environments.map((item) => ({
            id: item.environmentId,
            name: `${item.workspaceName} · ${item.projectName} · ${item.environmentName}`,
          })),
          sources: body.sources.map(sourceOf),
        };
      }
      if (input.provider === "render") {
        const body = sourceBody(await sources.renderChoices(who, input.integrationAccountId)) as {
          readables: Array<{ id: string; kind: "service" | "workspace"; serviceName?: string; workspaceName: string }>;
          sources: TelemetrySourceSummary[];
        };
        return {
          choices: body.readables.map((item) => ({
            id: item.id,
            name: item.kind === "workspace" ? `${item.workspaceName} · All services` : `${item.workspaceName} · ${item.serviceName ?? item.id}`,
          })),
          sources: body.sources.map(sourceOf),
        };
      }
      const body = sourceBody(await sources.postHogChoices(who, input.integrationAccountId)) as {
        projects: Array<{ id: string; name: string; organizationName: string }>;
        sources: TelemetrySourceSummary[];
      };
      return {
        choices: body.projects.map((item) => ({
          id: item.id,
          name: item.organizationName ? `${item.organizationName} · ${item.name}` : item.name,
        })),
        sources: body.sources.map(sourceOf),
      };
    },
  }),
  defineOperation({
    name: "add_telemetry_source",
    summary: "Add a telemetry source",
    description:
      "Makes a cloud platform send this workspace telemetry without code changes. vercel creates log and trace drains for the projects a Vercel connection shares (Pro or Enterprise team). railway, render, and posthog read the environment, service, or project you pass. gcp reads the connected Google Cloud project's logging and monitoring. aws returns a CloudFormation stack for one region that streams CloudWatch logs and metrics: show the person what it creates, then with their consent run `commands` with their AWS credentials, or give them `launchUrl`. Ask the person before adding a source.",
    method: "POST",
    path: "/telemetry/sources",
    tag: "Telemetry",
    effect: "write",
    openWorld: true,
    successStatus: 201,
    input: z.object({
      environmentId: z.string().trim().min(1).max(100).optional().describe("railway: the environment to read, from the connection's choices."),
      integrationAccountId: z.uuid().optional().describe("The connection to add, from the list of telemetry sources and connections. Not used for aws."),
      projectId: z.string().trim().min(1).max(20).optional().describe("posthog: the project to read, from the connection's choices."),
      provider: sourceProvider,
      region: z.string().trim().min(1).max(30).optional().describe("aws: the region to stream, such as us-east-1."),
      resourceId: z.string().trim().min(1).max(100).optional().describe("render: the service or workspace to read, from the connection's choices."),
    }),
    output: z.object({
      aws: z.object({
        commands: z.string().describe("Shell commands that download the template and deploy the stack with the AWS CLI. They contain an ingest key."),
        launchUrl: z.string().nullable().describe("A CloudFormation quick-create link for the AWS console, when available."),
        stackName: z.string(),
      }).optional(),
      sourceId: z.string(),
    }),
    async run(context, input) {
      await requireTelemetry(context);
      const sources = await sourcesFor();
      const who = caller(context);
      const account = () => {
        if (!input.integrationAccountId) {
          throw new ManagementError(400, `Pass the ${input.provider} connection's integrationAccountId. Connected integrations are listed with the telemetry sources.`, "invalid_input");
        }
        return input.integrationAccountId;
      };
      switch (input.provider) {
        case "aws": {
          const body = sourceBody(await sources.addAws(who, { region: input.region })) as {
            deployCommand: string;
            launchUrl: string | null;
            sourceId: string;
            stackName: string;
          };
          const template = `${cellOrigin()}/api/telemetry/sources/aws/template`;
          return {
            aws: {
              commands: `curl -fsSL ${template} -o superlog-aws-telemetry.yaml\n${body.deployCommand}`,
              launchUrl: body.launchUrl,
              stackName: body.stackName,
            },
            sourceId: body.sourceId,
          };
        }
        case "gcp":
          return { sourceId: String(sourceBody(await sources.addGcp(who, { integrationAccountId: account() })).sourceId) };
        case "vercel":
          return { sourceId: String(sourceBody(await sources.addVercel(who, { integrationAccountId: account() })).sourceId) };
        case "railway":
          return { sourceId: String(sourceBody(await sources.addRailway(who, { environmentId: input.environmentId, integrationAccountId: account() })).sourceId) };
        case "render":
          return { sourceId: String(sourceBody(await sources.addRender(who, { integrationAccountId: account(), resourceId: input.resourceId })).sourceId) };
        case "posthog":
          return { sourceId: String(sourceBody(await sources.addPostHog(who, { integrationAccountId: account(), projectId: input.projectId })).sourceId) };
      }
    },
  }),
];

// Problems with the whole setup, for check_telemetry_setup.
export function setupCheckProblems(input: {
  keys: Array<{ lastUsedAt: string | Date | null; name: string }>;
  service?: string;
  services: Array<{ name: string; problems?: string[] }>;
}): string[] {
  const problems: string[] = [];
  const withProblems = input.services.filter((service) => (service.problems?.length ?? 0) > 0).map((service) => service.name);
  if (withProblems.length > 0) {
    problems.push(`${withProblems.length === 1 ? "This service has" : "These services have"} problems listed under it: ${withProblems.join(", ")}.`);
  }
  if (input.services.length === 0) {
    problems.push(input.service
      ? `Nothing arrived from ${input.service} in this window. Check that the service is running with its ingest key, and that service.name is set to exactly this name.`
      : "Nothing arrived in this window. Drive real work through the services, then check again; telemetry from telemetry sources can take a few minutes.");
  }
  if (input.keys.length === 0) {
    problems.push("The workspace has no ingest keys. Create one with create_ingest_key for each deploy environment that runs instrumented code.");
  } else {
    const unused = input.keys.filter((key) => !key.lastUsedAt).map((key) => key.name);
    if (unused.length > 0 && input.services.length === 0) {
      problems.push(`These ingest keys have never sent data: ${unused.join(", ")}. The app is not loading the key, the exporter never started, or the endpoint is wrong.`);
    }
  }
  return problems;
}
