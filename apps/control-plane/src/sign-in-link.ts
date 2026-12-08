// The sign-in link page. Emailed sign-in links open it rather than Better
// Auth's verify endpoint. It continues to the verify endpoint from a script
// as it loads, so a mail scanner that only fetches the link doesn't spend it,
// and the person sees no extra step.

export const signInLinkPath = "/sign-in/link";

// A path that stays on this site: one slash, then no second slash or
// backslash that a browser would read as another host.
function isLocalPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("\\");
}

// A return address on this site, as a path or on this origin; otherwise "/".
function localAddress(value: string | null, origin: string): string {
  if (!value) return "/";
  if (value.startsWith("/")) return isLocalPath(value) ? value : "/";
  try {
    const url = new URL(value);
    const path = `${url.pathname}${url.search}${url.hash}`;
    return url.origin === origin && isLocalPath(path) ? path : "/";
  } catch {
    return "/";
  }
}

export type SignInLinkState =
  | { kind: "ready"; verifyUrl: string }
  // `returnTo` is where the person was signing in to, such as an MCP
  // client's authorization, so asking for a new link continues it.
  | { kind: "invalid"; returnTo: string };

export function signInLinkState(search: string, origin: string): SignInLinkState {
  const parameters = new URLSearchParams(search);
  const token = parameters.get("token");
  if (parameters.has("error") || !token) {
    return { kind: "invalid", returnTo: localAddress(parameters.get("return") ?? parameters.get("callbackURL"), origin) };
  }
  const callbackURL = localAddress(parameters.get("callbackURL"), origin);
  const verify = new URLSearchParams({
    callbackURL,
    // Better Auth adds the error to this address, which keeps the return.
    errorCallbackURL: `${signInLinkPath}?${new URLSearchParams({ return: callbackURL }).toString()}`,
    newUserCallbackURL: localAddress(parameters.get("newUserCallbackURL") ?? callbackURL, origin),
    token,
  });
  return { kind: "ready", verifyUrl: `/api/auth/magic-link/verify?${verify.toString()}` };
}
