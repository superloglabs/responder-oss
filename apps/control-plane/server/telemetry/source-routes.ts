import { Hono, type Context } from "hono";
import { z } from "zod";
import { decryptCredentials } from "../../../../packages/core/src/credentials/encryption.js";
import { getOrganizationIntegrationAccount } from "../../../../packages/core/src/db/integrations.js";
import { organizationReceivesTelemetry } from "../../../../packages/core/src/db/organization-capabilities.js";
import { createTelemetryIngestKey } from "../../../../packages/core/src/db/telemetry-ingest-keys.js";
import {
  deleteTelemetrySource,
  getTelemetrySource,
  listTelemetrySourceAccounts,
  listTelemetrySources,
  listVercelInstallationProjectIds,
  revokeTelemetrySourceIngestKey,
  saveTelemetrySource,
} from "../../../../packages/core/src/db/telemetry-sources.js";
import { postHogAccessToken } from "../../../../packages/core/src/db/posthog-access.js";
import { railwayAccessToken } from "../../../../packages/core/src/db/railway-access.js";
import { isAwsCommercialRegion } from "../../../../packages/core/src/integrations/aws.js";
import { McpOAuthRefreshError } from "../../../../packages/core/src/integrations/custom-mcp.js";
import {
  PostHogApiError,
  type PostHogApiHost,
  type PostHogProject,
  postHogProjects,
} from "../../../../packages/core/src/integrations/posthog-api.js";
import {
  railwayEnvironments,
  railwayWorkspacesSchema,
  type RailwayEnvironment,
} from "../../../../packages/core/src/integrations/railway.js";
import { gcpConnectionCredentialsSchema } from "../../../../packages/core/src/integrations/gcp.js";
import {
  RenderApiError,
  renderCredentialsSchema,
  type RenderReadable,
  renderReadables,
} from "../../../../packages/core/src/integrations/render.js";
import { telemetryCollectorUrl } from "../../../../packages/core/src/telemetry/client.js";
import { telemetryUnavailableCode } from "../../../../packages/core/src/telemetry/sources/availability.js";
import {
  awsTelemetryCloudFormationTemplate,
  awsTelemetryDeployCommand,
  awsTelemetryQuickCreateUrl,
  awsTelemetryStackName,
  awsTelemetryStackParameters,
  createAwsTelemetryResourcePrefix,
  createAwsTelemetryTemplateUrl,
} from "../../../../packages/core/src/telemetry/sources/aws-telemetry.js";
import {
  createVercelDrains,
  deleteVercelDrain,
} from "../../../../packages/core/src/telemetry/sources/vercel-drains.js";
import { getIntegrationDefinition, integrationIsConfigured } from "../integrations/catalog.js";
import { cellOrigin } from "../integrations/urls.js";
import { createVercelSource, deleteDrains, vercelDrainIds, vercelTarget } from "./vercel-sources.js";
import { getActiveTenant } from "../tenant.js";

// Cloud providers that send telemetry to the workspace: Vercel drains, an AWS
// stack that streams CloudWatch through Firehose, and Google Cloud projects,
// Railway environments, PostHog projects, and Render services the worker
// reads. Available
// where applications can send telemetry, to workspaces with telemetry or
// Signal: Signal finds problems in the data these sources send.
export type SourceRouteDependencies = {
  accounts: typeof listTelemetrySourceAccounts;
  awsTemplateUrl: () => Promise<string | null>;
  collectorUrl: () => string | null;
  createKey: typeof createTelemetryIngestKey;
  createVercelDrains: typeof createVercelDrains;
  decrypt: (encrypted: string) => Record<string, unknown>;
  deleteSource: typeof deleteTelemetrySource;
  deleteVercelDrain: typeof deleteVercelDrain;
  getAccount: typeof getOrganizationIntegrationAccount;
  getSource: typeof getTelemetrySource;
  receivesTelemetry: (organizationId: string) => Promise<boolean>;
  ingestOrigin: () => string;
  listSources: typeof listTelemetrySources;
  // The PostHog projects a connection reads and the region that serves them;
  // null when the connection is gone or not connected.
  postHogProjects: (input: { integrationAccountId: string; organizationId: string }) => Promise<{ host: PostHogApiHost; projects: PostHogProject[] } | null>;
  providerConfigured: (provider: "gcp" | "posthog" | "railway" | "vercel") => boolean;
  // The Railway environments a connection shares; null when the connection
  // is gone or not connected.
  railwayEnvironments: (input: { integrationAccountId: string; organizationId: string }) => Promise<RailwayEnvironment[] | null>;
  // The Render workspaces and services a connection's key reads; null when
  // the connection is gone or not connected.
  renderReadables: (input: { integrationAccountId: string; organizationId: string }) => Promise<RenderReadable[] | null>;
  revokeKey: typeof revokeTelemetrySourceIngestKey;
  saveSource: typeof saveTelemetrySource;
  tenant: (
    headers: Headers,
  ) => Promise<
    | { ok: true; organizationId: string; role: string; user: { id: string } }
    | { error: string; ok: false; status: 401 | 403 | 409 }
  >;
  vercelProjectIds: typeof listVercelInstallationProjectIds;
};

const defaultDependencies: SourceRouteDependencies = {
  accounts: listTelemetrySourceAccounts,
  awsTemplateUrl: () => createAwsTelemetryTemplateUrl(),
  collectorUrl: telemetryCollectorUrl,
  createKey: createTelemetryIngestKey,
  createVercelDrains,
  decrypt: (encrypted) => decryptCredentials(encrypted),
  deleteSource: deleteTelemetrySource,
  deleteVercelDrain,
  getAccount: getOrganizationIntegrationAccount,
  getSource: getTelemetrySource,
  receivesTelemetry: organizationReceivesTelemetry,
  ingestOrigin: cellOrigin,
  listSources: listTelemetrySources,
  postHogProjects: async (input) => {
    const accessToken = await postHogAccessToken(input);
    return accessToken ? postHogProjects({ accessToken }) : null;
  },
  providerConfigured: (provider) => {
    const definition = getIntegrationDefinition(provider);
    return Boolean(definition && integrationIsConfigured(definition));
  },
  railwayEnvironments: async (input) => {
    const account = await getOrganizationIntegrationAccount({ ...input, provider: "railway" });
    if (!account || account.status !== "connected") return null;
    const accessToken = await railwayAccessToken(input);
    if (!accessToken) return null;
    const workspaces = railwayWorkspacesSchema.safeParse(account.metadata.workspaces);
    return railwayEnvironments({ accessToken, workspaces: workspaces.success ? workspaces.data : [] });
  },
  renderReadables: async (input) => {
    const account = await getOrganizationIntegrationAccount({ ...input, provider: "render" });
    if (!account?.encryptedCredentials || account.status !== "connected") return null;
    const credentials = renderCredentialsSchema.safeParse(decryptCredentials(account.encryptedCredentials));
    return credentials.success ? renderReadables({ apiKey: credentials.data.apiKey }) : null;
  },
  revokeKey: revokeTelemetrySourceIngestKey,
  saveSource: saveTelemetrySource,
  tenant: getActiveTenant,
  vercelProjectIds: listVercelInstallationProjectIds,
};

const accountSchema = z.object({ integrationAccountId: z.uuid() });
const railwaySchema = z.object({ environmentId: z.string().trim().min(1).max(100), integrationAccountId: z.uuid() });
const renderSchema = z.object({ integrationAccountId: z.uuid(), resourceId: z.string().trim().min(1).max(100) });
const postHogSchema = z.object({ integrationAccountId: z.uuid(), projectId: z.string().trim().regex(/^\d{1,20}$/u) });
const awsSchema = z.object({ region: z.string().refine(isAwsCommercialRegion) });
function deniedBody(denied: { code?: string; error: string }) {
  return denied.code ? { code: denied.code, error: denied.error } : { error: denied.error };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type SourceCaller = { organizationId: string; role: string; userId: string };
export type SourceResult = { body: Record<string, unknown>; status: 200 | 201 | 204 | 400 | 403 | 404 | 409 | 429 | 502 };

// What each route does once the caller is known, so the management API and
// MCP server can add sources too. Each takes the request body as sent.
export function createSourceActions(dependencies: SourceRouteDependencies = defaultDependencies) {
  // Whether the workspace can receive telemetry at all.
  async function available(organizationId: string): Promise<boolean> {
    return Boolean(dependencies.collectorUrl()) && (await dependencies.receivesTelemetry(organizationId));
  }

  async function sourceKey(input: { name: string; organizationId: string; userId: string }) {
    return dependencies.createKey({ createdBy: input.userId, name: input.name, organizationId: input.organizationId });
  }

  // The connection's environments, or a response that says why they could
  // not be read.
  async function railwayEnvironmentsFor(organizationId: string, integrationAccountId: string): Promise<
    | { environments: RailwayEnvironment[]; ok: true }
    | { error: string; ok: false; status: 404 | 409 | 502 }
  > {
    try {
      const environments = await dependencies.railwayEnvironments({ integrationAccountId, organizationId });
      return environments ? { environments, ok: true } : { error: "Connect Railway first", ok: false, status: 404 };
    } catch (error) {
      if (error instanceof McpOAuthRefreshError && error.reconnectRequired) {
        return { error: "Railway refused the connection's access. Reconnect Railway.", ok: false, status: 409 };
      }
      return { error: `Railway could not list the environments: ${errorMessage(error)}`, ok: false, status: 502 };
    }
  }

  // What the connection's key reads, or a response that says why it could
  // not be listed.
  async function renderReadablesFor(organizationId: string, integrationAccountId: string): Promise<
    | { ok: true; readables: RenderReadable[] }
    | { error: string; ok: false; status: 404 | 409 | 429 | 502 }
  > {
    try {
      const readables = await dependencies.renderReadables({ integrationAccountId, organizationId });
      return readables ? { ok: true, readables } : { error: "Connect Render first", ok: false, status: 404 };
    } catch (error) {
      if (error instanceof RenderApiError && error.kind === "unauthorized") {
        return { error: "Render refused the API key. Connect Render again with a new key.", ok: false, status: 409 };
      }
      if (error instanceof RenderApiError && error.kind === "retry_later") {
        return { error: "Render is limiting requests from this key. Try again in a minute.", ok: false, status: 429 };
      }
      return { error: `Render could not list the services: ${errorMessage(error)}`, ok: false, status: 502 };
    }
  }

  // The connection's projects, or a response that says why they could not be
  // read.
  async function postHogProjectsFor(organizationId: string, integrationAccountId: string): Promise<
    | { host: PostHogApiHost; ok: true; projects: PostHogProject[] }
    | { error: string; ok: false; status: 404 | 409 | 502 }
  > {
    try {
      const listed = await dependencies.postHogProjects({ integrationAccountId, organizationId });
      return listed ? { ...listed, ok: true } : { error: "Connect PostHog first", ok: false, status: 404 };
    } catch (error) {
      if (
        (error instanceof McpOAuthRefreshError && error.reconnectRequired) ||
        (error instanceof PostHogApiError && (error.status === 401 || error.status === 403))
      ) {
        return { error: "PostHog refused the connection's access. Reconnect PostHog.", ok: false, status: 409 };
      }
      return { error: `PostHog could not list the projects: ${errorMessage(error)}`, ok: false, status: 502 };
    }
  }

  return {
    available,
    async list(granted: SourceCaller): Promise<SourceResult> {
      const [sources, accounts] = await Promise.all([
        dependencies.listSources(granted.organizationId),
        dependencies.accounts(granted.organizationId),
      ]);
      return { status: 200, body: {
        accounts,
        providers: {
          gcp: dependencies.providerConfigured("gcp"),
          posthog: dependencies.providerConfigured("posthog"),
          railway: dependencies.providerConfigured("railway"),
          vercel: dependencies.providerConfigured("vercel"),
        },
        sources,
      } };
    },
    async addAws(granted: SourceCaller, input: unknown): Promise<SourceResult> {
      const body = awsSchema.safeParse(input);
      if (!body.success) return { status: 400, body: { error: "Choose a commercial AWS region" } };
      const resourcePrefix = createAwsTelemetryResourcePrefix();
      const created = await sourceKey({ ...granted, name: `AWS ${body.data.region} (${resourcePrefix})` });
      const stackName = awsTelemetryStackName(resourcePrefix);
      const parameters = awsTelemetryStackParameters({
        ingestKey: created.token,
        ingestOrigin: dependencies.ingestOrigin(),
        resourcePrefix,
      });
      const saved = await dependencies.saveSource({
        createdBy: granted.userId,
        displayName: `${body.data.region} · ${stackName}`,
        externalId: resourcePrefix,
        ingestKeyId: created.key.id,
        organizationId: granted.organizationId,
        provider: "aws",
        state: { region: body.data.region, resourcePrefix, stackName },
        status: "pending",
      });
      const templateUrl = await dependencies.awsTemplateUrl().catch(() => null);
      return { status: 201, body: {
        deployCommand: awsTelemetryDeployCommand({ parameters, region: body.data.region, stackName }),
        launchUrl: templateUrl
          ? awsTelemetryQuickCreateUrl({ parameters, region: body.data.region, stackName, templateUrl })
          : null,
        sourceId: saved.id,
        stackName,
      } };
    },
    async addGcp(granted: SourceCaller, input: unknown): Promise<SourceResult> {
      const body = accountSchema.safeParse(input);
      if (!body.success) return { status: 400, body: { error: "Choose a Google Cloud connection" } };
      const account = await dependencies.getAccount({
        integrationAccountId: body.data.integrationAccountId,
        organizationId: granted.organizationId,
        provider: "gcp",
      });
      const credentials = account?.encryptedCredentials && account.status === "connected"
        ? gcpConnectionCredentialsSchema.safeParse(dependencies.decrypt(account.encryptedCredentials))
        : null;
      if (!credentials?.success) return { status: 404, body: { error: "Connect Google Cloud first" } };
      // The worker reads with the connection's identity, so no key is made.
      const saved = await dependencies.saveSource({
        createdBy: granted.userId,
        displayName: credentials.data.projectId,
        externalId: credentials.data.projectId,
        integrationAccountId: body.data.integrationAccountId,
        organizationId: granted.organizationId,
        provider: "gcp",
        status: "pending",
      });
      return { status: 201, body: { sourceId: saved.id } };
    },
    // Railway environments one connection shares, and those already read.
    async railwayChoices(granted: SourceCaller, accountId: string): Promise<SourceResult> {
      const integrationAccountId = z.uuid().safeParse(accountId);
      if (!integrationAccountId.success) return { status: 404, body: { error: "Connect Railway first" } };
      const [listed, sources] = await Promise.all([
        railwayEnvironmentsFor(granted.organizationId, integrationAccountId.data),
        dependencies.listSources(granted.organizationId),
      ]);
      if (!listed.ok) return { status: listed.status, body: { error: listed.error } };
      return { status: 200, body: {
        environments: listed.environments,
        sources: sources.filter(
          (source) => source.provider === "railway" && source.integrationAccountId === integrationAccountId.data,
        ),
      } };
    },
    async addRailway(granted: SourceCaller, input: unknown): Promise<SourceResult> {
      const body = railwaySchema.safeParse(input);
      if (!body.success) return { status: 400, body: { error: "Choose a Railway environment" } };
      const listed = await railwayEnvironmentsFor(granted.organizationId, body.data.integrationAccountId);
      if (!listed.ok) return { status: listed.status, body: { error: listed.error } };
      const environment = listed.environments.find((item) => item.environmentId === body.data.environmentId);
      if (!environment) return { status: 404, body: { error: "Choose an environment this Railway connection shares" } };
      // An environment already read keeps its cursor, so no logs are sent
      // twice. Added from another connection, it moves to this one.
      const existing = (await dependencies.listSources(granted.organizationId)).find(
        (source) => source.provider === "railway" && source.externalId === environment.environmentId,
      );
      if (existing?.integrationAccountId === body.data.integrationAccountId) {
        return { status: 200, body: { sourceId: existing.id } };
      }
      // The worker reads with the connection's token, so no key is made.
      const saved = await dependencies.saveSource({
        createdBy: granted.userId,
        displayName: `${environment.projectName} · ${environment.environmentName}`,
        externalId: environment.environmentId,
        integrationAccountId: body.data.integrationAccountId,
        organizationId: granted.organizationId,
        provider: "railway",
        state: {
          services: {},
          ...existing?.state,
          environmentName: environment.environmentName,
          projectId: environment.projectId,
          projectName: environment.projectName,
          workspaceId: environment.workspaceId,
        },
        status: existing?.status ?? "pending",
      });
      return { status: existing ? 200 : 201, body: { sourceId: saved.id } };
    },
    // Render workspaces and services one connection's key reads, and those
    // whose logs Superlog reads.
    async renderChoices(granted: SourceCaller, accountId: string): Promise<SourceResult> {
      const integrationAccountId = z.uuid().safeParse(accountId);
      if (!integrationAccountId.success) return { status: 404, body: { error: "Connect Render first" } };
      const [listed, sources] = await Promise.all([
        renderReadablesFor(granted.organizationId, integrationAccountId.data),
        dependencies.listSources(granted.organizationId),
      ]);
      if (!listed.ok) return { status: listed.status, body: { error: listed.error } };
      return { status: 200, body: {
        readables: listed.readables,
        sources: sources.filter(
          (source) => source.provider === "render" && source.integrationAccountId === integrationAccountId.data,
        ),
      } };
    },
    async addRender(granted: SourceCaller, input: unknown): Promise<SourceResult> {
      const body = renderSchema.safeParse(input);
      if (!body.success) return { status: 400, body: { error: "Choose a Render service or workspace" } };
      const listed = await renderReadablesFor(granted.organizationId, body.data.integrationAccountId);
      if (!listed.ok) return { status: listed.status, body: { error: listed.error } };
      const readable = listed.readables.find((item) => item.id === body.data.resourceId);
      if (!readable) return { status: 404, body: { error: "Choose a service or workspace this Render key reads" } };
      // A service or workspace already read keeps its cursors, so no line is
      // sent twice. Added from another connection, it moves to this one.
      const existing = (await dependencies.listSources(granted.organizationId)).find(
        (source) => source.provider === "render" && source.externalId === readable.id,
      );
      if (existing?.integrationAccountId === body.data.integrationAccountId) {
        return { status: 200, body: { sourceId: existing.id } };
      }
      // The worker reads with the connection's key, so no ingest key is made.
      const saved = await dependencies.saveSource({
        createdBy: granted.userId,
        displayName: readable.kind === "workspace"
          ? `${readable.workspaceName} · All services`
          : `${readable.workspaceName} · ${readable.serviceName ?? readable.id}`,
        externalId: readable.id,
        integrationAccountId: body.data.integrationAccountId,
        organizationId: granted.organizationId,
        provider: "render",
        state: {
          cursors: {},
          services: {},
          ...existing?.state,
          kind: readable.kind,
          ownerId: readable.ownerId,
          workspaceName: readable.workspaceName,
          ...(readable.kind === "service"
            ? { region: readable.region ?? null, serviceName: readable.serviceName, serviceType: readable.serviceType }
            : {}),
        },
        status: existing?.status ?? "pending",
      });
      return { status: existing ? 200 : 201, body: { sourceId: saved.id } };
    },
    // PostHog projects one connection reads, and those whose logs Superlog
    // reads.
    async postHogChoices(granted: SourceCaller, accountId: string): Promise<SourceResult> {
      const integrationAccountId = z.uuid().safeParse(accountId);
      if (!integrationAccountId.success) return { status: 404, body: { error: "Connect PostHog first" } };
      const [listed, sources] = await Promise.all([
        postHogProjectsFor(granted.organizationId, integrationAccountId.data),
        dependencies.listSources(granted.organizationId),
      ]);
      if (!listed.ok) return { status: listed.status, body: { error: listed.error } };
      return { status: 200, body: {
        projects: listed.projects,
        sources: sources.filter(
          (source) => source.provider === "posthog" && source.integrationAccountId === integrationAccountId.data,
        ),
      } };
    },
    async addPostHog(granted: SourceCaller, input: unknown): Promise<SourceResult> {
      const body = postHogSchema.safeParse(input);
      if (!body.success) return { status: 400, body: { error: "Choose a PostHog project" } };
      const listed = await postHogProjectsFor(granted.organizationId, body.data.integrationAccountId);
      if (!listed.ok) return { status: listed.status, body: { error: listed.error } };
      const project = listed.projects.find((item) => item.id === body.data.projectId);
      if (!project) return { status: 404, body: { error: "Choose a project this PostHog connection reads" } };
      // A project already read keeps its cursor, so no line is sent twice.
      // Added from another connection, it moves to this one.
      const existing = (await dependencies.listSources(granted.organizationId)).find(
        (source) => source.provider === "posthog" && source.externalId === project.id,
      );
      if (existing?.integrationAccountId === body.data.integrationAccountId) {
        return { status: 200, body: { sourceId: existing.id } };
      }
      // The worker reads with the connection's token, so no key is made.
      const saved = await dependencies.saveSource({
        createdBy: granted.userId,
        displayName: project.organizationName ? `${project.organizationName} · ${project.name}` : project.name,
        externalId: project.id,
        integrationAccountId: body.data.integrationAccountId,
        organizationId: granted.organizationId,
        provider: "posthog",
        state: {
          ...existing?.state,
          host: listed.host,
          organizationName: project.organizationName,
          projectName: project.name,
        },
        status: existing?.status ?? "pending",
      });
      return { status: existing ? 200 : 201, body: { sourceId: saved.id } };
    },
    async addVercel(granted: SourceCaller, input: unknown): Promise<SourceResult> {
      const body = accountSchema.safeParse(input);
      if (!body.success) return { status: 400, body: { error: "Choose a Vercel connection" } };
      const created = await createVercelSource({ ...body.data, organizationId: granted.organizationId, userId: granted.userId }, dependencies);
      if (!created.ok) return { status: created.status, body: { error: created.error } };
      return { status: 201, body: { sourceId: created.sourceId } };
    },
    async remove(granted: SourceCaller, id: string): Promise<SourceResult> {
      const sourceId = z.uuid().safeParse(id);
      const source = sourceId.success
        ? await dependencies.getSource({ id: sourceId.data, organizationId: granted.organizationId })
        : null;
      if (!source) return { status: 404, body: { error: "Source not found" } };
      // As with ingest keys, members remove their own sources; owners and
      // admins remove any.
      const canRemoveAny = granted.role.split(",").some((role) => role === "admin" || role === "owner");
      if (!canRemoveAny && source.createdBy !== granted.userId) {
        return { status: 403, body: { error: "Only the source's creator, a workspace owner, or an admin can remove it" } };
      }
      if (source.provider === "vercel" && source.integrationAccountId) {
        const target = await vercelTarget(dependencies, granted.organizationId, source.integrationAccountId).catch(() => null);
        if (target) {
          const { failed, reason } = await deleteDrains(
            dependencies,
            { accessToken: target.credentials.accessToken, teamId: target.credentials.teamId },
            vercelDrainIds(source.state),
          );
          if (failed.length > 0) {
            return { status: 502, body: { error: `Vercel could not remove the drains: ${errorMessage(reason)}` } };
          }
        }
      }
      if (source.ingestKeyId) await dependencies.revokeKey(source.ingestKeyId);
      await dependencies.deleteSource({ id: source.id, organizationId: granted.organizationId });
      return { status: 204, body: {} };
    },
  };
}

export function createSourceRoutes(dependencies: SourceRouteDependencies = defaultDependencies) {
  const actions = createSourceActions(dependencies);

  async function access(headers: Headers): Promise<
    | { ok: true; organizationId: string; role: string; userId: string }
    | { code?: typeof telemetryUnavailableCode; error: string; ok: false; status: 401 | 403 | 404 | 409 }
  > {
    const tenant = await dependencies.tenant(headers);
    if (tenant.ok === false) return { error: tenant.error, ok: false, status: tenant.status };
    if (!(await actions.available(tenant.organizationId))) {
      return { code: telemetryUnavailableCode, error: "Sending telemetry is not available", ok: false, status: 404 };
    }
    return { ok: true, organizationId: tenant.organizationId, role: tenant.role, userId: tenant.user.id };
  }

  // Runs an action for the signed-in caller.
  function handle(run: (granted: SourceCaller, context: Context) => Promise<SourceResult>) {
    return async (context: Context) => {
      const granted = await access(context.req.raw.headers);
      if (!granted.ok) return context.json(deniedBody(granted), granted.status);
      const result = await run(granted, context);
      return result.status === 204 ? context.body(null, 204) : context.json(result.body, result.status);
    };
  }
  const json = (context: Context) => context.req.json().catch(() => null);

  return new Hono()
    .get("/", handle((granted) => actions.list(granted)))
    .get("/aws/template", (context) =>
      context.body(awsTelemetryCloudFormationTemplate(), 200, {
        "content-disposition": 'attachment; filename="superlog-aws-telemetry.yaml"',
        "content-type": "application/yaml; charset=utf-8",
      }),
    )
    .post("/aws", handle(async (granted, context) => actions.addAws(granted, await json(context))))
    .post("/gcp", handle(async (granted, context) => actions.addGcp(granted, await json(context))))
    .get("/railway/:integrationAccountId", handle((granted, context) => actions.railwayChoices(granted, context.req.param("integrationAccountId") ?? "")))
    .post("/railway", handle(async (granted, context) => actions.addRailway(granted, await json(context))))
    .get("/render/:integrationAccountId", handle((granted, context) => actions.renderChoices(granted, context.req.param("integrationAccountId") ?? "")))
    .post("/render", handle(async (granted, context) => actions.addRender(granted, await json(context))))
    .get("/posthog/:integrationAccountId", handle((granted, context) => actions.postHogChoices(granted, context.req.param("integrationAccountId") ?? "")))
    .post("/posthog", handle(async (granted, context) => actions.addPostHog(granted, await json(context))))
    .post("/vercel", handle(async (granted, context) => actions.addVercel(granted, await json(context))))
    .delete("/:sourceId", handle((granted, context) => actions.remove(granted, context.req.param("sourceId") ?? "")));
}
