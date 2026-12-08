// What the telemetry trial page shows, from the trial status the server
// answers and the query checkout returns with.

export type TelemetryTrialState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "not-billed" }
  | { canStart: boolean; kind: "needs-trial" }
  // Telemetry flows before a card is added, until `cardlessUntil`.
  | { canStart: boolean; cardlessUntil: string; kind: "cardless" }
  | { kind: "active"; trialEndsAt: string | null };

export function telemetryTrialState(
  response: { status: number; body: unknown },
  search: string,
): TelemetryTrialState {
  if (response.status === 404) return { kind: "not-billed" };
  if (response.status >= 400) {
    const error = (response.body as { error?: unknown } | null)?.error;
    return { kind: "error", message: typeof error === "string" ? error : "Unable to load billing" };
  }
  const body = response.body as
    | { active?: unknown; canStart?: unknown; cardlessUntil?: unknown; trialEndsAt?: unknown }
    | null;
  const started = new URLSearchParams(search).get("status") === "started";
  if (!started && typeof body?.cardlessUntil === "string" && body.cardlessUntil) {
    return { canStart: body.canStart !== false, cardlessUntil: body.cardlessUntil, kind: "cardless" };
  }
  // Checkout returns before its webhook may have reached billing.
  if (body?.active === true || started) {
    return { kind: "active", trialEndsAt: typeof body?.trialEndsAt === "string" ? body.trialEndsAt : null };
  }
  // Only owners and admins can start it; older answers without the flag
  // keep showing the button, and the server refuses others.
  return { canStart: body?.canStart !== false, kind: "needs-trial" };
}

export function trialEndsLabel(trialEndsAt: string | null): string {
  if (!trialEndsAt) return "Telemetry from this workspace is being received.";
  const date = new Date(trialEndsAt);
  if (Number.isNaN(date.getTime())) return "Telemetry from this workspace is being received.";
  const day = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short" }).format(date);
  return `Your trial ends on ${day}. After that, telemetry is billed per GB.`;
}

export function cardlessUntilLabel(cardlessUntil: string): string {
  const date = new Date(cardlessUntil);
  if (Number.isNaN(date.getTime())) return "for a few more days";
  return `until ${new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short" }).format(date)}`;
}
