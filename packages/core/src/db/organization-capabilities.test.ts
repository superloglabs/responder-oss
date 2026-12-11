import { describe, expect, it } from "vitest";
import { newOrganizationCapabilities, withSignupLock } from "./organization-capabilities.js";

describe("newOrganizationCapabilities", () => {
  it("defaults to no capabilities", () => {
    expect(newOrganizationCapabilities(undefined)).toEqual([]);
    expect(newOrganizationCapabilities("")).toEqual([]);
  });

  it("reads a comma-separated list", () => {
    expect(
      newOrganizationCapabilities(" automations, shield, simplified_navigation "),
    ).toEqual(["automations", "shield", "simplified_navigation"]);
  });

  it("ignores unknown and repeated names", () => {
    expect(
      newOrganizationCapabilities("automations,billing,automations"),
    ).toEqual(["automations"]);
  });
});

describe("withSignupLock", () => {
  it("runs one person's sign-ups one at a time and keeps going after a failure", async () => {
    const order: string[] = [];
    let release!: () => void;
    const first = withSignupLock("user-1", async () => {
      order.push("first start");
      await new Promise<void>((resolve) => { release = resolve; });
      order.push("first end");
      throw new Error("failed");
    });
    const second = withSignupLock("user-1", async () => {
      order.push("second");
      return "ok";
    });
    const other = withSignupLock("user-2", async () => {
      order.push("other person");
      return "ok";
    });
    await other;
    release();
    await expect(first).rejects.toThrow("failed");
    await expect(second).resolves.toBe("ok");
    expect(order).toEqual(["first start", "other person", "first end", "second"]);
  });
});
