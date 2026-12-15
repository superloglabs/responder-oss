import { afterEach, describe, expect, it, vi } from "vitest";
import { billingLimitEmail, billingLimitPeriodKey } from "./notifications.js";
import { usageLimitFromAllowance } from "./usage-limit.js";

describe("billing limit notifications", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("explains the limit and links the recipient to billing", () => {
    expect(billingLimitEmail("Acme", null, "https://responder.example/settings/billing").text).toBe(
      "Workspace: Acme\n\nSuperlog has paused new investigations because this workspace used all 50 included investigations this month.\n\nEnable pay as you go ($1.50 per investigation) to resume: https://responder.example/settings/billing",
    );
  });

  it("tells a usage-billed workspace to upgrade its plan", () => {
    expect(billingLimitEmail("Acme", {
      balance: "machine_hours",
      investigations: true,
      modelRunsOnly: false,
    }, "https://responder.example/settings/billing").text).toBe(
      "Workspace: Acme\n\nSuperlog has paused new investigations and automation runs because this workspace used its included machine hours for this billing period. Work already in progress finishes, and new work resumes when the allowance resets.\n\nUpgrade the plan to resume now: https://responder.example/settings/billing",
    );
  });

  it("names only the work a spent usage credit stops", () => {
    expect(billingLimitEmail("Acme", {
      balance: "usage_credit",
      investigations: false,
      modelRunsOnly: true,
    }, null).text).toBe(
      "Workspace: Acme\n\nSuperlog has paused new automation runs that use Superlog's models because this workspace used its included usage credit for this billing period. Work already in progress finishes, and new work resumes when the allowance resets.\n\nUpgrade the plan in Superlog Billing to resume now.",
    );
  });

  it("derives the stopped work from a work allowance", () => {
    expect(usageLimitFromAllowance({ exhausted: "usage_credit", machinesUseCredit: false }, true))
      .toEqual({ balance: "usage_credit", investigations: true, modelRunsOnly: true });
    expect(usageLimitFromAllowance({ exhausted: "usage_credit", machinesUseCredit: true }, false))
      .toEqual({ balance: "usage_credit", investigations: false, modelRunsOnly: false });
  });

  it("links to billing inside workspace settings", () => {
    vi.stubEnv("CONTROL_PLANE_URL", "https://responder.example");

    expect(billingLimitEmail("Acme", null).text).toContain(
      "https://responder.example/settings/billing",
    );
  });

  it("names the workspace in the email and escapes it", () => {
    const email = billingLimitEmail(
      "<Acme>",
      { balance: null, investigations: true, modelRunsOnly: false },
      "https://responder.example/settings/billing",
    );

    expect(email.subject).toBe("Superlog paused new work in <Acme>");
    expect(email.html).toContain("<strong>&lt;Acme&gt;</strong>");
    expect(email.html).toContain(
      '<a href="https://responder.example/settings/billing">Upgrade the plan</a>',
    );
    expect(email.text).toContain(
      "Upgrade the plan to resume now: https://responder.example/settings/billing",
    );
  });

  it("sends one notice per billing period", () => {
    const now = new Date("2026-10-08T12:00:00Z");

    expect(billingLimitPeriodKey(1_800_000_000, now)).toBe("reset:1800000000");
    expect(billingLimitPeriodKey(null, now)).toBe("month:2026-10");
  });
});
