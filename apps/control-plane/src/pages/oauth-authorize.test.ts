import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OAuthAuthorizePage } from "./oauth-authorize";

const session = vi.hoisted(() => ({
  current: { data: null as unknown, error: null as unknown, isPending: false },
}));
const organizations = vi.hoisted(() => ({
  current: { data: [] as Array<{ id: string; name: string }>, isPending: false },
}));

vi.mock("../auth-client", () => ({
  authClient: {
    useListOrganizations: () => ({ ...organizations.current, refetch: vi.fn() }),
    useSession: () => ({ ...session.current, refetch: vi.fn() }),
  },
}));
vi.mock("../use-document-title", () => ({ useDocumentTitle: () => undefined }));
vi.mock("../color-theme", () => ({
  useColorTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
}));

function renderPage(search = "?client_id=client-1&sig=signed") {
  vi.stubGlobal("window", {
    location: new URL(`https://example.com/oauth/authorize${search}`),
  });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  return renderToStaticMarkup(createElement(OAuthAuthorizePage));
}

describe("MCP authorization page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers a retry when the first session check fails", () => {
    session.current = { data: null, error: new Error("down"), isPending: false };
    const html = renderPage();
    expect(html).toContain("Could not reach Superlog");
    expect(html).toContain("Try again");
    expect(html).not.toContain('name="password"');
  });

  it("asks a signed-out visitor to sign in", () => {
    session.current = { data: null, error: null, isPending: false };
    expect(renderPage()).toContain('autoComplete="email"');
  });

  const signedIn = {
    data: {
      session: { activeOrganizationId: "workspace-1" },
      user: { email: "ash@example.com" },
    },
    error: null,
    isPending: false,
  };

  it("asks a person with no workspace to name one", () => {
    session.current = signedIn;
    organizations.current = { data: [], isPending: false };
    const html = renderPage();
    expect(html).toContain("Name your workspace");
    expect(html).toContain("Workspace name");
    expect(html).not.toContain(">Allow<");
  });

  it("keeps the plain consent when the person has workspaces", () => {
    session.current = signedIn;
    organizations.current = { data: [{ id: "workspace-1", name: "Acme" }], isPending: false };
    const html = renderPage();
    expect(html).toContain("Allow");
    expect(html).toContain("Create a new workspace");
  });

  it("shows the all-set screen after checkout", () => {
    session.current = signedIn;
    organizations.current = { data: [{ id: "workspace-1", name: "Acme" }], isPending: false };
    const html = renderPage("?client_id=client-1&sig=signed&trial=started");
    expect(html).toContain("Acme is ready");
    expect(html).toContain("Trial started");
    expect(html).toContain("Set up Superlog in this project");
    expect(html).toContain("Return to your agent");
  });

  it("asks to start again when the sign-in expired during checkout", () => {
    session.current = signedIn;
    organizations.current = { data: [{ id: "workspace-1", name: "Acme" }], isPending: false };
    const html = renderPage("?client_id=client-1&exp=1&sig=signed&trial=started");
    expect(html).toContain("expired during checkout");
    expect(html).not.toContain("Return to your agent");
  });
});
