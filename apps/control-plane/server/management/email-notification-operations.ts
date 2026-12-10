import { z } from "zod";
import {
  getEmailNotificationSettings,
  saveEmailNotificationSettings,
} from "../../../../packages/core/src/db/notification-emails.js";
import { organizationHasCapability } from "../../../../packages/core/src/db/organization-capabilities.js";
import { defineOperation, ManagementError, type ManagementContext } from "./operation.js";

// Whether the workspace emails its members about alerts, synthetic checks
// and error issues, as Notification emails in workspace settings sets it.

const settingsSchema = z.object({
  alerts: z.boolean().describe("Email when an alert or synthetic check starts firing or failing, and when it recovers."),
  errorIssues: z.boolean().describe("Email when an error issue is new, or was resolved and happens again."),
});

async function requireTelemetry(context: ManagementContext): Promise<void> {
  if (!(await organizationHasCapability(context.organizationId, "telemetry"))) {
    throw new ManagementError(404, "Telemetry is not available in this workspace.", "telemetry_unavailable");
  }
}

export const emailNotificationOperations = [
  defineOperation({
    name: "get_email_notifications",
    summary: "Get notification emails",
    description:
      "Returns whether every workspace member gets an email when an alert or synthetic check fires and recovers, and when an error issue is new or comes back. Members can stop the emails for themselves from any email.",
    method: "GET",
    path: "/email-notifications",
    tag: "Alerts",
    effect: "read",
    input: z.object({}),
    output: z.object({ notifications: settingsSchema }),
    async run(context) {
      await requireTelemetry(context);
      return { notifications: await getEmailNotificationSettings(context.organizationId) };
    },
  }),
  defineOperation({
    name: "update_email_notifications",
    summary: "Turn notification emails on or off",
    description:
      "Turns emails to every workspace member on or off, for alerts and synthetic checks, and for error issues. Emails work without Slack and alongside it. A workspace sends at most 30 emails an hour about alerts firing, checks failing and error issues; recovery emails don't count. Workspace owners and admins only.",
    method: "PATCH",
    path: "/email-notifications",
    tag: "Alerts",
    effect: "write",
    input: z.object({
      alerts: settingsSchema.shape.alerts.optional(),
      errorIssues: settingsSchema.shape.errorIssues.optional(),
    }),
    output: z.object({ notifications: settingsSchema }),
    async run(context, input) {
      await requireTelemetry(context);
      if (!context.role.split(",").some((role) => ["owner", "admin"].includes(role.trim()))) {
        throw new ManagementError(403, "Only workspace owners and admins can change notification emails.", "admin_required");
      }
      return { notifications: await saveEmailNotificationSettings(context.organizationId, input) };
    },
  }),
];
