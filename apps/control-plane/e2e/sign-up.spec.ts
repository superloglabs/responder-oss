import { expect, test, type Page } from "@playwright/test";

const turnstileScript = "https://challenges.cloudflare.com/turnstile/**";

// The sign-in page with an address that has no account, and the bodies of
// the sign-up requests it sends.
async function signUpPage(page: Page, siteKey?: string) {
  const requests: Array<Record<string, unknown>> = [];
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/auth/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/sign-in/lookup")) {
      return route.fulfill({ json: { method: "new", ...(siteKey ? { turnstileSiteKey: siteKey } : {}) } });
    }
    if (path.endsWith("/sign-up/email-link")) {
      requests.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { status: true } });
    }
    return route.fulfill({ json: null });
  });
  await page.goto("/app");
  await page.getByLabel("Email", { exact: true }).fill("ada@example.com");
  return requests;
}

// Stands in for Cloudflare's script: each widget gives a new token.
const fakeTurnstile = `
  let count = 0;
  window.turnstile = {
    remove() {},
    render(container, options) {
      count += 1;
      const token = options.sitekey + "-token-" + count;
      setTimeout(() => options.callback(token));
      return "widget-" + count;
    },
  };
`;

test("signs up with a Turnstile token, and a new one for each link", async ({ page }) => {
  await page.route(turnstileScript, (route) => route.fulfill({ body: fakeTurnstile, contentType: "text/javascript" }));
  await page.clock.install();
  const requests = await signUpPage(page, "site");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.clock.runFor(1000);
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  for (let second = 0; second < 31; second += 1) await page.clock.runFor(1000);
  await page.getByRole("button", { name: "Resend link" }).click();
  await page.clock.runFor(1000);
  await expect.poll(() => requests.map((request) => request.turnstileToken)).toEqual(["site-token-1", "site-token-2"]);
});

test("explains a blocked Turnstile script and tries again", async ({ page }) => {
  await page.route(turnstileScript, (route) => route.abort());
  const requests = await signUpPage(page, "site");
  const submit = page.getByRole("button", { name: "Continue", exact: true });
  await submit.click();
  await expect(page.getByText("Turn off any ad blocker for this page and try again.")).toBeVisible();
  expect(requests).toEqual([]);
  await page.unroute(turnstileScript);
  await page.route(turnstileScript, (route) => route.fulfill({ body: fakeTurnstile, contentType: "text/javascript" }));
  await submit.click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(requests).toHaveLength(1);
});

test("signs up without the check where Turnstile is off", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).hostname === "challenges.cloudflare.com") scripts.push(request.url()); });
  const requests = await signUpPage(page);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(requests[0]).not.toHaveProperty("turnstileToken");
  expect(scripts).toEqual([]);
});
