const oauthReturnParameters = [
  "error",
  "error_description",
  "signed_up",
  "signup_intent",
];

function cleanOAuthReturnUrl(currentUrl: string): URL {
  const url = new URL(currentUrl);
  for (const parameter of oauthReturnParameters) {
    url.searchParams.delete(parameter);
  }
  return url;
}

export function socialAuthUrls(
  currentUrl: string,
  explicitSignupIntent?: string,
) {
  const returnUrl = cleanOAuthReturnUrl(currentUrl);
  const newUserUrl = new URL(returnUrl);
  newUserUrl.searchParams.set("signed_up", "1");
  if (explicitSignupIntent) {
    newUserUrl.searchParams.set("signup_intent", explicitSignupIntent);
  }

  return {
    callbackURL: returnUrl.toString(),
    errorCallbackURL: returnUrl.toString(),
    newUserCallbackURL: newUserUrl.toString(),
  };
}

export function socialAuthErrorMessage(search: string): string | null {
  const error = new URLSearchParams(search).get("error");
  if (!error) return null;

  // An email confirmation link opened without the account's session.
  if (error === "SIGN_IN_REQUIRED") {
    return "Sign in to finish confirming your email, then open the confirmation link again.";
  }

  // Codes from apps/control-plane/server/sign-up-email-check.ts.
  if (error === "DISPOSABLE_EMAIL") {
    return "Sign up with a permanent email address. Temporary email services are not accepted.";
  }

  if (error === "UNDELIVERABLE_EMAIL") {
    return "This email domain cannot receive mail. Sign up with an address you can read.";
  }

  if (error === "SIGN_UP_LOOKUP_LIMIT") {
    return "Too many sign-up attempts. Try again in an hour.";
  }

  if (error === "email_not_found") {
    return "GitHub did not provide an email address. Try again after email access is enabled, or continue with Google or email.";
  }

  return "Social sign in failed. Please try again.";
}
