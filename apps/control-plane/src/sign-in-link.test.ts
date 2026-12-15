import { describe, expect, it } from "vitest";
import { signInLinkState } from "./sign-in-link";

const origin = "https://superlog.example";

function verifyParameters(search: string): URLSearchParams | null {
  const state = signInLinkState(search, origin);
  return state.kind === "ready" ? new URL(state.verifyUrl, origin).searchParams : null;
}

describe("signInLinkState", () => {
  it("continues to Better Auth's verify endpoint with this site's return addresses", () => {
    const state = signInLinkState("?token=abc&callbackURL=%2Foauth%2Fauthorize%3Fx%3D1", origin);
    expect(state.kind === "ready" && state.verifyUrl.startsWith("/api/auth/magic-link/verify?")).toBe(true);
    const parameters = verifyParameters("?token=abc&callbackURL=%2Foauth%2Fauthorize%3Fx%3D1")!;
    expect(parameters.get("token")).toBe("abc");
    expect(parameters.get("callbackURL")).toBe("/oauth/authorize?x=1");
    expect(parameters.get("newUserCallbackURL")).toBe("/oauth/authorize?x=1");
    expect(parameters.get("errorCallbackURL")).toBe("/sign-in/link?return=%2Foauth%2Fauthorize%3Fx%3D1");
  });

  it("keeps a new account's marked return address, on this origin only", () => {
    const parameters = verifyParameters(
      `?token=abc&callbackURL=${encodeURIComponent(`${origin}/app`)}&newUserCallbackURL=${encodeURIComponent(`${origin}/app?signed_up=1`)}`,
    )!;
    expect(parameters.get("callbackURL")).toBe("/app");
    expect(parameters.get("newUserCallbackURL")).toBe("/app?signed_up=1");
    const offOrigin = verifyParameters(`?token=abc&callbackURL=%2Fapp&newUserCallbackURL=${encodeURIComponent("https://evil.example/app")}`)!;
    expect(offOrigin.get("newUserCallbackURL")).toBe("/");
  });

  it("keeps the page fragment of a same-origin return address", () => {
    expect(verifyParameters(`?token=abc&callbackURL=${encodeURIComponent(`${origin}/settings#plans`)}`)?.get("callbackURL"))
      .toBe("/settings#plans");
  });

  it("returns home instead of to another site", () => {
    for (const callbackURL of ["https://evil.example/", "//evil.example/", "/\\evil.example", `${origin}//evil.example`]) {
      expect(verifyParameters(`?token=abc&callbackURL=${encodeURIComponent(callbackURL)}`)?.get("callbackURL")).toBe("/");
    }
  });

  it("reports a used or expired link, with where the person was going", () => {
    expect(signInLinkState("?return=%2Foauth%2Fauthorize%3Fx%3D1&error=INVALID_TOKEN", origin))
      .toEqual({ kind: "invalid", returnTo: "/oauth/authorize?x=1" });
    expect(signInLinkState("?return=https%3A%2F%2Fevil.example%2F&error=INVALID_TOKEN", origin))
      .toEqual({ kind: "invalid", returnTo: "/" });
    expect(signInLinkState(`?return=${encodeURIComponent(`${origin}//evil.example`)}&error=INVALID_TOKEN`, origin))
      .toEqual({ kind: "invalid", returnTo: "/" });
    expect(signInLinkState("", origin)).toEqual({ kind: "invalid", returnTo: "/" });
  });
});
