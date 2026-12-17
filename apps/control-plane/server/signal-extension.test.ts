import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionConfig } from "./extensions.js";
import { workspaceHasSignalPlan } from "./signal-extension.js";

const config: ExtensionConfig = {
  origin: "http://signal.internal:3100",
  pathPrefix: "/api/signal",
  slackActionPrefix: null,
  token: "extension-token",
};
const caller = { organizationId: "15151515-1515-4515-8515-151515151515", role: "admin", userId: "21212121-2121-4121-8121-212121212121" };

function billing(overrides: Record<string, unknown>) {
  return Response.json({ enabled: true, included: 0, plan: null, remaining: 0, used: 0, ...overrides });
}

describe("workspaceHasSignalPlan", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is true for a Signal plan or findings granted by hand", async () => {
    const fetchMock = vi.fn(async () => billing({ included: 100, plan: { id: "signal_max", name: "Max", price: 200 } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await workspaceHasSignalPlan(caller, config)).toBe(true);
    const [target, init] = fetchMock.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(target.href).toBe("http://signal.internal:3100/api/signal/billing");
    expect(init.headers).toMatchObject({
      authorization: "Bearer extension-token",
      "x-responder-member-role": "admin",
      "x-responder-organization-id": caller.organizationId,
      "x-responder-user-id": caller.userId,
    });

    vi.stubGlobal("fetch", vi.fn(async () => billing({ included: 20 })));
    expect(await workspaceHasSignalPlan(caller, config)).toBe(true);
  });

  it("is false without a plan or grant, without billing, or without Signal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => billing({})));
    expect(await workspaceHasSignalPlan(caller, config)).toBe(false);

    vi.stubGlobal("fetch", vi.fn(async () => billing({ enabled: false, included: 50 })));
    expect(await workspaceHasSignalPlan(caller, config)).toBe(false);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Signal is not available." }, { status: 403 })));
    expect(await workspaceHasSignalPlan(caller, config)).toBe(false);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await workspaceHasSignalPlan(caller, null)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws when Signal fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("upstream", { status: 500 })));
    await expect(workspaceHasSignalPlan(caller, config)).rejects.toThrow("Signal answered 500");
  });
});
