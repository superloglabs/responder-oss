// Requests of the sign-ups that create a workspace billed per GB: the MCP
// client's sign-in (/oauth/authorize) and the web agent sign-up
// (/telemetry/start).

export async function postSignupJson(path: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(path, {
    body: JSON.stringify(body),
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(signupApiError(payload));
  return payload;
}

export function signupApiError(payload: unknown): string {
  const error = (payload as { error?: unknown } | null)?.error;
  return typeof error === "string" && error ? error : "Something went wrong. Try again.";
}
