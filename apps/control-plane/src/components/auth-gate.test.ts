import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGate, CurrentPasswordInput } from "./auth-gate";

const session = vi.hoisted(() => ({ data: null as unknown }));

vi.mock("../auth-client", () => ({
  authClient: { useSession: () => ({ data: session.data, isPending: false }) },
}));
vi.mock("../color-theme", () => ({
  useColorTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
}));

function renderSignIn(path = "/app") {
  vi.stubGlobal("window", { location: new URL(path, "https://example.com") });
  return renderToStaticMarkup(createElement(AuthGate, { children: null }));
}

describe("signed-out authentication", () => {
  beforeEach(() => vi.stubGlobal("sessionStorage", { getItem: () => null }));
  afterEach(() => vi.unstubAllGlobals());

  it("starts with the email alone, for sign-in and sign-up alike", () => {
    const html = renderSignIn();
    expect(html).toContain("Welcome to Superlog");
    expect(html).toContain("Sign in or create an account with your email.");
    expect(html).toContain('autoComplete="email"');
    expect(html).toContain("Continue</button>");
    expect(html).not.toContain('type="password"');
    expect(html).toContain("Continue with Google");
    expect(html).toContain("Continue with GitHub");
  });

  it("keeps the password masked and gives its visibility control an accessible name", () => {
    const html = renderToStaticMarkup(createElement(CurrentPasswordInput));
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('id="auth-password"');
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-label="Show password"[^>]*aria-pressed="false"/);
  });

  it("fills in the email handed over from another region", () => {
    expect(renderSignIn("/app?email=ada%40example.com")).toContain('value="ada@example.com"');
  });

  it("explains automation templates on the same first step", () => {
    for (const path of ["/automations/new?template=triage-sentry-issues", "/automations/new?shared=aB3_-xYz09aB3_-x"]) {
      expect(renderSignIn(path)).toContain("set up this automation in your own workspace");
    }
  });

  it("preserves invitation guidance while exposing policy links", () => {
    const html = renderSignIn("/invite/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(html).toContain("Workspace invitation");
    expect(html).toContain("invited email");
    expect(html).toContain('href="/tos"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain("Continue with Google");
    expect(html).toContain("Continue with GitHub");
  });
});

describe("workspace invitation", () => {
  const invitationPath = "/invite/11111111-1111-4111-8111-111111111111";

  function signedInAs(emailVerified: boolean) {
    session.data = {
      session: { activeOrganizationId: null },
      user: { email: "ada@example.com", emailVerified, id: "user-1" },
    };
  }

  beforeEach(() => vi.stubGlobal("sessionStorage", { getItem: () => null }));
  afterEach(() => {
    session.data = null;
    vi.unstubAllGlobals();
  });

  it("asks an unverified account to confirm its email before joining", () => {
    signedInAs(false);
    const html = renderSignIn(invitationPath);
    expect(html).toContain("Confirm your email");
    expect(html).toContain("confirm that you own ada@example.com");
    expect(html).toContain("Email me a link");
    expect(html).not.toContain("Accept invitation");
  });

  it("explains an expired confirmation link", () => {
    signedInAs(false);
    const html = renderSignIn(`${invitationPath}?error=TOKEN_EXPIRED`);
    expect(html).toContain("That confirmation link is invalid or expired.");
  });

  it("lets a verified account accept", () => {
    signedInAs(true);
    const html = renderSignIn(invitationPath);
    expect(html).toContain("Accept invitation");
    expect(html).not.toContain("Confirm your email");
  });
});
