import { expect, test, type Page } from "@playwright/test";

type Status = "undecided" | "blocked" | "ended" | "unblocked" | "not_blocked" | "never_block" | "lifted";

type Provider = "aws" | "vercel";

interface FakeAddress {
  id: string; address: string; reason: "exploits" | "errors" | "requests"; detail: string; status: Status;
  decidedBy: string | null; blockedUntil: string | null; problem: string | null; caughtAt: string;
}

// The browser's clock and time zone are fixed, so times and days are too.
const now = new Date("2026-12-28T17:06:00Z");
const slackAccount = "slack-account";
const awsAccount = "44444444-4444-4444-8444-444444444444";
const vercelAccount = "55555555-5555-4555-8555-555555555555";
const albArn = (name: string) => `arn:aws:elasticloadbalancing:eu-west-3:123456789012:loadbalancer/app/${name}/50dc6c495c0c9188`;

test.use({ locale: "en-US", timezoneId: "UTC", viewport: { width: 1440, height: 900 } });

function address(id: string, ip: string, caughtAt: string, reason: FakeAddress["reason"], detail: string, status: Status, patch: Partial<FakeAddress> = {}): FakeAddress {
  return { id, address: ip, reason, detail, status, decidedBy: null, blockedUntil: null, problem: null, caughtAt, ...patch };
}

// A Firewall API in memory, with every write recorded.
function fakeFirewall(options: { setUp?: boolean; providers?: Provider[] } = {}) {
  const setUp = options.setUp ?? true;
  return {
    firewall: {
      available: true,
      providers: options.providers ?? ["aws"],
      canManage: true,
      setupComplete: setUp,
      enabled: setUp,
      mode: "monitor",
      blockHours: 24,
      reasons: { exploits: true, errors: true, requests: true },
      neverBlock: setUp ? ["198.51.100.10", "203.0.113.9"] : [] as string[],
      slack: setUp ? { integrationAccountId: slackAccount, channelId: "C02" } : null,
      pausedUntil: null as string | null,
      accountNames: setUp ? ["acme-production"] : [] as string[],
      targets: setUp ? [
        { arn: albArn("api"), name: "api.acme.dev", accountName: "acme-production", problem: null as string | null },
        { arn: albArn("app"), name: "app.acme.dev", accountName: "acme-production", problem: null as string | null },
      ] : [],
    },
    accounts: [] as Array<{
      integrationAccountId: string; provider: Provider; awsAccountId: string | null; name: string;
      status: "ready" | "needs_update" | "needs_drains" | "needs_token" | "error";
    }>,
    // Vercel refuses any other access token.
    vercelToken: "vcp_works",
    targets: [
      { integrationAccountId: awsAccount, provider: "aws" as Provider, accountName: "acme-production", arn: albArn("api"), kind: "load_balancer", name: "api.acme.dev", location: "eu-west-3", state: "ready", selected: setUp },
      { integrationAccountId: awsAccount, provider: "aws" as Provider, accountName: "acme-production", arn: albArn("app"), kind: "load_balancer", name: "app.acme.dev", location: "eu-west-3", state: "ready", selected: setUp },
      { integrationAccountId: awsAccount, provider: "aws" as Provider, accountName: "acme-production", arn: "arn:aws:cloudfront::123456789012:distribution/E1", kind: "cloudfront", name: "www.acme.dev", location: "CloudFront", state: "needs_logs", selected: false },
    ],
    addresses: [
      address("a1", "198.51.100.61", "2026-12-28T16:54:00Z", "exploits", "412 attempts", "undecided"),
      address("a2", "192.0.2.144", "2026-12-28T16:26:00Z", "requests", "48,000 in 10 minutes", "undecided"),
      address("a3", "203.0.113.24", "2026-12-28T15:06:00Z", "errors", "230 refused", "blocked", { decidedBy: "Maya", blockedUntil: "2026-12-29T15:06:30Z" }),
      address("a4", "198.51.100.7", "2026-12-28T10:12:00Z", "exploits", "96 attempts", "blocked", { decidedBy: "Sam", blockedUntil: "2026-12-29T10:12:30Z" }),
      address("a5", "192.0.2.80", "2026-12-27T16:40:00Z", "requests", "31,000 in 10 minutes", "not_blocked"),
      address("a6", "203.0.113.77", "2026-12-27T11:25:00Z", "errors", "88 refused", "unblocked", { decidedBy: "Sam" }),
      address("a7", "198.51.100.10", "2026-12-25T13:18:00Z", "errors", "140 refused", "never_block", { decidedBy: "Maya" }),
      address("a8", "192.0.2.31", "2026-12-25T09:02:00Z", "exploits", "187 attempts", "ended", { decidedBy: "Maya" }),
    ],
    // Decided addresses there are beyond those above.
    older: 0,
    // The next decision fails with this error, like AWS refusing it.
    failNextDecision: null as string | null,
    failNextSave: null as string | null,
    writes: [] as Array<{ method: string; path: string; body: unknown }>,
  };
}

type FakeFirewall = ReturnType<typeof fakeFirewall>;

function detail(entry: FakeAddress) {
  const counts = [0, 1, 0, 2, 1, 0, 1, 0, 1, 1, 0, 9, 15, 20, 22, 24, 25, 23, 27, 22, 21, 22];
  return {
    ...entry,
    summary: "Getting far more errors than anyone else on api.acme.dev.",
    explanation: "Refused 230 times in 10 minutes, more than 99% of all addresses today. 180 of those were sign-in attempts.",
    provider: "aws",
    accountName: "acme-production",
    site: "api.acme.dev",
    chart: {
      title: "Refused requests per minute", total: "230 from this address", baseline: 2, baselineLabel: "Other visitors, at most: 2 a minute",
      points: counts.map((count, index) => ({ at: new Date(Date.parse("2026-12-28T14:38:00Z") + index * 60_000).toISOString(), count })),
    },
    decisions: [
      ...(entry.status === "blocked" ? [{ id: "d1", tone: "danger", decision: `Blocked by ${entry.decidedBy}`, details: "For 24 hours, from Slack", at: "2026-12-28T15:06:00Z" }]
        : entry.status === "undecided" ? [] : [{ id: "d1", tone: "neutral", decision: `Unblocked by ${entry.decidedBy}`, details: "From Superlog", at: now.toISOString() }]),
      { id: "d2", tone: "warning", decision: "Caught by Superlog", details: "230 refused, posted to #security", at: "2026-12-28T14:59:00Z" },
      { id: "d3", tone: "neutral", decision: "Not blocked", details: "64 refused, nobody decided", at: "2026-12-21T09:14:00Z" },
    ],
    requests: [
      { method: "POST", path: "/login", count: 180, status: "401" },
      { method: "GET", path: "/admin", count: 22, status: "403" },
      { method: "GET", path: "/api/users", count: 16, status: "403" },
      { method: "GET", path: "/api/keys", count: 12, status: "403" },
    ],
  };
}

async function workspace(page: Page, fake: FakeFirewall, options: { capabilities?: string[]; channels?: string[] } = {}) {
  await page.clock.setFixedTime(now);
  const createdAt = "2026-11-01T00:00:00.000Z";
  const organization = { id: "11111111-1111-4111-8111-111111111111", name: "Acme", slug: "acme", createdAt, logo: null, metadata: null };
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/auth/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const userId = "22222222-2222-4222-8222-222222222222";
    return route.fulfill({ json: path.endsWith("/get-session") ? {
      session: { id: "session-id", userId, activeOrganizationId: organization.id, token: "session-token", expiresAt: "2030-01-01T00:00:00.000Z", createdAt, updatedAt: createdAt },
      user: { id: userId, name: "Ada Lovelace", email: "ada@example.com", emailVerified: true, image: null, createdAt, updatedAt: createdAt },
    } : path.endsWith("/organization/list") ? [organization]
      : path.endsWith("/organization/get-full-organization") ? organization : null });
  });
  await page.route("**/api/context", (route) => route.fulfill({ json: { capabilities: options.capabilities ?? ["signal", "firewall"] } }));
  await page.route("**/api/legacy-account-redirect", (route) => route.fulfill({ json: { redirect: false } }));
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [
    { id: "vercel", name: "Vercel", description: "", state: "available", accountCount: 0, resourceCount: 0, connectUrl: "/api/integrations/vercel/start", configurationUrl: null },
    { id: "aws", name: "AWS", description: "", state: "available", accountCount: 0, resourceCount: 0, connectUrl: "/api/integrations/aws/connect", configurationUrl: null },
  ] } }));
  await page.route("**/api/agents/options", (route) => route.fulfill({ json: {
    accounts: [{ id: slackAccount, provider: "slack", displayName: "Acme" }],
    resources: (options.channels ?? ["incidents", "security"]).map((displayName, index) => ({
      id: `r${index + 1}`, integrationAccountId: slackAccount, kind: "slack_channel", externalId: `C0${index + 1}`, displayName,
    })),
    repositories: [],
    secrets: [],
  } }));
  await page.route("**/api/signal/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/signal", "");
    const body = request.postData() ? JSON.parse(request.postData()!) as Record<string, unknown> : null;
    if (request.method() !== "GET") fake.writes.push({ method: request.method(), path, body });
    if (path === "/settings") {
      return route.fulfill({ json: { enabled: true, setupComplete: true, slack: { integrationAccountId: slackAccount, channelId: "C01" }, repositoryIds: [] } });
    }
    if (path === "/firewall") return route.fulfill({ json: fake.firewall });
    if (path === "/firewall/accounts") return route.fulfill({ json: { accounts: fake.accounts } });
    const tokenFor = /^\/firewall\/accounts\/([^/]+)\/token$/u.exec(path)?.[1];
    if (tokenFor) {
      if (body!.token !== fake.vercelToken) {
        return route.fulfill({ status: 409, json: { error: "Vercel refused this token. Check that its scope includes Acme and that it has not expired." } });
      }
      fake.accounts.find((account) => account.integrationAccountId === tokenFor)!.status = "ready";
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/firewall/targets") {
      if (request.method() === "GET") return route.fulfill({ json: { targets: fake.targets } });
      const chosen = (body!.targets as Array<{ arn: string }>).map(({ arn }) => arn);
      for (const target of fake.targets) target.selected = chosen.includes(target.arn);
      fake.firewall.targets = fake.targets.filter((target) => target.selected)
        .map(({ arn, name, provider, accountName }) => ({ arn, name, provider, accountName, problem: null }));
      fake.firewall.accountNames = [...new Set(fake.firewall.targets.map((target) => target.accountName))];
      return route.fulfill({ json: fake.firewall });
    }
    if (path === "/firewall/turn-on") {
      Object.assign(fake.firewall, body, { enabled: true, setupComplete: true });
      return route.fulfill({ json: fake.firewall });
    }
    if (path === "/firewall/settings") {
      if (fake.failNextSave) {
        const error = fake.failNextSave;
        fake.failNextSave = null;
        return route.fulfill({ status: 409, json: { error } });
      }
      Object.assign(fake.firewall, body);
      return route.fulfill({ json: fake.firewall });
    }
    if (path === "/firewall/addresses") {
      const matches = fake.addresses.filter((entry) => entry.address.includes(url.searchParams.get("search") ?? ""));
      const decided = matches.filter((entry) => entry.status !== "undecided");
      return route.fulfill({ json: {
        undecided: matches.filter((entry) => entry.status === "undecided"),
        addresses: decided.slice(0, Number(url.searchParams.get("limit"))),
        total: decided.length + fake.older,
      } });
    }
    const match = /^\/firewall\/addresses\/([^/]+)(?:\/(block|unblock|never-block))?$/u.exec(path);
    const entry = fake.addresses.find((candidate) => candidate.id === match?.[1]);
    if (!match || !entry) return route.fulfill({ status: 404, json: { error: "Address not found." } });
    if (match[2] && fake.failNextDecision) {
      const error = fake.failNextDecision;
      fake.failNextDecision = null;
      return route.fulfill({ status: 409, json: { error } });
    }
    if (match[2]) {
      entry.status = match[2] === "block" ? "blocked" : match[2] === "unblock" ? "unblocked" : "never_block";
      entry.decidedBy = "Ada Lovelace";
      entry.blockedUntil = match[2] === "block" ? new Date(now.getTime() + 24 * 3_600_000).toISOString() : null;
    }
    return route.fulfill({ json: detail(entry) });
  });
}

const navigation = (page: Page) => page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link");
const row = (page: Page, ip: string) => page.getByRole("row", { name: new RegExp(ip.replaceAll(".", "\\."), "u") });
const screenshot = (page: Page, name: string) => page.screenshot({ path: `test-results/firewall-${name}.png`, animations: "disabled", fullPage: true });

test("needs the capability", async ({ page }) => {
  await workspace(page, fakeFirewall(), { capabilities: ["signal"] });
  for (const path of ["/signal/firewall", "/signal/firewall/settings", "/signal/firewall/setup/protect", "/signal/firewall/address/a3"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/signal\/findings$/u);
  }
  await expect(navigation(page)).toHaveText(["Findings", "Usage", "Settings"]);
});

test("sets up Firewall in a workspace without an AWS stack", async ({ page, context }) => {
  const fake = fakeFirewall({ setUp: false });
  await workspace(page, fake);
  let launchBody: unknown = null;
  await page.route("**/api/integrations/aws/connect", (route) => {
    launchBody = route.request().postDataJSON();
    return route.fulfill({ json: { accountId: "setup-1", cloudFormationUrl: "https://eu-west-3.console.aws.amazon.com/cloudformation/home", template: "" } });
  });
  let setup: Record<string, string> = { status: "waiting" };
  await page.route("**/api/integrations/aws/setup/setup-1", (route) => route.fulfill({ json: setup }));
  await context.route("https://eu-west-3.console.aws.amazon.com/**", (route) => route.fulfill({ body: "AWS" }));

  await page.goto("/signal/firewall");
  await expect(page).toHaveURL(/\/signal\/firewall\/setup$/u);
  await expect(navigation(page)).toHaveText(["Findings", "Firewall", "Usage", "Settings"]);
  await expect(navigation(page).filter({ hasText: "Firewall" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Connect AWS" })).toBeVisible();
  await expect(page.getByText("Step 1 out of 3")).toBeVisible();
  await screenshot(page, "setup-connect");
  const popup = context.waitForEvent("page");
  await page.getByRole("button", { name: "Launch stack in AWS" }).click();
  await expect(await popup).toHaveURL(/eu-west-3\.console\.aws\.amazon\.com/u);
  expect(launchBody).toEqual({ returnTo: "/signal/firewall/setup/permission", firewall: true });
  await expect(page.getByRole("heading", { name: "Waiting for the stack" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
  await screenshot(page, "setup-waiting");

  // The connected account appears on its own once the stack finishes.
  fake.accounts = [{ integrationAccountId: awsAccount, provider: "aws", awsAccountId: "123456789012", name: "acme-production", status: "ready" }];
  setup = { status: "connected", awsAccountId: "123456789012", integrationAccountId: awsAccount };
  await expect(page.getByRole("heading", { name: "Give Superlog permission" })).toBeVisible({ timeout: 10_000 });
  await screenshot(page, "setup-ready");
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(page).toHaveURL(/\/setup\/protect$/u);
  await expect(page.getByText("2 selected")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /www\.acme\.dev/u })).toBeDisabled();
  await screenshot(page, "setup-protect");
  await page.getByRole("checkbox", { name: /app\.acme\.dev/u }).uncheck();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(page).toHaveURL(/\/setup\/mode$/u);
  await expect(page.getByRole("radio", { name: "Monitor" })).toBeChecked();
  await expect(page.getByText("posts the address to #security with a Block button")).toBeVisible();
  await screenshot(page, "setup-mode");
  fake.addresses = [];
  await page.getByRole("button", { name: "Turn on Firewall" }).click();
  await expect(page).toHaveURL(/\/signal\/firewall$/u);
  await expect(page.getByRole("heading", { name: "Nothing caught yet" })).toBeVisible();
  await expect(page.getByText("Superlog is watching the access logs of acme-production.")).toBeVisible();
  await screenshot(page, "empty");
  expect(fake.writes).toEqual([
    { method: "PUT", path: "/firewall/targets", body: { targets: [{ integrationAccountId: awsAccount, arn: albArn("api") }] } },
    { method: "POST", path: "/firewall/turn-on", body: { mode: "monitor", slack: { integrationAccountId: slackAccount, channelId: "C02" } } },
  ]);
});

test("asks to update the stack of a connected account", async ({ page, context }) => {
  const fake = fakeFirewall({ setUp: false });
  fake.accounts = [{ integrationAccountId: awsAccount, provider: "aws", awsAccountId: "123456789012", name: "acme-production", status: "needs_update" }];
  await workspace(page, fake, { channels: ["incidents"] });
  let consoleUrl: string | null = null;
  await page.route(`**/api/integrations/aws/firewall/${awsAccount}/stack-update`, (route) => route.fulfill({ json: { command: "aws cloudformation update-stack --stack-name ResponderInvestigationAccess", consoleUrl } }));
  await context.route("https://eu-west-3.console.aws.amazon.com/**", (route) => route.fulfill({ body: "AWS" }));
  await page.goto("/signal/firewall/setup/permission");
  await expect(page.getByText("Update your stack to continue.")).toBeVisible();
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await expect(next).toBeDisabled();
  await screenshot(page, "setup-permission");
  // Without the stack's page there is a command to run.
  await page.getByRole("button", { name: "Update stack" }).click();
  await expect(page.getByText("aws cloudformation update-stack")).toBeVisible();
  consoleUrl = "https://eu-west-3.console.aws.amazon.com/cloudformation/home#/stacks/update";
  const popup = context.waitForEvent("page");
  await page.getByRole("button", { name: "Update stack" }).click();
  await expect(await popup).toHaveURL(/stacks\/update$/u);
  await expect(page.getByText("aws cloudformation update-stack")).toHaveCount(0);
  await expect(page.getByText("Waiting for the update")).toBeVisible();
  fake.accounts[0]!.status = "ready";
  await expect(page.getByRole("group", { name: "acme-production" }).getByText("Ready")).toBeVisible({ timeout: 10_000 });
  await next.click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  // Without #security, addresses go where findings go.
  await expect(page.getByText("posts the address to #incidents with a Block button")).toBeVisible();
});

const project = (id: string, name: string, state: "ready" | "no_requests" = "ready") =>
  ({ integrationAccountId: vercelAccount, provider: "vercel" as const, accountName: "Acme", arn: `vercel:prj_${id}`, kind: "vercel_project", name, location: "Vercel", state, selected: false });

test("sets up Firewall for a Vercel team", async ({ page }) => {
  const fake = fakeFirewall({ setUp: false, providers: ["aws", "vercel"] });
  fake.targets = [project("web", "acme-web"), project("docs", "acme-docs"), project("old", "acme-landing", "no_requests")];
  await workspace(page, fake);
  let started = "";
  await page.route("**/api/integrations/vercel/start**", (route) => {
    const url = new URL(route.request().url());
    started = `${url.pathname}${url.search}`;
    // Connected, but Vercel refused to create the drains.
    fake.accounts = [{ integrationAccountId: vercelAccount, provider: "vercel", awsAccountId: null, name: "Acme", status: "needs_drains" }];
    return route.fulfill({ status: 302, headers: { location: `${url.searchParams.get("returnTo")}?integration=vercel&status=connected` } });
  });
  let drainsFail = true;
  await page.route("**/api/telemetry/sources/vercel", (route) => {
    expect(route.request().postDataJSON()).toEqual({ integrationAccountId: vercelAccount });
    if (drainsFail) return route.fulfill({ status: 502, json: { error: "Vercel refused the drains. They need a Pro or Enterprise team." } });
    fake.accounts[0]!.status = "needs_token";
    return route.fulfill({ status: 201, json: {} });
  });

  await page.goto("/signal/firewall/setup/permission");
  await expect(page.getByText("blocks them with AWS WAF or Vercel Firewall")).toBeVisible();
  await expect(page.getByText("Connect where your app runs to continue.")).toBeVisible();
  await screenshot(page, "setup-choose");
  // AWS keeps its own page, and it can be left again.
  await page.getByRole("button", { name: "Connect AWS" }).click();
  await expect(page.getByRole("button", { name: "Launch stack in AWS" })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Connect Vercel" }).click();

  const team = page.getByRole("group", { name: "Acme", exact: true });
  await expect(team.getByRole("button", { name: "Create drains" })).toBeVisible();
  expect(started).toBe("/api/integrations/vercel/start?mode=drains&returnTo=%2Fsignal%2Ffirewall%2Fsetup%2Fpermission");
  await screenshot(page, "setup-vercel-drains");
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await expect(next).toBeDisabled();
  await team.getByRole("button", { name: "Create drains" }).click();
  await expect(page.getByRole("alert")).toHaveText("Vercel refused the drains. They need a Pro or Enterprise team.");
  drainsFail = false;
  await team.getByRole("button", { name: "Create drains" }).click();

  const token = team.getByLabel("Access token");
  await expect(token).toHaveAttribute("type", "password");
  await expect(team.getByText("can change anything in the team that its owner can")).toBeVisible();
  await token.fill("vcp_wrong");
  await team.getByRole("button", { name: "Save token" }).click();
  await expect(page.getByRole("alert")).toHaveText("Vercel refused this token. Check that its scope includes Acme and that it has not expired.");
  await screenshot(page, "setup-vercel-token");
  await token.fill(" vcp_works ");
  await team.getByRole("button", { name: "Save token" }).click();
  await expect(team.getByText("Ready")).toBeVisible();
  await expect(token).toHaveCount(0);
  await screenshot(page, "setup-vercel-ready");
  await next.click();

  await expect(page.getByText("Superlog adds one rule to the Vercel Firewall of each project.")).toBeVisible();
  await expect(page.getByText("AWS charges")).toHaveCount(0);
  await expect(page.getByText("2 selected")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /acme-landing/u })).toBeEnabled();
  await expect(page.getByText("turn on IP Address Visibility")).toBeVisible();
  await screenshot(page, "setup-vercel-protect");
  await page.getByRole("checkbox", { name: /acme-docs/u }).uncheck();
  await next.click();
  await page.getByRole("button", { name: "Turn on Firewall" }).click();
  await expect(page).toHaveURL(/\/signal\/firewall$/u);
  expect(fake.writes).toEqual([
    { method: "PUT", path: `/firewall/accounts/${vercelAccount}/token`, body: { token: "vcp_wrong" } },
    { method: "PUT", path: `/firewall/accounts/${vercelAccount}/token`, body: { token: "vcp_works" } },
    { method: "PUT", path: "/firewall/targets", body: { targets: [{ integrationAccountId: vercelAccount, arn: "vercel:prj_web" }] } },
    { method: "POST", path: "/firewall/turn-on", body: { mode: "monitor", slack: { integrationAccountId: slackAccount, channelId: "C02" } } },
  ]);
});

test("adds a Vercel team next to AWS, and replaces its token", async ({ page }) => {
  const fake = fakeFirewall({ providers: ["aws", "vercel"] });
  fake.accounts = [{ integrationAccountId: awsAccount, provider: "aws", awsAccountId: "123456789012", name: "acme-production", status: "ready" }];
  await workspace(page, fake);
  await page.goto("/signal/firewall/setup/permission?integration=vercel&status=error&reason=cancelled");
  await expect(page.getByRole("alert")).toHaveText("Could not connect Vercel. Try again (cancelled).");
  await expect(page.getByRole("button", { name: "Connect Vercel" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeEnabled();

  fake.accounts.push({ integrationAccountId: vercelAccount, provider: "vercel", awsAccountId: null, name: "Acme", status: "ready" });
  fake.targets.push(project("web", "acme-web"));
  await page.goto("/signal/firewall/setup/permission");
  const team = page.getByRole("group", { name: "Acme", exact: true });
  await expect(page.getByRole("button", { name: /^Connect /u })).toHaveCount(0);
  await team.getByRole("button", { name: "Replace token" }).click();
  await team.getByRole("button", { name: "Cancel" }).click();
  await team.getByRole("button", { name: "Replace token" }).click();
  await team.getByLabel("Access token").fill("vcp_works");
  await team.getByRole("button", { name: "Save token" }).click();
  await expect(team.getByLabel("Access token")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("Each load balancer and site needs access logs and AWS WAF turned on.")).toBeVisible();
  // What was chosen before stays, and nothing is added to it.
  await expect(page.getByText("2 selected")).toBeVisible();
  await page.getByRole("checkbox", { name: /acme-web/u }).check();
  await screenshot(page, "change-targets-both");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/signal\/firewall\/settings$/u);
  await expect(page.getByText("Superlog reads the access logs of acme-production and Acme.")).toBeVisible();
  await screenshot(page, "settings-both");

  // An expired token hides the team's projects from the list.
  fake.accounts[1]!.status = "needs_token";
  fake.targets.pop();
  await page.getByRole("button", { name: "Change what to protect" }).click();
  await expect(page.getByRole("alert")).toContainText("Superlog can't see acme-web right now, and saving would stop protecting it.");
  await page.getByRole("alert").getByRole("link", { name: "Check the permission of your accounts" }).click();
  await expect(team.getByLabel("Access token")).toBeVisible();
});

test("leaves setup to owners and admins", async ({ page }) => {
  const fake = fakeFirewall({ setUp: false });
  fake.firewall.canManage = false;
  await workspace(page, fake);
  await page.goto("/signal/firewall");
  await expect(page.getByText("Ask an owner or admin of this workspace to set up Firewall.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Launch stack in AWS" })).toHaveCount(0);
});

test("lists addresses that need a decision first, and blocks one", async ({ page }) => {
  const fake = fakeFirewall();
  await workspace(page, fake);
  fake.older = 23;
  await page.goto("/signal/firewall");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Need a decision", "Today", "Yesterday", "Friday, Dec 25"]);
  await expect(row(page, "198.51.100.61")).toContainText("Tried exploits412 attemptsNot decided12m ago");
  await expect(row(page, "203.0.113.24")).toContainText("Blocked by Maya22h left3:06 PM");
  await expect(page.getByText("Showing 8 of 31 addresses")).toBeVisible();
  await screenshot(page, "feed");
  await page.getByRole("button", { name: "Block 198.51.100.61" }).click();
  await expect(row(page, "198.51.100.61")).toContainText("Blocked by Ada Lovelace24h left");
  // Only undecided addresses have a button.
  await expect(page.getByRole("button", { name: /^Block /u })).toHaveCount(1);
  fake.failNextDecision = "The load balancer has no AWS WAF.";
  await page.getByRole("button", { name: "Block 192.0.2.144" }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not block 192.0.2.144. The load balancer has no AWS WAF.");
  expect(fake.writes.map((write) => write.path)).toEqual(["/firewall/addresses/a1/block", "/firewall/addresses/a2/block"]);
  await page.getByLabel("Search addresses").fill("10.0.0.1");
  await expect(page.getByRole("heading", { name: "No matching addresses" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await row(page, "203.0.113.24").click();
  await expect(page).toHaveURL(/\/signal\/firewall\/address\/a3$/u);
});

test("shows one address and what was decided about it", async ({ page }) => {
  const fake = fakeFirewall();
  await workspace(page, fake);
  await page.goto("/signal/firewall/address/a3");
  await expect(page.getByRole("heading", { level: 1, name: "203.0.113.24" })).toBeVisible();
  await expect(page.getByRole("img", { name: /^Refused requests per minute: 230 from this address/u })).toBeVisible();
  await expect(page.getByRole("complementary")).toContainText("Tomorrow, 3:06 PM");
  await expect(row(page, "POST /login")).toContainText("180401");
  await page.setViewportSize({ width: 1440, height: 1100 });
  await screenshot(page, "address");
  await page.getByRole("button", { name: "Unblock", exact: true }).click();
  await expect(page.getByRole("complementary")).toContainText("Unblocked");
  await expect(page.getByRole("button", { name: "Block", exact: true })).toBeVisible();
  fake.failNextDecision = "AWS did not answer.";
  await page.getByRole("button", { name: "Never block this address" }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not add this address to the never-block list. AWS did not answer.");
  await page.getByRole("button", { name: "Never block this address" }).click();
  await expect(page.getByRole("complementary")).toContainText("Never block");
  await expect(page.getByRole("button", { name: "Never block this address" })).toHaveCount(0);
  await page.goto("/signal/firewall/address/missing");
  await expect(page.getByText("Address not found.")).toBeVisible();
});

test("saves each setting as it changes", async ({ page }) => {
  const fake = fakeFirewall();
  fake.firewall.mode = "block";
  await workspace(page, fake);
  await page.goto("/signal/firewall");
  await page.getByRole("navigation", { name: "Firewall views" }).getByRole("link", { name: "Settings" }).click();
  await expect(page.getByLabel("Post to")).toHaveValue("security");
  await page.setViewportSize({ width: 1440, height: 1100 });
  await screenshot(page, "settings");
  await page.getByRole("radio", { name: "Monitor" }).click();
  await page.getByLabel("Block for").selectOption("72");
  await page.getByRole("switch", { name: "More requests than everyone" }).click();
  await page.getByRole("button", { name: "Remove 203.0.113.9" }).click();
  await page.getByRole("button", { name: "Add address" }).click();
  await page.getByLabel("Address to never block").fill("office");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter an IP address or a range, such as 203.0.113.0/24.");
  await page.getByLabel("Address to never block").fill("192.0.2.0/24");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect.poll(() => fake.writes.map((write) => write.body)).toEqual([
    { mode: "monitor" },
    { blockHours: 72 },
    { reasons: { exploits: true, errors: true, requests: false } },
    { neverBlock: ["198.51.100.10"] },
    { neverBlock: ["198.51.100.10", "192.0.2.0/24"] },
  ]);
  // A failed save undoes only its own change.
  fake.failNextSave = "AWS did not answer.";
  await page.getByRole("switch", { name: "Watch for bad addresses" }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not save. AWS did not answer.");
  await expect(page.getByRole("switch", { name: "Watch for bad addresses" })).toBeChecked();

  await page.getByRole("button", { name: "Change what to protect" }).click();
  await expect(page).toHaveURL(/\/signal\/firewall\/setup\/protect$/u);
  await expect(page.getByText("2 selected")).toBeVisible();
  await screenshot(page, "change-targets");
  await page.getByRole("checkbox", { name: /app\.acme\.dev/u }).uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/signal\/firewall\/settings$/u);
  await expect(page.getByText("app.acme.dev")).toHaveCount(0);
});

test("shows problems and a pause, and keeps settings read-only for members", async ({ page }) => {
  const fake = fakeFirewall();
  fake.firewall.canManage = false;
  fake.firewall.pausedUntil = "2026-12-28T18:20:00Z";
  fake.firewall.targets[1]!.problem = "It has no AWS WAF any more, so nothing can be blocked.";
  await workspace(page, fake);
  await page.goto("/signal/firewall/settings");
  await expect(page.getByText("Automatic blocking is paused until 6:20 PM.")).toBeVisible();
  await expect(page.getByText("app.acme.dev: It has no AWS WAF any more")).toBeVisible();
  await expect(page.getByLabel("Post to")).toHaveValue("security");
  await screenshot(page, "settings-member");
  for (const control of await page.locator(".signalSettingsPage").locator("button, select, input").all()) await expect(control).toBeDisabled();
  await page.goto("/signal/firewall");
  await expect(page.getByText("Automatic blocking is paused until 6:20 PM.")).toBeVisible();
  // Every member can decide.
  await expect(page.getByRole("button", { name: "Block 192.0.2.144" })).toBeEnabled();
});

test("fits a phone", async ({ page }) => {
  await workspace(page, fakeFirewall());
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/signal/firewall", "/signal/firewall/settings", "/signal/firewall/address/a3", "/signal/firewall/setup/protect"]) {
    await page.goto(path);
    await expect(page.locator(".signal").getByRole("link").first()).toBeVisible();
    await screenshot(page, `mobile-${path.split("/").at(-1)}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
});
