import { Hono } from "hono";
import { z } from "zod";
import {
  createApiKey,
  createScopedApiKey,
  EndedSessionError,
  listApiKeys,
  revokeApiKey,
} from "../../../../packages/core/src/db/api-keys.js";
import { captureAnalyticsEvent } from "../../../../packages/core/src/analytics.js";
import { getActiveTenant, getActiveTenantSession } from "../tenant.js";

const apiKeyInputSchema = z.object({
  name: z.string().trim().min(1, "Name the key").max(120),
  // `full` reaches the whole management API and MCP server; a scope limits
  // the key to that one thing.
  scope: z.enum(["full", "source_maps:write"]).default("full"),
});

function managesAllKeys(role: string): boolean {
  return role.split(",").some((part) => part === "admin" || part === "owner");
}

// Session routes for Settings → API keys. The keys themselves authenticate
// only the management API and MCP server.
export const apiKeyRoutes = new Hono()
  .use("*", async function noStore(context, next) {
    await next();
    context.header("Cache-Control", "no-store");
  })
  .get("/", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
    const apiKeys = await listApiKeys(tenant.organizationId);
    const all = managesAllKeys(tenant.role);
    return context.json({
      apiKeys: apiKeys.map((key) => ({
        ...key,
        canRevoke: all || key.createdBy.id === tenant.user.id,
      })),
    });
  })
  .post("/", async (context) => {
    const tenant = await getActiveTenantSession(context.req.raw.headers);
    if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
    const parsed = apiKeyInputSchema.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) {
      return context.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid API key", issues: parsed.error.issues },
        400,
      );
    }
    let created: Awaited<ReturnType<typeof createApiKey>>;
    try {
      created = parsed.data.scope === "full"
        ? await createApiKey({
          name: parsed.data.name,
          organizationId: tenant.organizationId,
          sessionId: tenant.sessionId,
          user: tenant.user,
        })
        : await createScopedApiKey({
          name: parsed.data.name,
          organizationId: tenant.organizationId,
          scopes: [parsed.data.scope],
          user: tenant.user,
        });
    } catch (error) {
      if (error instanceof EndedSessionError) return context.json({ error: "Unauthorized" }, 401);
      throw error;
    }
    await captureAnalyticsEvent({
      distinctId: tenant.user.id,
      event: "api key created",
      organizationId: tenant.organizationId,
      properties: { api_key_id: created.key.id, scope: parsed.data.scope },
    }).catch(() => undefined);
    return context.json({ apiKey: { ...created.key, canRevoke: true }, token: created.token }, 201);
  })
  .delete("/:apiKeyId", async (context) => {
    const tenant = await getActiveTenant(context.req.raw.headers);
    if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
    const apiKeyId = context.req.param("apiKeyId");
    if (!z.uuid().safeParse(apiKeyId).success) {
      return context.json({ error: "API key not found" }, 404);
    }
    const revoked = await revokeApiKey({
      apiKeyId,
      organizationId: tenant.organizationId,
      role: tenant.role,
      userId: tenant.user.id,
    });
    return revoked
      ? context.json({ revoked: true })
      : context.json({ error: "API key not found" }, 404);
  });
