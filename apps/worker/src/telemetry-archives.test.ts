import { describe, expect, it, vi } from "vitest";
import type { ClaimedTelemetryArchive } from "@responder/core/db/telemetry-archives";
import type { TelemetryArchiveHourPlan } from "@responder/core/telemetry/archive/archive";
import { TelemetryArchiveAccessError } from "@responder/core/telemetry/archive/export";
import { runTelemetryArchivePass, type TelemetryArchiveDependencies } from "./telemetry-archives.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const leaseToken = "00000000-0000-4000-8000-0000000000aa";
const lease = { leaseToken, organizationId };

function archive(overrides: Partial<ClaimedTelemetryArchive> = {}): ClaimedTelemetryArchive {
  return {
    accountId: "111122223333",
    bucket: "acme-archive",
    createBucket: false,
    createdAt: "2026-03-01T00:00:00.000Z",
    exportedThrough: "2026-03-05T07:00:00.000Z",
    externalId: "e".repeat(48),
    hourPlan: null,
    lastError: null,
    lastErrorAt: null,
    lastExportedAt: null,
    lastGap: null,
    lastGapAt: null,
    leaseToken,
    organizationId,
    prefix: "superlog/",
    region: "eu-west-1",
    roleName: "SuperlogTelemetryArchive-abc123",
    status: "active",
    updatedAt: "2026-03-01T00:00:00.000Z",
    ...overrides,
  };
}

function planFor(hour: Date): TelemetryArchiveHourPlan {
  const end = new Date(hour.getTime() + 3_600_000).toISOString();
  return {
    files: [
      { done: false, end, key: `logs/${hour.toISOString()}`, plannedRows: 5, signal: "logs", start: hour.toISOString() },
      { done: false, end, key: `traces/${hour.toISOString()}`, plannedRows: 2, signal: "traces", start: hour.toISOString() },
    ],
    hour: hour.toISOString(),
  };
}

function dependencies(overrides: Partial<TelemetryArchiveDependencies> = {}) {
  let now = new Date("2026-03-05T09:20:00.000Z");
  const uploader = { put: vi.fn(), upload: vi.fn() };
  const deps: TelemetryArchiveDependencies = {
    advance: vi.fn(async () => true),
    check: vi.fn(async () => undefined),
    claimDue: vi.fn(async () => [archive()]),
    claimToCheck: vi.fn(async () => []),
    client: () => ({}) as never,
    config: () => ({ principalArn: "arn:aws:iam::999988887777:role/ArchiveBroker" }),
    exportFile: vi.fn(async () => ({ bytes: 1024, rows: 5 })),
    markChecked: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
    maxRowsPerFile: () => 500_000,
    now: () => now,
    plan: vi.fn(async ({ hour }) => planFor(hour)),
    recordError: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    savePlan: vi.fn(async () => undefined),
    uploader: vi.fn(async () => uploader),
    writeManifest: vi.fn(async () => undefined),
    ...overrides,
  };
  return { deps, setNow: (value: Date) => { now = value; }, uploader };
}

describe("telemetry archive pass", () => {
  it("does nothing without an archive broker", async () => {
    const { deps } = dependencies({ config: () => null });
    expect(await runTelemetryArchivePass(deps)).toEqual({ checked: 0, errors: 0, failed: 0, files: 0, hours: 0 });
    expect(deps.claimDue).not.toHaveBeenCalled();
  });

  it("exports every settled hour in order, saving progress after each file", async () => {
    const { deps } = dependencies();
    const result = await runTelemetryArchivePass(deps);

    // 07:00 and 08:00 have settled at 09:20; 09:00 has not.
    expect(result).toEqual({ checked: 0, errors: 0, failed: 0, files: 4, hours: 2 });
    expect(vi.mocked(deps.advance).mock.calls.map(([input]) => [input.previous.toISOString(), input.exportedThrough.toISOString()])).toEqual([
      ["2026-03-05T07:00:00.000Z", "2026-03-05T08:00:00.000Z"],
      ["2026-03-05T08:00:00.000Z", "2026-03-05T09:00:00.000Z"],
    ]);
    // The plan is saved before the first file and after each one.
    expect(deps.savePlan).toHaveBeenCalledTimes(6);
    const lastSaved = vi.mocked(deps.savePlan).mock.calls[2]![0].plan;
    expect(lastSaved.files.map((file) => [file.done, file.bytes, file.rows])).toEqual([[true, 1024, 5], [true, 1024, 5]]);
    // Every write carries this pass's lease.
    expect(vi.mocked(deps.savePlan).mock.calls.every(([input]) => input.leaseToken === leaseToken)).toBe(true);
    expect(vi.mocked(deps.advance).mock.calls.every(([input]) => input.leaseToken === leaseToken)).toBe(true);
    expect(deps.writeManifest).toHaveBeenCalledTimes(2);
    expect(vi.mocked(deps.writeManifest).mock.calls[0]![0].plan.files.every((file) => file.done)).toBe(true);
    expect(deps.uploader).toHaveBeenCalledTimes(1);
    expect(deps.release).toHaveBeenCalledWith(lease);
  });

  it("resumes a saved plan, skipping files already written", async () => {
    const hour = new Date("2026-03-05T07:00:00.000Z");
    const saved = planFor(hour);
    saved.files[0] = { ...saved.files[0]!, bytes: 10, done: true };
    const { deps, setNow } = dependencies({ claimDue: vi.fn(async () => [archive({ hourPlan: saved })]) });
    setNow(new Date("2026-03-05T08:20:00.000Z"));
    await runTelemetryArchivePass(deps);

    expect(deps.plan).not.toHaveBeenCalled();
    expect(vi.mocked(deps.exportFile).mock.calls.map(([input]) => input.file.signal)).toEqual(["traces"]);
  });

  it("writes only a manifest for an empty hour", async () => {
    const { deps, setNow } = dependencies({ plan: vi.fn(async ({ hour }) => ({ files: [], hour: hour.toISOString() })) });
    setNow(new Date("2026-03-05T08:20:00.000Z"));
    expect(await runTelemetryArchivePass(deps)).toMatchObject({ files: 0, hours: 1 });
    expect(deps.exportFile).not.toHaveBeenCalled();
    expect(vi.mocked(deps.writeManifest).mock.calls[0]![0].plan.files).toEqual([]);
  });

  it("shows a code when an error has no message", async () => {
    const refused = Object.assign(new Error(""), { code: "ECONNREFUSED" });
    const { deps } = dependencies({ exportFile: vi.fn(async () => { throw refused; }) });
    await runTelemetryArchivePass(deps);
    expect(deps.recordError).toHaveBeenCalledWith({ ...lease, message: "ECONNREFUSED" });
  });

  it("skips hours that are no longer stored", async () => {
    const { deps, setNow } = dependencies({
      claimDue: vi.fn(async () => [archive({ exportedThrough: "2026-01-01T00:00:00.000Z" })]),
      plan: vi.fn(async ({ hour }) => ({ files: [], hour: hour.toISOString() })),
    });
    setNow(new Date("2026-03-05T08:20:00.000Z"));
    await runTelemetryArchivePass(deps);
    const first = vi.mocked(deps.advance).mock.calls[0]![0];
    expect(first.previous.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(first.exportedThrough.toISOString()).toBe("2026-02-04T08:00:00.000Z");
    expect(first.gapMessage).toContain("no longer stored");
  });

  it("stops when the archive changed under it", async () => {
    const { deps } = dependencies({ advance: vi.fn(async () => false) });
    expect(await runTelemetryArchivePass(deps)).toMatchObject({ hours: 0 });
    expect(deps.plan).toHaveBeenCalledTimes(1);
  });

  it("fails the archive when access is refused, and retries other errors", async () => {
    const refused = dependencies({ exportFile: vi.fn(async () => { throw new TelemetryArchiveAccessError("denied"); }) });
    await runTelemetryArchivePass(refused.deps);
    expect(refused.deps.markFailed).toHaveBeenCalledWith({ ...lease, message: "denied" });
    expect(refused.deps.recordError).not.toHaveBeenCalled();
    expect(refused.deps.release).not.toHaveBeenCalled();

    const slow = dependencies({ exportFile: vi.fn(async () => { throw new Error("Timeout exceeded"); }) });
    expect(await runTelemetryArchivePass(slow.deps)).toMatchObject({ errors: 1, failed: 0 });
    expect(slow.deps.recordError).toHaveBeenCalledWith({ ...lease, message: "Timeout exceeded" });
    expect(slow.deps.markFailed).not.toHaveBeenCalled();
  });

  it("stops between files when the worker shuts down, without a manifest", async () => {
    const controller = new AbortController();
    const { deps } = dependencies({
      exportFile: vi.fn(async () => {
        controller.abort();
        return { bytes: 1024, rows: 5 };
      }),
    });
    const result = await runTelemetryArchivePass(deps, controller.signal);

    expect(result).toMatchObject({ files: 1, hours: 0 });
    expect(deps.exportFile).toHaveBeenCalledTimes(1);
    expect(deps.writeManifest).not.toHaveBeenCalled();
    expect(deps.advance).not.toHaveBeenCalled();
    // The saved plan holds the written file, and the archive is free for the
    // next worker.
    expect(vi.mocked(deps.savePlan).mock.calls.at(-1)![0].plan.files.map((file) => file.done)).toEqual([true, false]);
    expect(deps.release).toHaveBeenCalledWith(lease);
  });

  it("claims nothing once the worker is stopping", async () => {
    const controller = new AbortController();
    controller.abort();
    const { deps } = dependencies();
    await runTelemetryArchivePass(deps, controller.signal);
    expect(deps.claimDue).not.toHaveBeenCalled();
  });

  it("checks access for archives waiting on a check", async () => {
    const ok = archive({ status: "checking" });
    const refused = archive({ organizationId: "00000000-0000-4000-8000-000000000002", status: "checking" });
    const throttled = archive({ organizationId: "00000000-0000-4000-8000-000000000003", status: "checking" });
    const { deps } = dependencies({
      check: vi.fn(async (target) => {
        if (target.organizationId === refused.organizationId) throw new TelemetryArchiveAccessError("Superlog could not write");
        if (target.organizationId === throttled.organizationId) throw Object.assign(new Error("Slow down"), { name: "SlowDown" });
      }),
      claimDue: vi.fn(async () => []),
      claimToCheck: vi.fn(async () => [ok, refused, throttled]),
    });
    expect(await runTelemetryArchivePass(deps)).toMatchObject({ checked: 1, errors: 1, failed: 1 });
    expect(deps.markChecked).toHaveBeenCalledWith({ ...lease, startHour: new Date("2026-03-05T09:00:00.000Z") });
    // A refusal waits for the customer; a transient error is checked again.
    expect(deps.markFailed).toHaveBeenCalledWith({
      leaseToken,
      message: "Superlog could not write",
      organizationId: refused.organizationId,
    });
    expect(deps.recordError).toHaveBeenCalledWith({ leaseToken, message: "Slow down", organizationId: throttled.organizationId });
  });

  it("does not fail an archive when saving a passed check fails", async () => {
    const { deps } = dependencies({
      claimDue: vi.fn(async () => []),
      claimToCheck: vi.fn(async () => [archive({ status: "checking" })]),
      markChecked: vi.fn(async () => { throw new Error("connection terminated"); }),
    });
    await expect(runTelemetryArchivePass(deps)).rejects.toThrow("connection terminated");
    expect(deps.markFailed).not.toHaveBeenCalled();
  });
});
