import { Hono } from "hono";
import { billingIsEnabled } from "../../../packages/core/src/billing/autumn.js";
import { forgetTelemetryBilling, telemetryPlanStarted } from "../../../packages/core/src/billing/telemetry-billing.js";
import {
  isWorkspaceProduct,
  listEnabledOrganizationCapabilities,
  offeredWorkspaceProducts,
  setOrganizationCapability,
  type WorkspaceProduct,
} from "../../../packages/core/src/db/organization-capabilities.js";
import type { OrganizationCapability } from "../../../packages/core/src/db/schema.js";
import { workspaceHasSignalPlan, type SignalCaller } from "./signal-extension.js";
import { getActiveTenant, type ActiveTenantResult } from "./tenant.js";

// Which product a workspace uses. A new workspace chooses Signal or Telemetry
// and has only that one. Later its owners and admins can turn the other on in
// Settings. Turning a product off stays with the control room.
//
// Telemetry is billed per GB, and ingest refuses a workspace billed that way
// until its trial starts. A workspace in onboarding gets it at once, as it
// sends nothing yet. One that already uses Signal may be sending it
// OpenTelemetry, so it gets Telemetry only after its trial has started.

export type ProductRouteDependencies = {
  billingEnabled: () => boolean;
  capabilities: typeof listEnabledOrganizationCapabilities;
  forgetBilling: typeof forgetTelemetryBilling;
  offered: typeof offeredWorkspaceProducts;
  setCapability: typeof setOrganizationCapability;
  signalPlan: (caller: SignalCaller) => Promise<boolean>;
  telemetryPlan: typeof telemetryPlanStarted;
  tenant: (headers: Headers) => Promise<ActiveTenantResult>;
};

const defaultDependencies: ProductRouteDependencies = {
  billingEnabled: billingIsEnabled,
  capabilities: listEnabledOrganizationCapabilities,
  forgetBilling: forgetTelemetryBilling,
  offered: () => offeredWorkspaceProducts(),
  setCapability: setOrganizationCapability,
  signalPlan: (caller) => workspaceHasSignalPlan(caller),
  telemetryPlan: telemetryPlanStarted,
  tenant: getActiveTenant,
};

function isAdmin(role: string): boolean {
  return role.split(",").some((value) => ["owner", "admin"].includes(value.trim()));
}

export function createProductRoutes(overrides: Partial<ProductRouteDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };

  async function admin(headers: Headers) {
    const tenant = await dependencies.tenant(headers);
    if (tenant.ok === false) return tenant;
    if (!isAdmin(tenant.role)) {
      return { error: "Only workspace owners and admins can choose what the workspace uses", ok: false as const, status: 403 as const };
    }
    return tenant;
  }

  return new Hono()
    // Turns a product on. `on` is false when Telemetry still needs its trial.
    .post("/products", async (context) => {
      const tenant = await admin(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      const offered = dependencies.offered();
      if (!offered) return context.json({ error: "Not found" }, 404);
      const body = (await context.req.json().catch(() => null)) as { product?: unknown } | null;
      const product = body?.product;
      if (!isWorkspaceProduct(product)) return context.json({ error: "Choose Signal or Telemetry" }, 400);

      const { organizationId, user } = tenant;
      const enabled = new Set<OrganizationCapability>(await dependencies.capabilities(organizationId));
      const set = async (capability: OrganizationCapability, on: boolean) => {
        if (enabled.has(capability) === on) return;
        await dependencies.setCapability({ capability, enabled: on, organizationId, updatedBy: user.id });
      };
      // Whether the workspace pays for the product, or has started its trial.
      const started = async (candidate: WorkspaceProduct): Promise<boolean> => {
        if (!dependencies.billingEnabled()) return false;
        return candidate === "telemetry"
          ? dependencies.telemetryPlan(organizationId)
          : dependencies.signalPlan({ organizationId, role: tenant.role, userId: user.id });
      };
      const onboarding = enabled.has("onboarding");

      try {
        if (enabled.has(product) && !onboarding) {
          return context.json({ capabilities: [...enabled], on: true });
        }
        if (product === "telemetry" && !onboarding && dependencies.billingEnabled() && !(await started("telemetry"))) {
          return context.json({ capabilities: [...enabled], on: false });
        }
        if (onboarding) {
          // Choosing again replaces the first choice, unless the workspace
          // has already started paying for it. telemetry_payg goes last, so
          // telemetry never outlives its billing.
          const other: WorkspaceProduct = product === "signal" ? "telemetry" : "signal";
          if (enabled.has(other) && !(await started(other))) {
            for (const capability of [...offered[other]].reverse()) await set(capability, false);
          }
        }
        for (const capability of offered[product]) await set(capability, true);
        // Ingest starts metering the workspace now, not when its cache expires.
        if (product === "telemetry") dependencies.forgetBilling(organizationId);
        const capabilities = await dependencies.capabilities(organizationId);
        console.info(JSON.stringify({ event: "workspace_product_chosen", onboarding, organizationId, product }));
        return context.json({ capabilities, on: true });
      } catch (error) {
        console.error(JSON.stringify({
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "workspace_product_choice_failed",
          organizationId,
          product,
        }));
        return context.json({ error: "Could not turn it on. Try again." }, 502);
      }
    })
    // Ends onboarding: the application opens on the product from now on.
    .post("/onboarding/finish", async (context) => {
      const tenant = await admin(context.req.raw.headers);
      if (tenant.ok === false) return context.json({ error: tenant.error }, tenant.status);
      const { organizationId, user } = tenant;
      const enabled = await dependencies.capabilities(organizationId);
      if (!enabled.includes("signal") && !enabled.includes("telemetry")) {
        return context.json({ error: "Choose Signal or Telemetry first" }, 409);
      }
      if (enabled.includes("onboarding")) {
        await dependencies.setCapability({ capability: "onboarding", enabled: false, organizationId, updatedBy: user.id });
        console.info(JSON.stringify({ event: "workspace_onboarding_finished", organizationId }));
      }
      return context.json({ capabilities: enabled.filter((capability) => capability !== "onboarding") });
    });
}
