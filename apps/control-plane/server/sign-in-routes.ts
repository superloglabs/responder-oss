import { Hono } from "hono";
import { z } from "zod";
import { cellDirectory, type Cell, type CellDirectory } from "../../../packages/core/src/cells.js";
import { isPendingInvitationFor } from "../../../packages/core/src/db/organizations.js";
import { getAuth, signupLinkToken } from "./auth.js";
import { workspacesInOtherCells } from "./cells/member-workspaces.js";
import { createRateLimiter } from "./rate-limit.js";
import { rejectDisposableSignUpEmail } from "./sign-up-email-check.js";
import { humanCheckErrorCode, humanCheckErrorMessage, passesHumanCheck, turnstileSiteKey } from "./turnstile.js";

// Email-first sign-in. The page asks for an email, then this lookup says
// what comes next:
//
// - password: the account has a password. The page asks for it, and offers
//   an emailed sign-in link instead.
// - social: the account signs in only with Google or GitHub. The page goes
//   straight to that provider.
// - link: the account has neither. The page emails a sign-in link at once.
// - new: no account here or in another cell. The page emails a sign-up
//   link, and the account is made when the link is opened.
// - elsewhere: the account is in another regional cell.
//
// The answer tells anyone whether an address has an account and how it signs
// in, as every email-first sign-in does. Lookups are limited per client
// address here and at the edge, and the answer names no workspaces.
//
// The answers that can lead to a sign-up carry the Turnstile site key when
// that check is on: the page then sends its token with the sign-up.
//
// Sign-up links go through POST /api/auth/sign-up/email-link rather than
// Better Auth's sign-in endpoint, so the edge's sign-up rules (hosting and
// anonymous addresses, blocked email domains) cover them. Better Auth's own
// endpoint only ever emails accounts that already exist.

export type SignInMethod =
  | { method: "password"; providers: SocialProvider[] }
  | { method: "social"; provider: SocialProvider }
  | { method: "link" }
  | { method: "new"; turnstileSiteKey?: string }
  | { cell: Pick<Cell, "id" | "label" | "url">; method: "elsewhere"; turnstileSiteKey?: string };

export type SocialProvider = "github" | "google";

type Account = { accounts: Array<{ providerId: string }> };

export type SignInRouteDependencies = {
  directory: () => CellDirectory | null;
  findAccount: (email: string) => Promise<Account | null>;
  humanCheck: (token: unknown, address: string) => Promise<boolean>;
  // Whether an invitation in this cell is pending for the address.
  invitedHere: (invitationId: string, email: string) => Promise<boolean>;
  lookupLimiter: { take(key: string): { allowed: boolean } };
  otherCellWorkspaces: (email: string, directory: CellDirectory | null) => Promise<Array<{ cell: Cell }>>;
  rejectDisposable: typeof rejectDisposableSignUpEmail;
  sendLink: (input: {
    callbackURL: string;
    email: string;
    headers: Headers;
    newUserCallbackURL: string;
    signupToken: string;
  }) => Promise<void>;
  signupLimiter: { take(key: string): { allowed: boolean } };
  turnstileSiteKey: () => string | null;
};

const defaultDependencies: SignInRouteDependencies = {
  directory: cellDirectory,
  async findAccount(email) {
    const context = await getAuth().$context;
    return context.internalAdapter.findUserByEmail(email, { includeAccounts: true });
  },
  humanCheck: (token, address) => passesHumanCheck(token, { remoteIp: address === "unknown" ? undefined : address }),
  invitedHere: (invitationId, email) => isPendingInvitationFor(invitationId, email),
  // Thirty lookups per client address every ten minutes.
  lookupLimiter: createRateLimiter({ limit: 30, windowMs: 10 * 60_000 }),
  otherCellWorkspaces: (email, directory) =>
    workspacesInOtherCells({ directory, email, token: process.env.RESPONDER_CELL_TOKEN?.trim() || undefined }),
  rejectDisposable: rejectDisposableSignUpEmail,
  async sendLink({ callbackURL, email, headers, newUserCallbackURL, signupToken }) {
    await getAuth().api.signInMagicLink({
      body: {
        callbackURL,
        email,
        errorCallbackURL: "/sign-in/link",
        metadata: { signup: signupToken },
        newUserCallbackURL,
      },
      headers,
    });
  },
  // Ten sign-up links per client address every ten minutes.
  signupLimiter: createRateLimiter({ limit: 10, windowMs: 10 * 60_000 }),
  turnstileSiteKey: () => turnstileSiteKey(),
};

const emailSchema = z.email().max(320);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function clientAddress(headers: Headers): string {
  return headers.get("x-responder-client-ip")?.split(",")[0]?.trim() || "unknown";
}

export function signInMethodFor(account: Account): SignInMethod {
  const providers = (["google", "github"] as const).filter((provider) =>
    account.accounts.some((entry) => entry.providerId === provider),
  );
  if (account.accounts.some((entry) => entry.providerId === "credential")) return { method: "password", providers };
  if (providers[0]) return { method: "social", provider: providers[0] };
  return { method: "link" };
}

// Return addresses on this site only, as a path or on one of its origins.
function localUrl(value: unknown, origins: string[]): string | null {
  if (typeof value !== "string" || !value) return null;
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return value;
  try {
    const url = new URL(value);
    return origins.includes(url.origin) ? url.toString() : null;
  } catch {
    return null;
  }
}

export function createSignInRoutes(
  options: { origins: string[] },
  overrides: Partial<SignInRouteDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...overrides };
  const origins = options.origins.map((origin) => new URL(origin).origin);

  return new Hono()
    .post("/sign-in/lookup", async (context) => {
      if (!dependencies.lookupLimiter.take(clientAddress(context.req.raw.headers)).allowed) {
        return context.json({ error: "Too many attempts. Try again in a few minutes." }, 429);
      }
      const body = (await context.req.json().catch(() => null)) as { email?: unknown } | null;
      const parsed = emailSchema.safeParse(typeof body?.email === "string" ? body.email.trim().toLowerCase() : null);
      if (!parsed.success) return context.json({ error: "Enter a valid email address" }, 400);
      const email = parsed.data;
      const account = await dependencies.findAccount(email);
      if (account) return context.json(signInMethodFor(account));
      const siteKey = dependencies.turnstileSiteKey();
      const humanCheck = siteKey ? { turnstileSiteKey: siteKey } : {};
      const directory = dependencies.directory();
      const elsewhere = (await dependencies.otherCellWorkspaces(email, directory).catch(() => []))[0];
      if (elsewhere) {
        const { id, label, url } = elsewhere.cell;
        return context.json({ cell: { id, label, url }, method: "elsewhere", ...humanCheck } satisfies SignInMethod);
      }
      return context.json({ method: "new", ...humanCheck } satisfies SignInMethod);
    })
    // Emails a link that creates the account when opened. An address that
    // already has an account here gets a sign-in link instead, and one with
    // an account in another cell gets no link: the person signs in there,
    // unless a pending invitation in this cell is for that address.
    .post("/sign-up/email-link", async (context) => {
      const headers = context.req.raw.headers;
      const address = clientAddress(headers);
      if (!dependencies.signupLimiter.take(address).allowed) {
        return context.json({ error: "Too many attempts. Try again in a few minutes." }, 429);
      }
      const body = (await context.req.json().catch(() => null)) as
        | { callbackURL?: unknown; email?: unknown; invitationId?: unknown; newUserCallbackURL?: unknown; turnstileToken?: unknown }
        | null;
      const parsed = emailSchema.safeParse(typeof body?.email === "string" ? body.email.trim().toLowerCase() : null);
      if (!parsed.success) return context.json({ error: "Enter a valid email address" }, 400);
      const email = parsed.data;
      if (!(await dependencies.humanCheck(body?.turnstileToken, address))) {
        return context.json({ code: humanCheckErrorCode, error: humanCheckErrorMessage }, 403);
      }
      const callbackURL = localUrl(body?.callbackURL, origins) ?? "/";
      const newUserCallbackURL = localUrl(body?.newUserCallbackURL, origins) ?? callbackURL;
      if (!(await dependencies.findAccount(email))) {
        const invitationId = typeof body?.invitationId === "string" && uuidPattern.test(body.invitationId) ? body.invitationId : null;
        const invited = invitationId ? await dependencies.invitedHere(invitationId, email).catch(() => false) : false;
        const elsewhere = invited
          ? undefined
          : (await dependencies.otherCellWorkspaces(email, dependencies.directory()).catch(() => []))[0];
        if (elsewhere) {
          const { id, label, url } = elsewhere.cell;
          return context.json({ cell: { id, label, url }, code: "ACCOUNT_IN_OTHER_REGION", error: `Your account is in the ${label} region. Sign in at ${new URL(url).host}.` }, 409);
        }
        try {
          await dependencies.rejectDisposable(email, { clientKey: address });
        } catch (error) {
          const apiError = error as { body?: { code?: unknown; message?: unknown } };
          const message = typeof apiError.body?.message === "string" ? apiError.body.message : "This email can't be used";
          return context.json({ code: apiError.body?.code ?? null, error: message }, 400);
        }
      }
      try {
        await dependencies.sendLink({ callbackURL, email, headers, newUserCallbackURL, signupToken: signupLinkToken(email) });
      } catch (error) {
        console.error(JSON.stringify({
          errorCode: error instanceof Error ? error.constructor.name : "unknown",
          event: "sign_up_link_request_failed",
        }));
        return context.json({ error: "Could not send the link. Try again." }, 502);
      }
      return context.json({ status: true });
    });
}
