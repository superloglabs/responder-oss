import { expect, test, type Page } from "@playwright/test";

interface FakeFinding {
  id: string; title: string; subtitle: string; severity: "SEV-1" | "SEV-2"; service: string;
  status: "new" | "accepted" | "irrelevant"; postedAt: string;
}

const signalPlans = [
  { id: "signal_pro", name: "Pro", price: 100, included: 50, overagePrice: 2.5, includesTeammates: false },
  { id: "signal_max", name: "Max", price: 200, included: 100, overagePrice: 2.5, includesTeammates: true },
];

// A Signal API in memory: findings, usage, settings, and the plan, with
// every write recorded.
function fakeSignal(count = 30, options: { setUp?: boolean } = {}) {
  const now = Date.now();
  const findings: FakeFinding[] = Array.from({ length: count }, (_, index) => ({
    id: `SIG-${String(count - index).padStart(3, "0")}`,
    title: index === 0 ? "Checkout requests time out after the payment client retry change" : `Background job ${index} fails for some workspaces`,
    subtitle: index === 0 ? "18 checkout attempts from 11 customers timed out in the last 2 hours." : "A few workspaces are affected.",
    severity: index % 4 === 0 ? "SEV-1" : "SEV-2",
    service: index === 0 ? "checkout-api" : "worker",
    status: "new",
    // Nine hours apart, so the 30 findings span 11 days: 19 in the last 7.
    postedAt: new Date(now - index * 9 * 3_600_000).toISOString(),
  }));
  const state = {
    findings,
    settings: {
      enabled: options.setUp ?? true,
      setupComplete: options.setUp ?? true,
      slack: null as null | { integrationAccountId: string; channelId: string },
      repositoryIds: [] as string[],
      minimumSeverity: "SEV-3" as "SEV-1" | "SEV-2" | "SEV-3",
      dailyInvestigationCap: null as number | null,
      dismissalCooldownHours: 24,
      skippedServices: [] as string[],
      notes: "",
      slackScan: { enabled: false, channels: [] as Array<{ integrationAccountId: string; channelId: string }> },
      retentionDays: null as 30 | 60 | 90 | 365 | null,
      codingAgents: { agents: ["claude", "codex"], claudeSurface: "terminal" } as { agents: string[]; claudeSurface: string },
      replicas: { connected: false },
      pagerduty: { connected: false, severities: ["SEV-1"] as string[], error: null as null | { message: string; since: string } },
      limits: { dailyInvestigationCap: 50 },
    },
    // The next test message fails with this error, like Slack refusing it.
    failTestMessage: null as string | null,
    // The next settings save fails with this error, like a server rejecting it.
    failNextSave: null as string | null,
    // Plan lookups fail while this is set, like a billing outage.
    failBilling: false,
    // How long each settings save takes, to change settings while one runs.
    saveDelayMs: 0,
    billing: {
      enabled: true,
      plan: null as null | { id: string; name: string; price: number; cancelsAtPeriodEnd: boolean },
      included: 0,
      overageAllowed: false,
      used: 0,
      remaining: 0,
      resetsAt: Date.parse("2026-12-01T00:00:00Z") as number | null,
      plans: signalPlans,
      includesRetention: false,
      // Set by tests of the free findings; older servers leave it out.
      freeFindings: undefined as undefined | { count: number; granted: boolean },
    },
    // Where checkout sends the member; null when the plan changes in place.
    checkoutUrl: "/settings/billing?checkout=success" as string | null,
    writes: [] as Array<{ method: string; path: string; body: unknown }>,
  };
  return state;
}

async function workspace(page: Page, options: { enabled?: boolean; signal?: ReturnType<typeof fakeSignal> } = {}) {
  const enabled = options.enabled ?? true;
  const signal = options.signal ?? fakeSignal();
  const now = new Date().toISOString();
  const organization = { id: "11111111-1111-4111-8111-111111111111", name: "Acme", slug: "acme", createdAt: now, logo: null, metadata: null };
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/auth/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const userId = "22222222-2222-4222-8222-222222222222";
    const json = path.endsWith("/get-session") ? {
      session: { id: "session-id", userId, activeOrganizationId: organization.id, token: "session-token", expiresAt: new Date(Date.now() + 3600000).toISOString(), createdAt: now, updatedAt: now },
      user: { id: userId, name: "Ada Lovelace", email: "ada@example.com", emailVerified: true, image: null, createdAt: now, updatedAt: now },
    } : path.endsWith("/organization/list") ? [organization]
      : path.endsWith("/organization/get-full-organization") ? organization : null;
    return route.fulfill({ json });
  });
  await page.route("**/api/context", (route) => route.fulfill({ json: { capabilities: enabled ? ["signal"] : [] } }));
  await page.route("**/api/legacy-account-redirect", (route) => route.fulfill({ json: { redirect: false } }));
  await page.route("**/api/agents", (route) => route.fulfill({ json: { agents: [] } }));
  await page.route("**/api/billing", (route) => route.fulfill({ json: { configured: false, enabled: false } }));
  await page.route("**/api/telemetry/archive", (route) => route.fulfill({ status: 404, json: { error: "Not found" } }));
  await page.route("**/api/billing/account", (route) => route.fulfill({ json: {
    account: { card: { brand: "visa", last4: "4242" }, email: "ada@example.com", invoices: [] }, billingEnabled: true, canManage: true,
  } }));
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [
    { id: "sentry", name: "Sentry", description: "", state: "connected", accountCount: 1, resourceCount: 12, connectUrl: "/api/integrations/sentry/start", configurationUrl: null, accounts: [{ id: "33333333-3333-4333-8333-333333333333", displayName: "acme", status: "connected", resourceCount: 12, updatedAt: now, details: { organizationSlug: "acme" } }] },
    { id: "datadog", name: "Datadog", description: "", state: "available", accountCount: 0, resourceCount: 0, connectUrl: "/api/integrations/datadog/connect", configurationUrl: null },
    { id: "github", name: "GitHub", description: "", state: "connected", accountCount: 1, resourceCount: 0, connectUrl: "/api/integrations/github/start", configurationUrl: null },
    { id: "slack", name: "Slack", description: "", state: "connected", accountCount: 1, resourceCount: 2, connectUrl: "/api/integrations/slack/start", configurationUrl: null, accounts: [{ id: "slack-account", displayName: "Acme", status: "connected", resourceCount: 2, updatedAt: now }] },
    { id: "linear", name: "Linear", description: "", state: "available", accountCount: 0, resourceCount: 0, connectUrl: "/api/integrations/linear/start", configurationUrl: null },
  ] } }));
  await page.route("**/api/agents/options", (route) => route.fulfill({ json: {
    accounts: [],
    resources: [
      { id: "r1", integrationAccountId: "slack-account", kind: "slack_channel", externalId: "C01", displayName: "incidents" },
      { id: "r2", integrationAccountId: "slack-account", kind: "slack_channel", externalId: "C02", displayName: "engineering" },
    ],
    repositories: [
      { id: "repo-api", integrationAccountId: "gh", fullName: "acme/api", defaultBranch: "main", private: true },
      { id: "repo-web", integrationAccountId: "gh", fullName: "acme/web", defaultBranch: "main", private: true },
    ],
    secrets: [],
  } }));
  await page.route("**/api/signal/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/signal", "");
    const body = request.postData() ? JSON.parse(request.postData()!) as Record<string, unknown> : null;
    if (request.method() !== "GET") signal.writes.push({ method: request.method(), path, body });
    if (path === "/settings") {
      if (request.method() === "PUT") {
        if (signal.saveDelayMs) await new Promise((resolve) => setTimeout(resolve, signal.saveDelayMs));
        if (signal.failNextSave) {
          const error = signal.failNextSave;
          signal.failNextSave = null;
          return route.fulfill({ status: 400, json: { error } });
        }
        if (body!.enabled && !body!.slack) return route.fulfill({ status: 400, json: { error: "Choose a Slack channel before turning Signal on." } });
        const { pagerdutySeverities, ...rest } = body as Record<string, unknown>;
        Object.assign(signal.settings, rest);
        if (Array.isArray(pagerdutySeverities)) signal.settings.pagerduty.severities = pagerdutySeverities as string[];
        if (signal.settings.enabled) {
          signal.settings.setupComplete = true;
          if (signal.billing.freeFindings && !signal.billing.plan) signal.billing.freeFindings.granted = true;
        }
      }
      return route.fulfill({ json: signal.settings });
    }
    if (path === "/settings/test-message" && request.method() === "POST") {
      if (signal.failTestMessage) return route.fulfill({ status: 400, json: { error: signal.failTestMessage } });
      return route.fulfill({ json: { channelId: signal.settings.slack!.channelId } });
    }
    if (path === "/settings/replicas" && request.method() === "PUT") {
      if (signal.saveDelayMs) await new Promise((resolve) => setTimeout(resolve, signal.saveDelayMs));
      const webhookUrl = body!.webhookUrl as string | null;
      if (webhookUrl !== null && !webhookUrl.startsWith("https://api.replicas.dev/v1/automations/webhook/")) {
        return route.fulfill({ status: 400, json: { error: "Paste the webhook URL of a Replicas automation." } });
      }
      signal.settings.replicas = { connected: webhookUrl !== null };
      return route.fulfill({ json: signal.settings });
    }
    if (path === "/settings/pagerduty" && request.method() === "PUT") {
      const routingKey = body!.routingKey as string | null;
      if (routingKey !== null && !/^[A-Za-z0-9]{32}$/u.test(routingKey.trim())) {
        return route.fulfill({ status: 400, json: { error: "Paste the 32-character integration key of an Events API v2 integration on your PagerDuty service.", code: "invalid_key" } });
      }
      signal.settings.pagerduty = { ...signal.settings.pagerduty, connected: routingKey !== null, error: null };
      return route.fulfill({ json: signal.settings });
    }
    if (path === "/settings/pagerduty/test" && request.method() === "POST") {
      if (signal.saveDelayMs) await new Promise((resolve) => setTimeout(resolve, signal.saveDelayMs));
      return route.fulfill({ json: { sent: true } });
    }
    if (path === "/billing") {
      if (signal.failBilling) {
        return route.fulfill({ status: 503, json: { error: "Something went wrong." } });
      }
      return route.fulfill({ json: signal.billing });
    }
    if (path === "/billing/free-findings") {
      signal.billing.freeFindings!.granted = true;
      return route.fulfill({ json: { granted: true } });
    }
    if (path === "/billing/checkout") {
      // Stands in for Stripe: the plan is recorded and checkout returns.
      const plan = signalPlans.find((candidate) => candidate.id === body!.planId)!;
      Object.assign(signal.billing, {
        plan: { id: plan.id, name: plan.name, price: plan.price, cancelsAtPeriodEnd: false },
        included: plan.included,
        remaining: plan.included,
      });
      return route.fulfill({ json: { url: signal.checkoutUrl } });
    }
    if (path === "/billing/portal") return route.fulfill({ json: { url: "/settings" } });
    if (path === "/findings") {
      const days = Number(url.searchParams.get("days"));
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      const since = Date.now() - days * 86_400_000;
      const matches = signal.findings.filter((f) => f.title.toLowerCase().includes(search) && Date.parse(f.postedAt) >= since);
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      return route.fulfill({ json: { total: matches.length, findings: matches.slice(offset, offset + limit) } });
    }
    const detail = /^\/findings\/(SIG-\d+)(?:\/(status|copied))?$/u.exec(path);
    if (detail) {
      const finding = signal.findings.find((f) => f.id === detail[1]);
      if (!finding) return route.fulfill({ status: 404, json: { error: "Finding not found." } });
      if (detail[2] === "status") finding.status = body!.status as FakeFinding["status"];
      if (detail[2] === "copied") finding.status = "accepted";
      return route.fulfill({ json: detail[2] ? { status: finding.status } : {
        ...finding, impact: "11 customers could not pay.", affectedUsers: 11, affectedRequests: 18,
        rootCause: "The retry budget is longer than the gateway deadline.", suggestedFix: "Lower the client timeout.",
        evidence: [{ kind: "traces", title: "Checkout 504s", detail: "18 spans with status 504 in the last 2 hours" }],
        prompt: `Investigate Superlog finding ${finding.id} and propose a fix with tests.`,
      } });
    }
    if (path === "/usage") {
      const days = Number(url.searchParams.get("days"));
      const daily = Array.from({ length: days }, (_, index) => {
        const date = new Date(Date.now() - (days - 1 - index) * 86_400_000).toISOString().slice(0, 10);
        return { date, total: index === days - 1 ? 4 : index % 3, accepted: index === days - 1 ? 3 : 0 };
      });
      return route.fulfill({ json: { daily } });
    }
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  return signal;
}
test.use({ viewport: { width: 1440, height: 1040 } });

test("requires the capability for direct Signal routes", async ({ page }) => {
  await workspace(page, { enabled: false });
  await page.goto("/signal/findings/SIG-042");
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Findings" })).toHaveCount(0);
});

test("shows only setup until it is complete, then the rest of Signal", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  const navigation = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link");
  await page.goto("/signal/findings");
  await expect(page).toHaveURL(/\/signal\/setup$/u);
  await expect(navigation).toHaveText(["Setup", "Settings"]);
  await page.goto("/signal/usage");
  await expect(page).toHaveURL(/\/signal\/setup$/u);
  await page.goto("/settings/workspace");
  await expect(navigation).toHaveText(["Setup", "Settings"]);
});

test("sets up Signal with the workspace's real connections and turns it on with the free findings", async ({ page }) => {
  const signal = fakeSignal(30, { setUp: false });
  signal.billing.freeFindings = { count: 5, granted: false };
  await workspace(page, { signal });
  await page.route("**/api/billing/account", (route) => route.fulfill({ json: {
    account: { card: null, email: null, invoices: [] }, billingEnabled: true, canManage: true,
  } }));
  await page.goto("/app");
  await expect(page).toHaveURL(/\/signal\/setup$/);
  const navigation = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link");
  await expect(navigation).toHaveText(["Setup", "Settings"]);
  await expect(page.getByRole("button", { name: "Manage Sentry" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Datadog" })).toBeEnabled();
  await page.screenshot({ path: "test-results/signal-setup.png" });
  await page.getByRole("button", { name: "Connect Datadog" }).click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry\/datadog$/u);
  await expect(page.getByRole("heading", { name: "Connect Datadog" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Datadog" })).toBeDisabled();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry$/u);
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await next.click();
  await expect(page).toHaveURL(/\/signal\/setup\/code$/);
  await next.click();
  await expect(page.getByRole("button", { name: "Skip for now" })).toBeVisible();
  await page.getByLabel("Search repositories").fill("api");
  await page.getByRole("checkbox", { name: "acme / api" }).check();
  await page.getByLabel("Search repositories").fill("");
  await expect(page.getByText("1 selected")).toBeVisible();
  await next.click();
  await expect(page).toHaveURL(/\/signal\/setup\/slack$/);
  await expect(next).toBeDisabled();
  await page.getByRole("radio", { name: /Slack/u }).check({ force: true });
  await page.getByLabel("Findings channel").fill("eng");
  await expect(page.getByRole("option", { name: "# incidents" })).toHaveCount(0);
  await page.getByRole("option", { name: "# engineering" }).click();
  await expect(page.getByLabel("Findings channel")).toHaveValue("engineering");
  await next.click();
  await expect(page).toHaveURL(/\/signal\/setup\/context$/);
  await expect(page.getByText("Step 4 out of 4")).toBeVisible();
  const turnOn = page.getByRole("button", { name: "Turn on Signal" });
  await expect(turnOn).toBeEnabled();
  await page.getByRole("switch", { name: /Scan Slack to exclude known issues/u }).click();
  // On, it needs a channel to search.
  await expect(turnOn).toBeDisabled();
  await page.getByRole("checkbox", { name: "#incidents" }).check();
  await expect(turnOn).toBeEnabled();
  await page.screenshot({ path: "test-results/signal-context.png", animations: "disabled" });
  await turnOn.click();
  await expect(page).toHaveURL(/\/signal\/findings$/);
  await expect(navigation).toHaveText(["Findings", "Usage", "Settings"]);
  expect(signal.settings).toMatchObject({
    enabled: true, setupComplete: true, slack: { integrationAccountId: "slack-account", channelId: "C02" }, repositoryIds: ["repo-api"],
    slackScan: { enabled: true, channels: [{ integrationAccountId: "slack-account", channelId: "C01" }] },
  });
  // Saves send the settings that can change, never the read-only ones.
  expect(signal.writes[0]!.body).not.toHaveProperty("setupComplete");
  expect(signal.writes[0]!.body).toMatchObject({
    enabled: false, slack: null, email: false, repositoryIds: ["repo-api"], minimumSeverity: "SEV-3", dailyInvestigationCap: null,
    dismissalCooldownHours: 24, skippedServices: [], notes: "", slackScan: { enabled: false, channels: [] }, retentionDays: null,
  });
  expect(signal.writes.map((write) => `${write.method} ${write.path}`)).toEqual([
    "PUT /settings", "PUT /settings", "PUT /settings",
  ]);
  await page.goto("/settings/billing");
  await expect(page.getByRole("group", { name: "Free findings" })).toContainText("0 of 5 free findings used");
});

test("keeps Signal off until there is somewhere to post findings", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  await page.goto("/signal/setup/context");
  await expect(page.getByText("Go back and choose where findings go.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on Signal" })).toBeDisabled();
});

test("gets the free findings from Billing without a card", async ({ page }) => {
  const signal = fakeSignal();
  signal.billing.freeFindings = { count: 5, granted: false };
  await workspace(page, { signal });
  await page.route("**/api/billing/account", (route) => route.fulfill({ json: {
    account: { card: null, email: null, invoices: [] }, billingEnabled: true, canManage: true,
  } }));
  await page.goto("/settings/billing");
  await expect(page.getByText("No card needed.")).toBeVisible();
  await page.screenshot({ path: "test-results/signal-billing-free.png" });
  await page.getByRole("button", { name: "Get free findings" }).click();
  await expect(page.getByRole("group", { name: "Free findings" })).toContainText("0 of 5 free findings used");
  await expect(page).toHaveURL(/\/settings\/billing$/u);
});

test("scrolls a long list of Slack channels", async ({ page }) => {
  const signal = fakeSignal(30, { setUp: false });
  await workspace(page, { signal });
  // Registered last, so it replaces the two channels the workspace has.
  await page.route("**/api/agents/options", (route) => route.fulfill({ json: {
    accounts: [],
    resources: Array.from({ length: 40 }, (_, index) => ({
      id: `r${index}`, integrationAccountId: "slack-account", kind: "slack_channel",
      externalId: `C${String(index).padStart(2, "0")}`, displayName: `team-${String(index + 1).padStart(2, "0")}`,
    })),
    repositories: [],
    secrets: [],
  } }));
  await page.goto("/signal/setup/context");
  await page.getByRole("switch", { name: "Scan Slack to exclude known issues" }).click();
  const list = page.getByLabel("Choose channels");
  const viewport = list.locator('[data-slot="scroll-area-viewport"]');
  const size = await viewport.evaluate((node) => ({ client: node.clientHeight, scroll: node.scrollHeight }));
  expect(size.scroll).toBeGreaterThan(size.client);
  await expect(list).toHaveClass(/signalRepoList--more/u);
  // The scrollbar shows without hovering.
  await expect(list.locator('[data-slot="scroll-area-thumb"]')).toBeVisible();
  await page.screenshot({ path: "test-results/signal-channels-scroll.png", animations: "disabled" });
  await viewport.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
  await expect(list).not.toHaveClass(/signalRepoList--more/u);
  await page.getByRole("checkbox", { name: "#team-40" }).check();
  await expect(page.getByText("1 selected")).toBeVisible();
  // The page itself does not grow with the list: the actions stay in view.
  await expect(page.getByRole("button", { name: "Turn on Signal" })).toBeInViewport();
});

test("shows the plans while it checks who can change them", async ({ page }) => {
  await workspace(page);
  let answer!: (canManage: boolean) => void;
  const role = new Promise<boolean>((resolve) => { answer = resolve; });
  await page.route("**/api/billing/account", async (route) => route.fulfill({ json: {
    account: { card: null, email: null, invoices: [] }, billingEnabled: true, canManage: await role,
  } }));
  await page.goto("/settings/billing");
  const choose = page.getByRole("button", { name: /^Choose /u });
  const askAdmin = page.getByText("Ask a workspace admin to choose a plan.");
  await expect(choose).toHaveCount(2);
  for (const button of await choose.all()) await expect(button).toBeDisabled();
  await expect(askAdmin).toHaveCount(0);
  answer(true);
  for (const button of await choose.all()) await expect(button).toBeEnabled();

  await page.route("**/api/billing/account", (route) => route.fulfill({ json: {
    account: { card: null, email: null, invoices: [] }, billingEnabled: true, canManage: false,
  } }));
  await page.reload();
  await expect(askAdmin).toBeVisible();
  await expect(choose).toHaveCount(0);
});

test("shows the current plan and its findings", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  Object.assign(signal.billing, {
    plan: { id: "signal_pro", name: "Pro", price: 100, cancelsAtPeriodEnd: false }, included: 50, overageAllowed: true, used: 12, remaining: 38,
  });
  await workspace(page, { signal });
  await page.goto("/settings/billing");
  const current = page.getByRole("group", { name: "Signal plan" });
  await expect(current).toContainText("Pro$100 / month · 50 findings included, then $2.50 each");
  await expect(current).toContainText("12 of 50 findings used · renews December 1");
  await expect(page.getByRole("meter", { name: "Findings used this month" })).toHaveAttribute("aria-valuenow", "12");
  await expect(page.getByRole("button", { name: "Switch to Max ($200)" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Manage", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Turn (on|off) Signal/u })).toHaveCount(0);
  await page.screenshot({ path: "../.context/impl-setup-plan.png" });
});

test("turns Signal off and sends the workspace to a plan to turn it on again", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/signal/setup");
  await expect(page).toHaveURL(/\/settings\/signal\/investigations$/u);
  const toggle = page.getByRole("switch", { name: "Investigate and post findings" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator(".signalSaveStatus")).toHaveText("Saved");
  expect(signal.settings.enabled).toBe(false);
  // The plan ended, so turning on again starts with choosing one.
  await expect(page.getByText("Choose a plan to turn Signal on.")).toBeVisible();
  await toggle.click();
  await expect(page).toHaveURL(/\/settings\/billing$/u);
  await expect(page.getByRole("button", { name: "Choose Pro ($100)" })).toBeEnabled();
  expect(signal.settings.enabled).toBe(false);
});

test("turns Signal on from settings with a plan, and shows why it cannot without a channel", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.enabled = false;
  Object.assign(signal.billing, { plan: { id: "signal_pro", name: "Pro", price: 100, cancelsAtPeriodEnd: false }, included: 50, remaining: 50 });
  await workspace(page, { signal });
  await page.goto("/settings/signal/investigations");
  const toggle = page.getByRole("switch", { name: "Investigate and post findings" });
  await toggle.click();
  await expect(page.getByRole("alert")).toHaveText("Choose a Slack channel before turning Signal on.");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await page.reload();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(signal.settings.enabled).toBe(true);
});

test("switching plans leaves Signal off when it was turned off", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.enabled = false;
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  Object.assign(signal.billing, {
    plan: { id: "signal_pro", name: "Pro", price: 100, cancelsAtPeriodEnd: false }, included: 50, used: 3, remaining: 47,
  });
  signal.checkoutUrl = null;
  await workspace(page, { signal });
  await page.goto("/settings/billing");
  await page.getByRole("button", { name: "Switch to Max ($200)" }).click();
  await expect(page.getByRole("group", { name: "Signal plan" })).toContainText("Max$200 / month");
  await expect(page.getByRole("button", { name: "Switch to Pro ($100)" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/billing$/);
  expect(signal.settings.enabled).toBe(false);
});

test("confirms a plan when checkout comes back to settings", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  signal.checkoutUrl = "/settings/billing?checkout=success";
  await workspace(page, { signal });
  await page.goto("/settings/billing");
  await page.getByRole("button", { name: "Choose Pro ($100)" }).click();
  await expect(page.getByRole("group", { name: "Signal plan" })).toContainText("Pro$100 / month");
  await expect(page).toHaveURL(/\/settings\/billing$/u);
  expect(signal.writes.map((write) => `${write.method} ${write.path}`)).toEqual(["POST /billing/checkout"]);
});

test("keeps investigating past the included findings on a plan that bills overage", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  Object.assign(signal.billing, {
    plan: { id: "signal_pro", name: "Pro", price: 100, cancelsAtPeriodEnd: false }, included: 50, overageAllowed: true, used: 54, remaining: 0,
  });
  await workspace(page, { signal });
  await page.goto("/settings/billing");
  await expect(page.getByRole("group", { name: "Signal plan" })).toContainText("54 of 50 findings used · 4 extra · renews December 1");
  await expect(page.getByRole("meter", { name: "Findings used this month" })).toHaveAttribute("aria-valuenow", "50");
  await expect(page.getByText(/starts investigating again/u)).toHaveCount(0);
});

test("saves each general setting as it changes", async ({ page }) => {
  const signal = fakeSignal();
  Object.assign(signal.settings, {
    slack: { integrationAccountId: "slack-account", channelId: "C02" },
    skippedServices: ["load-tester"],
    notes: "Checkout matters most.",
  });
  await workspace(page, { signal });
  await page.goto("/settings/signal/investigations");
  const bodies = () => signal.writes.map((write) => write.body as Record<string, unknown>);

  await page.getByRole("radiogroup", { name: "Post findings from" }).getByRole("radio", { name: "SEV-2 and up" }).click();
  await expect(page.locator(".signalSaveStatus")).toHaveText("Saved");
  expect(bodies().at(-1)).toMatchObject({ minimumSeverity: "SEV-2", enabled: true, slack: { integrationAccountId: "slack-account", channelId: "C02" } });
  expect(bodies().at(-1)).not.toHaveProperty("limits");

  const cap = page.getByLabel("Investigations per day");
  await expect(cap).toHaveValue("50");
  await expect(cap.locator("option")).toHaveText(["Up to 10", "Up to 25", "Up to 50"]);
  await cap.selectOption("25");
  await expect.poll(() => signal.settings.dailyInvestigationCap).toBe(25);
  // The most allowed is stored as no cap.
  await cap.selectOption("50");
  await expect.poll(() => signal.settings.dailyInvestigationCap).toBeNull();

  await page.getByLabel("Look again at dismissed problems").selectOption({ label: "After 7 days" });
  await expect.poll(() => signal.settings.dismissalCooldownHours).toBe(168);

  await page.getByRole("button", { name: "Add service" }).click();
  const service = page.getByLabel("Service to skip");
  await service.fill("bad name");
  await service.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Use letters, numbers");
  await service.fill("staging-*");
  await service.press("Enter");
  await expect.poll(() => signal.settings.skippedServices).toEqual(["load-tester", "staging-*"]);
  await page.getByRole("button", { name: "Stop skipping load-tester" }).click();
  await expect.poll(() => signal.settings.skippedServices).toEqual(["staging-*"]);

  const notes = page.getByLabel("Notes for Signal");
  const saveNotes = page.getByRole("button", { name: "Save", exact: true });
  await expect(notes).toHaveValue("Checkout matters most.");
  await expect(saveNotes).toBeDisabled();
  await notes.fill("Checkout matters most. Ignore 404s from crawlers.");
  await saveNotes.click();
  await expect.poll(() => signal.settings.notes).toBe("Checkout matters most. Ignore 404s from crawlers.");
  await expect(saveNotes).toBeDisabled();
  await expect(page.locator(".signalSaveStatus")).toHaveText("Saved");
  await page.getByLabel("Service to skip").press("Escape");
  await expect(page.getByRole("button", { name: "Add service" })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.screenshot({ path: "../.context/impl-setup-general.png" });
});

test("lets Team choose how long Signal keeps data", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  Object.assign(signal.billing, {
    plan: { id: "signal_max", name: "Team", price: 200, cancelsAtPeriodEnd: false }, included: 100, remaining: 100, includesRetention: true,
  });
  await workspace(page, { signal });
  await page.goto("/settings/signal/investigations");
  const retention = page.getByLabel("Data retention");
  await expect(retention).toBeEnabled();
  const data = page.getByRole("region", { name: "Data" });
  await expect(data).toContainText("until the workspace is deleted");
  await expect(retention.locator("option")).toHaveText(["Keep everything", "30 days", "60 days", "90 days", "1 year"]);
  await retention.selectOption({ label: "60 days" });
  await expect.poll(() => signal.settings.retentionDays).toBe(60);
  await expect(data).toContainText("deleted once they are older than this");
  await retention.selectOption({ label: "1 year" });
  await expect.poll(() => signal.settings.retentionDays).toBe(365);
  await retention.selectOption({ label: "Keep everything" });
  await expect.poll(() => signal.settings.retentionDays).toBeNull();
  await retention.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "../.context/signal-retention-team.png" });
});

test("offers data retention on Team only, and lets a workspace that left Team turn it off", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  Object.assign(signal.billing, { plan: { id: "signal_pro", name: "Pro", price: 100, cancelsAtPeriodEnd: false }, included: 50, remaining: 50 });
  await workspace(page, { signal });
  await page.goto("/settings/signal/investigations");
  const retention = page.getByLabel("Data retention");
  await expect(retention).toBeDisabled();
  await expect(retention).toHaveValue("");
  const data = page.getByRole("region", { name: "Data" });
  await expect(data).toContainText("on the Team plan");
  await data.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "../.context/signal-retention-pro.png" });
  await data.getByRole("link", { name: "Upgrade to Team" }).click();
  await expect(page).toHaveURL(/\/settings\/billing$/u);

  signal.settings.retentionDays = 90;
  await page.goto("/settings/signal/investigations");
  await expect(retention).toBeEnabled();
  await expect(retention).toHaveValue("90");
  await expect(data).toContainText("deleted once they are older than this. Choosing another period needs the Team plan.");
  await expect(retention.locator("option:not([disabled])")).toHaveText(["Keep everything", "90 days"]);
  await retention.selectOption({ label: "Keep everything" });
  await expect.poll(() => signal.settings.retentionDays).toBeNull();
  await expect(retention).toBeDisabled();
});

test("offers to load the plan again when the retention cannot be checked", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  Object.assign(signal.billing, {
    plan: { id: "signal_max", name: "Team", price: 200, cancelsAtPeriodEnd: false }, included: 100, remaining: 100, includesRetention: true,
  });
  signal.failBilling = true;
  await workspace(page, { signal });
  await page.goto("/settings/signal/investigations");
  const data = page.getByRole("region", { name: "Data" });
  const retention = page.getByLabel("Data retention");
  await expect(data).toContainText("Could not load your plan.");
  await expect(retention).toBeDisabled();
  signal.failBilling = false;
  await data.getByRole("button", { name: "Try again" }).click();
  await expect(retention).toBeEnabled();
  await expect(data).not.toContainText("Could not load your plan.");
});

test("undoes a setting whose save fails and shows why", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/settings/signal/investigations");
  signal.failNextSave = "dailyInvestigationCap must be at most 50.";
  await page.getByLabel("Investigations per day").selectOption("10");
  await expect(page.getByRole("alert")).toHaveText("dailyInvestigationCap must be at most 50.");
  await expect(page.getByLabel("Investigations per day")).toHaveValue("50");
  expect(signal.settings.dailyInvestigationCap).toBeNull();
});

test("a failed save undoes only its own change, not a later one", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/settings/signal/investigations");
  signal.saveDelayMs = 500;
  signal.failNextSave = "Could not save the cap.";
  const cap = page.getByLabel("Investigations per day");
  await cap.selectOption("25");
  await cap.selectOption("10");
  await expect(page.getByRole("alert")).toHaveText("Could not save the cap.");
  await expect.poll(() => signal.settings.dailyInvestigationCap).toBe(10);
  await expect(cap).toHaveValue("10");
  expect(signal.writes.map((write) => (write.body as { dailyInvestigationCap: number | null }).dailyInvestigationCap)).toEqual([25, 10]);
});

test("fits a long list of skipped services in a narrow desktop window", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.skippedServices = ["load-tester", "staging-*", "a-rather-long-service-name-for-batch-imports", "worker"];
  await workspace(page, { signal });
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto("/settings/signal/investigations");
  await page.getByRole("button", { name: "Add service" }).click();
  const card = await page.getByRole("region", { name: "Focus" }).locator(".signalSettingsCard").boundingBox();
  for (const box of await page.locator(".signalSkipped, .signalChip, .signalChipForm").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().right))) {
    expect(box).toBeLessThanOrEqual(card!.x + card!.width);
  }
});

test("manages sources from settings", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  signal.settings.repositoryIds = ["repo-api"];
  await workspace(page, { signal });
  await page.goto("/settings/signal/sources");
  await expect(page.getByRole("group", { name: "Sentry" })).toContainText("acme · 12 projects");
  await expect(page.getByRole("group", { name: "GitHub" })).toContainText("1 of 2 repositories");
  await expect(page.getByRole("group", { name: "GitHub" })).toContainText("acme/api");
  await expect(page.getByRole("region", { name: "Context" })).toContainText("No context is connected.");
  await page.screenshot({ path: "../.context/impl-setup-sources.png" });

  await page.getByRole("button", { name: "Edit repositories" }).click();
  await page.getByRole("checkbox", { name: "acme / web" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("group", { name: "GitHub" })).toContainText("2 of 2 repositories");
  await expect.poll(() => signal.settings.repositoryIds).toEqual(["repo-api", "repo-web"]);

  const context = page.getByRole("region", { name: "Context" });
  const scan = context.getByRole("switch", { name: "Scan Slack to exclude known issues" });
  await expect(scan).toHaveAttribute("aria-checked", "false");
  // On with no channels, it asks for channels before saving anything.
  await scan.click();
  await expect(scan).toHaveAttribute("aria-checked", "true");
  await expect(context.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await context.getByRole("button", { name: "Cancel" }).click();
  await expect(scan).toHaveAttribute("aria-checked", "false");
  await scan.click();
  await context.getByLabel("Search channels").fill("#inc");
  await context.getByRole("checkbox", { name: "#incidents" }).check();
  await context.getByRole("button", { name: "Save", exact: true }).click();
  await expect(context).toContainText("1 of 2 channels");
  await expect(context.locator(".signalChip")).toHaveText(["#incidents"]);
  const incidents = [{ integrationAccountId: "slack-account", channelId: "C01" }];
  await expect.poll(() => signal.settings.slackScan).toEqual({ enabled: true, channels: incidents });
  await page.screenshot({ path: "test-results/signal-sources-slack.png", animations: "disabled" });
  // With channels chosen, the switch saves at once and keeps them.
  await scan.click();
  await expect.poll(() => signal.settings.slackScan).toEqual({ enabled: false, channels: incidents });
  await expect(context.getByRole("button", { name: "Edit channels" })).toHaveCount(0);
  await scan.click();
  await expect.poll(() => signal.settings.slackScan).toEqual({ enabled: true, channels: incidents });

  await page.getByRole("button", { name: "Manage Sentry" }).click();
  await expect(page).toHaveURL(/\/settings\/signal\/sources\/sentry$/u);
  await expect(page.getByRole("heading", { name: "Connected to the acme organization" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Sources" })).toHaveClass(/active/iu);
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(page).toHaveURL(/\/settings\/signal\/sources\/sentry\/connect$/u);
  await expect(page.getByRole("heading", { name: "Connect Sentry" })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(/\/settings\/signal\/sources$/u);

  await page.getByRole("button", { name: "Add source" }).click();
  await expect(page).toHaveURL(/\/settings\/signal\/sources\/telemetry$/u);
  await expect(page.getByRole("button", { name: "Manage Sentry" })).toHaveCount(0);
  await page.getByRole("button", { name: "Connect Datadog" }).click();
  await expect(page).toHaveURL(/\/settings\/signal\/sources\/datadog$/u);
  await expect(page.getByRole("heading", { name: "Connect Datadog" })).toBeVisible();

  await page.goto("/settings/signal/sources/context");
  await expect(page.getByRole("button", { name: "Connect Linear" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Connect Jira" })).toBeDisabled();
});

test("lists OpenTelemetry when its services lookup fails, so its page shows the failure", async ({ page }) => {
  await workspace(page);
  const lookups: string[] = [];
  await page.route("**/api/telemetry/services?**", (route) => {
    lookups.push(route.request().url());
    return route.fulfill({ status: 500, json: { error: "ClickHouse is unavailable" } });
  });
  // Another source's page does not look up services.
  await page.goto("/settings/signal/sources/sentry");
  await expect(page.getByRole("heading", { name: "Connected to the acme organization" })).toBeVisible();
  expect(lookups).toEqual([]);

  await page.goto("/settings/signal/sources");
  await expect(page.getByRole("group", { name: "OpenTelemetry" })).toContainText("Could not check for data");
  await page.getByRole("button", { name: "Manage OpenTelemetry" }).click();
  await expect(page).toHaveURL(/\/settings\/signal\/sources\/otel$/u);
  await expect(page.getByRole("heading", { name: "Could not check for data" })).toBeVisible();
  await page.goto("/settings/signal/sources/telemetry");
  await expect(page.getByRole("button", { name: "Connect Datadog" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect OpenTelemetry" })).toHaveCount(0);
});

test("sends links from before setup was complete to the matching settings", async ({ page }) => {
  await workspace(page);
  await page.goto("/signal/setup/telemetry/sentry");
  await expect(page).toHaveURL(/\/settings\/signal\/sources\/sentry$/u);
  await page.goto("/signal/setup/context?status=error&integration=linear");
  await expect(page).toHaveURL(/\/settings\/signal\/sources\?status=error&integration=linear$/u);
  await expect(page.getByRole("alert")).toContainText("Could not connect Linear.");
  await page.goto("/signal/setup/slack");
  await expect(page).toHaveURL(/\/settings\/signal\/notifications$/u);
  await page.goto("/signal/setup/nonsense?status=error&integration=linear");
  await expect(page).toHaveURL(/\/settings\/signal\/investigations\?status=error&integration=linear$/u);
  await page.goto("/signal/setup/plan/extra?checkout=success");
  await expect(page).toHaveURL(/\/settings\/billing/u);
});

test("changes where findings are posted", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/settings/signal/notifications");
  await expect(page.getByRole("group", { name: "Slack" })).toContainText("Acme");
  await expect(page.getByRole("button", { name: "Change workspace" })).toHaveCount(0);
  const channel = page.getByLabel("Findings channel");
  await expect(channel).toHaveValue("engineering");
  await page.getByRole("button", { name: "Show Slack channels" }).click();
  await expect(page.getByRole("option")).toHaveText(["# engineering", "# incidents"]);
  await page.getByRole("option", { name: "# incidents" }).click();
  await expect.poll(() => signal.settings.slack).toEqual({ integrationAccountId: "slack-account", channelId: "C01" });
  expect(signal.writes.at(-1)!.body).toMatchObject({ enabled: true, slack: { integrationAccountId: "slack-account", channelId: "C01" } });
  // Managing Slack opens the workspace's integrations, like setup does.
  await page.getByRole("button", { name: "Manage Slack" }).click();
  await expect(page).toHaveURL(/\/settings$/u);
});

test("chooses the coding agents findings open in and sends a test message", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/settings/signal/notifications");

  const agents = page.getByRole("list", { name: "Coding agents" });
  await expect(agents.getByRole("listitem")).toHaveText([
    /Claude Code/u, /Codex/u, /Conductor/u, /Capy/u, /cmux/u, /Replicas/u,
  ]);
  await page.getByRole("switch", { name: "Open in Capy" }).click();
  await expect.poll(() => signal.settings.codingAgents).toEqual({ agents: ["claude", "codex", "capy"], claudeSurface: "terminal" });
  await page.getByRole("switch", { name: "Open in Codex" }).click();
  await expect.poll(() => signal.settings.codingAgents.agents).toEqual(["claude", "capy"]);

  // The arrow keys move an agent among the ones turned on.
  await page.getByRole("button", { name: /^Move Capy/u }).press("ArrowUp");
  await expect.poll(() => signal.settings.codingAgents.agents).toEqual(["capy", "claude"]);

  // Dragging a handle onto another agent's row moves it there, with a mouse
  // and with a finger.
  const center = async (name: RegExp) => {
    const box = (await page.getByRole("button", { name }).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const claude = await center(/^Move Claude Code/u);
  const capy = await center(/^Move Capy/u);
  await page.mouse.move(claude.x, claude.y);
  await page.mouse.down();
  await page.mouse.move(capy.x, capy.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => signal.settings.codingAgents.agents).toEqual(["claude", "capy"]);

  const touch = await page.context().newCDPSession(page);
  const from = await center(/^Move Capy/u);
  const to = await center(/^Move Claude Code/u);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  for (const step of [0.25, 0.5, 0.75, 1]) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: from.x, y: from.y + (to.y - from.y) * step }],
    });
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => signal.settings.codingAgents.agents).toEqual(["capy", "claude"]);

  await page.getByLabel("Claude Code app").selectOption("web");
  await expect.poll(() => signal.settings.codingAgents.claudeSurface).toBe("web");
  await expect(page.getByText("Opens a new session in Claude Code on the web.")).toBeVisible();

  // The test waits for a save still running, so it sends the buttons shown.
  signal.saveDelayMs = 800;
  await page.getByRole("switch", { name: "Open in cmux" }).click();
  await expect(page.getByRole("button", { name: "Send test message" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send test message" })).toBeEnabled();
  signal.saveDelayMs = 0;

  signal.failTestMessage = "Superlog is not in the findings channel. Add the Superlog app to the channel, then try again.";
  await page.getByRole("button", { name: "Send test message" }).click();
  await expect(page.getByRole("alert")).toHaveText(signal.failTestMessage);
  signal.failTestMessage = null;
  await page.getByRole("button", { name: "Send test message" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Test message sent" })).toBeVisible();
  expect(signal.writes.at(-1)).toEqual({ method: "POST", path: "/settings/test-message", body: null });
});

test("connects Replicas with a webhook URL and removes it", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/settings/signal/notifications");
  const url = page.getByLabel("Replicas webhook URL");
  await expect(url).toHaveAttribute("type", "password");
  await url.fill("https://evil.example/hook");
  await page.getByRole("button", { name: "Connect Replicas" }).click();
  await expect(page.getByRole("alert")).toHaveText("Paste the webhook URL of a Replicas automation.");
  expect(signal.settings.replicas).toEqual({ connected: false });

  await url.fill("https://api.replicas.dev/v1/automations/webhook/whtok_abcdef123456");
  signal.saveDelayMs = 500;
  await page.getByRole("button", { name: "Connect Replicas" }).click();
  // The URL cannot change while it is being saved, so the saved URL is the one shown.
  await expect(url).toBeDisabled();
  await expect(page.getByText("have a Send to Replicas button")).toBeVisible();
  signal.saveDelayMs = 0;
  expect(signal.writes.at(-1)).toEqual({
    method: "PUT", path: "/settings/replicas",
    body: { webhookUrl: "https://api.replicas.dev/v1/automations/webhook/whtok_abcdef123456" },
  });
  // The URL is never shown again; it can be replaced or removed.
  await expect(url).toHaveCount(0);
  await page.getByRole("button", { name: "Replace URL" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByLabel("Replicas webhook URL")).toBeVisible();
  expect(signal.writes.at(-1)).toEqual({ method: "PUT", path: "/settings/replicas", body: { webhookUrl: null } });
});

test("connects PagerDuty with an integration key, sends a test page, and removes it", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/settings/signal/notifications");
  const key = page.getByLabel("PagerDuty integration key");
  await expect(key).toHaveAttribute("type", "password");
  const steps = page.getByRole("list", { name: "Steps to connect PagerDuty" });
  await expect(steps.getByRole("listitem")).toHaveCount(3);
  await expect(steps).toContainText("choose Events API V2");
  await key.fill("not-a-key");
  await page.getByRole("button", { name: "Connect PagerDuty" }).click();
  await expect(page.getByRole("alert")).toContainText("32-character integration key");
  expect(signal.settings.pagerduty.connected).toBe(false);

  await key.fill("0123456789abcdef0123456789abcdef");
  await page.getByRole("button", { name: "Connect PagerDuty" }).click();
  await expect(page.getByText("Findings Signal posts page your PagerDuty service.")).toBeVisible();
  await expect(steps).toHaveCount(0);
  expect(signal.writes.at(-1)).toEqual({ method: "PUT", path: "/settings/pagerduty", body: { routingKey: "0123456789abcdef0123456789abcdef" } });
  await expect(key).toHaveCount(0);
  // A new key pages SEV-1 findings until more are checked.
  await expect(page.getByRole("checkbox", { name: /SEV-1/u })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /SEV-2/u })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /SEV-3/u })).not.toBeChecked();

  signal.saveDelayMs = 500;
  await page.getByRole("button", { name: "Send test page" }).click();
  // The key cannot change while its test page is on the way.
  await expect(page.getByRole("button", { name: "Replace key" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remove" })).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "Test page sent" })).toBeVisible();
  signal.saveDelayMs = 0;
  await expect(page.getByRole("button", { name: "Replace key" })).toBeEnabled();
  expect(signal.writes.at(-1)).toEqual({ method: "POST", path: "/settings/pagerduty/test", body: null });

  await page.getByRole("button", { name: "Replace key" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByLabel("PagerDuty integration key")).toBeVisible();
  expect(signal.writes.at(-1)).toEqual({ method: "PUT", path: "/settings/pagerduty", body: { routingKey: null } });
});

test("chooses the severities that page PagerDuty", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  await workspace(page, { signal });
  await page.goto("/settings/signal/notifications");
  // The choice shows once a key is saved.
  await expect(page.getByRole("checkbox", { name: /SEV-1/u })).toHaveCount(0);
  signal.settings.pagerduty = { connected: true, severities: ["SEV-1"], error: null };
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /SEV-1/u })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /SEV-2/u })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /SEV-3/u })).not.toBeChecked();
  await page.getByRole("checkbox", { name: /SEV-2/u }).check();
  await expect.poll(() => signal.settings.pagerduty.severities).toEqual(["SEV-1", "SEV-2"]);
  expect(signal.writes.at(-1)).toMatchObject({ method: "PUT", path: "/settings", body: { pagerdutySeverities: ["SEV-1", "SEV-2"] } });
  await page.getByRole("checkbox", { name: /SEV-1/u }).uncheck();
  await page.getByRole("checkbox", { name: /SEV-2/u }).uncheck();
  await expect(page.getByText("Nothing pages PagerDuty while no severity is checked.")).toBeVisible();
  await expect.poll(() => signal.settings.pagerduty.severities).toEqual([]);
});

test("shows why PagerDuty refused the last page", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.slack = { integrationAccountId: "slack-account", channelId: "C02" };
  signal.settings.pagerduty = { connected: true, severities: ["SEV-1"], error: { message: "Invalid routing key", since: "2026-12-10T09:00:00Z" } };
  await workspace(page, { signal });
  await page.goto("/settings/signal/notifications");
  await expect(page.getByRole("alert")).toContainText("PagerDuty refused the last page on Dec 10: Invalid routing key. Replace the key to page again.");
});

test("explains an empty channel list", async ({ page }) => {
  await workspace(page);
  await page.route("**/api/agents/options", (route) => route.fulfill({ json: {
    accounts: [{ id: "slack-account", provider: "slack", displayName: "Acme" }], resources: [], repositories: [], secrets: [],
  } }));
  await page.goto("/settings/signal/notifications");
  await expect(page.getByText("Invite Responder to a channel, then reload this page.")).toBeVisible();
});

test("manages a connected source and disconnects it after confirming", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  const removals: string[] = [];
  await page.route("**/api/integrations/*/accounts/*", (route) => {
    removals.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ json: { removed: true } });
  });
  await page.goto("/signal/setup/telemetry");
  await page.getByRole("button", { name: "Manage Sentry" }).click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry\/sentry$/u);
  await expect(page.getByRole("heading", { name: "Connected to the acme organization" })).toBeVisible();
  await expect(page.getByText("12 projects")).toBeVisible();
  await page.screenshot({ path: "test-results/signal-manage.png" });

  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry\/sentry\/connect$/u);
  await expect(page.getByRole("heading", { name: "Connect Sentry" })).toBeVisible();
  await page.goBack();

  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Disconnect Sentry?" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Disconnect Sentry", exact: true })).toBeVisible();
  expect(removals).toEqual([]);

  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.getByRole("button", { name: "Disconnect Sentry" }).click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry$/u);
  expect(removals).toEqual(["DELETE /api/integrations/sentry/accounts/33333333-3333-4333-8333-333333333333"]);
});

test("shows why a connection cannot be removed", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  await page.route("**/api/integrations/*/accounts/*", (route) => route.fulfill({
    status: 409,
    json: { error: 'This connection is used by the automation "Nightly triage". Remove it from that automation first.' },
  }));
  await page.goto("/signal/setup/telemetry/sentry");
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.getByRole("button", { name: "Disconnect Sentry" }).click();
  await expect(page.getByRole("alert")).toHaveText(/used by the automation "Nightly triage"/u);
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry\/sentry$/u);
});

test("tells a failed services lookup apart from no OpenTelemetry data", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  // Every lookup fails until "Try again", including setup's own.
  let retried = false;
  await page.route("**/api/telemetry/services?**", (route) => !retried
    ? route.fulfill({ status: 500, json: { error: "ClickHouse is unavailable" } })
    : route.fulfill({ json: { services: ["checkout-api"] } }));
  // The page loads its services on any step, not only telemetry.
  await page.goto("/signal/setup/context/otel");
  await expect(page.getByRole("heading", { name: "Could not check for data" })).toBeVisible();
  await expect(page.getByText("No data in the last 24 hours")).toHaveCount(0);
  retried = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Receiving data from 1 service" })).toBeVisible();
});

test("opens findings once setup is complete, also with Signal turned off", async ({ page }) => {
  const signal = fakeSignal();
  signal.settings.enabled = false;
  await workspace(page, { signal });
  await page.goto("/app");
  await expect(page).toHaveURL(/\/signal\/findings$/);
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link")).toHaveText(["Findings", "Usage", "Settings"]);
});

test("keeps a failed settings lookup on Signal's home with a retry", async ({ page }) => {
  await workspace(page);
  // Fails until the test retries; development runs effects twice.
  let available = false;
  await page.route("**/api/signal/settings", (route) => (available
    ? route.fulfill({ json: { enabled: true, slack: null, repositoryIds: [] } })
    : route.fulfill({ status: 503, json: { error: "This service is unavailable. Try again shortly." } })));
  await page.goto("/app");
  await expect(page.getByRole("alert")).toHaveText("Could not load Signal. Try again shortly.");
  await expect(page).toHaveURL(/\/signal$/u);
  available = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page).toHaveURL(/\/signal\/findings$/u);
});

test("searches, pages, and acts on findings", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const signal = await workspace(page);
  await page.goto("/signal/findings");
  await expect(page.getByText("Showing 25 of 30 findings")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
  await page.screenshot({ path: "test-results/signal-findings.png" });
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByText("Showing 30 of 30 findings")).toBeVisible();
  await page.getByLabel("Date range").selectOption("7");
  await expect(page.getByText("Showing 19 of 19 findings")).toBeVisible();
  await page.getByLabel("Search findings").fill("nonsense");
  await expect(page.getByRole("heading", { name: "No matching findings" })).toBeVisible();
  await expect(page.getByText(/Showing \d+ of \d+ findings/u)).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("link", { name: "Checkout requests time out after the payment client retry change", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Evidence", exact: true })).toBeVisible();
  await expect(page.getByText("18 spans with status 504")).toBeVisible();
  await page.getByRole("button", { name: "Copy prompt" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Prompt copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("SIG-030");
  await expect(page.locator(".signalProperties")).toContainText("Accepted");
  await page.getByRole("button", { name: "Mark as irrelevant" }).click();
  await expect(page.locator(".signalProperties")).toContainText("Irrelevant");
  await page.getByRole("button", { name: "Restore finding" }).click();
  await expect(page.locator(".signalProperties")).toContainText("New");
  await page.screenshot({ path: "test-results/signal-detail.png" });
  expect(signal.writes.map((write) => [write.path, write.body])).toEqual([
    ["/findings/SIG-030/copied", null],
    ["/findings/SIG-030/status", { status: "irrelevant" }],
    ["/findings/SIG-030/status", { status: "new" }],
  ]);
});

test("shows usage for the chosen period", async ({ page }) => {
  await workspace(page);
  await page.goto("/signal/usage");
  await expect(page.getByRole("heading", { name: "Usage" })).toBeVisible();
  await page.getByRole("button", { name: /: 4, 3 accepted$/u }).focus();
  await expect(page.getByRole("tooltip")).toContainText("Accepted");
  await page.screenshot({ path: "test-results/signal-usage.png" });
  await page.getByLabel("Date range").selectOption("30");
  await expect(page.getByRole("button", { name: /: \d+, \d+ accepted$/u })).toHaveCount(30);
});

test("account menu matches sidebar and supports keyboard navigation", async ({ page }) => {
  await workspace(page);
  await page.goto("/signal/findings");
  const trigger = page.getByRole("button", { name: /Open Acme and account menu/ });
  await trigger.click();
  const active = page.getByRole("menuitem", { name: /Acme/ });
  await expect(active).toBeFocused();
  await expect(active).toHaveCSS("border-radius", "4px");
  await expect(active).toHaveCSS("font-size", "13px");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Workspace settings" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("keeps the last chart tooltip inside a narrow desktop chart", async ({ page }) => {
  await workspace(page);
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto("/signal/usage");
  const chart = page.locator(".signalChart").first();
  await chart.getByRole("button").last().focus();
  const tooltip = await chart.getByRole("tooltip").boundingBox();
  const canvas = await chart.locator(".signalChartCanvas").boundingBox();
  expect(tooltip).not.toBeNull();
  expect(canvas).not.toBeNull();
  expect(tooltip!.x).toBeGreaterThanOrEqual(canvas!.x);
  expect(tooltip!.x + tooltip!.width).toBeLessThanOrEqual(canvas!.x + canvas!.width + 1);
});

test("connects OpenTelemetry with one agent prompt and waits for data", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  let services: string[] = [];
  const signals = new Set<string>();
  await page.route("**/api/telemetry/ingest-keys", (route) => route.fulfill({ json: {
    key: { id: "key-1", name: "Signal setup", prefix: "sl_ingest_tes", createdAt: new Date().toISOString(), lastUsedAt: null },
    token: "sl_ingest_test",
  } }));
  await page.route("**/api/telemetry/services?**", (route) => {
    const signal = new URL(route.request().url()).searchParams.get("signal");
    if (signal) signals.add(signal);
    return route.fulfill({ json: { services: signal === "metrics" ? [] : services } });
  });
  await page.goto("/signal/setup/telemetry/otel");
  await expect(page.getByRole("heading", { name: "Connect OpenTelemetry" })).toBeVisible();
  const prompt = page.locator(".signalPromptBody");
  await expect(prompt).toContainText("keep every existing exporter working");
  await expect(prompt).toContainText("x-api-key=sl_ingest_test");
  await page.getByRole("radio", { name: "No, or I don't know" }).click();
  await expect(prompt).toContainText("Instrument this project with OpenTelemetry");
  await expect(page.getByText("Waiting for data")).toBeVisible();
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await expect(next).toBeDisabled();
  await page.screenshot({ path: "test-results/signal-otel.png" });

  services = ["checkout-api"];
  await expect(page.getByText("Receiving data")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("cell", { name: "checkout-api" })).toBeVisible();
  expect([...signals].sort()).toEqual(expect.arrayContaining(["logs", "metrics", "traces"]));
  await expect(prompt).toHaveCount(0);
  await next.click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry$/u);

  await page.getByRole("button", { name: "Manage OpenTelemetry" }).click();
  await expect(page.getByRole("heading", { name: "Receiving data from 1 service" })).toBeVisible();
  await expect(page.getByText("/api/ingest")).toBeVisible();
  await page.getByRole("button", { name: "Show prompt" }).click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry\/otel\/connect$/u);
  await expect(page.getByRole("heading", { name: "Connect OpenTelemetry" })).toBeVisible();
});

test("sends a connected AWS account's CloudWatch to Signal", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  const now = new Date().toISOString();
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [
    { id: "aws", name: "AWS", description: "", state: "connected", accountCount: 1, resourceCount: 0, connectUrl: "/api/integrations/aws/connect", configurationUrl: null, accounts: [{ id: "44444444-4444-4444-8444-444444444444", displayName: "123456789012", status: "connected", resourceCount: 0, updatedAt: now, details: { awsAccountId: "123456789012", roleName: "ResponderInvestigationRole" } }] },
  ] } }));
  await page.route("**/api/telemetry/sources", (route) => route.fulfill({ json: { accounts: [], providers: { gcp: true, vercel: true }, sources: [] } }));
  let created: unknown = null;
  await page.route("**/api/telemetry/sources/aws", (route) => {
    created = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: {
      deployCommand: "aws cloudformation deploy --stack-name SuperlogTelemetry-abcd",
      launchUrl: "https://us-east-1.console.aws.amazon.com/cloudformation/home",
      sourceId: "55555555-5555-4555-8555-555555555555",
      stackName: "SuperlogTelemetry-abcd",
    } });
  });

  await page.goto("/signal/setup/telemetry/aws");
  await expect(page.getByRole("heading", { name: "Connected to AWS account 123456789012" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Send CloudWatch to Signal" })).toBeVisible();
  await page.getByRole("button", { name: "Create stack link" }).click();
  await expect(page.getByRole("link", { name: "Open in the AWS console" })).toBeVisible();
  expect(created).toEqual({ region: "us-east-1" });
  await page.screenshot({ path: "test-results/signal-aws-stream.png", fullPage: true });
});

test("streams a connected AWS account's errors from the regions an admin picks", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  const now = new Date().toISOString();
  const accountId = "44444444-4444-4444-8444-444444444444";
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [
    { id: "aws", name: "AWS", description: "", state: "connected", accountCount: 1, resourceCount: 0, connectUrl: "/api/integrations/aws/connect", configurationUrl: null, accounts: [{ id: accountId, displayName: "123456789012", status: "connected", resourceCount: 0, updatedAt: now, details: { awsAccountId: "123456789012", roleName: "ResponderInvestigationRole" } }] },
  ] } }));
  await page.route("**/api/cells", (route) => route.fulfill({ json: { cells: [{ id: "eu", label: "Europe", url: "https://superlog.sh" }], current: "eu" } }));
  const streaming = {
    available: true,
    canManage: true,
    filter: "Error lines only: ERROR, FATAL, and CRITICAL lines, exceptions, tracebacks, and panics.",
    regions: ["us-east-1", "eu-west-1", "eu-west-3"],
    stackUpdate: null,
    subscriptions: [] as Array<Record<string, unknown>>,
  };
  const saves: unknown[] = [];
  await page.route(`**/api/integrations/aws/log-subscriptions/${accountId}`, (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { regions: string[] };
      saves.push(body);
      streaming.subscriptions = body.regions.map((region) => ({ appliedAt: now, lastError: null, region, status: "active" }));
    }
    return route.fulfill({ json: streaming });
  });

  await page.goto("/signal/setup/telemetry/aws");
  // The regions are a row of the account's details; the old section is gone.
  const regions = page.getByRole("list", { name: "Regions sending error lines to Superlog" });
  await expect(page.getByText("Telemetry from", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Send new errors to Superlog" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Send CloudWatch to Signal" })).toHaveCount(0);
  // Each region the admin adds or removes is saved at once.
  await page.getByRole("button", { name: "Add region" }).click();
  await page.getByRole("option", { name: "eu-west-1", exact: true }).click();
  await expect.poll(() => saves).toEqual([{ regions: ["eu-west-1"] }]);
  await expect(regions.getByText("Streaming", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add region" }).click();
  await page.getByRole("option", { name: "us-east-1", exact: true }).click();
  await expect.poll(() => saves.at(-1)).toEqual({ regions: ["eu-west-1", "us-east-1"] });
  await page.getByRole("button", { name: "Stop sending errors from us-east-1" }).click();
  await expect.poll(() => saves.at(-1)).toEqual({ regions: ["eu-west-1"] });
  await expect(regions.getByText("us-east-1")).toHaveCount(0);
  await page.screenshot({ path: "test-results/signal-aws-log-streaming.png", fullPage: true });
});

test("shows a member the AWS regions without letting them change them", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  const now = new Date().toISOString();
  const accountId = "44444444-4444-4444-8444-444444444444";
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [
    { id: "aws", name: "AWS", description: "", state: "connected", accountCount: 1, resourceCount: 0, connectUrl: "/api/integrations/aws/connect", configurationUrl: null, accounts: [{ id: accountId, displayName: "123456789012", status: "connected", resourceCount: 0, updatedAt: now, details: { awsAccountId: "123456789012", roleName: "ResponderInvestigationRole" } }] },
  ] } }));
  await page.route(`**/api/integrations/aws/log-subscriptions/${accountId}`, (route) => route.fulfill({ json: {
    available: true,
    canManage: false,
    regions: ["eu-west-1", "us-east-1"],
    stackUpdate: null,
    subscriptions: [
      { appliedAt: now, lastError: null, region: "eu-west-1", status: "active" },
      { appliedAt: now, lastError: "AWS returned an error in us-east-1: throttled", region: "us-east-1", status: "removing" },
    ],
  } }));

  await page.goto("/signal/setup/telemetry/aws");
  await expect(page.getByText("Streaming", { exact: true })).toBeVisible();
  // A region being removed stays listed with its error.
  await expect(page.getByText("Removing", { exact: true })).toBeVisible();
  await expect(page.getByText("us-east-1: AWS returned an error in us-east-1: throttled")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add region" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Stop sending errors/u })).toHaveCount(0);
});

test("asks for one AWS stack update when the stack predates log streaming", async ({ page }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  const now = new Date().toISOString();
  const accountId = "44444444-4444-4444-8444-444444444444";
  const consoleUrl = "https://us-west-2.console.aws.amazon.com/cloudformation/home?region=us-west-2#/stacks/update/template?stackId=arn&templateURL=t";
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [
    { id: "aws", name: "AWS", description: "", state: "connected", accountCount: 1, resourceCount: 0, connectUrl: "/api/integrations/aws/connect", configurationUrl: null, accounts: [{ id: accountId, displayName: "123456789012", status: "connected", resourceCount: 0, updatedAt: now, details: { awsAccountId: "123456789012", roleName: "ResponderInvestigationRole" } }] },
  ] } }));
  await page.route(`**/api/integrations/aws/log-subscriptions/${accountId}`, (route) => route.fulfill({ json: {
    available: true,
    canManage: true,
    regions: ["eu-west-1"],
    stackUpdate: {
      logSubscriptionPrincipalArn: "arn:aws:iam::121638211609:role/ResponderLogSubscriptionBroker",
      stackName: "ResponderInvestigationAccess",
    },
    subscriptions: [{ appliedAt: null, lastError: null, region: "eu-west-1", status: "waiting" }],
  } }));
  // Finding the stack takes a while; the page does not wait for it.
  let answerStackUpdate: () => void = () => {};
  const stackUpdateAsked = new Promise<void>((resolve) => { answerStackUpdate = resolve; });
  await page.route(`**/api/integrations/aws/log-subscriptions/${accountId}/stack-update`, async (route) => {
    await stackUpdateAsked;
    await route.fulfill({ json: {
      command: "aws cloudformation update-stack --region us-west-2 --stack-name ResponderInvestigationAccess",
      consoleUrl,
      found: true,
      region: "us-west-2",
    } });
  });

  await page.goto("/signal/setup/telemetry/aws");
  await expect(page.getByRole("heading", { name: "A new version of the Superlog AWS stack is available" })).toBeVisible();
  await expect(page.getByText("Waiting for the stack update", { exact: true })).toBeVisible();
  // Waiting is not an error.
  await expect(page.getByText("Error", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Update in AWS" })).toBeDisabled();
  answerStackUpdate();
  const update = page.getByRole("link", { name: "Update in AWS" });
  await expect(update).toHaveAttribute("href", consoleUrl);
  await expect(update).toHaveAttribute("target", "_blank");
  await page.screenshot({ path: "test-results/signal-aws-stack-update.png", fullPage: true });
  // The CLI command is there for people who do not use the console.
  await expect(page.getByText("aws cloudformation update-stack --region us-west-2")).toHaveCount(0);
  await page.getByRole("button", { name: "Use the CLI instead" }).click();
  await expect(page.getByText("aws cloudformation update-stack --region us-west-2 --stack-name ResponderInvestigationAccess")).toBeVisible();
});

test("connects AWS with one launch and finishes when the stack reports back", async ({ page, context }) => {
  await workspace(page, { signal: fakeSignal(30, { setUp: false }) });
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [
    { id: "aws", name: "AWS", description: "", state: "available", accountCount: 0, resourceCount: 0, connectUrl: "/api/integrations/aws/connect", configurationUrl: null },
  ] } }));
  let launchBody: unknown = null;
  await page.route("**/api/integrations/aws/connect", (route) => {
    launchBody = route.request().postDataJSON();
    return route.fulfill({ json: { accountId: "setup-1", cloudFormationUrl: "https://eu-west-3.console.aws.amazon.com/cloudformation/home", template: "" } });
  });
  let setup: Record<string, string> = { status: "waiting" };
  await page.route("**/api/integrations/aws/setup/setup-1", (route) => route.fulfill({ json: setup }));
  await context.route("https://eu-west-3.console.aws.amazon.com/**", (route) => route.fulfill({ body: "AWS" }));

  await page.goto("/signal/setup/telemetry/aws");
  await expect(page.getByRole("heading", { name: "Connect AWS CloudWatch" })).toBeVisible();
  const popup = context.waitForEvent("page");
  await page.getByRole("button", { name: "Launch stack in AWS" }).click();
  await expect((await popup)).toHaveURL(/eu-west-3\.console\.aws\.amazon\.com/u);
  expect(launchBody).toEqual({ returnTo: "/signal/setup/telemetry" });
  await expect(page.getByRole("heading", { name: "Waiting for the stack" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();

  setup = { status: "connected", awsAccountId: "123456789012", roleArn: "arn:aws:iam::123456789012:role/ResponderInvestigationRole" };
  await expect(page.getByRole("heading", { name: "AWS account 123456789012 connected" })).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: "test-results/signal-aws-connected.png" });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/signal\/setup\/telemetry$/u);
});

test("mobile setup, detail, and navigation fit the viewport", async ({ page }) => {
  await workspace(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/signal/setup");
  await expect(page.getByRole("heading", { name: "Investigations" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/signal-mobile.png" });
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Findings" }).click();
  await expect(page.locator(".workspaceSurface")).not.toHaveAttribute("inert");
  await page.getByRole("link", { name: "Checkout requests time out after the payment client retry change", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Evidence" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
