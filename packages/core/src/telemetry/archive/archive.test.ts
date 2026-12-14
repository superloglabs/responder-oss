import { describe, expect, it } from "vitest";
import {
  nextArchiveHour,
  planTelemetryArchiveHour,
  sliceHourByMinuteCounts,
  sliceHourByTotal,
  telemetryArchiveBucketSchema,
  telemetryArchiveCloudFormationTemplate,
  telemetryArchiveConfig,
  telemetryArchiveDeployCommand,
  telemetryArchiveExportQuery,
  telemetryArchiveManifest,
  telemetryArchiveManifestKey,
  telemetryArchiveObjectKey,
  telemetryArchivePrefixSchema,
  telemetryArchiveQuickCreateUrl,
  telemetryArchiveRoleName,
  telemetryArchiveStackParameters,
  telemetryArchiveTable,
} from "./archive.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const hour = new Date("2026-03-05T07:00:00.000Z");

describe("telemetry archive configuration", () => {
  it("is offered only with a broker role ARN", () => {
    expect(telemetryArchiveConfig({})).toBeNull();
    expect(telemetryArchiveConfig({ TELEMETRY_ARCHIVE_PRINCIPAL_ARN: "not-an-arn" })).toBeNull();
    expect(
      telemetryArchiveConfig({ TELEMETRY_ARCHIVE_PRINCIPAL_ARN: "arn:aws:iam::111122223333:role/ArchiveBroker" }),
    ).toEqual({ principalArn: "arn:aws:iam::111122223333:role/ArchiveBroker" });
  });

  it("names the role after a hash of the workspace, within the broker's pattern", () => {
    const name = telemetryArchiveRoleName(organizationId);
    expect(name).toMatch(/^SuperlogTelemetryArchive-[a-f0-9]{12}$/u);
    expect(telemetryArchiveRoleName(organizationId)).toBe(name);
    expect(telemetryArchiveRoleName("00000000-0000-4000-8000-000000000002")).not.toBe(name);
    expect(name).not.toContain(organizationId.slice(0, 8));
  });

  it("validates bucket names and normalizes prefixes", () => {
    expect(telemetryArchiveBucketSchema.safeParse("acme-archive").success).toBe(true);
    expect(telemetryArchiveBucketSchema.safeParse("Acme").success).toBe(false);
    expect(telemetryArchiveBucketSchema.safeParse("a..b").success).toBe(false);
    expect(telemetryArchiveBucketSchema.safeParse("192.168.5.4").success).toBe(false);
    expect(telemetryArchiveBucketSchema.safeParse("archive.2026.eu").success).toBe(true);
    expect(telemetryArchivePrefixSchema.parse("")).toBe("");
    expect(telemetryArchivePrefixSchema.parse("/superlog")).toBe("superlog/");
    expect(telemetryArchivePrefixSchema.parse("team/prod/")).toBe("team/prod/");
    expect(telemetryArchivePrefixSchema.safeParse("a//b").success).toBe(false);
    expect(telemetryArchivePrefixSchema.safeParse("a/../b").success).toBe(false);
    expect(telemetryArchivePrefixSchema.safeParse("a b").success).toBe(false);
    // IAM reads these as wildcards in the role's resource ARN.
    expect(telemetryArchivePrefixSchema.safeParse("a*").success).toBe(false);
    expect(telemetryArchivePrefixSchema.safeParse("a?").success).toBe(false);
  });

  it("builds the quick-create link and CLI command with the stack parameters", () => {
    const parameters = telemetryArchiveStackParameters({
      bucket: "acme-archive",
      createBucket: true,
      externalId: "e".repeat(48),
      prefix: "",
      principalArn: "arn:aws:iam::111122223333:role/ArchiveBroker",
      roleName: "SuperlogTelemetryArchive-abc",
    });
    const url = new URL(
      telemetryArchiveQuickCreateUrl({
        parameters,
        region: "eu-west-1",
        stackName: "SuperlogTelemetryArchive-abc",
        templateUrl: "https://bucket.s3.eu-west-3.amazonaws.com/cloudformation/superlog-telemetry-archive.yaml",
      }),
    );
    expect(url.hostname).toBe("eu-west-1.console.aws.amazon.com");
    const query = new URLSearchParams(url.hash.split("?")[1]);
    expect(query.get("param_BucketName")).toBe("acme-archive");
    expect(query.get("param_CreateBucket")).toBe("true");
    expect(query.get("param_RoleName")).toBe("SuperlogTelemetryArchive-abc");
    const command = telemetryArchiveDeployCommand({ parameters, region: "eu-west-1", stackName: "SuperlogTelemetryArchive-abc" });
    expect(command).toContain("CAPABILITY_NAMED_IAM");
    expect(command).toContain("'Prefix=' \\");
  });

  it("quotes CLI parameter values for the shell", () => {
    const command = telemetryArchiveDeployCommand({
      parameters: { BucketName: "acme-archive", Prefix: "archive(1)/it's/" },
      region: "eu-west-1",
      stackName: "SuperlogTelemetryArchive-abc",
    });
    expect(command).toContain("'BucketName=acme-archive' \\");
    expect(command.endsWith(`'Prefix=archive(1)/it'\\''s/'`)).toBe(true);
  });

  it("ships a template whose role can only put objects under the prefix", () => {
    const template = telemetryArchiveCloudFormationTemplate();
    expect(template).toContain("s3:PutObject");
    expect(template).not.toMatch(/s3:(GetObject|ListBucket|DeleteObject)/u);
    expect(template).toContain("sts:ExternalId");
    expect(template).toContain("^SuperlogTelemetryArchive-");
    expect(template).toContain("DeletionPolicy: Retain");
    // The KMS key is usable only through S3, and the prefix pattern has no
    // IAM wildcards.
    expect(template).toContain("kms:ViaService");
    expect(template).toContain("^$|^[A-Za-z0-9!_.()/-]{0,200}/$");
    // The template's bucket pattern refuses what the application refuses.
    const bucketPattern = /^[a-z0-9]((\.?[a-z0-9-])*\.?[a-z0-9])?$/u;
    expect(template).toContain(`AllowedPattern: '${bucketPattern.source}'`);
    for (const name of ["acme-archive", "archive.2026.eu", "a-.b"]) expect(bucketPattern.test(name)).toBe(true);
    for (const name of ["a..b", "ab-", "-ab", "a.", "Acme"]) expect(bucketPattern.test(name)).toBe(false);
  });
});

describe("telemetry archive layout", () => {
  it("writes Hive-style partitions in UTC", () => {
    expect(telemetryArchiveObjectKey({ hour, part: 2, prefix: "superlog/", signal: "logs" })).toBe(
      "superlog/logs/date=2026-03-05/hour=07/part-002.parquet",
    );
    expect(telemetryArchiveManifestKey({ hour, prefix: "" })).toBe("_manifests/date=2026-03-05/hour=07.json");
  });

  it("filters every table on the workspace and the hour", () => {
    for (const signal of ["logs", "traces", "metrics_gauge", "metrics_exponential_histogram"] as const) {
      const query = telemetryArchiveExportQuery(telemetryArchiveTable(signal));
      expect(query).toMatch(/\{organizationId:String\}/u);
      expect(query).toContain("toDateTime({start:UInt32}, 'UTC')");
      expect(query).toContain("toDateTime({end:UInt32}, 'UTC')");
    }
    expect(telemetryArchiveExportQuery(telemetryArchiveTable("logs"))).toContain("TimestampTime >=");
  });

  it("exports an hour once it has settled", () => {
    expect(nextArchiveHour(hour, new Date("2026-03-05T08:14:59.000Z"))).toBeNull();
    expect(nextArchiveHour(hour, new Date("2026-03-05T08:15:00.000Z"))).toEqual(hour);
  });
});

describe("telemetry archive slicing", () => {
  it("leaves an empty hour without files", () => {
    expect(sliceHourByMinuteCounts(new Map(), 100)).toEqual([]);
    expect(sliceHourByTotal(0, 100)).toEqual([]);
  });

  it("covers the whole hour in one file when it fits", () => {
    expect(sliceHourByMinuteCounts(new Map([[10, 40], [50, 50]]), 100)).toEqual([
      { endMinute: 60, rows: 90, startMinute: 0 },
    ]);
  });

  it("splits contiguous minute ranges at the row limit", () => {
    const counts = new Map(Array.from({ length: 60 }, (_, minute) => [minute, 10] as const));
    const ranges = sliceHourByMinuteCounts(counts, 250);
    expect(ranges[0]).toEqual({ endMinute: 25, rows: 250, startMinute: 0 });
    expect(ranges.at(-1)?.endMinute).toBe(60);
    for (let index = 1; index < ranges.length; index += 1) {
      expect(ranges[index]!.startMinute).toBe(ranges[index - 1]!.endMinute);
    }
    expect(ranges.reduce((sum, range) => sum + range.rows, 0)).toBe(600);
  });

  it("keeps a minute over the limit as its own range", () => {
    expect(sliceHourByMinuteCounts(new Map([[0, 5], [1, 500], [2, 5]]), 100)).toEqual([
      { endMinute: 1, rows: 5, startMinute: 0 },
      { endMinute: 2, rows: 500, startMinute: 1 },
      { endMinute: 60, rows: 5, startMinute: 2 },
    ]);
  });

  it("splits by total into equal contiguous ranges, at most one per minute", () => {
    const ranges = sliceHourByTotal(250, 100);
    expect(ranges).toEqual([
      { endMinute: 20, rows: 83, startMinute: 0 },
      { endMinute: 40, rows: 84, startMinute: 20 },
      { endMinute: 60, rows: 83, startMinute: 40 },
    ]);
    expect(ranges.reduce((sum, range) => sum + range.rows, 0)).toBe(250);
    const many = sliceHourByTotal(10_007, 1);
    expect(many).toHaveLength(60);
    expect(many.reduce((sum, range) => sum + range.rows, 0)).toBe(10_007);
  });

  it("plans files per signal with stable keys and a manifest", () => {
    const plan = planTelemetryArchiveHour({
      hour,
      prefix: "p/",
      slices: new Map([
        ["traces", [{ endMinute: 60, rows: 3, startMinute: 0 }]],
        ["logs", [{ endMinute: 30, rows: 1, startMinute: 0 }, { endMinute: 60, rows: 2, startMinute: 30 }]],
      ]),
    });
    expect(plan.hour).toBe(hour.toISOString());
    expect(plan.files.map((file) => [file.signal, file.key, file.start, file.end])).toEqual([
      ["logs", "p/logs/date=2026-03-05/hour=07/part-000.parquet", "2026-03-05T07:00:00.000Z", "2026-03-05T07:30:00.000Z"],
      ["logs", "p/logs/date=2026-03-05/hour=07/part-001.parquet", "2026-03-05T07:30:00.000Z", "2026-03-05T08:00:00.000Z"],
      ["traces", "p/traces/date=2026-03-05/hour=07/part-000.parquet", "2026-03-05T07:00:00.000Z", "2026-03-05T08:00:00.000Z"],
    ]);
    plan.files[0] = { ...plan.files[0]!, bytes: 100, done: true, rows: 7 };
    const manifest = JSON.parse(telemetryArchiveManifest(plan)) as {
      files: Array<{ rows: number | null }>;
      format: string;
      version: number;
    };
    expect(manifest).toMatchObject({ format: "parquet", version: 1 });
    // Rows as written, not as planned; unknown until a file is written.
    expect(manifest.files.map((file) => file.rows)).toEqual([7, null, null]);
  });
});
