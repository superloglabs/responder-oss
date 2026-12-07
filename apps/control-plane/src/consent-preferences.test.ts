import { describe, expect, it, vi } from "vitest";
import { createConsentPreferences } from "./consent-preferences";

describe("consent preferences", () => {
  it("loads the consent manager once, however often it is asked", async () => {
    const load = vi.fn(async () => undefined);
    const preferences = createConsentPreferences(load);

    await Promise.all([preferences.load(), preferences.load()]);

    expect(load).toHaveBeenCalledOnce();
  });

  it("opens the dialog at once when the consent manager has loaded", () => {
    const preferences = createConsentPreferences(async () => undefined);
    const open = vi.fn();
    preferences.register(open);

    preferences.open();

    expect(open).toHaveBeenCalledOnce();
  });

  it("loads the consent manager on a click before it has loaded, then opens the dialog", async () => {
    const preferences = createConsentPreferences(async () => {
      // Mounting the consent manager registers its dialog.
      preferences.register(open);
    });
    const open = vi.fn();

    preferences.open();
    await preferences.load();

    expect(open).toHaveBeenCalledOnce();
  });

  it("stops opening a dialog that was removed", () => {
    const preferences = createConsentPreferences(async () => undefined);
    const open = vi.fn();
    const unregister = preferences.register(open);

    unregister();
    preferences.open();

    expect(open).not.toHaveBeenCalled();
  });
});
