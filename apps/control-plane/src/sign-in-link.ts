// The sign-in link page. Emailed sign-in links open it rather than Better
// Auth's verify endpoint, so a mail scanner that opens links does not spend
// the link: the person clicks once more to sign in.

export const signInLinkPath = "/sign-in/link";

// A return path on this site, or "/".
function localPath(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

export type SignInLinkState =
  | { kind: "ready"; verifyUrl: string }
  | { kind: "invalid" };

export function signInLinkState(search: string): SignInLinkState {
  const parameters = new URLSearchParams(search);
  const token = parameters.get("token");
  if (parameters.has("error") || !token) return { kind: "invalid" };
  const verify = new URLSearchParams({
    callbackURL: localPath(parameters.get("callbackURL")),
    errorCallbackURL: signInLinkPath,
    token,
  });
  return { kind: "ready", verifyUrl: `/api/auth/magic-link/verify?${verify.toString()}` };
}
