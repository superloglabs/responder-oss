import { useEffect, useState } from "react";
import { AuthFrame } from "../components/auth-gate";
import { signInLinkState } from "../sign-in-link";
import { useDocumentTitle } from "../use-document-title";

// A link works once, so the page leaves for the verify endpoint once, even
// when an effect runs twice.
let leftForVerify = false;

// Where emailed sign-in links land. See sign-in-link.ts.
export function SignInLinkPage() {
  useDocumentTitle("Sign in");
  const [state] = useState(() => signInLinkState(window.location.search, window.location.origin));

  useEffect(() => {
    if (state.kind !== "ready" || leftForVerify) return;
    leftForVerify = true;
    window.location.replace(state.verifyUrl);
  }, [state]);

  if (state.kind === "ready") {
    return (
      <AuthFrame>
        <div className="authIntro">
          <h1>Signing you in…</h1>
        </div>
        <noscript>
          <a className="button button--primary authSubmit" href={state.verifyUrl}>Continue</a>
        </noscript>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <div className="authIntro">
        <h1>Link expired</h1>
        <p className="authLead">This link has expired or was already used. Enter your email again for a new one.</p>
      </div>
      <a className="button button--primary authSubmit" href={state.returnTo === "/" ? "/app" : state.returnTo}>Back to sign in</a>
    </AuthFrame>
  );
}
