import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchShieldSetupState = vi.hoisted(() => vi.fn());
vi.mock("./shield-api", () => ({ fetchShieldSetupState }));

import {
  loadShieldSetupState,
  publishShieldSetupComplete,
  resetShieldSetupState,
  shieldSetupStateFor,
  subscribeShieldSetupState,
} from "./setup-state";

describe("Shield setup state", () => {
  beforeEach(() => {
    resetShieldSetupState();
    fetchShieldSetupState.mockReset();
  });

  it("is incomplete until a policy is saved, even when events have arrived", async () => {
    fetchShieldSetupState.mockResolvedValueOnce({ setupComplete: false, hasReceivedEvents: true });
    await loadShieldSetupState("org-a");
    expect(shieldSetupStateFor("org-a")).toBe("incomplete");
  });

  it("is complete when the workspace saved a policy", async () => {
    fetchShieldSetupState.mockResolvedValueOnce({ setupComplete: true, hasReceivedEvents: false });
    await loadShieldSetupState("org-a");
    expect(shieldSetupStateFor("org-a")).toBe("complete");
  });

  it("is unknown when the lookup fails", async () => {
    fetchShieldSetupState.mockRejectedValueOnce(new Error("unavailable"));
    await loadShieldSetupState("org-a");
    expect(shieldSetupStateFor("org-a")).toBe("unknown");
  });

  it("keeps each workspace's state when a late load for another workspace finishes", async () => {
    let finish: (value: unknown) => void = () => undefined;
    fetchShieldSetupState.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const loadingA = loadShieldSetupState("org-a");
    publishShieldSetupComplete("org-b", true);
    finish({ setupComplete: false, hasReceivedEvents: false });
    await loadingA;
    expect(shieldSetupStateFor("org-b")).toBe("complete");
    expect(shieldSetupStateFor("org-a")).toBe("incomplete");
  });

  it("ignores a load that finishes after newer state was published for the same workspace", async () => {
    let finish: (value: unknown) => void = () => undefined;
    fetchShieldSetupState.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const loading = loadShieldSetupState("org-a");
    publishShieldSetupComplete("org-a", true);
    finish({ setupComplete: false, hasReceivedEvents: true });
    await loading;
    expect(shieldSetupStateFor("org-a")).toBe("complete");
  });

  it("drops a load that was pending when the state was reset", async () => {
    let finish: (value: unknown) => void = () => undefined;
    fetchShieldSetupState.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const stale = loadShieldSetupState("org-a");
    resetShieldSetupState();
    let finishFresh: (value: unknown) => void = () => undefined;
    fetchShieldSetupState.mockReturnValueOnce(new Promise((resolve) => { finishFresh = resolve; }));
    const fresh = loadShieldSetupState("org-a");
    expect(fresh).not.toBe(stale);
    finish({ setupComplete: false, hasReceivedEvents: false });
    await stale;
    finishFresh({ setupComplete: true, hasReceivedEvents: true });
    await fresh;
    expect(shieldSetupStateFor("org-a")).toBe("complete");
  });

  it("tells subscribers when the state is reset", () => {
    publishShieldSetupComplete("org-a", true);
    const listener = vi.fn();
    const unsubscribe = subscribeShieldSetupState(listener);
    resetShieldSetupState();
    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(shieldSetupStateFor("org-a")).toBeNull();
  });
});
