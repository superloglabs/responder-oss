import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignInRouteDependencies } from "./sign-in-routes.js";

vi.mock("./auth.js", () => ({
  getAuth: vi.fn(),
  signupLinkToken: (email: string) => `token-for-${email}`,
}));

const { createSignInRoutes, signInMethodFor } = await import("./sign-in-routes.js");
const { isSignupLinkToken, signupLinkToken } = await vi.importActual<typeof import("./auth.js")>("./auth.js");

const usCell = { id: "us", label: "United States", url: "https://us.superlog.example" };

function setup(overrides: Partial<SignInRouteDependencies> = {}) {
  const dependencies: SignInRouteDependencies = {
    directory: () => null,
    findAccount: vi.fn(async () => null),
    humanCheck: vi.fn(async () => true),
    invitedHere: vi.fn(async () => false),
    lookupLimiter: { take: () => ({ allowed: true }) },
    otherCellWorkspaces: vi.fn(async () => []),
    rejectDisposable: vi.fn(async () => undefined),
    sendLink: vi.fn(async () => undefined),
    signupLimiter: { take: () => ({ allowed: true }) },
    turnstileSiteKey: () => null,
    ...overrides,
  };
  const app = createSignInRoutes({ origins: ["https://superlog.example"] }, dependencies);
  const post = (path: string, body: unknown) =>
    app.request(path, { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "POST" });
  return { dependencies, post };
}

describe("sign-in method", () => {
  it("asks for a password when the account has one, and lists its social providers", () => {
    expect(signInMethodFor({ accounts: [{ providerId: "credential" }, { providerId: "google" }] }))
      .toEqual({ method: "password", providers: ["google"] });
  });

  it("sends a social-only account to its provider, preferring Google", () => {
    expect(signInMethodFor({ accounts: [{ providerId: "github" }, { providerId: "google" }] }))
      .toEqual({ method: "social", provider: "google" });
  });

  it("emails a link to an account with neither", () => {
    expect(signInMethodFor({ accounts: [] })).toEqual({ method: "link" });
  });
});

describe("POST /sign-in/lookup", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it("answers from this cell's account, with the email normalized", async () => {
    const findAccount = vi.fn(async () => ({ accounts: [{ providerId: "credential" }] }));
    const { post } = setup({ findAccount });
    expect(await (await post("/sign-in/lookup", { email: " Ada@Example.com " })).json()).toEqual({ method: "password", providers: [] });
    expect(findAccount).toHaveBeenCalledWith("ada@example.com");
  });

  it("points to the other cell that has the account, naming only the cell", async () => {
    const { post } = setup({ otherCellWorkspaces: vi.fn(async () => [{ cell: usCell, name: "Northwind" }]) });
    expect(await (await post("/sign-in/lookup", { email: "ada@example.com" })).json())
      .toEqual({ cell: usCell, method: "elsewhere" });
  });

  it("treats an unknown address as a new account, even when other cells can't answer", async () => {
    const { post } = setup({ otherCellWorkspaces: vi.fn(async () => { throw new Error("down"); }) });
    expect(await (await post("/sign-in/lookup", { email: "ada@example.com" })).json()).toEqual({ method: "new" });
  });

  it("gives the Turnstile site key only with answers that can lead to a sign-up", async () => {
    const turnstileSiteKey = () => "site-key";
    expect(await (await setup({ turnstileSiteKey }).post("/sign-in/lookup", { email: "ada@example.com" })).json())
      .toEqual({ method: "new", turnstileSiteKey: "site-key" });
    expect(await (await setup({ otherCellWorkspaces: vi.fn(async () => [{ cell: usCell }]), turnstileSiteKey }).post("/sign-in/lookup", { email: "ada@example.com" })).json())
      .toEqual({ cell: usCell, method: "elsewhere", turnstileSiteKey: "site-key" });
    expect(await (await setup({ findAccount: vi.fn(async () => ({ accounts: [] })), turnstileSiteKey }).post("/sign-in/lookup", { email: "ada@example.com" })).json())
      .toEqual({ method: "link" });
  });

  it("refuses bad addresses and too many lookups", async () => {
    expect((await setup().post("/sign-in/lookup", { email: "nope" })).status).toBe(400);
    const limited = setup({ lookupLimiter: { take: () => ({ allowed: false }) } });
    expect((await limited.post("/sign-in/lookup", { email: "ada@example.com" })).status).toBe(429);
  });
});

describe("POST /sign-up/email-link", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it("sends a vouched-for link that returns to this site", async () => {
    const { dependencies, post } = setup();
    const response = await post("/sign-up/email-link", {
      callbackURL: "https://superlog.example/app",
      email: "Ada@Example.com",
      newUserCallbackURL: "https://superlog.example/app?signed_up=1",
    });
    expect(response.status).toBe(200);
    expect(dependencies.sendLink).toHaveBeenCalledWith(expect.objectContaining({
      callbackURL: "https://superlog.example/app",
      email: "ada@example.com",
      newUserCallbackURL: "https://superlog.example/app?signed_up=1",
      signupToken: "token-for-ada@example.com",
    }));
  });

  it("never returns to another site", async () => {
    const { dependencies, post } = setup();
    await post("/sign-up/email-link", { callbackURL: "https://evil.example/", email: "ada@example.com", newUserCallbackURL: "//evil.example" });
    expect(dependencies.sendLink).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: "/", newUserCallbackURL: "/" }));
  });

  it("sends nothing when the human check fails", async () => {
    const humanCheck = vi.fn(async () => false);
    const { dependencies, post } = setup({ humanCheck });
    const response = await post("/sign-up/email-link", { email: "ada@example.com", turnstileToken: "bad" });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "HUMAN_CHECK_FAILED" });
    expect(humanCheck).toHaveBeenCalledWith("bad", "unknown");
    expect(dependencies.findAccount).not.toHaveBeenCalled();
    expect(dependencies.sendLink).not.toHaveBeenCalled();
  });

  it("refuses disposable addresses before sending anything", async () => {
    const { dependencies, post } = setup({
      rejectDisposable: vi.fn(async () => {
        throw Object.assign(new Error("disposable"), { body: { code: "DISPOSABLE_EMAIL", message: "Use a permanent address." } });
      }),
    });
    const response = await post("/sign-up/email-link", { email: "ada@throwaway.example" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "DISPOSABLE_EMAIL", error: "Use a permanent address." });
    expect(dependencies.sendLink).not.toHaveBeenCalled();
  });

  it("sends a sign-in link without the disposable check when the account exists", async () => {
    const rejectDisposable = vi.fn(async () => { throw new Error("disposable"); });
    const { dependencies, post } = setup({ findAccount: vi.fn(async () => ({ accounts: [] })), rejectDisposable });
    expect((await post("/sign-up/email-link", { email: "ada@throwaway.example" })).status).toBe(200);
    expect(rejectDisposable).not.toHaveBeenCalled();
    expect(dependencies.sendLink).toHaveBeenCalled();
  });

  it("sends no sign-up link for an address with an account in another region", async () => {
    const { dependencies, post } = setup({ otherCellWorkspaces: vi.fn(async () => [{ cell: usCell }]) });
    const response = await post("/sign-up/email-link", { email: "ada@example.com" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ cell: usCell, code: "ACCOUNT_IN_OTHER_REGION" });
    expect(dependencies.sendLink).not.toHaveBeenCalled();
  });

  it("sends a sign-up link for a pending invitation here, even with an account elsewhere", async () => {
    const invitationId = "11111111-1111-4111-8111-111111111111";
    const invitedHere = vi.fn(async () => true);
    const { dependencies, post } = setup({ invitedHere, otherCellWorkspaces: vi.fn(async () => [{ cell: usCell }]) });
    expect((await post("/sign-up/email-link", { email: "ada@example.com", invitationId })).status).toBe(200);
    expect(invitedHere).toHaveBeenCalledWith(invitationId, "ada@example.com");
    expect(dependencies.sendLink).toHaveBeenCalled();
    // Without a matching invitation the other region still wins.
    const uninvited = setup({ otherCellWorkspaces: vi.fn(async () => [{ cell: usCell }]) });
    expect((await uninvited.post("/sign-up/email-link", { email: "ada@example.com", invitationId })).status).toBe(409);
  });

  it("limits sign-up links per client address", async () => {
    const { dependencies, post } = setup({ signupLimiter: { take: () => ({ allowed: false }) } });
    expect((await post("/sign-up/email-link", { email: "ada@example.com" })).status).toBe(429);
    expect(dependencies.sendLink).not.toHaveBeenCalled();
  });
});

describe("sign-up link token", () => {
  it("is tied to the address and the server secret", () => {
    const token = signupLinkToken("Ada@Example.com", "secret");
    expect(isSignupLinkToken("ada@example.com", token, "secret")).toBe(true);
    expect(isSignupLinkToken("eve@example.com", token, "secret")).toBe(false);
    expect(isSignupLinkToken("ada@example.com", token, "other-secret")).toBe(false);
    expect(isSignupLinkToken("ada@example.com", undefined, "secret")).toBe(false);
    expect(isSignupLinkToken("ada@example.com", token, "")).toBe(false);
  });
});
