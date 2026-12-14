import { describe, expect, it } from "vitest";
import { maskingChanged, ruleSummary } from "./log-masking-api";

const id = "7d0c3c43-8c39-4d8a-9a4c-0d6d1f0b8e11";

describe("ruleSummary", () => {
  it("says what each kind of rule replaces", () => {
    expect(ruleSummary({ id, kind: "pattern", name: "x", pattern: "cus_\\w+", replacement: "[C]" })).toBe("Text matching cus_\\w+ → [C]");
    expect(ruleSummary({ id, key: "user.ssn", kind: "attribute", name: "x", replacement: "[SSN]" })).toBe("Value of attribute user.ssn → [SSN]");
  });
});

describe("maskingChanged", () => {
  it("ignores detector order and notices rule changes", () => {
    const saved = { detectors: ["email", "jwt"] as const, rules: [] };
    expect(maskingChanged({ ...saved, detectors: [...saved.detectors] }, { detectors: ["jwt", "email"], rules: [] })).toBe(false);
    expect(maskingChanged({ detectors: [], rules: [] }, {
      detectors: [],
      rules: [{ id, kind: "pattern", name: "x", pattern: "a", replacement: "[R]" }],
    })).toBe(true);
  });
});
