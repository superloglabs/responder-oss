import {
  abandonPendingAutomationRun,
  beginAutomationRun,
  countAutomationRunsSince,
  findAutomationsForErrorIssue,
} from "@responder/core/db/automations";
import { findErrorIssue, type ErrorIssue } from "@responder/core/db/error-issues";
import { pausedTelemetryNotificationOrganizations } from "@responder/core/db/telemetry-notification-pauses";
import { responderErrorIssueUrl } from "@responder/core/responder-urls";
import { isExceptionIssue } from "@responder/core/telemetry/error-issues";
import type { ErrorIssueChange } from "./error-issues.js";

export interface ErrorIssueAutomationDependencies {
  abandon: typeof abandonPendingAutomationRun;
  begin: typeof beginAutomationRun;
  find: typeof findAutomationsForErrorIssue;
  issue: typeof findErrorIssue;
  now: () => Date;
  origin: string | null;
  paused: () => Promise<Set<string>>;
  queue: (run: { organizationId: string; runId: string }) => Promise<void>;
  // Error-triggered runs the automation started after a time.
  recentRuns: (automationId: string, since: Date) => Promise<number>;
}

export const defaultErrorIssueAutomationDependencies: Omit<ErrorIssueAutomationDependencies, "queue"> = {
  abandon: abandonPendingAutomationRun,
  begin: beginAutomationRun,
  find: findAutomationsForErrorIssue,
  issue: findErrorIssue,
  now: () => new Date(),
  origin: process.env.RESPONDER_APP_URL ?? process.env.BETTER_AUTH_URL ?? null,
  paused: () => pausedTelemetryNotificationOrganizations(),
  recentRuns: (automationId, since) => countAutomationRunsSince({ automationId, provider: "errors", since }),
};

// Error-triggered runs one automation starts in a window. A bad deploy or a
// database outage opens dozens of issues within minutes, and passes run every
// few seconds, so the limit counts runs across passes. Issues past it are
// logged and skipped; they share a cause with the runs already started.
export const errorRunsPerAutomationPerWindow = 10;
export const errorRunWindowMs = 10 * 60_000;

const maximumStacktraceLength = 8_000;

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

function attributeLines(attributes: Record<string, string>): string[] {
  return Object.entries(attributes)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `- ${key}: ${value}`);
}

// The issue as the run's trigger message: what it is, how often it happens,
// and its newest occurrence with the stack trace.
export function errorIssueTriggerBody(
  issue: ErrorIssue,
  transition: ErrorIssueChange["transition"],
  url: string | null,
): string {
  const sample = issue.lastSample;
  const stacktrace = sample.stacktrace && sample.stacktrace.length > maximumStacktraceLength
    ? `${sample.stacktrace.slice(0, maximumStacktraceLength)}\n…`
    : sample.stacktrace;
  return [
    `# ${transition === "regressed" ? "Error regression" : "New error"}: ${issue.title}`,
    "",
    transition === "regressed"
      ? "This error issue was resolved and has occurred again."
      : "This error was seen for the first time.",
    "",
    `- Exception type: ${issue.exceptionType}`,
    `- Service: ${issue.service ?? "unknown"}`,
    `- Source: ${issue.kind === "span" ? "span exception event" : "error log"}`,
    `- Events: ${issue.eventCount.toLocaleString("en-US")}`,
    `- First seen: ${issue.firstSeenAt}`,
    `- Last seen: ${issue.lastSeenAt}`,
    `- Fingerprint: ${issue.fingerprint}`,
    ...(url ? [`- Issue: ${url}`] : []),
    ...(issue.frames.length > 0 ? ["", "## Grouped by these application frames", ...issue.frames.map((frame) => `- ${frame}`)] : []),
    "",
    `## Latest occurrence (${sample.seenAt})`,
    ...(sample.message ? ["", sample.message] : []),
    ...(stacktrace ? ["", "```", stacktrace, "```"] : []),
    ...(sample.traceId
      ? ["", `Trace ID: ${sample.traceId}${sample.spanId ? `, span ID: ${sample.spanId}` : ""}${sample.spanName ? ` (${sample.spanName})` : ""}`]
      : []),
    ...(Object.keys(sample.attributes).length > 0 ? ["", "Attributes:", ...attributeLines(sample.attributes)] : []),
    ...(Object.keys(sample.resourceAttributes).length > 0
      ? ["", "Resource attributes:", ...attributeLines(sample.resourceAttributes)]
      : []),
  ].join("\n");
}

// Starts the automations with an error trigger for each issue that opened or
// opened again. A new issue runs an automation once; a regression runs it once
// per time the issue reopens. A change recorded while its workspace was
// paused starts nothing, even after the pause ends, and neither does one whose
// workspace is paused now. Returns the number of runs started.
export async function startErrorIssueAutomations(
  changes: ErrorIssueChange[],
  dependencies: ErrorIssueAutomationDependencies,
): Promise<number> {
  // Runs each automation started in the window, read once per pass and
  // counted up as this pass starts more.
  const startedPerAutomation = new Map<string, number>();
  const windowStart = new Date(dependencies.now().getTime() - errorRunWindowMs);
  let started = 0;
  const waiting = changes.filter((change) => !change.notificationsPaused);
  const pausedNow = waiting.length > 0 ? await dependencies.paused() : new Set<string>();
  for (const change of waiting) {
    if (pausedNow.has(change.organizationId)) continue;
    try {
      const issue = await dependencies.issue(change.organizationId, change.issueId);
      if (!issue) continue;
      const matches = await dependencies.find({
        eventType: change.transition === "regressed" ? "regression" : "new_issue",
        exception: isExceptionIssue({ kind: issue.kind, stacktrace: issue.lastSample.stacktrace }),
        organizationId: change.organizationId,
        service: issue.service,
      });
      if (matches.length === 0) continue;
      const url = dependencies.origin ? responderErrorIssueUrl(issue.id, dependencies.origin) : null;
      const occurrence = change.transition === "regressed" ? `regressed:${issue.regressedAt ?? issue.lastSeenAt}` : "new";
      for (const match of matches) {
        const count = startedPerAutomation.get(match.automationId)
          ?? await dependencies.recentRuns(match.automationId, windowStart);
        startedPerAutomation.set(match.automationId, count);
        if (count >= errorRunsPerAutomationPerWindow) {
          console.warn(JSON.stringify({
            automationId: match.automationId,
            event: "error_issue_automation_skipped",
            issueId: issue.id,
            reason: "too_many_runs",
          }));
          continue;
        }
        try {
          const run = await dependencies.begin({
            automationId: match.automationId,
            trigger: {
              attributes: {
                eventCount: issue.eventCount,
                exceptionType: issue.exceptionType,
                fingerprint: issue.fingerprint,
                issueId: issue.id,
                kind: issue.kind,
                service: issue.service,
                traceId: issue.lastSample.traceId,
                transition: change.transition,
              },
              body: errorIssueTriggerBody(issue, change.transition, url),
              externalEventId: `error-issue:${issue.id}:${occurrence}`,
              provider: "errors",
              ...(url ? { sourceUrl: url } : {}),
              title: issue.title,
            },
          });
          if (!run.created) continue;
          try {
            await dependencies.queue({ organizationId: run.organizationId, runId: run.runId });
          } catch (error) {
            // Without a job the run would wait as pending forever.
            await dependencies.abandon(run.runId);
            throw error;
          }
          startedPerAutomation.set(match.automationId, count + 1);
          started += 1;
        } catch (error) {
          console.warn(JSON.stringify({
            automationId: match.automationId,
            error: errorText(error),
            event: "error_issue_automation_failed",
            issueId: issue.id,
          }));
        }
      }
    } catch (error) {
      console.warn(JSON.stringify({
        error: errorText(error),
        event: "error_issue_automations_failed",
        issueId: change.issueId,
      }));
    }
  }
  return started;
}
