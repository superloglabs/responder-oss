import { Hono } from "hono";
import { html } from "hono/html";
import { z } from "zod";
import {
  emailNotificationsOptedOut,
  getEmailNotificationSettings,
  saveEmailNotificationSettings,
  setEmailNotificationsOptedOut,
} from "../../../packages/core/src/db/notification-emails.js";
import { organizationName } from "../../../packages/core/src/db/notification-emails.js";
import { verifyNotificationEmailUnsubscribeToken } from "../../../packages/core/src/notification-email-unsubscribe.js";
import { getActiveTenant } from "./tenant.js";

const defaults = {
  tenant: getActiveTenant,
  settings: getEmailNotificationSettings,
  save: saveEmailNotificationSettings,
  optedOut: emailNotificationsOptedOut,
  setOptedOut: setEmailNotificationsOptedOut,
  organizationName,
  verify: (token: string) => verifyNotificationEmailUnsubscribeToken(token),
};

function isAdmin(role: string): boolean {
  return role.split(",").some((value) => ["owner", "admin"].includes(value.trim()));
}

const updateSchema = z.object({
  alerts: z.boolean().optional(),
  errorIssues: z.boolean().optional(),
  receive: z.boolean().optional(),
}).refine((value) => Object.values(value).some((item) => item !== undefined));

function page(title: string, message: string, form: string | null = null) {
  return html`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Superlog</title>
    <style>body{margin:0;background:#f8fafc;color:#14253e;font:16px/1.6 system-ui;display:grid;min-height:100vh;place-items:center}main{max-width:440px;padding:36px}small{color:#446386}h1{font-size:28px;line-height:1.2}button{background:#245de1;color:white;border:0;padding:10px 18px;border-radius:9px;font:inherit;cursor:pointer}p{color:#536176}</style>
    <main><small>Superlog</small><h1>${title}</h1><p>${message}</p>${form ? html`<form method="post"><input type="hidden" name="token" value="${form}"><button type="submit">Stop emails</button></form>` : ""}</main></html>`;
}

// Workspace notification emails. Members read the switches and choose
// whether they get the emails; administrators turn each kind on or off for
// everyone. The unsubscribe link in each email works without signing in.
export function createEmailNotificationRoutes(deps = defaults) {
  return new Hono()
    .get("/", async (context) => {
      const tenant = await deps.tenant(context.req.raw.headers);
      if (!tenant.ok) return context.json({ error: tenant.error }, tenant.status);
      const [settings, optedOut] = await Promise.all([
        deps.settings(tenant.organizationId),
        deps.optedOut(tenant.organizationId, tenant.user.id),
      ]);
      return context.json({ ...settings, canEdit: isAdmin(tenant.role), receive: !optedOut }, 200, { "cache-control": "no-store" });
    })
    .put("/", async (context) => {
      const tenant = await deps.tenant(context.req.raw.headers);
      if (!tenant.ok) return context.json({ error: tenant.error }, tenant.status);
      const parsed = updateSchema.safeParse(await context.req.json().catch(() => null));
      if (!parsed.success) return context.json({ error: "Choose which emails to send" }, 400);
      const { receive, ...workspace } = parsed.data;
      const changesWorkspace = workspace.alerts !== undefined || workspace.errorIssues !== undefined;
      if (changesWorkspace && !isAdmin(tenant.role)) {
        return context.json({ error: "Workspace administrator access required" }, 403);
      }
      if (changesWorkspace) await deps.save(tenant.organizationId, workspace);
      if (receive !== undefined) await deps.setOptedOut(tenant.organizationId, tenant.user.id, !receive);
      const [settings, optedOut] = await Promise.all([
        deps.settings(tenant.organizationId),
        deps.optedOut(tenant.organizationId, tenant.user.id),
      ]);
      return context.json({ ...settings, canEdit: isAdmin(tenant.role), receive: !optedOut });
    })
    .use("/unsubscribe", async function unsubscribeHeaders(context, next) {
      await next();
      context.header("Cache-Control", "no-store");
      // Not no-referrer: with it, the button's POST carries Origin: null,
      // which the session cookie origin guard refuses for signed-in members.
      // The page loads nothing from other sites, so the token stays here.
      context.header("Referrer-Policy", "same-origin");
      context.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    })
    // Mail scanners open links, so opening one only asks; the button posts.
    .get("/unsubscribe", async (context) => {
      const token = context.req.query("token") ?? "";
      const member = deps.verify(token);
      if (!member) return context.html(page("This link doesn't work", "Open the link from a recent email, or change notification emails in your workspace settings."), 400);
      const name = (await deps.organizationName(member.organizationId)) ?? "this workspace";
      return context.html(page("Stop notification emails?", `You won't get emails about alerts, checks and errors in ${name}. Other members still get them.`, token));
    })
    // The button, and mail clients' one-click unsubscribe (RFC 8058), post
    // here.
    .post("/unsubscribe", async (context) => {
      const form = await context.req.parseBody().catch(() => ({} as Record<string, unknown>));
      const token = context.req.query("token") ?? (typeof form.token === "string" ? form.token : "");
      const member = deps.verify(token);
      if (!member) return context.html(page("This link doesn't work", "Open the link from a recent email, or change notification emails in your workspace settings."), 400);
      await deps.setOptedOut(member.organizationId, member.userId, true);
      const name = (await deps.organizationName(member.organizationId)) ?? "this workspace";
      return context.html(page("Emails stopped", `You won't get notification emails from ${name}. Turn them back on in the workspace settings.`));
    });
}
