import { describe, expect, it } from "vitest";
import { socialAuthErrorMessage, socialAuthUrls } from "./social-auth-url.js";

describe("social auth return URLs", () => {
  it("removes stale callback state while preserving application parameters", () => {
    const urls = socialAuthUrls(
      "https://responder.example/app?twclid=tracking&error=email_not_found&error=email_not_found&error_description=missing&signed_up=1&signup_intent=stale",
      "signup-attempt",
    );

    expect(urls.callbackURL).toBe(
      "https://responder.example/app?twclid=tracking",
    );
    expect(urls.errorCallbackURL).toBe(
      "https://responder.example/app?twclid=tracking",
    );
    expect(urls.newUserCallbackURL).toBe(
      "https://responder.example/app?twclid=tracking&signed_up=1&signup_intent=signup-attempt",
    );
  });
});

describe("social auth error messages", () => {
  it("explains a refused disposable or undeliverable email or sign-up lookup limit", () => {
    expect(socialAuthErrorMessage("?error=DISPOSABLE_EMAIL")).toContain(
      "permanent email address",
    );
    expect(socialAuthErrorMessage("?error=UNDELIVERABLE_EMAIL")).toContain(
      "cannot receive mail",
    );
    expect(socialAuthErrorMessage("?error=SIGN_UP_LOOKUP_LIMIT")).toContain(
      "Too many sign-up attempts",
    );
  });

  it("explains a missing GitHub email", () => {
    expect(socialAuthErrorMessage("?error=email_not_found")).toContain(
      "an email address",
    );
  });

  it("asks a signed-out visitor to sign in to finish confirming an email", () => {
    expect(socialAuthErrorMessage("?error=SIGN_IN_REQUIRED")).toBe(
      "Sign in to finish confirming your email, then open the confirmation link again.",
    );
  });

  it("uses a safe message for other provider errors", () => {
    expect(socialAuthErrorMessage("?error=invalid_code")).toBe(
      "Social sign in failed. Please try again.",
    );
    expect(socialAuthErrorMessage("")).toBeNull();
  });
});
