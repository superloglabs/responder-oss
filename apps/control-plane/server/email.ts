import { escapeHtml } from "@responder/core/email";

export function workspaceInvitationEmailBody(args: {
  invitationUrl: string;
  inviterEmail: string;
  inviterName?: string | null;
  organizationName: string;
  role: string;
}): { html: string; text: string } {
  const inviter = args.inviterName?.trim() || args.inviterEmail;
  const safeInviter = escapeHtml(inviter);
  const safeOrganization = escapeHtml(args.organizationName);
  const safeRole = escapeHtml(args.role);
  const safeUrl = escapeHtml(args.invitationUrl);

  return {
    text: `${inviter} invited you to join the ${args.organizationName} workspace in Superlog as a ${args.role}.\n\nAccept invitation: ${args.invitationUrl}\n\nIf you weren't expecting this invitation, you can ignore this email.`,
    html: `<p>${safeInviter} invited you to join the <strong>${safeOrganization}</strong> workspace in Superlog as a ${safeRole}.</p>
<p><a href="${safeUrl}">Accept invitation</a></p>
<p style="color:#888">If you weren't expecting this invitation, you can ignore this email.</p>`,
  };
}

export function passwordResetEmailBody(args: { resetUrl: string }): {
  html: string;
  text: string;
} {
  const safeUrl = escapeHtml(args.resetUrl);

  return {
    text: `Someone asked to reset the password for your Superlog account.\n\nReset password: ${args.resetUrl}\n\nThis link expires in one hour. If you didn't ask for this, you can ignore this email.`,
    html: `<p>Someone asked to reset the password for your Superlog account.</p>
<p><a href="${safeUrl}">Reset password</a></p>
<p style="color:#888">This link expires in one hour. If you didn't ask for this, you can ignore this email.</p>`,
  };
}

export function emailVerificationEmailBody(args: { verifyUrl: string }): {
  html: string;
  text: string;
} {
  const safeUrl = escapeHtml(args.verifyUrl);

  return {
    text: `Confirm this email address for your Superlog account. Open the link in the browser where you're signed in to Superlog.\n\nConfirm email: ${args.verifyUrl}\n\nThis link expires in one hour. If you didn't ask for this, you can ignore this email.`,
    html: `<p>Confirm this email address for your Superlog account. Open the link in the browser where you're signed in to Superlog.</p>
<p><a href="${safeUrl}">Confirm email</a></p>
<p style="color:#888">This link expires in one hour. If you didn't ask for this, you can ignore this email.</p>`,
  };
}

export function signInLinkEmailBody(args: { signInUrl: string }): {
  html: string;
  text: string;
} {
  const safeUrl = escapeHtml(args.signInUrl);

  return {
    text: `Use this link to sign in to Superlog.\n\nSign in: ${args.signInUrl}\n\nThis link expires in 15 minutes and works once. If you didn't ask for it, you can ignore this email.`,
    html: `<p>Use this link to sign in to Superlog.</p>
<p><a href="${safeUrl}">Sign in</a></p>
<p style="color:#888">This link expires in 15 minutes and works once. If you didn't ask for it, you can ignore this email.</p>`,
  };
}

export function signUpLinkEmailBody(args: { signUpUrl: string }): {
  html: string;
  text: string;
} {
  const safeUrl = escapeHtml(args.signUpUrl);

  return {
    text: `Confirm this email to create your Superlog account.\n\nCreate account: ${args.signUpUrl}\n\nThis link expires in 15 minutes and works once. If you didn't ask for it, you can ignore this email.`,
    html: `<p>Confirm this email to create your Superlog account.</p>
<p><a href="${safeUrl}">Create account</a></p>
<p style="color:#888">This link expires in 15 minutes and works once. If you didn't ask for it, you can ignore this email.</p>`,
  };
}

// Sent when Freebuff instant setup makes a Superlog workspace for someone,
// either with a new account or in the account their email already has.
export function freebuffWelcomeEmailBody(args: {
  newAccount: boolean;
  signInUrl: string;
  workspaceName: string;
}): {
  html: string;
  text: string;
} {
  const safeUrl = escapeHtml(args.signInUrl);
  const safeWorkspace = escapeHtml(args.workspaceName);
  const opening = args.newAccount
    ? "Your coding agent in Freebuff set up Superlog for your app. We made you an account with this email and a workspace"
    : "Your coding agent in Freebuff set up Superlog for your app. We added a workspace to your Superlog account";
  const next =
    "It receives your app's logs, traces, and metrics. Connect the Superlog MCP in your coding agent to query them and build dashboards and alerts. Telemetry is free for 7 days; add a card in the workspace to keep it after that.";
  const expiry =
    "This link signs you in once and expires in 24 hours. After that, sign in at superlog.sh with this email and choose \"Email me a sign-in link\".";

  return {
    text: `${opening} named ${args.workspaceName}.\n\n${next}\n\nOpen Superlog: ${args.signInUrl}\n\n${expiry}\n\nIf you didn't use Freebuff, contact us at https://superlog.sh/support and we'll remove the workspace.`,
    html: `<p>${escapeHtml(opening)} named <strong>${safeWorkspace}</strong>.</p>
<p>${escapeHtml(next)}</p>
<p><a href="${safeUrl}">Open Superlog</a></p>
<p style="color:#888">${escapeHtml(expiry)}</p>
<p style="color:#888">If you didn't use Freebuff, <a href="https://superlog.sh/support">contact us</a> and we'll remove the workspace.</p>`,
  };
}
