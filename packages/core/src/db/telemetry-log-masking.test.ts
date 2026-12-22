import { describe, expect, it, vi } from "vitest";
import { salvage } from "./telemetry-log-masking.js";

describe("salvage", () => {
  it("keeps the stored detectors and rules that still validate", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rule = { id: "7f1c2a4e-1b2d-4c3e-8f9a-0b1c2d3e4f50", key: "user.ssn", kind: "attribute", name: "SSN", replacement: "[SSN]" };
    const config = salvage(
      "org-1",
      ["email", "retired_detector"],
      [
        { id: "7f1c2a4e-1b2d-4c3e-8f9a-0b1c2d3e4f51", kind: "pattern", name: "Broken", pattern: "(?=x)" },
        { ...rule, id: "7f1c2a4e-1b2d-4c3e-8f9a-000000000000", name: "Duplicate" },
        ...Array.from({ length: 51 }, (_, index) => ({ ...rule, id: `7f1c2a4e-1b2d-4c3e-8f9a-${String(index).padStart(12, "0")}` })),
      ],
    );
    expect(config.detectors).toEqual(["email"]);
    expect(config.rules).toHaveLength(50);
    expect(config.rules.map((kept) => kept.name)).not.toContain("Broken");
    expect(new Set(config.rules.map((kept) => kept.id)).size).toBe(50);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("telemetry_log_masking_rules_dropped"));
    warn.mockRestore();
  });
});
