import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { isAwsCommercialRegion } from "../../integrations/aws.js";

// A workspace's telemetry archive: every finished hour of its logs, traces,
// and metrics, written as Parquet files to an S3 bucket in the customer's AWS
// account. The customer deploys a CloudFormation stack with a role that may
// only put objects under one prefix and trusts this cell's archive broker.
// The worker assumes that role and streams each file straight from ClickHouse
// to S3.

const template = readFileSync(new URL("./aws-archive-cloudformation.yaml", import.meta.url), "utf8");

export function telemetryArchiveCloudFormationTemplate(): string {
  return template;
}

export const telemetryArchiveStatuses = ["awaiting_stack", "checking", "active", "failed"] as const;
export type TelemetryArchiveStatus = (typeof telemetryArchiveStatuses)[number];

export const TELEMETRY_ARCHIVE_ROLE_PREFIX = "SuperlogTelemetryArchive-";

export interface TelemetryArchiveConfig {
  // The broker role the customer's archive role trusts.
  principalArn: string;
}

const roleArnPattern = /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]+$/u;

// Archives are offered when this installation has an archive broker.
export function telemetryArchiveConfig(environment: NodeJS.ProcessEnv = process.env): TelemetryArchiveConfig | null {
  const principalArn = environment.TELEMETRY_ARCHIVE_PRINCIPAL_ARN?.trim();
  if (!principalArn || !roleArnPattern.test(principalArn)) return null;
  return { principalArn };
}

// The role name is stable per workspace, so a stack update or a second
// workspace archiving from the same AWS account never collides with it.
export function telemetryArchiveRoleName(organizationId: string): string {
  const digest = createHash("sha256").update(organizationId).digest("hex").slice(0, 12);
  return `${TELEMETRY_ARCHIVE_ROLE_PREFIX}${digest}`;
}

export function telemetryArchiveRoleArn(accountId: string, roleName: string): string {
  return `arn:aws:iam::${accountId}:role/${roleName}`;
}

export function createTelemetryArchiveExternalId(): string {
  return randomBytes(24).toString("hex");
}

// S3 bucket naming rules.
export const telemetryArchiveBucketSchema = z
  .string()
  .trim()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/u, "Use lowercase letters, numbers, dots, and hyphens")
  .refine((value) => !value.includes(".."), "Bucket names cannot contain two dots in a row")
  .refine((value) => !/^\d+\.\d+\.\d+\.\d+$/u.test(value), "Bucket names cannot look like an IP address");

// Stored without a leading slash and with a trailing one, or empty for the
// bucket root, so keys join without doubled slashes. No `*` or `?`: IAM reads
// them as wildcards in the role's resource ARN.
export const telemetryArchivePrefixSchema = z
  .string()
  .trim()
  .max(200)
  .transform((value) => value.replace(/^\/+/u, "").replace(/\/+$/u, ""))
  .refine((value) => /^[A-Za-z0-9!_.()/-]*$/u.test(value), "Use letters, numbers, and ! _ . ( ) / -")
  .refine((value) => !value || !value.split("/").some((part) => part === "" || part === "." || part === ".."), {
    message: "Remove empty, . or .. path segments",
  })
  .transform((value) => (value ? `${value}/` : ""));

// A short-lived link to the template in this installation's template bucket,
// which CloudFormation quick-create needs. Null when no bucket is configured.
export async function createTelemetryArchiveTemplateUrl(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const bucket = environment.AWS_INTEGRATION_TEMPLATE_BUCKET?.trim();
  const key = environment.TELEMETRY_ARCHIVE_TEMPLATE_KEY?.trim();
  const region = environment.AWS_INTEGRATION_TEMPLATE_REGION?.trim();
  if (!bucket || !key || !region || !isAwsCommercialRegion(region)) return null;
  return getSignedUrl(new S3Client({ region }), new GetObjectCommand({ Bucket: bucket, Key: key }), {
    expiresIn: 15 * 60,
  });
}

// The role name is a valid stack name too, and keeps one stack per workspace.
export function telemetryArchiveStackName(roleName: string): string {
  return roleName;
}

export function telemetryArchiveStackParameters(input: {
  bucket: string;
  createBucket: boolean;
  externalId: string;
  prefix: string;
  principalArn: string;
  roleName: string;
}): Record<string, string> {
  return {
    ArchivePrincipalArn: input.principalArn,
    BucketName: input.bucket,
    CreateBucket: input.createBucket ? "true" : "false",
    ExternalId: input.externalId,
    Prefix: input.prefix,
    RoleName: input.roleName,
  };
}

// Opens the stack in the bucket's region with its parameters filled in.
export function telemetryArchiveQuickCreateUrl(input: {
  parameters: Record<string, string>;
  region: string;
  stackName: string;
  templateUrl: string;
}): string {
  if (!isAwsCommercialRegion(input.region)) throw new Error("Choose a commercial AWS region");
  const query = new URLSearchParams({ stackName: input.stackName, templateURL: input.templateUrl });
  for (const [name, value] of Object.entries(input.parameters)) query.set(`param_${name}`, value);
  return `https://${input.region}.console.aws.amazon.com/cloudformation/home?region=${input.region}#/stacks/quickcreate?${query}`;
}

// Quotes a value for a POSIX shell.
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

// The same stack for people who deploy with the AWS CLI. Values are quoted,
// since a prefix can hold characters the shell would read.
export function telemetryArchiveDeployCommand(input: {
  parameters: Record<string, string>;
  region: string;
  stackName: string;
}): string {
  return [
    "aws cloudformation deploy \\",
    `  --region ${input.region} \\`,
    `  --stack-name ${input.stackName} \\`,
    "  --template-file superlog-telemetry-archive.yaml \\",
    "  --capabilities CAPABILITY_NAMED_IAM \\",
    "  --parameter-overrides \\",
    ...Object.entries(input.parameters).map(
      ([name, value], index, all) => `    ${shellQuote(`${name}=${value}`)}${index === all.length - 1 ? "" : " \\"}`,
    ),
  ].join("\n");
}

// The tables an archive exports, one key prefix each. Logs and traces are
// sized from the per-minute event rollup, metrics from the per-hour metric
// name rollup; exponential histograms have no rollup and are counted.
export type TelemetryArchiveSignal =
  | "logs"
  | "traces"
  | "metrics_gauge"
  | "metrics_sum"
  | "metrics_histogram"
  | "metrics_exponential_histogram"
  | "metrics_summary";

export type ArchiveRowCounter =
  | { kind: "events"; signal: "logs" | "traces" }
  | { kind: "metric_names"; metricKind: "gauge" | "sum" | "histogram" | "summary" }
  | { kind: "count" };

export interface TelemetryArchiveTable {
  counter: ArchiveRowCounter;
  // The workspace filter the table's skip index serves.
  projectFilter: string;
  signal: TelemetryArchiveSignal;
  table: string;
  // The time filter for [start, end), in whole seconds. Logs filter on the
  // second-precision primary key column; it equals the nanosecond timestamp
  // on whole-second bounds.
  timeFilter: string;
}

const projectColumnFilter = "SuperlogProjectId = {organizationId:String}";
const projectAttributeFilter = "ResourceAttributes['superlog.project_id'] = {organizationId:String}";
const bounds = (column: string) =>
  `${column} >= toDateTime({start:UInt32}, 'UTC') AND ${column} < toDateTime({end:UInt32}, 'UTC')`;

export const telemetryArchiveTables: readonly TelemetryArchiveTable[] = [
  {
    counter: { kind: "events", signal: "logs" },
    projectFilter: projectColumnFilter,
    signal: "logs",
    table: "otel_logs",
    timeFilter: bounds("TimestampTime"),
  },
  {
    counter: { kind: "events", signal: "traces" },
    projectFilter: projectColumnFilter,
    signal: "traces",
    table: "otel_traces",
    timeFilter: bounds("Timestamp"),
  },
  {
    counter: { kind: "metric_names", metricKind: "gauge" },
    projectFilter: projectAttributeFilter,
    signal: "metrics_gauge",
    table: "otel_metrics_gauge",
    timeFilter: bounds("TimeUnix"),
  },
  {
    counter: { kind: "metric_names", metricKind: "sum" },
    projectFilter: projectAttributeFilter,
    signal: "metrics_sum",
    table: "otel_metrics_sum",
    timeFilter: bounds("TimeUnix"),
  },
  {
    counter: { kind: "metric_names", metricKind: "histogram" },
    projectFilter: projectAttributeFilter,
    signal: "metrics_histogram",
    table: "otel_metrics_histogram",
    timeFilter: bounds("TimeUnix"),
  },
  {
    counter: { kind: "count" },
    projectFilter: projectAttributeFilter,
    signal: "metrics_exponential_histogram",
    table: "otel_metrics_exp_histogram",
    timeFilter: bounds("TimeUnix"),
  },
  {
    counter: { kind: "metric_names", metricKind: "summary" },
    projectFilter: projectAttributeFilter,
    signal: "metrics_summary",
    table: "otel_metrics_summary",
    timeFilter: bounds("TimeUnix"),
  },
];

export function telemetryArchiveTable(signal: TelemetryArchiveSignal): TelemetryArchiveTable {
  const table = telemetryArchiveTables.find((candidate) => candidate.signal === signal);
  if (!table) throw new Error(`Unknown archive signal ${signal}`);
  return table;
}

// Every column the collector wrote, in table order. Materialized columns are
// left out by SELECT *.
export function telemetryArchiveExportQuery(table: TelemetryArchiveTable): string {
  return `SELECT * FROM ${table.table} WHERE ${table.projectFilter} AND ${table.timeFilter}`;
}

const hourMs = 60 * 60 * 1000;
const minuteMs = 60 * 1000;

// An hour is exported once it ended this long ago, so rows the collector is
// still batching land first. Rows that arrive later are not archived.
export const telemetryArchiveSettleMs = 15 * minuteMs;

export function startOfHour(date: Date): Date {
  return new Date(Math.floor(date.getTime() / hourMs) * hourMs);
}

// The next hour to export after `exportedThrough`, or null while it has not
// settled.
export function nextArchiveHour(exportedThrough: Date, now: Date): Date | null {
  const hour = startOfHour(exportedThrough);
  return hour.getTime() + hourMs + telemetryArchiveSettleMs <= now.getTime() ? hour : null;
}

export interface TelemetryArchiveFile {
  done: boolean;
  // Exclusive end and inclusive start, as ISO strings.
  end: string;
  key: string;
  // Rows the rollups counted when the hour was planned. For exponential
  // histograms, which are counted for the whole hour, an even share of it.
  plannedRows: number;
  // Bytes and rows written, once done.
  bytes?: number;
  rows?: number;
  signal: TelemetryArchiveSignal;
  start: string;
}

// The files for one hour. It is stored before the first upload, so a retry
// writes the same keys with the same bounds and never leaves an overlapping
// file behind.
export interface TelemetryArchiveHourPlan {
  files: TelemetryArchiveFile[];
  hour: string;
}

export const telemetryArchiveHourPlanSchema: z.ZodType<TelemetryArchiveHourPlan> = z.object({
  files: z.array(
    z.object({
      bytes: z.number().int().nonnegative().optional(),
      done: z.boolean(),
      end: z.string(),
      key: z.string(),
      plannedRows: z.number().int().nonnegative(),
      rows: z.number().int().nonnegative().optional(),
      signal: z.enum([
        "logs",
        "traces",
        "metrics_gauge",
        "metrics_sum",
        "metrics_histogram",
        "metrics_exponential_histogram",
        "metrics_summary",
      ]),
      start: z.string(),
    }),
  ),
  hour: z.string(),
});

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

// Hive-style partitions, so Athena, Spark, and DuckDB read date and hour as
// columns: <prefix><signal>/date=YYYY-MM-DD/hour=HH/part-NNN.parquet
export function telemetryArchiveObjectKey(input: {
  hour: Date;
  part: number;
  prefix: string;
  signal: TelemetryArchiveSignal;
}): string {
  const date = `${input.hour.getUTCFullYear()}-${pad(input.hour.getUTCMonth() + 1)}-${pad(input.hour.getUTCDate())}`;
  return `${input.prefix}${input.signal}/date=${date}/hour=${pad(input.hour.getUTCHours())}/part-${pad(input.part, 3)}.parquet`;
}

// Lists an hour's files once all of them are written, so a reader knows the
// hour is complete.
export function telemetryArchiveManifestKey(input: { hour: Date; prefix: string }): string {
  const date = `${input.hour.getUTCFullYear()}-${pad(input.hour.getUTCMonth() + 1)}-${pad(input.hour.getUTCDate())}`;
  return `${input.prefix}_manifests/date=${date}/hour=${pad(input.hour.getUTCHours())}.json`;
}

export function telemetryArchiveCheckKey(prefix: string): string {
  return `${prefix}_superlog/connection-check.txt`;
}

export interface ArchiveMinuteRange {
  endMinute: number;
  rows: number;
  startMinute: number;
}

// Splits an hour into contiguous minute ranges of at most `maxRows` rows
// each, from per-minute row counts. A single minute over the limit stays one
// range. Returns no ranges for an hour without rows.
export function sliceHourByMinuteCounts(
  counts: ReadonlyMap<number, number>,
  maxRows: number,
): ArchiveMinuteRange[] {
  let total = 0;
  for (const count of counts.values()) total += count;
  if (total === 0) return [];
  const ranges: ArchiveMinuteRange[] = [];
  let start = 0;
  let rows = 0;
  for (let minute = 0; minute < 60; minute += 1) {
    const count = counts.get(minute) ?? 0;
    if (minute > start && rows + count > maxRows) {
      ranges.push({ endMinute: minute, rows, startMinute: start });
      start = minute;
      rows = 0;
    }
    rows += count;
  }
  ranges.push({ endMinute: 60, rows, startMinute: start });
  return ranges;
}

// Splits an hour into equal minute ranges from its total row count. Each
// range gets its share of the total, rounded so the shares add up to it.
export function sliceHourByTotal(
  total: number,
  maxRows: number,
): ArchiveMinuteRange[] {
  if (total <= 0) return [];
  const parts = Math.min(60, Math.max(1, Math.ceil(total / maxRows)));
  const share = (minute: number) => Math.round((total * minute) / 60);
  return Array.from({ length: parts }, (_, index) => {
    const startMinute = Math.round((index * 60) / parts);
    const endMinute = Math.round(((index + 1) * 60) / parts);
    return { endMinute, rows: share(endMinute) - share(startMinute), startMinute };
  });
}

export function planTelemetryArchiveHour(input: {
  hour: Date;
  prefix: string;
  slices: ReadonlyMap<TelemetryArchiveSignal, readonly ArchiveMinuteRange[]>;
}): TelemetryArchiveHourPlan {
  const files: TelemetryArchiveFile[] = [];
  for (const { signal } of telemetryArchiveTables) {
    const ranges = input.slices.get(signal) ?? [];
    ranges.forEach((range, part) => {
      files.push({
        done: false,
        end: new Date(input.hour.getTime() + range.endMinute * minuteMs).toISOString(),
        key: telemetryArchiveObjectKey({ hour: input.hour, part, prefix: input.prefix, signal }),
        plannedRows: range.rows,
        signal,
        start: new Date(input.hour.getTime() + range.startMinute * minuteMs).toISOString(),
      });
    });
  }
  return { files, hour: input.hour.toISOString() };
}

export function telemetryArchiveManifest(plan: TelemetryArchiveHourPlan): string {
  return `${JSON.stringify(
    {
      files: plan.files.map((file) => ({
        bytes: file.bytes ?? null,
        end: file.end,
        key: file.key,
        // As ClickHouse reported when it wrote the file.
        rows: file.rows ?? null,
        signal: file.signal,
        start: file.start,
      })),
      format: "parquet",
      hour: plan.hour,
      version: 1,
    },
    null,
    2,
  )}\n`;
}
