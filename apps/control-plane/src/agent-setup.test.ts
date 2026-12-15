import { describe, expect, it } from "vitest";
import { agentSetupClientLabel, agentSetupClosedReason, agentSetupSessionId } from "./agent-setup";

describe("agent setup page helpers", () => {
  it("reads only a well-formed session ID", () => {
    expect(agentSetupSessionId("?session=81818181-8181-4818-8818-818181818181&trial=started"))
      .toBe("81818181-8181-4818-8818-818181818181");
    expect(agentSetupSessionId("?session=../../evil")).toBeNull();
    expect(agentSetupSessionId("")).toBeNull();
  });

  it("names the agent, or falls back to a generic name", () => {
    expect(agentSetupClientLabel("Codex")).toBe("Codex");
    expect(agentSetupClientLabel(null)).toBe("your agent");
    expect(agentSetupClientLabel("  ")).toBe("your agent");
  });

  it("says why a session can't be approved", () => {
    expect(agentSetupClosedReason({ status: "pending" })).toBeNull();
    expect(agentSetupClosedReason({ status: "expired" })).toContain("expired");
    expect(agentSetupClosedReason({ status: "denied" })).toContain("cancelled");
    // Approved means the keys are on their way; only delivered means the agent has them.
    expect(agentSetupClosedReason({ status: "approved" })).not.toContain("has its keys");
    expect(agentSetupClosedReason({ status: "delivered" })).toContain("has its keys");
    expect(agentSetupClosedReason({ status: "delivered" })).toContain("already used");
  });
});
