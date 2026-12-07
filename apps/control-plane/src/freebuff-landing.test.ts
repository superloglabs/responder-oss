import { describe, expect, it } from "vitest";
import { freebuffSignupRedirect } from "./freebuff-landing";

describe("freebuffSignupRedirect", () => {
  it("sends Freebuff ad visitors to the telemetry sign-up with the query kept", () => {
    const search = "?utm_source=freebuff&utm_medium=paid&utm_campaign=superlog&bfcid=bfc_1.abc";
    expect(freebuffSignupRedirect(search)).toBe(`/telemetry/start${search}`);
  });

  it("matches the source regardless of case", () => {
    expect(freebuffSignupRedirect("?utm_source=FreeBuff")).toBe("/telemetry/start?utm_source=FreeBuff");
  });

  it("leaves other visitors on /app", () => {
    expect(freebuffSignupRedirect("")).toBeNull();
    expect(freebuffSignupRedirect("?utm_source=reddit")).toBeNull();
    expect(freebuffSignupRedirect("?bfcid=bfc_1.abc")).toBeNull();
  });
});
