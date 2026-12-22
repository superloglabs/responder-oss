// Cloudflare Turnstile, the check that a sign-up comes from a person. The
// browser gets a token from Cloudflare's widget and sends it with the
// sign-up; this asks Cloudflare whether the token is good.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
const siteverifyUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const timeoutMs = 5_000;
const maxTokenLength = 2048;

// Problems with the person's token, which a new check fixes. Any other
// error, such as a wrong secret, is on our side or Cloudflare's.
const tokenErrors = new Set(["missing-input-response", "invalid-input-response", "timeout-or-duplicate"]);

export const humanCheckErrorCode = "HUMAN_CHECK_FAILED";
export const humanCheckErrorMessage = "We could not confirm you are a person. Reload the page and try again.";

// The site key for the browser, or null when the check is off. It is on only
// with both keys set.
export function turnstileSiteKey(environment: NodeJS.ProcessEnv = process.env): string | null {
  const siteKey = environment.TURNSTILE_SITE_KEY?.trim();
  return siteKey && environment.TURNSTILE_SECRET_KEY?.trim() ? siteKey : null;
}

// Whether the sign-up may go on. A missing or refused token stops it. When
// Cloudflare cannot answer, it goes on, so sign-up never depends on
// Cloudflare being up.
export async function passesHumanCheck(
  token: unknown,
  {
    environment = process.env,
    fetchImpl = fetch,
    remoteIp,
  }: { environment?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; remoteIp?: string | undefined } = {},
): Promise<boolean> {
  if (!turnstileSiteKey(environment)) return true;
  if (typeof token !== "string" || !token || token.length > maxTokenLength) return false;
  try {
    const response = await fetchImpl(siteverifyUrl, {
      body: JSON.stringify({
        response: token,
        secret: environment.TURNSTILE_SECRET_KEY?.trim(),
        ...(remoteIp ? { remoteip: remoteIp } : {}),
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const result = (await response.json()) as { "error-codes"?: unknown; success?: unknown };
    if (result.success === true) return true;
    const codes = Array.isArray(result["error-codes"]) ? result["error-codes"].map(String) : [];
    if (codes.some((code) => tokenErrors.has(code))) return false;
    throw new Error(codes.join(", ") || `status ${response.status}`);
  } catch (error) {
    console.error(JSON.stringify({
      event: "turnstile_check_unavailable",
      reason: error instanceof Error ? error.message : "unknown",
    }));
    return true;
  }
}
