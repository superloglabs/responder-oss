// Cloudflare Turnstile, the check that a sign-up comes from a person. The
// browser gets a token from Cloudflare's widget and sends it with the
// sign-up; this asks Cloudflare whether the token is good.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
const siteverifyUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const timeoutMs = 10_000;
const maxTokenLength = 2048;

// The action the browser's widget is made with (src/turnstile.ts).
const signUpAction = "sign_up";

export const humanCheckErrorCode = "HUMAN_CHECK_FAILED";
export const humanCheckErrorMessage = "We could not confirm you are a person. Reload the page and try again.";

// The site key for the browser, or null when the check is off. It is on only
// with both keys set.
export function turnstileSiteKey(environment: NodeJS.ProcessEnv = process.env): string | null {
  const siteKey = environment.TURNSTILE_SITE_KEY?.trim();
  return siteKey && environment.TURNSTILE_SECRET_KEY?.trim() ? siteKey : null;
}

// The hostnames this deployment's sign-up page is served from.
function pageHostnames(environment: NodeJS.ProcessEnv): Set<string> {
  return new Set(
    [environment.BETTER_AUTH_URL, environment.RESPONDER_PUBLIC_URL].flatMap((url) => {
      const address = url?.trim();
      return address && URL.canParse(address) ? [new URL(address).hostname] : [];
    }),
  );
}

// Whether the sign-up may go on: Cloudflare accepts the token, and it was
// made for a sign-up on this deployment's page. Without an answer from
// Cloudflare the sign-up is refused.
export async function passesHumanCheck(
  token: unknown,
  {
    environment = process.env,
    fetchImpl = fetch,
    remoteIp,
  }: { environment?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; remoteIp?: string | undefined } = {},
): Promise<boolean> {
  if (!turnstileSiteKey(environment)) return true;
  if (typeof token !== "string" || !token || token.length > maxTokenLength) {
    console.warn(JSON.stringify({ event: "turnstile_check_refused", reason: "no_token" }));
    return false;
  }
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
    const result = (await response.json()) as {
      action?: unknown; "error-codes"?: unknown; hostname?: unknown; success?: unknown;
    };
    if (
      response.ok && result.success === true && result.action === signUpAction &&
      typeof result.hostname === "string" && pageHostnames(environment).has(result.hostname)
    ) return true;
    // The reason shows a wrong secret or hostname, which refuses everyone.
    console.warn(JSON.stringify({
      action: result.action,
      errorCodes: result["error-codes"],
      event: "turnstile_check_refused",
      hostname: result.hostname,
      status: response.status,
    }));
    return false;
  } catch (error) {
    console.error(JSON.stringify({
      event: "turnstile_check_unavailable",
      reason: error instanceof Error ? error.message : "unknown",
    }));
    return false;
  }
}
