import { describe, expect, it } from "vitest";
import {
  effectiveStatus,
  formatAgentSetupCode,
  generateAgentSetupCode,
  normalizeAgentSetupCode,
} from "./agent-setup-sessions.js";

describe("agent setup codes", () => {
  it("draws eight characters from an alphabet without look-alikes", () => {
    const code = generateAgentSetupCode();
    expect(code).toMatch(/^[A-Z2-9]{8}$/u);
    expect(code).not.toMatch(/[01ILOS5]/u);
    let index = 0;
    expect(generateAgentSetupCode(() => index++ % 3)).toBe("ABCABCAB");
  });

  it("shows and reads codes the way people write them", () => {
    expect(formatAgentSetupCode("ABCD2346")).toBe("ABCD-2346");
    expect(normalizeAgentSetupCode(" abcd-2346 ")).toBe("ABCD2346");
  });
});

describe("effectiveStatus", () => {
  const now = new Date("2026-12-04T12:00:00.000Z");
  const later = new Date("2026-12-04T12:30:00.000Z");
  const earlier = new Date("2026-12-04T11:59:59.000Z");

  it("expires pending and approved sessions past their time", () => {
    expect(effectiveStatus({ expiresAt: later, status: "pending" }, now)).toBe("pending");
    expect(effectiveStatus({ expiresAt: earlier, status: "pending" }, now)).toBe("expired");
    expect(effectiveStatus({ expiresAt: earlier, status: "approved" }, now)).toBe("expired");
  });

  it("keeps delivered and denied sessions as they are", () => {
    expect(effectiveStatus({ expiresAt: earlier, status: "delivered" }, now)).toBe("delivered");
    expect(effectiveStatus({ expiresAt: earlier, status: "denied" }, now)).toBe("denied");
  });
});
