import { expect, test, type Page } from "@playwright/test";

const now = new Date().toISOString();
const organization = { id: "11111111-1111-4111-8111-111111111111", name: "Acme", slug: "acme", createdAt: now, logo: null, metadata: null };
const userId = "22222222-2222-4222-8222-222222222222";

// A workspace that was just created, with the server's part of choosing a
// product and finishing setup.
async function newWorkspace(page: Page, start: string[] = ["onboarding"]) {
  const state = { capabilities: start, chosen: [] as string[], trial: start.includes("telemetry") };
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/auth/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith("/get-session") ? {
      session: { id: "session-id", userId, activeOrganizationId: organization.id, token: "session-token", expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: now, updatedAt: now },
      user: { id: userId, name: "Ada Lovelace", email: "ada@example.com", emailVerified: true, image: null, createdAt: now, updatedAt: now },
    } : path.endsWith("/organization/list") ? [organization]
      : path.endsWith("/organization/get-full-organization") ? { ...organization, invitations: [], members: [] } : null });
  });
  await page.route("**/api/context", (route) =>
    route.fulfill({ json: { capabilities: state.capabilities, products: ["signal", "telemetry"] } }));
  await page.route("**/api/legacy-account-redirect", (route) => route.fulfill({ json: { redirect: false } }));
  await page.route("**/api/telemetry/archive", (route) => route.fulfill({ status: 404, json: { error: "Not found" } }));
  await page.route("**/api/workspace/products", (route) => {
    const { product } = route.request().postDataJSON() as { product: "signal" | "telemetry" };
    state.chosen.push(product);
    const granted = product === "signal" ? ["signal"] : ["telemetry_payg", "telemetry", "dashboards", "alerts"];
    state.capabilities = [...new Set([...state.capabilities, ...granted])];
    return route.fulfill({ json: { on: true } });
  });
  return state;
}

test("a new workspace chooses Signal or Telemetry before anything else", async ({ page }) => {
  await newWorkspace(page);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/onboarding\/product$/u);
  await expect(page.getByRole("button", { name: "Set up Signal" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up Telemetry" })).toBeVisible();
});

test("choosing Signal opens its setup without Telemetry", async ({ page }) => {
  const state = await newWorkspace(page);
  await page.goto("/onboarding/product");
  await page.getByRole("button", { name: "Set up Signal" }).click();
  await expect(page).toHaveURL(/\/signal\/setup/u);
  expect(state.chosen).toEqual(["signal"]);
  expect(state.capabilities).not.toContain("telemetry");
});

test("choosing Telemetry opens its setup without Signal", async ({ page }) => {
  const state = await newWorkspace(page);
  await page.goto("/onboarding/product");
  await page.getByRole("button", { name: "Set up Telemetry" }).click();
  await expect(page).toHaveURL(/\/onboarding\/telemetry/u);
  await expect(page.getByRole("heading", { name: "Where is your telemetry today?" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Datadog/u })).toBeChecked();
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link")).toHaveText(["Setup", "Settings"]);
  expect(state.chosen).toEqual(["telemetry"]);
  expect(state.capabilities).not.toContain("signal");
});
