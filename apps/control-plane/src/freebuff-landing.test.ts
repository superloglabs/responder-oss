import { describe, expect, it } from "vitest";
import { isFreebuffLanding } from "./freebuff-landing";

describe("isFreebuffLanding", () => {
  it("matches Freebuff ad links", () => {
    expect(isFreebuffLanding("?utm_source=freebuff&utm_medium=paid&utm_campaign=superlog&bfcid=bfc_1.abc")).toBe(true);
  });

  it("matches the source regardless of case", () => {
    expect(isFreebuffLanding("?utm_source=FreeBuff")).toBe(true);
  });

  it("leaves other visitors on the usual sign-up", () => {
    expect(isFreebuffLanding("")).toBe(false);
    expect(isFreebuffLanding("?utm_source=reddit")).toBe(false);
    expect(isFreebuffLanding("?bfcid=bfc_1.abc")).toBe(false);
  });
});
