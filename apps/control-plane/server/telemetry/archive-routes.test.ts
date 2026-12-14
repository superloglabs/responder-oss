import { describe, expect, it, vi } from "vitest";
import type { TelemetryArchive } from "../../../../packages/core/src/db/telemetry-archives.js";
import { TelemetryArchiveDestinationTakenError } from "../../../../packages/core/src/db/telemetry-archives.js";
import { createArchiveRoutes, type ArchiveRouteDependencies } from "./archive-routes.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const archive: TelemetryArchive = {
  accountId: null,
  bucket: "acme-archive",
  createBucket: true,
  createdAt: "2026-03-01T00:00:00.000Z",
  exportedThrough: null,
  externalId: "e".repeat(48),
  lastError: null,
  lastErrorAt: null,
  lastExportedAt: null,
  lastGap: null,
  lastGapAt: null,
  organizationId,
  prefix: "superlog/",
  region: "eu-west-1",
  roleName: "SuperlogTelemetryArchive-abc123",
  status: "awaiting_stack",
  updatedAt: "2026-03-01T00:00:00.000Z",
};

function routes(overrides: Partial<ArchiveRouteDependencies> = {}, role = "owner") {
  const dependencies: ArchiveRouteDependencies = {
    check: vi.fn(async (input) => ({ ...archive, accountId: input.accountId ?? "111122223333", status: "checking" as const })),
    config: () => ({ principalArn: "arn:aws:iam::999988887777:role/ArchiveBroker" }),
    delete: vi.fn(async () => true),
    get: vi.fn(async () => archive),
    hasStore: () => true,
    receivesTelemetry: vi.fn(async () => true),
    save: vi.fn(async (input) => ({ ...archive, ...input })),
    templateUrl: async () => "https://bucket.s3.eu-west-3.amazonaws.com/cloudformation/superlog-telemetry-archive.yaml",
    tenant: vi.fn(async () => ({ ok: true as const, organizationId, role, user: { id: userId } })),
    ...overrides,
  };
  return { app: createArchiveRoutes(dependencies), dependencies };
}

function json(body: unknown, method = "PUT"): RequestInit {
  return { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method };
}

describe("telemetry archive routes", () => {
  it("is unavailable without a broker, a store, or telemetry", async () => {
    expect((await routes({ config: () => null }).app.request("/")).status).toBe(404);
    expect((await routes({ hasStore: () => false }).app.request("/")).status).toBe(404);
    expect((await routes({ receivesTelemetry: vi.fn(async () => false) }).app.request("/")).status).toBe(404);
  });

  it("shows the archive with its stack link, without the external ID in the view", async () => {
    const response = await routes().app.request("/");
    const body = (await response.json()) as { archive: Record<string, unknown>; canManage: boolean };
    expect(body.canManage).toBe(true);
    expect(body.archive).toMatchObject({ bucket: "acme-archive", stackName: "SuperlogTelemetryArchive-abc123", status: "awaiting_stack" });
    expect(body.archive).not.toHaveProperty("externalId");
    expect(body.archive).not.toHaveProperty("organizationId");
    // The quick-create link carries the external ID to the customer's stack.
    expect(String(body.archive.launchUrl)).toContain(`param_ExternalId=${"e".repeat(48)}`);
    expect(String(body.archive.deployCommand)).toContain("BucketName=acme-archive");
  });

  it("saves a normalized destination", async () => {
    const { app, dependencies } = routes();
    const response = await app.request("/", json({ bucket: "acme-archive", createBucket: false, prefix: "/team/prod", region: "us-east-2" }));
    expect(response.status).toBe(200);
    expect(dependencies.save).toHaveBeenCalledWith({
      bucket: "acme-archive",
      createBucket: false,
      organizationId,
      prefix: "team/prod/",
      region: "us-east-2",
      userId,
    });
  });

  it("rejects bad destinations and a destination another workspace uses", async () => {
    const { app } = routes();
    expect((await app.request("/", json({ bucket: "Bad Bucket", region: "us-east-1" }))).status).toBe(400);
    expect((await app.request("/", json({ bucket: "acme-archive", region: "mars-1" }))).status).toBe(400);
    const taken = routes({ save: vi.fn(async () => { throw new TelemetryArchiveDestinationTakenError("taken"); }) });
    expect((await taken.app.request("/", json({ bucket: "acme-archive", region: "us-east-1" }))).status).toBe(409);
  });

  it("asks for a check with the account that deployed the stack", async () => {
    const { app, dependencies } = routes();
    expect((await app.request("/check", json({ accountId: "12345" }, "POST"))).status).toBe(400);
    const response = await app.request("/check", json({ accountId: "111122223333" }, "POST"));
    expect(response.status).toBe(200);
    expect(dependencies.check).toHaveBeenCalledWith({ accountId: "111122223333", organizationId, userId });
    expect(((await response.json()) as { archive: { status: string } }).archive.status).toBe("checking");

    const missing = routes({ check: vi.fn(async () => null) });
    expect((await missing.app.request("/check", json({}, "POST"))).status).toBe(404);
  });

  it("lets only owners and admins change the archive", async () => {
    const { app, dependencies } = routes({}, "member");
    expect(((await (await app.request("/")).json()) as { canManage: boolean }).canManage).toBe(false);
    expect((await app.request("/", json({ bucket: "acme-archive", region: "us-east-1" }))).status).toBe(403);
    expect((await app.request("/check", json({ accountId: "111122223333" }, "POST"))).status).toBe(403);
    expect((await app.request("/", { method: "DELETE" })).status).toBe(403);
    expect(dependencies.save).not.toHaveBeenCalled();
    expect(dependencies.delete).not.toHaveBeenCalled();
    expect((await routes({}, "member,admin").app.request("/", { method: "DELETE" })).status).toBe(204);
    expect((await routes({}, "member, admin").app.request("/", { method: "DELETE" })).status).toBe(204);
  });

  it("serves the template for manual deploys", async () => {
    const response = await routes().app.request("/template");
    expect(response.headers.get("content-disposition")).toContain("superlog-telemetry-archive.yaml");
    expect(await response.text()).toContain("SuperlogTelemetryArchive-");
  });
});
