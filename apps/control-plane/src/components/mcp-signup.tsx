import type { FormEvent, ReactNode } from "react";
import { TelemetryTrialPrice, telemetryTrialDays } from "./telemetry-trial";

// The steps shared by the two sign-ups that end in a workspace billed per GB:
// the MCP client's sign-in (/oauth/authorize) and the web agent sign-up
// (/telemetry/start). Both name a new workspace, then start its trial.

export function SignupPill({ children, tone }: { children: string; tone: "client" | "done" }) {
  return (
    <span className={`mcpSignupPill mcpSignupPill--${tone}`}>
      <span aria-hidden="true" className="mcpSignupPill__dot" />
      {children}
    </span>
  );
}

export function NameWorkspaceStep({
  description,
  error,
  footer,
  isSubmitting,
  onBack,
  onSubmit,
  pill,
}: {
  description: string;
  error: string | null;
  footer: ReactNode;
  isSubmitting: boolean;
  onBack?: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  pill: string;
}) {
  return (
    <>
      <div className="authIntro">
        <SignupPill tone="client">{pill}</SignupPill>
        <h1>Name your workspace</h1>
        <p>{description}</p>
      </div>
      <form className="authForm workspaceCreate oauthWorkspaceCreate" onSubmit={onSubmit}>
        <label className="authField">
          <span>Workspace name</span>
          <input
            autoFocus
            disabled={isSubmitting}
            minLength={2}
            name="organizationName"
            placeholder="Acme"
            required
            type="text"
          />
        </label>
        {error ? <p className="authError oauthError" role="alert">{error}</p> : null}
        <button className="button button--primary authSubmit" disabled={isSubmitting} type="submit">
          {isSubmitting ? "Please wait…" : "Continue"}
        </button>
        {onBack ? (
          <button
            className="button button--secondary authSubmit oauthSecondary"
            disabled={isSubmitting}
            onClick={onBack}
            type="button"
          >
            Back
          </button>
        ) : null}
      </form>
      {footer}
    </>
  );
}

export function StartTrialStep({
  error,
  footer,
  isSubmitting,
  onStart,
  pill,
}: {
  error: string | null;
  footer: ReactNode;
  isSubmitting: boolean;
  onStart: () => void;
  pill: string;
}) {
  return (
    <>
      <div className="authIntro">
        <SignupPill tone="client">{pill}</SignupPill>
        <h1>Start your {telemetryTrialDays}-day free trial</h1>
        <p>Then pay only for what you send. Add a card now; you won't be charged until the trial ends.</p>
      </div>
      <div className="authForm">
        <TelemetryTrialPrice />
        {error ? <p className="authError oauthError" role="alert">{error}</p> : null}
        <button
          className="button button--primary authSubmit"
          disabled={isSubmitting}
          onClick={onStart}
          type="button"
        >
          {isSubmitting ? "Opening checkout…" : "Add card and start trial"}
        </button>
      </div>
      {footer}
    </>
  );
}
