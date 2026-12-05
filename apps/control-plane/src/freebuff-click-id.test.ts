import { describe, expect, it } from "vitest";
import { freebuffClickIdCookie } from "./freebuff-click-id";

const clickId =
  "bfc_1.eyJjIjoiY2FtcF8xIiwiayI6ImNsa18xIn0.c2lnbmF0dXJlLXZhbHVlLWV4YW1wbGU";

describe("freebuffClickIdCookie", () => {
  it("stores the signed click id unchanged in a 30-day first-party cookie", () => {
    expect(freebuffClickIdCookie(`?bfcid=${clickId}`, true)).toBe(
      `responder_bfcid=${clickId}; Max-Age=2592000; Path=/; SameSite=Lax;` +
        " Secure",
    );
  });

  it("omits the Secure attribute for local development over http", () => {
    expect(freebuffClickIdCookie("?bfcid=bfc_test_1.abc", false)).toBe(
      "responder_bfcid=bfc_test_1.abc; Max-Age=2592000; Path=/; SameSite=Lax",
    );
  });

  it("keeps click ids up to 600 characters", () => {
    const longClickId = `bfc_1.${"a".repeat(594)}`;
    expect(freebuffClickIdCookie(`?bfcid=${longClickId}`, true)).toContain(
      `responder_bfcid=${longClickId};`,
    );
    expect(freebuffClickIdCookie(`?bfcid=${longClickId}a`, true)).toBeNull();
  });

  it("ignores visits without a click id", () => {
    expect(freebuffClickIdCookie("", true)).toBeNull();
    expect(freebuffClickIdCookie("?utm_source=freebuff", true)).toBeNull();
  });

  it("rejects click ids that could smuggle cookie attributes", () => {
    expect(
      freebuffClickIdCookie("?bfcid=bfc_1.abc;%20Domain=evil.test", true),
    ).toBeNull();
  });
});
