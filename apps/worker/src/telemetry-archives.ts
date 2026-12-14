import type { TelemetryClient as ClickHouseClient } from "@responder/core/telemetry/client";
import {
  advanceTelemetryArchive,
  claimDueTelemetryArchives,
  claimTelemetryArchivesToCheck,
  type ClaimedTelemetryArchive,
  markTelemetryArchiveChecked,
  markTelemetryArchiveFailed,
  recordTelemetryArchiveError,
  releaseTelemetryArchive,
  saveTelemetryArchiveHourPlan,
} from "@responder/core/db/telemetry-archives";
import {
  nextArchiveHour,
  startOfHour,
  type TelemetryArchiveConfig,
  telemetryArchiveConfig,
  type TelemetryArchiveHourPlan,
  telemetryArchiveSettleMs,
} from "@responder/core/telemetry/archive/archive";
import {
  assumeTelemetryArchiveRole,
  checkTelemetryArchiveAccess,
  exportTelemetryArchiveFile,
  getTelemetryArchiveClickHouseClient,
  isTelemetryArchiveAccessError,
  planTelemetryArchiveHourFromStore,
  s3TelemetryArchiveUploader,
  telemetryArchiveMaxRowsPerFile,
  telemetryArchiveS3Client,
  type TelemetryArchiveTarget,
  type TelemetryArchiveUploader,
  writeTelemetryArchiveManifest,
} from "@responder/core/telemetry/archive/export";

const hourMs = 60 * 60 * 1000;
// Telemetry is kept 30 days. An archive further behind than this skips to the
// oldest hour still stored, with a day's margin for TTL merges.
const retentionMs = 29 * 24 * hourMs;
// Archives exported per pass, one at a time: the read-only store limits
// concurrent queries, and alerts share it.
const archivesPerPass = 4;
const checksPerPass = 10;
// A pass stops starting new hours after this, and the lease outlives it.
const passBudgetMs = 10 * 60 * 1000;
const leaseMs = 20 * 60 * 1000;

export interface TelemetryArchiveDependencies {
  advance: typeof advanceTelemetryArchive;
  check: (target: TelemetryArchiveTarget, config: TelemetryArchiveConfig) => Promise<void>;
  claimDue: typeof claimDueTelemetryArchives;
  claimToCheck: typeof claimTelemetryArchivesToCheck;
  client: () => ClickHouseClient | null;
  config: () => TelemetryArchiveConfig | null;
  exportFile: typeof exportTelemetryArchiveFile;
  markChecked: typeof markTelemetryArchiveChecked;
  markFailed: typeof markTelemetryArchiveFailed;
  maxRowsPerFile: () => number;
  now: () => Date;
  plan: typeof planTelemetryArchiveHourFromStore;
  recordError: typeof recordTelemetryArchiveError;
  release: typeof releaseTelemetryArchive;
  savePlan: typeof saveTelemetryArchiveHourPlan;
  uploader: (target: TelemetryArchiveTarget, config: TelemetryArchiveConfig) => Promise<TelemetryArchiveUploader>;
  writeManifest: typeof writeTelemetryArchiveManifest;
}

export const defaultTelemetryArchiveDependencies: TelemetryArchiveDependencies = {
  advance: advanceTelemetryArchive,
  check: (target, config) => checkTelemetryArchiveAccess(target, { config }),
  claimDue: claimDueTelemetryArchives,
  claimToCheck: claimTelemetryArchivesToCheck,
  client: () => getTelemetryArchiveClickHouseClient(),
  config: () => telemetryArchiveConfig(),
  exportFile: exportTelemetryArchiveFile,
  markChecked: markTelemetryArchiveChecked,
  markFailed: markTelemetryArchiveFailed,
  maxRowsPerFile: () => telemetryArchiveMaxRowsPerFile(),
  now: () => new Date(),
  plan: planTelemetryArchiveHourFromStore,
  recordError: recordTelemetryArchiveError,
  release: releaseTelemetryArchive,
  savePlan: saveTelemetryArchiveHourPlan,
  uploader: async (target, config) =>
    s3TelemetryArchiveUploader(telemetryArchiveS3Client(target, await assumeTelemetryArchiveRole(target, { config }))),
  writeManifest: writeTelemetryArchiveManifest,
};

export interface TelemetryArchivePassResult {
  checked: number;
  failed: number;
  files: number;
  hours: number;
}

function target(archive: ClaimedTelemetryArchive): TelemetryArchiveTarget {
  return {
    accountId: archive.accountId,
    bucket: archive.bucket,
    externalId: archive.externalId,
    organizationId: archive.organizationId,
    prefix: archive.prefix,
    region: archive.region,
    roleName: archive.roleName,
  };
}

// Shown to the workspace. Network errors can have an empty message, so fall
// back to their code or name.
export function telemetryArchiveErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error).slice(0, 500);
  const code = (error as { code?: unknown }).code;
  const text = error.message || (typeof code === "string" ? code : "") || error.name || "Unknown error";
  return text.slice(0, 500);
}

const message = telemetryArchiveErrorMessage;

// Tests access for archives whose stack was just deployed or fixed.
async function checkArchives(
  dependencies: TelemetryArchiveDependencies,
  config: TelemetryArchiveConfig,
  result: TelemetryArchivePassResult,
): Promise<void> {
  const archives = await dependencies.claimToCheck({ leaseMs, limit: checksPerPass });
  for (const archive of archives) {
    try {
      await dependencies.check(target(archive), config);
      await dependencies.markChecked({ organizationId: archive.organizationId, startHour: startOfHour(dependencies.now()) });
      result.checked += 1;
    } catch (error) {
      // Any failure here is shown to the person who asked for the check.
      await dependencies.markFailed({ message: message(error), organizationId: archive.organizationId });
      result.failed += 1;
    }
  }
}

// Exports the archive's settled hours in order until it catches up or the
// pass runs out of time. Each hour's files are planned and saved first, so a
// retry writes the same keys and skips files already written.
async function exportArchive(
  dependencies: TelemetryArchiveDependencies,
  config: TelemetryArchiveConfig,
  client: ClickHouseClient,
  archive: ClaimedTelemetryArchive,
  deadline: number,
  result: TelemetryArchivePassResult,
): Promise<void> {
  let exportedThrough = new Date(archive.exportedThrough!);
  let plan = archive.hourPlan;
  let uploader: TelemetryArchiveUploader | undefined;
  while (dependencies.now().getTime() < deadline) {
    const now = dependencies.now();
    const oldest = startOfHour(new Date(now.getTime() - retentionMs));
    if (exportedThrough < oldest) {
      const advanced = await dependencies.advance({
        exportedThrough: oldest,
        gapMessage: `Hours from ${exportedThrough.toISOString()} to ${oldest.toISOString()} were no longer stored and were not archived.`,
        organizationId: archive.organizationId,
        previous: exportedThrough,
      });
      if (!advanced) return;
      exportedThrough = oldest;
      plan = null;
      continue;
    }
    const hour = nextArchiveHour(exportedThrough, now);
    if (!hour) return;
    if (!plan || plan.hour !== hour.toISOString()) {
      plan = await dependencies.plan({
        client,
        hour,
        maxRows: dependencies.maxRowsPerFile(),
        organizationId: archive.organizationId,
        prefix: archive.prefix,
      });
      await dependencies.savePlan({ organizationId: archive.organizationId, plan });
    }
    uploader ??= await dependencies.uploader(target(archive), config);
    plan = await exportPlannedFiles(dependencies, client, archive, plan, uploader, result);
    // Written for empty hours too, so a reader can tell an hour without
    // telemetry from one not exported yet.
    await dependencies.writeManifest({ bucket: archive.bucket, plan, prefix: archive.prefix, uploader });
    const next = new Date(hour.getTime() + hourMs);
    if (!(await dependencies.advance({ exportedThrough: next, organizationId: archive.organizationId, previous: exportedThrough }))) {
      return;
    }
    exportedThrough = next;
    plan = null;
    result.hours += 1;
  }
}

async function exportPlannedFiles(
  dependencies: TelemetryArchiveDependencies,
  client: ClickHouseClient,
  archive: ClaimedTelemetryArchive,
  plan: TelemetryArchiveHourPlan,
  uploader: TelemetryArchiveUploader,
  result: TelemetryArchivePassResult,
): Promise<TelemetryArchiveHourPlan> {
  const files = [...plan.files];
  for (const [index, file] of files.entries()) {
    if (file.done) continue;
    const bytes = await dependencies.exportFile({
      bucket: archive.bucket,
      client,
      file,
      organizationId: archive.organizationId,
      uploader,
    });
    files[index] = { ...file, bytes, done: true };
    // Saved after every file, so a retry resumes after it.
    await dependencies.savePlan({ organizationId: archive.organizationId, plan: { ...plan, files } });
    result.files += 1;
  }
  return { ...plan, files };
}

// One pass: access checks first, then exports of settled hours.
export async function runTelemetryArchivePass(
  dependencies: TelemetryArchiveDependencies = defaultTelemetryArchiveDependencies,
): Promise<TelemetryArchivePassResult> {
  const result: TelemetryArchivePassResult = { checked: 0, failed: 0, files: 0, hours: 0 };
  const config = dependencies.config();
  if (!config) return result;
  await checkArchives(dependencies, config, result);
  const client = dependencies.client();
  if (!client) return result;
  const deadline = dependencies.now().getTime() + passBudgetMs;
  const archives = await dependencies.claimDue({ leaseMs, limit: archivesPerPass, settleMs: telemetryArchiveSettleMs });
  for (const archive of archives) {
    try {
      await exportArchive(dependencies, config, client, archive, deadline, result);
      await dependencies.release(archive.organizationId);
    } catch (error) {
      if (isTelemetryArchiveAccessError(error)) {
        await dependencies.markFailed({ message: message(error), organizationId: archive.organizationId });
      } else {
        await dependencies.recordError({ message: message(error), organizationId: archive.organizationId });
      }
      result.failed += 1;
    }
  }
  return result;
}
