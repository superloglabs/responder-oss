import { describe, expect, it, vi } from "vitest";
import { createEmailNotificationRoutes } from "./email-notification-routes.js";
import type { ActiveTenantResult } from "./tenant.js";

function dependencies(role = "owner") {
  return {
    tenant: vi.fn(async (): Promise<ActiveTenantResult> => ({
      ok: true, organizationId: "org-1", role, user: { email: "ash@example.com", id: "user-1", name: "Ash" },
    })),
    settings: vi.fn(async () => ({ alerts: true, errorIssues: false })),
    save: vi.fn(async () => ({ alerts: true, errorIssues: true })),
    optedOut: vi.fn(async () => false),
    setOptedOut: vi.fn(async () => undefined),
    organizationName: vi.fn(async () => "Acme"),
    verify: vi.fn((token: string) => token === "good" ? { organizationId: "org-1", userId: "user-2" } : null),
  };
}

function put(deps: ReturnType<typeof dependencies>, body: unknown) {
  return createEmailNotificationRoutes(deps).request("/", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
}

describe("email notification settings", () => {
  it("shows the workspace's switches and whether the member gets the emails", async () => {
    const deps = dependencies("member");
    const response = await createEmailNotificationRoutes(deps).request("/");

    expect(await response.json()).toEqual({ alerts: true, canEdit: false, errorIssues: false, receive: true });
  });

  it("lets administrators change the workspace's switches", async () => {
    const deps = dependencies();
    const response = await put(deps, { errorIssues: true });

    expect(response.status).toBe(200);
    expect(deps.save).toHaveBeenCalledWith("org-1", { errorIssues: true });
  });

  it("lets a member stop their own copy but not change the workspace's", async () => {
    const deps = dependencies("member");

    expect((await put(deps, { receive: false })).status).toBe(200);
    expect(deps.setOptedOut).toHaveBeenCalledWith("org-1", "user-1", true);

    expect((await put(deps, { alerts: false })).status).toBe(403);
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("refuses an empty change", async () => {
    expect((await put(dependencies(), {})).status).toBe(400);
  });
});

describe("unsubscribe link", () => {
  it("asks before stopping, so mail scanners opening the link change nothing", async () => {
    const deps = dependencies();
    const response = await createEmailNotificationRoutes(deps).request("/unsubscribe?token=good");

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Stop notification emails?");
    expect(response.headers.get("cache-control")).toBe("no-store");
    // A signed-in member's button POST must carry a real Origin.
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    expect(deps.setOptedOut).not.toHaveBeenCalled();
  });

  it("stops the emails from the button and from one-click unsubscribe", async () => {
    const deps = dependencies();
    const routes = createEmailNotificationRoutes(deps);

    const button = await routes.request("/unsubscribe", {
      body: new URLSearchParams({ token: "good" }),
      method: "POST",
    });
    const oneClick = await routes.request("/unsubscribe?token=good", {
      body: new URLSearchParams({ "List-Unsubscribe": "One-Click" }),
      method: "POST",
    });

    expect(button.status).toBe(200);
    expect(oneClick.status).toBe(200);
    expect(await oneClick.text()).toContain("Emails stopped");
    expect(deps.setOptedOut).toHaveBeenCalledTimes(2);
    expect(deps.setOptedOut).toHaveBeenCalledWith("org-1", "user-2", true);
  });

  it("refuses a bad token", async () => {
    const deps = dependencies();
    const routes = createEmailNotificationRoutes(deps);

    expect((await routes.request("/unsubscribe?token=bad")).status).toBe(400);
    expect((await routes.request("/unsubscribe?token=bad", { method: "POST" })).status).toBe(400);
    expect(deps.setOptedOut).not.toHaveBeenCalled();
  });
});
