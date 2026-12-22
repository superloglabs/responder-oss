import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoiceProduct, workspaceBillingAccount } from "./workspace-account.js";

const mocks = vi.hoisted(() => ({ get: vi.fn(), getOrCreate: vi.fn() }));
vi.mock("./autumn.js", async (original) => ({
  ...(await original<typeof import("./autumn.js")>()),
  getAutumnClient: () => ({ customers: mocks }),
}));

const invoice = (id: string, createdAt: number, planIds: string[], total: number) => ({
  createdAt, currency: "usd", hostedInvoiceUrl: `https://invoice.example/${id}`, planIds, status: "paid", stripeId: id, total,
});

describe("workspaceBillingAccount", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists every plan's invoices, newest first, with the card and email they share", async () => {
    mocks.get.mockResolvedValue({
      email: "billing@example.com",
      invoices: [
        invoice("in_1", 1, ["signal_pro"], 100),
        invoice("in_3", 3, ["telemetry_payg"], 8.56),
        invoice("in_2", 2, ["telemetry_payg"], 0),
      ],
      paymentMethod: { card: { brand: "visa", last4: "4242" } },
    });

    expect(await workspaceBillingAccount("org", { email: "ash@example.com", name: "Ash" })).toEqual({
      card: { brand: "visa", last4: "4242" },
      email: "billing@example.com",
      invoices: [
        { createdAt: 3, currency: "usd", id: "in_3", product: "Telemetry", status: "paid", total: 8.56, url: "https://invoice.example/in_3" },
        { createdAt: 1, currency: "usd", id: "in_1", product: "Signal Pro", status: "paid", total: 100, url: "https://invoice.example/in_1" },
      ],
    });
    expect(mocks.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({ customerId: "org", email: "ash@example.com", name: "Ash" }));
  });

  it("answers for a workspace that has paid nothing", async () => {
    mocks.get.mockResolvedValue({ email: null, paymentMethod: null });
    expect(await workspaceBillingAccount("org")).toEqual({ card: null, email: null, invoices: [] });
  });

  it("names the products an invoice covers", () => {
    expect(invoiceProduct(["signal_max"])).toBe("Signal Team");
    expect(invoiceProduct(["signal_pro", "telemetry_payg"])).toBe("Signal Pro and Telemetry");
    expect(invoiceProduct(["responder_plan_team"])).toBe("Automations Team");
    expect(invoiceProduct(["responder_automations_100"])).toBe("Automations");
    expect(invoiceProduct(["something_else"])).toBe("Superlog");
  });
});
