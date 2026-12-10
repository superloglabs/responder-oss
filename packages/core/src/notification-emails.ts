import { escapeHtml } from "./email.js";
import {
  alertFieldLabel,
  alertValueUnit,
  describeAlertCondition,
  describeAlertRule,
  formatAlertValue,
  type AlertMessageInput,
} from "./telemetry/alert-text.js";
import type { ErrorNotificationSnapshot } from "./telemetry/error-notifications.js";

// Notification emails tell every member of a workspace when an alert or a
// synthetic check fires and recovers, and when an error issue is new or comes
// back. They are an alternative to Slack.

// Which workspace setting covers an email. Synthetic checks go with alerts.
export type NotificationEmailCategory = "alerts" | "errorIssues";

// What an email says, saved when it is queued. The footer is added per
// recipient when it is sent.
export interface NotificationEmailContent {
  subject: string;
  heading: string;
  paragraphs: string[];
  details: Array<{ label: string; value: string }>;
  link: { label: string; url: string } | null;
}

function oneLine(value: string, limit: number): string {
  const line = value.replace(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

function truncated(value: string, limit: number): string {
  const text = value.trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function durationLabel(milliseconds: number): string {
  const minutes = Math.max(1, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours} hour${hours === 1 ? "" : "s"}${rest ? ` ${rest} minute${rest === 1 ? "" : "s"}` : ""}`;
}

// " for service.name checkout" for a rule grouped by an attribute.
function alertGroup(input: Pick<AlertMessageInput, "groupBy" | "groupKey">): string {
  if (!input.groupBy) return "";
  return ` for ${oneLine(`${alertFieldLabel(input.groupBy).replace(/^AI /u, "")} ${input.groupKey || "(none)"}`, 150)}`;
}

export function alertFiringEmail(input: AlertMessageInput): NotificationEmailContent {
  const name = oneLine(input.alertName, 150);
  const group = alertGroup(input);
  const unit = alertValueUnit(input.rule);
  return {
    subject: `Alert firing: ${name}${group}`,
    heading: `${name} is firing${group}`,
    paragraphs: [
      `${describeAlertRule(input.rule)}: ${formatAlertValue(input.value, unit)}, ` +
        `${describeAlertCondition(input.rule.comparator, input.rule.threshold, unit)}.`,
      ...(input.alertDescription ? [truncated(input.alertDescription, 2_000)] : []),
    ],
    details: [],
    link: input.alertUrl ? { label: "View alert", url: input.alertUrl } : null,
  };
}

export function alertRecoveredEmail(input: AlertMessageInput & { firingForMs: number }): NotificationEmailContent {
  const name = oneLine(input.alertName, 150);
  const group = alertGroup(input);
  const unit = alertValueUnit(input.rule);
  const back = input.rule.comparator === "gt" ? "at or below" : "at or above";
  return {
    subject: `Alert recovered: ${name}${group}`,
    heading: `${name} recovered${group}`,
    paragraphs: [
      `It recovered after ${durationLabel(input.firingForMs)}. ` +
        `The value is ${formatAlertValue(input.value, unit)}, ${back} ${formatAlertValue(input.rule.threshold, unit)}.`,
    ],
    details: [],
    link: input.alertUrl ? { label: "View alert", url: input.alertUrl } : null,
  };
}

interface CheckEmailInput {
  checkName: string;
  checkUrl: string | null;
  method: string;
  url: string;
}

export function checkFailingEmail(
  input: CheckEmailInput & { failures: number; location: string; reason: string },
): NotificationEmailContent {
  const name = oneLine(input.checkName, 150);
  const runs = input.failures === 1 ? "The last run failed" : `The last ${input.failures} runs failed`;
  return {
    subject: `Check failing: ${name}`,
    heading: `${name} is failing`,
    paragraphs: [`${runs} from ${input.location}: ${oneLine(input.reason, 1_000)}`],
    details: [{ label: "Request", value: `${input.method} ${oneLine(input.url, 500)}` }],
    link: input.checkUrl ? { label: "View check", url: input.checkUrl } : null,
  };
}

export function checkRecoveredEmail(
  input: CheckEmailInput & { durationMs: number; failingForMs: number; statusCode: number | null },
): NotificationEmailContent {
  const name = oneLine(input.checkName, 150);
  const status = input.statusCode === null ? "" : ` It answered ${input.statusCode} in ${Math.round(input.durationMs)} ms.`;
  return {
    subject: `Check recovered: ${name}`,
    heading: `${name} recovered`,
    paragraphs: [`It passed again after failing for ${durationLabel(input.failingForMs)}.${status}`],
    details: [{ label: "Request", value: `${input.method} ${oneLine(input.url, 500)}` }],
    link: input.checkUrl ? { label: "View check", url: input.checkUrl } : null,
  };
}

export function errorIssueEmail(snapshot: ErrorNotificationSnapshot, url: string | null): NotificationEmailContent {
  const title = oneLine(snapshot.title, 200);
  const returned = snapshot.transition === "regressed";
  return {
    subject: `${returned ? "Error returned" : "New error"}: ${title}`,
    heading: title,
    paragraphs: [returned
      ? "This error was resolved and has occurred again."
      : "This error was seen for the first time."],
    details: [
      { label: "Service", value: oneLine(snapshot.service ?? "unknown", 200) },
      { label: "Type", value: oneLine(snapshot.exceptionType, 200) },
      { label: "Seen at", value: snapshot.seenAt },
    ],
    link: url ? { label: "View error", url } : null,
  };
}

export interface NotificationEmailFooter {
  workspaceName: string;
  // Stops these emails for this recipient in this workspace.
  unsubscribeUrl: string | null;
  // Where administrators turn the emails off for everyone.
  settingsUrl: string | null;
}

export function renderNotificationEmail(
  content: NotificationEmailContent,
  footer: NotificationEmailFooter,
): { html: string; subject: string; text: string } {
  const why = `You get this email because you are a member of ${footer.workspaceName} on Superlog.`;
  const textParts = [
    content.heading,
    ...content.paragraphs,
    ...(content.details.length ? [content.details.map((item) => `${item.label}: ${item.value}`).join("\n")] : []),
    ...(content.link ? [`${content.link.label}: ${content.link.url}`] : []),
    [
      "--",
      why,
      ...(footer.unsubscribeUrl ? [`Stop these emails: ${footer.unsubscribeUrl}`] : []),
      ...(footer.settingsUrl ? [`Workspace notification settings: ${footer.settingsUrl}`] : []),
    ].join("\n"),
  ];
  const details = content.details.length
    ? `<table style="border-collapse:collapse;margin:0 0 16px">${content.details.map((item) =>
      `<tr><td style="padding:2px 12px 2px 0;color:#536176;vertical-align:top">${escapeHtml(item.label)}</td>` +
      `<td style="padding:2px 0;font-family:ui-monospace,Menlo,monospace;word-break:break-word">${escapeHtml(item.value)}</td></tr>`).join("")}</table>`
    : "";
  const link = content.link
    ? `<p style="margin:0 0 24px"><a href="${escapeHtml(content.link.url)}" style="display:inline-block;background:#245de1;color:#ffffff;text-decoration:none;padding:9px 16px;border-radius:8px">${escapeHtml(content.link.label)}</a></p>`
    : "";
  const footerLinks = [
    footer.unsubscribeUrl ? `<a href="${escapeHtml(footer.unsubscribeUrl)}" style="color:#536176">Stop these emails</a>` : null,
    footer.settingsUrl ? `<a href="${escapeHtml(footer.settingsUrl)}" style="color:#536176">Notification settings</a>` : null,
  ].filter(Boolean).join(" · ");
  const html = `<div style="font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;color:#14253e;max-width:560px">
<p style="margin:0 0 12px;font-size:17px;font-weight:600;word-break:break-word">${escapeHtml(content.heading)}</p>
${content.paragraphs.map((paragraph) => `<p style="margin:0 0 12px;white-space:pre-line">${escapeHtml(paragraph)}</p>`).join("\n")}
${details}
${link}
<p style="margin:24px 0 0;font-size:12px;color:#536176">${escapeHtml(why)}${footerLinks ? `<br>${footerLinks}` : ""}</p>
</div>`;
  return { html, subject: content.subject, text: textParts.join("\n\n") };
}
