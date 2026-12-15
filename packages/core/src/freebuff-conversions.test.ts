import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
const clickId =
  "bfc_1.eyJjIjoiY2FtcF8xIiwiayI6ImNsa18xIn0.c2lnbmF0dXJlLXZhbHVlLWV4YW1wbGU";
const occurredAt = new Date("2026-12-05T10:00:00.000Z");

function accepted(body: object = { accepted: true }) {
  return new Response(JSON.stringify(body), { status: 200 });
}

function rejected(status: number, error: string, headers?: HeadersInit) {
  return new Response(JSON.stringify({ error }), { headers, status });
}

function sentEvent(call = 0) {
  const [url, request] = fetchMock.mock.calls[call] as [string, RequestInit];
  return {
    body: JSON.parse(request.body as string) as Record<string, unknown>,
    request,
    url,
  };
}

describe("Freebuff signup conversions", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "");
    vi.useFakeTimers();
    fetchMock.mockReset().mockResolvedValue(accepted());
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function capture(
    input: { clickId?: string; email?: string; marketingAllowed?: boolean } = {},
  ) {
    const { captureFreebuffSignupConversion } = await import(
      "./freebuff-conversions.js"
    );
    const done = captureFreebuffSignupConversion({
      clickId: input.clickId,
      email: input.email ?? "user@example.com",
      marketingAllowed: input.marketingAllowed ?? true,
      occurredAt,
      userId: "user-1",
    });
    await vi.runAllTimersAsync();
    await done;
  }

  it("is disabled without an API key", async () => {
    await capture({ clickId });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the signup with the stored click id exactly as received", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");

    await capture({ clickId });

    expect(fetchMock).toHaveBeenCalledOnce();
    const { body, request, url } = sentEvent();
    expect(url).toBe("https://freebuff.com/api/advertisers/conversions");
    expect(request.method).toBe("POST");
    expect(request.headers).toEqual({
      Authorization: "Bearer fbadv_example",
      "Content-Type": "application/json",
    });
    expect(body).toEqual({
      clickId,
      eventId: "signup_completed:user-1",
      eventType: "signup_completed",
      occurredAt: "2026-12-05T10:00:00.000Z",
    });
  });

  it("falls back to the hashed email when no click id was stored", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");

    await capture({ email: "  User@Example.COM " });

    expect(sentEvent().body).toEqual({
      consent: { adUserData: "granted" },
      eventId: "signup_completed:user-1",
      eventType: "signup_completed",
      occurredAt: "2026-12-05T10:00:00.000Z",
      userData: {
        em: createHash("sha256").update("user@example.com").digest("hex"),
      },
    });
  });

  it("reports the signup without identity when marketing is not allowed", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");

    await capture({ clickId, marketingAllowed: false });

    expect(sentEvent().body).toEqual({
      consent: { adUserData: "denied" },
      eventId: expect.stringMatching(
        /^signup_completed:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      ),
      eventType: "signup_completed",
      occurredAt: "2026-12-05T10:00:00.000Z",
    });
  });

  it("keeps the same event id when retrying an event without consent", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    fetchMock
      .mockResolvedValueOnce(rejected(503, "unavailable"))
      .mockResolvedValueOnce(accepted());

    await capture({ marketingAllowed: false });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentEvent(1).body.eventId).toBe(sentEvent(0).body.eventId);
  });

  it("treats a deduplicated replay as success", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    fetchMock.mockResolvedValue(accepted({ accepted: true, deduped: true }));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await capture({ clickId });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("retries server errors and rate limits with the same event", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    fetchMock
      .mockResolvedValueOnce(rejected(503, "unavailable"))
      .mockResolvedValueOnce(
        rejected(429, "rate_limited", { "Retry-After": "1" }),
      )
      .mockResolvedValueOnce(accepted());

    await capture({ clickId });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const bodies = fetchMock.mock.calls.map(
      ([, request]) => (request as RequestInit).body,
    );
    expect(new Set(bodies).size).toBe(1);
  });

  it("waits for Retry-After before retrying a rate limit", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    vi.setSystemTime(new Date("2026-12-05T10:00:00.000Z"));
    fetchMock
      .mockResolvedValueOnce(
        rejected(429, "rate_limited", { "Retry-After": "2" }),
      )
      .mockResolvedValueOnce(
        rejected(429, "rate_limited", {
          "Retry-After": "Sat, 05 Dec 2026 10:00:05 GMT",
        }),
      )
      .mockResolvedValueOnce(accepted());
    const { captureFreebuffSignupConversion } = await import(
      "./freebuff-conversions.js"
    );

    const done = captureFreebuffSignupConversion({
      clickId,
      email: "user@example.com",
      marketingAllowed: true,
      occurredAt,
      userId: "user-1",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Delay-seconds form: two seconds.
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // HTTP-date form: three seconds after the second attempt.
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await done;
  });

  it("caps Retry-After at five seconds", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    fetchMock
      .mockResolvedValueOnce(
        rejected(429, "rate_limited", { "Retry-After": "120" }),
      )
      .mockResolvedValueOnce(accepted());
    const { captureFreebuffSignupConversion } = await import(
      "./freebuff-conversions.js"
    );

    const done = captureFreebuffSignupConversion({
      clickId,
      email: "user@example.com",
      marketingAllowed: true,
      occurredAt,
      userId: "user-1",
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await done;
  });

  it("sends a stored click id unchanged even when it looks invalid", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");

    await capture({ clickId: " not a click id " });

    expect(sentEvent().body).toEqual({
      clickId: " not a click id ",
      eventId: "signup_completed:user-1",
      eventType: "signup_completed",
      occurredAt: "2026-12-05T10:00:00.000Z",
    });
  });

  it("retries network failures", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    fetchMock
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(accepted());

    await capture({ clickId });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("logs a rejected click id without retrying or dropping the click id", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    fetchMock.mockResolvedValue(rejected(400, "invalid_click_id"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await capture({ clickId });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith(
      "Unable to capture Freebuff signup conversion: Freebuff Ads API responded with status 400 (invalid_click_id)",
    );
  });

  it("gives up after three attempts", async () => {
    vi.stubEnv("FREEBUFF_ADS_API_KEY", "fbadv_example");
    fetchMock.mockImplementation(async () => rejected(502, "bad_gateway"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await capture({ clickId });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(consoleError).toHaveBeenCalledOnce();
  });
});
