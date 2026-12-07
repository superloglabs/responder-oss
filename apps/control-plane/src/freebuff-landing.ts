// Freebuff ads send developers to /app from inside a coding-agent run whose
// goal is sending telemetry. /app starts a new account on Signal, so those
// visitors go to the telemetry sign-up instead, with the query kept for
// attribution.
export function freebuffSignupRedirect(search: string): string | null {
  const source = new URLSearchParams(search).get("utm_source");
  return source?.trim().toLowerCase() === "freebuff" ? `/telemetry/start${search}` : null;
}
