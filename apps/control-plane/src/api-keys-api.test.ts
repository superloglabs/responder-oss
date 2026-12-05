import { describe, expect, it } from "vitest";
import { apiKeyExpired, apiKeyExpiry, apiKeyScopeLabel, apiKeyUsage } from "./api-keys-api";

const createdBy = { email: "ash@example.com", id: "user", name: "Ash" };
const now = new Date("2026-10-02T12:00:00.000Z");

describe("API key usage", () => {
  it("names the member the key acts as and when it was last used", () => {
    expect(apiKeyUsage({ createdBy, lastUsedAt: null }, now)).toBe("Acts as Ash · Never used");
    expect(apiKeyUsage({ createdBy, lastUsedAt: "2026-10-02T11:59:30.000Z" }, now)).toBe("Acts as Ash · Used just now");
    expect(apiKeyUsage({ createdBy, lastUsedAt: "2026-10-02T11:15:00.000Z" }, now)).toBe("Acts as Ash · Used 45 minutes ago");
    expect(apiKeyUsage({ createdBy, lastUsedAt: "2026-10-02T11:00:00.000Z" }, now)).toBe("Acts as Ash · Used 1 hour ago");
    expect(apiKeyUsage({ createdBy, lastUsedAt: "2026-09-29T12:00:00.000Z" }, now)).toBe("Acts as Ash · Used 3 days ago");
  });

  it("falls back to the email when the member has no name", () => {
    expect(apiKeyUsage({ createdBy: { ...createdBy, name: "" }, lastUsedAt: null }, now))
      .toBe("Acts as ash@example.com · Never used");
  });
});

describe("API key scope and expiry", () => {
  it("labels full-access and source map keys", () => {
    expect(apiKeyScopeLabel(null)).toBe("Full access");
    expect(apiKeyScopeLabel(["source_maps:write"])).toBe("Source map upload");
  });

  it("says when a key expires, and when it has", () => {
    expect(apiKeyExpiry({ expiresAt: null }, now)).toBeNull();
    expect(apiKeyExpiry({ expiresAt: "2026-10-03T08:00:00.000Z" }, now)).toBe("Expires in 20 hours");
    expect(apiKeyExpiry({ expiresAt: "2026-10-02T12:30:00.000Z" }, now)).toBe("Expires in 30 minutes");
    // Remaining time rounds up, so a key never looks closer to expiring than it is.
    expect(apiKeyExpiry({ expiresAt: "2026-10-02T13:59:00.000Z" }, now)).toBe("Expires in 2 hours");
    expect(apiKeyExpiry({ expiresAt: "2026-10-05T11:00:00.000Z" }, now)).toBe("Expires in 3 days");
    expect(apiKeyExpiry({ expiresAt: "2026-10-02T11:00:00.000Z" }, now)).toBe("Expired");
    expect(apiKeyExpired({ expiresAt: "2026-10-02T11:00:00.000Z" }, now)).toBe(true);
    expect(apiKeyExpired({ expiresAt: null }, now)).toBe(false);
  });
});
