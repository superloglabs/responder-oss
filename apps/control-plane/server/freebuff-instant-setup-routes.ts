import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { telemetryBillingStatus } from "../../../packages/core/src/billing/telemetry-billing.js";
import {
  claimFreebuffAssertionId,
  claimFreebuffInstantSetup,
  findFreebuffInstantSetup,
} from "../../../packages/core/src/db/freebuff-instant-setups.js";
import {
  deleteNewOrganization,
  setOrganizationCapability,
} from "../../../packages/core/src/db/organization-capabilities.js";
import { createTelemetryIngestKey } from "../../../packages/core/src/db/telemetry-ingest-keys.js";
import { startTelemetryCardlessTrial } from "../../../packages/core/src/db/telemetry-cardless-trials.js";
import { saveEmailNotificationSettings } from "../../../packages/core/src/db/notification-emails.js";
import { rememberOrganization } from "../../../packages/core/src/db/workspace-preferences.js";
import { sendEmail } from "@responder/core/email";
import {
  createFreebuffKeyStore,
  FREEBUFF_INSTANT_SETUP_PATH,
  FreebuffAssertionError,
  freebuffTestKeyFromEnvironment,
  verifyFreebuffAssertion,
  type FreebuffAssertion,
  type FreebuffKeyStore,
  type FreebuffTestKey,
} from "@responder/core/freebuff-instant-setup";
import { createSignInLink, getAuth, recordServerSignup } from "./auth.js";
import { freebuffWelcomeEmailBody } from "./email.js";
import { cellOrigin } from "./integrations/urls.js";
import { mcpSignupCapabilities } from "./mcp-signup-routes.js";

// Freebuff instant setup. When a Freebuff run reaches the Superlog step and
// the developer agrees, Freebuff posts here with a signed assertion of their
// verified email. Superlog finds or creates their account, gives them a
// workspace for this Freebuff developer, and answers with a single telemetry
// ingest key (no management API key). Freebuff hands the key to the run,
// which wires up OpenTelemetry and directs the person to connect the Superlog
// MCP. Any answer but 200 makes the run fall back to the sign-up link.
//
// The assertion is the only credential: it is checked against Freebuff's
// published keys, must be addressed to this endpoint's exact URL, and is
// used once. Trusting it means trusting Freebuff's email verification, so
// the key only ever reaches a workspace made by instant setup, never one the
// person made themselves, and an account whose email Superlog has not
// verified is refused: someone else may have registered that address.
//
// The workspace is billed per GB like an MCP sign-up's, and ingest accepts
// its telemetry for 7 days before a card is added.
//
// Superlog can also sign test assertions with its own key, for allowed email
// domains only (see FREEBUFF_TEST_ISSUER). They go through the same setup,
// but the sign-up is not reported to analytics or to Freebuff.

export const freebuffIngestKeyName = "Freebuff instant setup";
export const freebuffCardlessTrialDays = 7;
const welcomeLinkLifetimeSeconds = 24 * 60 * 60;
const maximumAssertionLength = 16 * 1024;
const maximumClickIdLength = 512;
const dayMs = 24 * 60 * 60 * 1000;

const keyScope =
  "Superlog telemetry ingest key. Sends logs, traces, and metrics over OTLP/HTTP (x-api-key header) only; cannot read data or manage the workspace.";

type Account = { email: string; emailVerified: boolean; banned: boolean; id: string; name: string; createdAt: Date };

export type FreebuffInstantSetupDependencies = {
  audience: () => string;
  billingStatus: typeof telemetryBillingStatus;
  claimAssertionId: typeof claimFreebuffAssertionId;
  claimSetup: typeof claimFreebuffInstantSetup;
  createAccount: (input: { email: string; name: string }) => Promise<Account>;
  createIngestKey: typeof createTelemetryIngestKey;
  createOrganization: (input: { name: string; slug: string; userId: string }) => Promise<{ id: string }>;
  deleteOrganization: (organizationId: string) => Promise<void>;
  // Freebuff runs can't connect Slack for the person, so alerts and errors
  // reach the workspace's members by email.
  enableEmailNotifications: (organizationId: string) => Promise<unknown>;
  findAccount: (email: string) => Promise<Account | null>;
  findSetup: typeof findFreebuffInstantSetup;
  grantCapability: typeof setOrganizationCapability;
  keys: FreebuffKeyStore;
  now: () => number;
  recordSignup: typeof recordServerSignup;
  rememberOrganization: (userId: string, organizationId: string) => Promise<void>;
  sendWelcome: (input: { email: string; newAccount: boolean; workspaceName: string }) => Promise<void>;
  startCardlessTrial: typeof startTelemetryCardlessTrial;
  testKey: () => FreebuffTestKey | null;
};

function account(user: {
  banned?: boolean | null;
  createdAt: Date;
  email: string;
  emailVerified: boolean;
  id: string;
  name: string;
}): Account {
  return {
    banned: user.banned === true,
    createdAt: user.createdAt,
    email: user.email,
    emailVerified: user.emailVerified,
    id: user.id,
    name: user.name,
  };
}

// The URL Freebuff signs assertions for. Set FREEBUFF_INSTANT_SETUP_URL when
// the public address differs from the cell's origin.
export function freebuffInstantSetupUrl(environment: NodeJS.ProcessEnv = process.env): string {
  return environment.FREEBUFF_INSTANT_SETUP_URL?.trim() || `${cellOrigin()}${FREEBUFF_INSTANT_SETUP_PATH}`;
}

let environmentTestKey: { value: FreebuffTestKey | null } | null = null;

const defaultDependencies: FreebuffInstantSetupDependencies = {
  audience: () => freebuffInstantSetupUrl(),
  billingStatus: telemetryBillingStatus,
  claimAssertionId: claimFreebuffAssertionId,
  claimSetup: claimFreebuffInstantSetup,
  async createAccount({ email, name }) {
    const context = await getAuth().$context;
    const created = await context.internalAdapter.createUser({ email, emailVerified: true, name }, { method: "freebuff-instant-setup" });
    if (!created) throw new Error("The account was not created");
    return account(created as Parameters<typeof account>[0]);
  },
  createIngestKey: createTelemetryIngestKey,
  async createOrganization({ name, slug, userId }) {
    const created = await getAuth().api.createOrganization({ body: { name, slug, userId } });
    if (!created?.id) throw new Error("Organization was not created");
    return { id: created.id };
  },
  deleteOrganization: deleteNewOrganization,
  enableEmailNotifications: (organizationId) => saveEmailNotificationSettings(organizationId, { alerts: true, errorIssues: true }),
  async findAccount(email) {
    const context = await getAuth().$context;
    const found = await context.internalAdapter.findUserByEmail(email);
    return found ? account(found.user as Parameters<typeof account>[0]) : null;
  },
  findSetup: findFreebuffInstantSetup,
  grantCapability: setOrganizationCapability,
  keys: createFreebuffKeyStore(),
  now: Date.now,
  recordSignup: recordServerSignup,
  rememberOrganization,
  async sendWelcome({ email, newAccount, workspaceName }) {
    const signInUrl = await createSignInLink({
      callbackPath: "/",
      email,
      lifetimeSeconds: welcomeLinkLifetimeSeconds,
    });
    await sendEmail({
      ...freebuffWelcomeEmailBody({ newAccount, signInUrl, workspaceName }),
      idempotencyKey: `freebuff-welcome/${randomUUID()}`,
      subject: newAccount ? "Your Superlog account is ready" : `${workspaceName} was added to your Superlog account`,
      to: email,
    });
  },
  startCardlessTrial: startTelemetryCardlessTrial,
  testKey() {
    environmentTestKey ??= { value: freebuffTestKeyFromEnvironment() };
    return environmentTestKey.value;
  },
};

// The part of the email before the @, as a display name of at least two
// characters.
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0]?.trim() ?? "";
  return local.length >= 2 ? local.slice(0, 80) : "Superlog user";
}

export function workspaceSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 60);
  return `${base || "workspace"}-${randomUUID()}`;
}

function log(event: string, fields: Record<string, unknown> = {}) {
  console.info(JSON.stringify({ event, ...fields }));
}

function logError(event: string, error: unknown, fields: Record<string, unknown> = {}) {
  console.error(JSON.stringify({
    errorCode: error instanceof Error ? error.constructor.name : "unknown",
    errorMessage: error instanceof Error ? error.message : String(error),
    event,
    ...fields,
  }));
}

type Outcome =
  | { status: "refused"; code: string; httpStatus: 403 | 409 }
  | { accountCreated: boolean; organizationId: string; status: "ready"; user: Account; workspaceCreated: boolean };

export function createFreebuffInstantSetupRoutes(overrides: Partial<FreebuffInstantSetupDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };

  async function workspaceFor(assertion: FreebuffAssertion, clickId: string | null): Promise<Outcome> {
    let user = await dependencies.findAccount(assertion.email);
    let accountCreated = false;
    // The account is new to Superlog: made by this setup, or by another setup
    // for the same address a moment ago. Its workspace opens on first sign-in
    // and its welcome email says the account was made.
    let newAccount = false;
    if (user?.banned) return { code: "account_unavailable", httpStatus: 403, status: "refused" };
    // An account Superlog has not verified may belong to someone who
    // registered this address without owning it.
    if (user && !user.emailVerified) return { code: "account_unverified", httpStatus: 409, status: "refused" };
    if (!user) {
      try {
        user = await dependencies.createAccount({ email: assertion.email, name: nameFromEmail(assertion.email) });
        accountCreated = true;
      } catch (error) {
        // Another setup for the same address made the account first.
        const made = await dependencies.findAccount(assertion.email);
        if (!made || made.banned || !made.emailVerified) throw error;
        user = made;
      }
      newAccount = true;
    }
    if (accountCreated && !assertion.test) {
      // Recorded now, so a failure later in setup still counts the sign-up.
      // It does not hold up the answer and logs its own failures.
      void dependencies.recordSignup({
        freebuffClickId: clickId,
        signupMethod: "freebuff",
        source: { entry: "freebuff", entryPath: null, utmCampaign: null, utmMedium: "agent", utmSource: "freebuff" },
        user,
      });
    }

    const existing = await dependencies.findSetup(assertion.subject);
    // The Freebuff developer's workspace belongs to another Superlog
    // account, as when their email at Freebuff changed. Refused rather than
    // guessing which account is theirs; the run falls back to sign-up.
    if (existing && existing.userId !== user.id) return { code: "account_mismatch", httpStatus: 409, status: "refused" };
    if (existing) {
      return { accountCreated: newAccount, organizationId: existing.organizationId, status: "ready", user, workspaceCreated: false };
    }

    const workspaceName = `${nameFromEmail(assertion.email)}'s workspace`.slice(0, 100);
    const { id: organizationId } = await dependencies.createOrganization({
      name: workspaceName,
      slug: workspaceSlug(workspaceName),
      userId: user.id,
    });
    try {
      // telemetry_payg comes first, so the workspace never holds telemetry
      // without the billing that pays for it.
      for (const capability of mcpSignupCapabilities) {
        await dependencies.grantCapability({ capability, enabled: true, organizationId, updatedBy: user.id });
      }
      // The workspace is already set up, so it has nothing to choose.
      await dependencies.grantCapability({ capability: "onboarding", enabled: false, organizationId, updatedBy: user.id });
      await dependencies.startCardlessTrial(
        organizationId,
        new Date(dependencies.now() + freebuffCardlessTrialDays * dayMs),
      );
      await dependencies.enableEmailNotifications(organizationId);
    } catch (error) {
      await removeWorkspace(organizationId);
      throw error;
    }
    let claimed: { organizationId: string; userId: string };
    try {
      claimed = await dependencies.claimSetup({ organizationId, subject: assertion.subject, userId: user.id });
    } catch (error) {
      await removeWorkspace(organizationId);
      throw error;
    }
    // Another setup for this developer, on another task, got there first.
    if (claimed.organizationId !== organizationId) {
      await removeWorkspace(organizationId);
      if (claimed.userId !== user.id) return { code: "account_mismatch", httpStatus: 409, status: "refused" };
      return { accountCreated: newAccount, organizationId: claimed.organizationId, status: "ready", user, workspaceCreated: false };
    }
    if (newAccount) {
      // The person's first sign-in opens this workspace.
      await dependencies.rememberOrganization(user.id, organizationId).catch((error: unknown) => {
        logError("freebuff_instant_setup_remember_failed", error, { organizationId });
      });
    }
    // Sent once, when the workspace is made, so a later failure and retry
    // doesn't lose it. It doesn't hold up the answer, which Freebuff waits at
    // most 15 seconds for.
    void dependencies
      .sendWelcome({ email: user.email, newAccount, workspaceName })
      .then(
        () => log("freebuff_welcome_email_sent", { organizationId, userId: user.id }),
        (error: unknown) => logError("freebuff_welcome_email_failed", error, { organizationId, userId: user.id }),
      );
    return { accountCreated: newAccount, organizationId, status: "ready", user, workspaceCreated: true };
  }

  async function removeWorkspace(organizationId: string) {
    await dependencies.deleteOrganization(organizationId).catch((cause: unknown) => {
      logError("freebuff_instant_setup_cleanup_failed", cause, { organizationId });
    });
  }

  return new Hono().post("/", async (context) => {
    const body = (await context.req.json().catch(() => null)) as { assertion?: unknown; bfcid?: unknown } | null;
    const token = body?.assertion;
    if (typeof token !== "string" || !token || token.length > maximumAssertionLength) {
      return context.json({ error: "invalid_request" }, 400);
    }
    const clickId = typeof body?.bfcid === "string" && body.bfcid && body.bfcid.length <= maximumClickIdLength
      ? body.bfcid
      : null;

    let assertion: FreebuffAssertion;
    try {
      assertion = await verifyFreebuffAssertion(token, {
        audience: dependencies.audience(),
        keys: dependencies.keys,
        now: dependencies.now(),
        testKey: dependencies.testKey(),
      });
    } catch (error) {
      if (error instanceof FreebuffAssertionError) {
        log("freebuff_instant_setup_refused", { reason: error.code });
        return context.json({ error: "invalid_assertion" }, 401);
      }
      logError("freebuff_instant_setup_keys_failed", error);
      return context.json({ error: "keys_unavailable" }, 503);
    }

    const test = assertion.test;
    if (!(await dependencies.claimAssertionId(assertion.jti, assertion.expiresAt))) {
      log("freebuff_instant_setup_refused", { reason: "replayed", test });
      return context.json({ error: "assertion_already_used" }, 409);
    }

    let outcome: Outcome;
    try {
      outcome = await workspaceFor(assertion, clickId);
    } catch (error) {
      logError("freebuff_instant_setup_failed", error, { test });
      return context.json({ error: "setup_failed" }, 500);
    }
    if (outcome.status === "refused") {
      log("freebuff_instant_setup_refused", { reason: outcome.code, test });
      return context.json({ error: outcome.code }, outcome.httpStatus);
    }

    const { accountCreated, organizationId, user, workspaceCreated } = outcome;
    if (!workspaceCreated) {
      let billing: Awaited<ReturnType<typeof telemetryBillingStatus>>;
      try {
        billing = await dependencies.billingStatus(organizationId, dependencies.now());
      } catch (error) {
        logError("freebuff_instant_setup_billing_failed", error, { organizationId, test });
        return context.json({ error: "billing_unavailable" }, 503);
      }
      if (billing.required && !billing.active) {
        log("freebuff_instant_setup_refused", { organizationId, reason: "telemetry_trial_required", test });
        return context.json({ error: "telemetry_trial_required" }, 403);
      }
    }

    let ingestKey: string;
    try {
      ({ token: ingestKey } = await dependencies.createIngestKey({
        createdBy: user.id,
        name: freebuffIngestKeyName,
        organizationId,
      }));
    } catch (error) {
      logError("freebuff_instant_setup_key_failed", error, { organizationId, test });
      return context.json({ error: "setup_failed" }, 500);
    }

    log("freebuff_instant_setup_completed", {
      accountCreated,
      campaignId: assertion.campaignId,
      organizationId,
      proposalId: assertion.proposalId,
      test,
      userId: user.id,
      workspaceCreated,
    });
    return context.json({
      account: accountCreated ? "created" : "existing",
      api_key: ingestKey,
      scope: keyScope,
    });
  });
}
