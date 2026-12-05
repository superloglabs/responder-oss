import { createHash } from "node:crypto";

const CONVERSIONS_URL = "https://freebuff.com/api/advertisers/conversions";
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 5_000;
const MAX_RETRY_AFTER_MS = 5_000;

export interface FreebuffSignupConversion {
  /** Freebuff click id captured from the ad landing URL, exactly as received. */
  clickId?: string;
  email: string;
  /** When the account was created. */
  occurredAt: Date;
  /** Better Auth user id; it makes the event id unique per signup. */
  userId: string;
}

interface FreebuffConversionEvent {
  clickId?: string;
  consent?: { adUserData: "granted" };
  eventId: string;
  eventType: string;
  occurredAt: string;
  userData?: { em: string };
}

function apiKey(): string | undefined {
  return process.env.FREEBUFF_ADS_API_KEY?.trim() || undefined;
}

function hashedEmail(email: string): string | undefined {
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes("@")) return undefined;
  return createHash("sha256").update(normalized).digest("hex");
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function retryDelay(response: Response | undefined, attempt: number): number {
  const backoff = 250 * 2 ** attempt;
  const header = response?.headers.get("retry-after")?.trim();
  if (!header) return backoff;
  // Retry-After is either delay-seconds or an HTTP date.
  const delay = /^\d+$/.test(header)
    ? Number(header) * 1_000
    : Date.parse(header) - Date.now();
  if (!Number.isFinite(delay)) return backoff;
  return Math.min(Math.max(delay, 0), MAX_RETRY_AFTER_MS);
}

async function responseError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string") return body.error;
  } catch {
    // Fall through to the status alone.
  }
  return "unknown_error";
}

async function sendConversion(
  key: string,
  event: FreebuffConversionEvent,
): Promise<void> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    let response: Response | undefined;
    try {
      response = await fetch(CONVERSIONS_URL, {
        body: JSON.stringify(event),
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        method: "POST",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (attempt === MAX_ATTEMPTS - 1) throw error;
      await wait(retryDelay(undefined, attempt));
      continue;
    }

    // 200 covers both a new event and a replay of an eventId Freebuff
    // already recorded; both are successes.
    if (response.ok) return;

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === MAX_ATTEMPTS - 1) {
      const error = await responseError(response);
      throw new Error(
        `Freebuff Ads API responded with status ${response.status} (${error})`,
      );
    }
    await wait(retryDelay(response, attempt));
  }
}

/**
 * Reports a signup to Freebuff Ads without letting delivery errors fail the
 * signup. The stored click id attributes the signup when the visitor arrived
 * through a Freebuff ad. Without one, Freebuff matches the SHA-256 hash of the
 * account email against its recent clicks and ad views. Retries reuse the same
 * eventId and occurredAt, so Freebuff records each signup once.
 */
export async function captureFreebuffSignupConversion(
  input: FreebuffSignupConversion,
): Promise<void> {
  const key = apiKey();
  if (!key) return;

  const eventType = "signup_completed";
  // Freebuff attributes any nonempty click id, even an invalid one, so a
  // stored id is sent unchanged and never swapped for an email match.
  const clickId = input.clickId;
  const event: FreebuffConversionEvent = {
    eventId: `${eventType}:${input.userId}`,
    eventType,
    occurredAt: input.occurredAt.toISOString(),
  };
  if (clickId) {
    event.clickId = clickId;
  } else {
    const em = hashedEmail(input.email);
    if (!em) return;
    // Callers report only when the visitor allows marketing.
    event.consent = { adUserData: "granted" };
    event.userData = { em };
  }

  try {
    await sendConversion(key, event);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Unable to capture Freebuff signup conversion: ${message}`);
  }
}
