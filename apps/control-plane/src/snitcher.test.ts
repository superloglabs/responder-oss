import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let snitcher: typeof import("./snitcher");

interface FakeScript {
  async?: boolean;
  id?: string;
  src?: string;
  attributes: Record<string, string>;
  setAttribute(name: string, value: string): void;
}

function stubBrowser(pathname: string) {
  const appended: FakeScript[] = [];
  const window: { location: { pathname: string }; Snitcher?: unknown } = {
    location: { pathname },
  };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", {
    createElement: () => {
      const script: FakeScript = {
        attributes: {},
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
      };
      return script;
    },
    getElementById: (id: string) =>
      appended.find((script) => script.id === id) ?? null,
    head: { appendChild: (script: FakeScript) => appended.push(script) },
  });
  return { appended, window };
}

function runLoader() {
  const [script] = snitcher.snitcherScripts();
  script?.onLoad?.({
    consents: {} as never,
    elementId: "snitcher",
    hasConsent: true,
    id: "snitcher",
  });
}

beforeEach(async () => {
  vi.resetModules();
  snitcher = await import("./snitcher");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("snitcherProfileId", () => {
  it("is disabled when the profile id is absent", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", "");

    expect(snitcher.snitcherProfileId()).toBeNull();
  });

  it("trims and validates a configured profile id", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", " abc123XYZ ");

    expect(snitcher.snitcherProfileId()).toBe("abc123XYZ");
  });

  it("accepts tracking script ids with an underscore", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", "ts_abc123");

    expect(snitcher.snitcherProfileId()).toBe("ts_abc123");
  });

  it("rejects malformed profile ids", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", 'abc"><script>');

    expect(snitcher.snitcherProfileId()).toBeNull();
  });
});

describe("snitcherScripts", () => {
  it("is empty when the tracker is not configured", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", "");

    expect(snitcher.snitcherScripts()).toEqual([]);
  });

  it("loads the tracker only with marketing consent", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", "abc123XYZ");

    expect(snitcher.snitcherScripts()).toEqual([
      expect.objectContaining({
        callbackOnly: true,
        category: "marketing",
        id: "snitcher",
      }),
    ]);
  });

  it("starts the tracker on a public page", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", "abc123XYZ");
    const { appended, window } = stubBrowser("/blog/");

    runLoader();

    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      async: true,
      id: "__radar__",
      src: "https://cdn.snitcher.com/releases/latest/radar.min.js",
    });
    expect(JSON.parse(appended[0]?.attributes["data-settings"] ?? "")).toEqual(
      {
        apiEndpoint: "https://radar.snitcher.com",
        cdn: "cdn.snitcher.com",
        features: {
          clickTracking: false,
          downloadTracking: false,
          formTracking: false,
        },
        namespace: "Snitcher",
        profileId: "abc123XYZ",
      },
    );
    // The visitor consented, so the tracker may keep their identity.
    expect([...(window.Snitcher as unknown[][])]).toEqual([["giveCookieConsent"]]);
  });

  it("does not start the tracker inside the application", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", "abc123XYZ");
    const { appended, window } = stubBrowser("/app/settings");

    runLoader();

    expect(appended).toEqual([]);
    expect(window.Snitcher).toBeUndefined();
  });

  it("starts the tracker once", () => {
    vi.stubEnv("VITE_SNITCHER_PROFILE_ID", "abc123XYZ");
    const { appended } = stubBrowser("/");

    runLoader();
    runLoader();

    expect(appended).toHaveLength(1);
  });
});

describe("forgetSnitcherVisitor", () => {
  function stubStorage(cookie: string) {
    const items = new Map([
      ["snitcher_device_id", "device"],
      ["snitcher_session", "session"],
      ["c15t", "consent"],
    ]);
    const localStorage = {
      removeItem: (key: string) => items.delete(key),
    };
    for (const key of items.keys()) {
      Object.defineProperty(localStorage, key, {
        enumerable: true,
        get: () => items.get(key),
      });
    }
    const writes: string[] = [];
    const document = {
      get cookie() {
        return cookie;
      },
      set cookie(value: string) {
        writes.push(value);
      },
    };
    vi.stubGlobal("document", document);
    return { items, localStorage, writes };
  }

  it("clears stored identity when the tracker never started", () => {
    const { items, localStorage, writes } = stubStorage(
      "c15t=c.marketing:1; snitcher_device_id=device",
    );
    vi.stubGlobal("window", {
      localStorage,
      location: { hostname: "www.example.com" },
    });

    snitcher.forgetSnitcherVisitor();

    expect([...items.keys()]).toEqual(["c15t"]);
    expect(writes).toEqual([
      "snitcher_device_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/",
      "snitcher_device_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=www.example.com",
      "snitcher_device_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=example.com",
    ]);
  });

  it("asks a running tracker to clear the visitor identity", () => {
    const { items, localStorage, writes } = stubStorage(
      "snitcher_device_id=device",
    );
    const denyCookieConsent = vi.fn();
    vi.stubGlobal("window", {
      localStorage,
      location: { hostname: "example.com" },
      Snitcher: { denyCookieConsent },
    });

    snitcher.forgetSnitcherVisitor();

    expect(denyCookieConsent).toHaveBeenCalledOnce();
    expect([...items.keys()]).toEqual(["c15t"]);
    expect(writes).toEqual([
      "snitcher_device_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/",
      "snitcher_device_id=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=example.com",
    ]);
  });
});
