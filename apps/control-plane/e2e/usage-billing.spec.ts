import { expect, test, type Page } from "@playwright/test";

const organization = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Acme",
  slug: "acme-workspace-id",
  createdAt: new Date().toISOString(),
  logo: null,
  metadata: null,
};

const plans = [
  { id: "responder_plan_pro", included: 100, machineHours: 50, name: "Pro", price: 100 },
  { id: "responder_plan_team", included: 200, machineHours: 500, name: "Team", price: 200 },
];

function machineHours(remaining: number) {
  return { granted: 2, nextResetAt: null, overageAllowed: false, remaining, usage: 2 - remaining };
}

// A workspace on the free plan from before machine hours, unless the
// overrides give it machine hours.
function billing(overrides: {
  machineHours?: ReturnType<typeof machineHours>;
  payAsYouGo?: boolean;
  remaining?: number;
  usageBased: boolean;
}) {
  const remaining = overrides.remaining ?? 12.5;
  const allowance = overrides.machineHours ? 5 : 20;
  return {
    automations: {
      allowance,
      breakdown: { inference: 5.25, sandbox: 2.25 },
      cancelsAtPeriodEnd: false,
      configured: true,
      creditOverageAllowed: false,
      enabled: true,
      machineHours: overrides.machineHours ?? null,
      nextResetAt: null,
      paid: false,
      planId: overrides.machineHours ? "responder_plan_free" : "responder_automations_free",
      planName: "Free",
      planPrice: 0,
      plans,
      remaining,
      sandboxTimeBilled: !overrides.machineHours,
      scheduledPlanId: null,
      scheduledPlanName: null,
      usage: Math.max(0, allowance - remaining),
    },
    configured: true,
    enabled: true,
    included: 50,
    nextResetAt: null,
    overagePrice: 1.5,
    payAsYouGo: overrides.payAsYouGo ?? false,
    remaining: 50,
    usage: 0,
    usageBased: overrides.usageBased,
  };
}

async function mockWorkspace(page: Page, summary: ReturnType<typeof billing>) {
  await page.route("**/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/get-session")) {
      await route.fulfill({
        json: {
          session: {
            id: "session-id",
            userId: "22222222-2222-4222-8222-222222222222",
            activeOrganizationId: organization.id,
            token: "session-token",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          user: {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Ada Lovelace",
            email: "ada@example.com",
            emailVerified: true,
            image: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        },
      });
    } else if (path.endsWith("/organization/list")) {
      await route.fulfill({ json: [organization] });
    } else if (path.endsWith("/organization/get-full-organization")) {
      await route.fulfill({ json: organization });
    } else {
      await route.fulfill({ json: null });
    }
  });
  await page.route("**/api/context", (route) =>
    route.fulfill({
      json: {
        capabilities: summary.usageBased
          ? ["automations", "simplified_navigation"]
          : ["automations"],
      },
    }));
  await page.route("**/api/legacy-account-redirect", (route) =>
    route.fulfill({ json: { redirect: false } }),
  );
  await page.route("**/api/integrations", (route) => route.fulfill({ json: { integrations: [] } }));
  await page.route("**/api/automations", (route) => route.fulfill({ json: { automations: [] } }));
  await page.route("**/api/billing", (route) => route.fulfill({ json: summary }));
  await page.route("**/api/billing/usage?**", (route) => route.fulfill({ json: usageHistory }));
}

const usageHistory = {
  days: ["2026-10-07", "2026-10-08", "2026-10-09"],
  points: [
    { aiCharge: 1.5, day: "2026-10-08", machineHours: 3, source: "automation-1" },
    { aiCharge: 2.25, day: "2026-10-09", machineHours: 0.5, source: "tag_mode" },
    { aiCharge: 0.5, day: "2026-10-09", machineHours: 0, source: "pull_requests" },
  ],
  sources: {
    "automation-1": { automationId: "automation-1", kind: "automation", name: "Sentry triage" },
    pull_requests: { kind: "pull_requests" },
    tag_mode: { kind: "tag_mode" },
  },
};

test("shows only the usage allowance to a usage-billed workspace", async ({ page }) => {
  await mockWorkspace(page, billing({ usageBased: true }));
  await page.goto("/settings/billing");

  const section = page.getByRole("region", { name: "Automations" });
  await expect(section.getByText("$20 of usage a month")).toBeVisible();
  await expect(section.getByRole("meter", { name: "Usage credit used" })).toHaveAttribute("aria-valuetext", "$7.50 of $20.00");
  await expect(section.getByText(/\$5\.25 on AI models, \$2\.25 on machine time/u)).toBeVisible();
  await expect(section.getByRole("meter", { name: "Investigations used" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /upgrade|turn on/iu })).toHaveCount(0);
});

test("shows usage credit and machine hours on plans that include machine hours", async ({ page }) => {
  await mockWorkspace(page, billing({
    machineHours: machineHours(1.5),
    remaining: 4,
    usageBased: true,
  }));
  await page.goto("/settings/billing");

  const section = page.getByRole("region", { name: "Automations" });
  await expect(section.getByText("$5 of usage credit once and 2 machine hours a month")).toBeVisible();
  await expect(section.getByRole("meter", { name: "Usage credit used" })).toHaveAttribute("aria-valuetext", "$1.00 of $5.00");
  await expect(section.getByRole("meter", { name: "Machine hours used" })).toHaveAttribute("aria-valuetext", "0.5 of 2 h");
  await expect(page.getByRole("button", { name: /upgrade/iu })).toHaveCount(0);
});

test("lets a paid plan be cancelled but not bought", async ({ page }) => {
  const summary = billing({ machineHours: machineHours(1.5), payAsYouGo: true, usageBased: true });
  Object.assign(summary.automations, { paid: true, planId: "responder_plan_pro", planName: "Pro", planPrice: 100 });
  await mockWorkspace(page, summary);
  const requested: unknown[] = [];
  await page.route("**/api/billing/automations/plan", async (route) => {
    const { planId } = route.request().postDataJSON() as { planId?: unknown };
    requested.push(planId);
    summary.automations.cancelsAtPeriodEnd = planId === "free";
    await route.fulfill({ json: { url: null } });
  });
  await page.goto("/settings/billing#plans");
  // The cookie banner covers part of the page.
  await page.getByRole("button", { exact: true, name: "Reject All" }).click();

  const section = page.getByRole("region", { name: "Automations" });
  await expect(section.getByText("$100 / month · $100 of usage credit and 50 machine hours")).toBeVisible();
  await expect(page.getByRole("button", { name: /upgrade|change plan/iu })).toHaveCount(0);
  await expect(section.getByText(/no longer sold/u)).toBeVisible();

  await section.getByRole("button", { name: "Cancel plan" }).click();
  expect(requested).toEqual([]);
  await section.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(section.getByText("Keep Automations Pro")).toBeVisible();
  await section.getByRole("button", { name: "Keep plan" }).click();
  await expect(section.getByRole("button", { name: "Cancel plan" })).toBeVisible();
  expect(requested).toEqual(["free", "resume"]);
});

test("warns a workspace when its machine hours are used up", async ({ page }) => {
  await mockWorkspace(page, billing({ machineHours: machineHours(0), usageBased: true }));
  await page.goto("/automations");

  await expect(page.getByRole("status").filter({ hasText: "Machine hours used up" })).toBeVisible();
});

test("shows the card and invoices of a workspace that pays for automations", async ({ page }) => {
  await mockWorkspace(page, billing({ payAsYouGo: true, usageBased: true }));
  await page.route("**/api/billing/account", (route) => route.fulfill({
    json: {
      account: {
        card: { brand: "visa", last4: "4242" },
        email: "ada@example.com",
        invoices: [{ createdAt: Date.now(), currency: "usd", id: "in_1", product: "Automations Pro", status: "paid", total: 100, url: null }],
      },
      billingEnabled: true,
      canManage: true,
    },
  }));
  let portalOpened = false;
  await page.route("**/api/billing/portal", async (route) => {
    portalOpened = true;
    await route.fulfill({ json: { url: "/settings/billing?status=portal" } });
  });
  await page.goto("/settings/billing");
  // The cookie banner covers part of the page.
  await page.getByRole("button", { exact: true, name: "Reject All" }).click();

  const payment = page.getByRole("region", { name: "Payment" });
  await expect(payment.getByText("Automations Pro")).toBeVisible();
  await payment.getByRole("button", { name: "Manage" }).click();
  await expect.poll(() => portalOpened).toBe(true);
});

test("shows no payment section before a workspace with only automations pays", async ({ page }) => {
  await mockWorkspace(page, billing({ usageBased: true }));
  await page.route("**/api/billing/account", (route) => route.fulfill({
    json: { account: { card: null, email: null, invoices: [] }, billingEnabled: true, canManage: true },
  }));
  await page.goto("/settings/billing");

  await expect(page.getByRole("region", { name: "Automations" }).getByRole("meter").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Payment" })).toHaveCount(0);
});

test("keeps investigation credits for other workspaces", async ({ page }) => {
  await mockWorkspace(page, billing({ usageBased: false }));
  await page.goto("/settings/billing");

  const section = page.getByRole("region", { name: "Automations" });
  await expect(section.getByRole("meter", { name: "Investigations used" })).toHaveAttribute("aria-valuetext", "0 of 50");
  await expect(section.getByText("Pay as you go for investigations")).toBeVisible();
  await expect(section.getByRole("button", { name: "Turn on" })).toBeVisible();
});

test("warns a usage-billed workspace when its allowance is used", async ({ page }) => {
  await mockWorkspace(page, billing({ remaining: 0, usageBased: true }));
  await page.goto("/automations");

  await expect(page.getByRole("status").filter({ hasText: "Usage limit reached" })).toBeVisible();
  await expect(page.getByRole("link", { name: "See usage" })).toHaveAttribute("href", "/settings/billing");
});

test("points to model settings when only the usage credit is used up", async ({ page }) => {
  await mockWorkspace(page, billing({ machineHours: machineHours(1.5), remaining: 0, usageBased: true }));
  await page.goto("/automations");

  await expect(page.getByRole("status").filter({ hasText: "Usage credit used up" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add your own model" })).toHaveAttribute("href", "/settings/models");
});

test("shows no banner while a paid plan bills usage past its allowance", async ({ page }) => {
  const summary = billing({ remaining: 0, usageBased: true });
  summary.automations.creditOverageAllowed = true;
  await mockWorkspace(page, summary);
  const billingLoaded = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/billing"
  );
  await page.goto("/automations");
  await billingLoaded;

  await expect(page.getByRole("heading", { name: "Automations" }).first()).toBeVisible();
  await expect(page.locator(".billingBanner")).toHaveCount(0);
});

test("charts usage by automation and tag mode", async ({ page }) => {
  await mockWorkspace(page, billing({ usageBased: true }));
  await page.goto("/settings/billing");
  // The cookie banner covers part of the page.
  await page.getByRole("button", { exact: true, name: "Reject All" }).click();

  await expect(page.getByRole("group", { name: "Usage by source" })).toBeVisible();
  const legend = page.locator(".usageChart__legend");
  await expect(legend.getByRole("listitem")).toHaveText(["Sentry triage3 h", "Tag mode0.5 h"]);

  await page.getByRole("radio", { name: "AI usage" }).click();
  await expect(legend.getByRole("listitem")).toHaveText(["Sentry triage$1.50", "Tag mode$2.25", "Pull requests$0.50"]);

  await page.locator(".usageChart__column").nth(2).hover();
  await expect(page.locator(".usageChart__tooltip")).toContainText("Tag mode$2.25");

  await page.getByRole("radio", { name: "AI usage" }).press("ArrowLeft");
  await expect(page.getByRole("radio", { name: "Machine hours" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Machine hours" })).toBeFocused();
});

test("keeps the usage range controls when a range cannot be loaded", async ({ page }) => {
  await mockWorkspace(page, billing({ usageBased: true }));
  await page.route("**/api/billing/usage?**", (route) =>
    new URL(route.request().url()).searchParams.get("days") === "30"
      ? route.fulfill({ json: { error: "Usage is unavailable." }, status: 502 })
      : route.fulfill({ json: usageHistory }));
  await page.goto("/settings/billing");
  await page.getByRole("button", { exact: true, name: "Reject All" }).click();

  const usage = page.getByRole("group", { name: "Usage by source" });
  await expect(usage.getByRole("alert")).toBeVisible();
  await usage.getByRole("radio", { name: /7/u }).click();
  await expect(usage.locator(".usageChart__legend")).toBeVisible();
  await expect(usage.getByRole("alert")).toHaveCount(0);
});

test("fits usage with a cost on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 320 });
  await mockWorkspace(page, {
    ...billing({ payAsYouGo: true, usageBased: false }),
    included: 1050,
    remaining: 0,
    usage: 1060,
  });
  await page.goto("/settings/billing");

  const row = page.getByRole("listitem").filter({ hasText: "Investigations" });
  await expect(row).toContainText("1,060 of 1,050$15.00");
  const cut = await row.evaluate((element) =>
    [element, ...element.children].filter((part) => part.scrollWidth > part.clientWidth).length);
  expect(cut).toBe(0);
});
