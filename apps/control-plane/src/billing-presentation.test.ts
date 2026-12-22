import { describe, expect, it } from "vitest";
import { billingDate, cardDescription, invoiceAmount, invoiceStatus, noInvoicesNote, telemetrySent } from "./billing-presentation";

const now = Date.UTC(2026, 11, 22);
const usage = (status: "none" | "trialing" | "active" | "canceling", overrides = {}) => ({
  account: { card: null, invoices: [], plan: { currentPeriodEnd: Date.UTC(2027, 0, 10), startedAt: null, status, trialEndsAt: null } },
  billingEnabled: true,
  metered: true,
  summary: { month: "2026-12", totalBytes: 214e9 },
  ...overrides,
});

describe("billing presentation", () => {
  it("leaves the year out of dates close by", () => {
    expect(billingDate(Date.UTC(2027, 0, 8), now)).toBe("January 8");
    expect(billingDate(Date.UTC(2027, 10, 8), now)).toBe("November 8, 2027");
  });

  it("says what was sent and when it is billed", () => {
    expect(telemetrySent(usage("active"), "2026-12", now).detail).toBe("sent in December · next invoice January 10");
    expect(telemetrySent(usage("active"), "2026-12", now).amount).toMatch(/^214(\.0)? GB$/);
    expect(telemetrySent(usage("trialing"), "2026-12", now).detail).toBe("sent in December · not charged during your free trial");
    expect(telemetrySent(usage("canceling"), "2026-12", now).detail).toBe("sent in December · ends January 10");
    // An earlier month has nothing to say about the next invoice.
    expect(telemetrySent(usage("active"), "2027-01", now).detail).toBe("sent in December");
    expect(telemetrySent(usage("active", { metered: false }), "2026-12", now).detail).toBe("sent in December");
  });

  it("describes the card and invoices", () => {
    expect(cardDescription({ card: { brand: "visa", last4: "4242" }, email: "sam@example.com" })).toBe("Visa ending in 4242 · billed to sam@example.com");
    expect(cardDescription({ card: null, email: "sam@example.com" })).toBe("No card yet.");
    expect(invoiceAmount({ currency: "usd", total: 9.12 })).toBe("$9.12");
    expect(invoiceStatus("paid")).toBe("Paid");
    expect(noInvoicesNote({ signal: true, telemetry: false })).toContain("choose a plan");
    expect(noInvoicesNote({ signal: false, telemetry: true })).toContain("trial ends");
  });
});
