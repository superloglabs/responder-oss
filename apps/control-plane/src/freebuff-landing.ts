// Freebuff ads send developers to /app from inside a coding-agent run whose
// goal is sending telemetry. /app starts a new account on Signal, so those
// visitors get the telemetry sign-up there instead.
export function isFreebuffLanding(search: string): boolean {
  return new URLSearchParams(search).get("utm_source")?.trim().toLowerCase() === "freebuff";
}
