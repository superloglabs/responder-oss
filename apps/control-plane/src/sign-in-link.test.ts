import { describe, expect, it } from "vitest";
import { signInLinkState } from "./sign-in-link";

describe("signInLinkState", () => {
  it("sends the click to Better Auth's verify endpoint with a local return path", () => {
    expect(signInLinkState("?token=abc&callbackURL=%2Foauth%2Fauthorize%3Fx%3D1")).toEqual({
      kind: "ready",
      verifyUrl: "/api/auth/magic-link/verify?callbackURL=%2Foauth%2Fauthorize%3Fx%3D1&errorCallbackURL=%2Fsign-in%2Flink&token=abc",
    });
  });

  it("returns home instead of to another site", () => {
    for (const callbackURL of ["https://evil.example/", "//evil.example/", "/\\evil.example"]) {
      const state = signInLinkState(`?token=abc&callbackURL=${encodeURIComponent(callbackURL)}`);
      expect(state.kind === "ready" && new URL(state.verifyUrl, "https://superlog.example").searchParams.get("callbackURL")).toBe("/");
    }
  });

  it("reports a used or expired link", () => {
    expect(signInLinkState("?error=INVALID_TOKEN")).toEqual({ kind: "invalid" });
    expect(signInLinkState("")).toEqual({ kind: "invalid" });
  });
});
