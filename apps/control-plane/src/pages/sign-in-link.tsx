import { useState } from "react";
import { AuthFrame, SignInLinkRequest } from "../components/auth-gate";
import { signInLinkState } from "../sign-in-link";
import { useDocumentTitle } from "../use-document-title";

// Where emailed sign-in links land. See sign-in-link.ts.
export function SignInLinkPage() {
  useDocumentTitle("Sign in");
  const [state] = useState(() => signInLinkState(window.location.search));
  const [isOpening, setIsOpening] = useState(false);

  if (state.kind === "invalid") {
    return (
      <AuthFrame>
        <SignInLinkRequest
          description="This sign-in link has expired or was already used. Enter your email for a new one."
          heading="Link expired"
        />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <div className="authIntro">
        <h1>Sign in to Superlog</h1>
        <p>Continue to sign in with the link from your email.</p>
      </div>
      <a
        aria-busy={isOpening}
        className="button button--primary authSubmit"
        href={state.verifyUrl}
        onClick={() => setIsOpening(true)}
      >
        {isOpening ? "Signing in…" : "Continue"}
      </a>
    </AuthFrame>
  );
}
