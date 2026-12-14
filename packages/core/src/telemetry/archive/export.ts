import { randomBytes } from "node:crypto";
import { Transform, type Readable } from "node:stream";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleCommand, STSClient, type Credentials } from "@aws-sdk/client-sts";
import { Upload } from "@aws-sdk/lib-storage";
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { AWS_MCP_SIGNING_REGION, type AwsTemporaryCredentials } from "../../integrations/aws.js";
import { telemetryClickHouseConfig } from "../client.js";
import {
  type ArchiveMinuteRange,
  planTelemetryArchiveHour,
  sliceHourByMinuteCounts,
  sliceHourByTotal,
  telemetryArchiveCheckKey,
  type TelemetryArchiveConfig,
  telemetryArchiveExportQuery,
  type TelemetryArchiveFile,
  type TelemetryArchiveHourPlan,
  telemetryArchiveManifest,
  telemetryArchiveManifestKey,
  telemetryArchiveRoleArn,
  type TelemetryArchiveSignal,
  telemetryArchiveTable,
  type TelemetryArchiveTable,
  telemetryArchiveTables,
} from "./archive.js";

export interface TelemetryArchiveTarget {
  accountId: string;
  bucket: string;
  externalId: string;
  organizationId: string;
  prefix: string;
  region: string;
  roleName: string;
}

// The customer refused access: the role is gone, its trust or policy does not
// match, or the bucket is missing. The archive stops until someone checks it
// again. Other failures, such as throttling or a slow query, are retried.
export class TelemetryArchiveAccessError extends Error {}

const accessErrorNames = new Set([
  "AccessDenied",
  "AccessDeniedException",
  "AllAccessDisabled",
  "InvalidAccessKeyId",
  "KMS.DisabledException",
  "KMS.NotFoundException",
  "NoSuchBucket",
  "PermanentRedirect",
]);

export function isTelemetryArchiveAccessError(error: unknown): boolean {
  if (error instanceof TelemetryArchiveAccessError) return true;
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && accessErrorNames.has(name);
}

function temporaryCredentials(credentials: Credentials | undefined, stage: string): AwsTemporaryCredentials {
  if (!credentials?.AccessKeyId || !credentials.SecretAccessKey || !credentials.SessionToken || !credentials.Expiration) {
    throw new Error(`AWS did not return credentials while assuming the ${stage} role`);
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    expiration: credentials.Expiration,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
}

type StsFactory = (credentials?: AwsTemporaryCredentials) => Pick<STSClient, "send">;

const defaultSts: StsFactory = (credentials) =>
  new STSClient({ region: AWS_MCP_SIGNING_REGION, ...(credentials ? { credentials } : {}) });

// Limits the session to putting objects under the archive prefix, whatever
// else the customer's role was given. KMS keys can be used only through S3.
export function telemetryArchiveSessionPolicy(
  target: Pick<TelemetryArchiveTarget, "bucket" | "prefix" | "region">,
): string {
  return JSON.stringify({
    Statement: [
      {
        Action: ["s3:PutObject", "s3:AbortMultipartUpload"],
        Effect: "Allow",
        Resource: `arn:aws:s3:::${target.bucket}/${target.prefix}*`,
      },
      {
        Action: ["kms:GenerateDataKey", "kms:Decrypt"],
        Condition: { StringEquals: { "kms:ViaService": `s3.${target.region}.amazonaws.com` } },
        Effect: "Allow",
        Resource: "*",
      },
    ],
    Version: "2012-10-17",
  });
}

export async function assumeTelemetryArchiveRole(
  target: TelemetryArchiveTarget,
  options: { config: TelemetryArchiveConfig; sts?: StsFactory },
): Promise<AwsTemporaryCredentials> {
  const sts = options.sts ?? defaultSts;
  const suffix = randomBytes(8).toString("hex");
  const broker = temporaryCredentials(
    (
      await sts().send(
        new AssumeRoleCommand({
          DurationSeconds: 3600,
          RoleArn: options.config.principalArn,
          RoleSessionName: `superlog-archive-broker-${suffix}`,
        }),
      )
    ).Credentials,
    "archive broker",
  );
  try {
    const customer = await sts(broker).send(
      new AssumeRoleCommand({
        DurationSeconds: 3600,
        ExternalId: target.externalId,
        Policy: telemetryArchiveSessionPolicy(target),
        RoleArn: telemetryArchiveRoleArn(target.accountId, target.roleName),
        RoleSessionName: `superlog-archive-${suffix}`,
      }),
    );
    return temporaryCredentials(customer.Credentials, "archive");
  } catch (error) {
    if (isTelemetryArchiveAccessError(error)) {
      throw new TelemetryArchiveAccessError(
        `Superlog could not assume ${target.roleName} in AWS account ${target.accountId}. Check that the archive stack is deployed and up to date.`,
        { cause: error },
      );
    }
    throw error;
  }
}

export function telemetryArchiveS3Client(target: Pick<TelemetryArchiveTarget, "region">, credentials: AwsTemporaryCredentials): S3Client {
  return new S3Client({ credentials, followRegionRedirects: true, region: target.region });
}

// Writes a small object to prove the role, bucket, and prefix work.
export async function checkTelemetryArchiveAccess(
  target: TelemetryArchiveTarget,
  options: { config: TelemetryArchiveConfig; now?: Date; s3?: (credentials: AwsTemporaryCredentials) => Pick<S3Client, "send">; sts?: StsFactory },
): Promise<void> {
  const credentials = await assumeTelemetryArchiveRole(target, options);
  const s3 = options.s3?.(credentials) ?? telemetryArchiveS3Client(target, credentials);
  try {
    await s3.send(
      new PutObjectCommand({
        Body: `Superlog checked that it can write the telemetry archive here at ${(options.now ?? new Date()).toISOString()}.\n`,
        Bucket: target.bucket,
        ContentType: "text/plain; charset=utf-8",
        Key: telemetryArchiveCheckKey(target.prefix),
      }),
    );
  } catch (error) {
    if (isTelemetryArchiveAccessError(error)) {
      throw new TelemetryArchiveAccessError(
        `Superlog could not write to s3://${target.bucket}/${target.prefix}. Check the bucket name, its region, and the role's policy.`,
        { cause: error },
      );
    }
    throw error;
  }
}

// Exports run on their own ClickHouse connection with a longer timeout than
// interactive reads, so a large file never holds up alert checks.
let archiveClient: ClickHouseClient | undefined;

export function getTelemetryArchiveClickHouseClient(environment: NodeJS.ProcessEnv = process.env): ClickHouseClient | null {
  if (archiveClient) return archiveClient;
  const config = telemetryClickHouseConfig(environment);
  if (!config) return null;
  archiveClient = createClient({
    ...config,
    // The server answers only when a file's query ends. Progress headers keep
    // the connection busy meanwhile.
    clickhouse_settings: {
      ...config.clickhouse_settings,
      http_headers_progress_interval_ms: "10000",
      send_progress_in_http_headers: 1,
    },
    max_open_connections: 1,
    request_timeout: 120_000,
  });
  return archiveClient;
}

// Rows per file. A file's query must finish within the read-only user's
// 60-second limit on one thread.
export function telemetryArchiveMaxRowsPerFile(environment: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(environment.TELEMETRY_ARCHIVE_MAX_ROWS_PER_FILE);
  return Number.isInteger(configured) && configured > 0 ? configured : 500_000;
}

function hourParams(organizationId: string, hour: Date) {
  const start = Math.floor(hour.getTime() / 1000);
  return { end: start + 3600, organizationId, start };
}

async function countRanges(
  client: ClickHouseClient,
  table: TelemetryArchiveTable,
  organizationId: string,
  hour: Date,
  maxRows: number,
): Promise<ArchiveMinuteRange[]> {
  const params = hourParams(organizationId, hour);
  const counter = table.counter;
  if (counter.kind === "events") {
    const result = await client.query({
      format: "JSONEachRow",
      query: `
        SELECT toUInt8(toMinute(minute)) AS m, sum(c) AS c
        FROM events_per_minute
        WHERE project_id = {organizationId:String}
          AND signal = {signal:String}
          AND minute >= toDateTime({start:UInt32}, 'UTC') AND minute < toDateTime({end:UInt32}, 'UTC')
        GROUP BY m`,
      query_params: { ...params, signal: counter.signal },
    });
    const rows = await result.json<{ c: number | string; m: number }>();
    return sliceHourByMinuteCounts(new Map(rows.map((row) => [Number(row.m), Number(row.c)])), maxRows);
  }
  const result =
    counter.kind === "metric_names"
      ? await client.query({
          format: "JSONEachRow",
          query: `
            SELECT sum(c) AS c
            FROM metric_names_per_hour
            WHERE project_id = {organizationId:String}
              AND kind = {kind:String}
              AND hour = toDateTime({start:UInt32}, 'UTC')`,
          query_params: { ...params, kind: counter.metricKind },
        })
      : await client.query({
          format: "JSONEachRow",
          query: `SELECT count() AS c FROM ${table.table} WHERE ${table.projectFilter} AND ${table.timeFilter}`,
          query_params: params,
        });
  const [row] = await result.json<{ c: number | string }>();
  return sliceHourByTotal(Number(row?.c ?? 0), maxRows);
}

// Decides the hour's files from the rollups. Tables without rows in the hour
// get no file.
export async function planTelemetryArchiveHourFromStore(input: {
  client: ClickHouseClient;
  hour: Date;
  maxRows: number;
  organizationId: string;
  prefix: string;
}): Promise<TelemetryArchiveHourPlan> {
  const slices = new Map<TelemetryArchiveSignal, ArchiveMinuteRange[]>();
  for (const table of telemetryArchiveTables) {
    slices.set(table.signal, await countRanges(input.client, table, input.organizationId, input.hour, input.maxRows));
  }
  return planTelemetryArchiveHour({ hour: input.hour, prefix: input.prefix, slices });
}

const parquetMagic = Buffer.from("PAR1");

// Counts the bytes and fails the upload unless the stream is a whole Parquet
// file, so a cut-off response never lands as an archive object.
export function parquetByteCounter(): Transform & { bytes: () => number } {
  let bytes = 0;
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  const counter = new Transform({
    flush(callback) {
      if (bytes < 8 || !head.subarray(0, 4).equals(parquetMagic) || !tail.equals(parquetMagic)) {
        callback(new Error("ClickHouse did not return a complete Parquet file"));
        return;
      }
      callback();
    },
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (head.length < 4) head = Buffer.concat([head, chunk]).subarray(0, 4);
      tail = Buffer.concat([tail, chunk]).subarray(-4);
      callback(null, chunk);
    },
  });
  return Object.assign(counter, { bytes: () => bytes });
}

export interface TelemetryArchiveUploader {
  upload(input: { body: Readable; bucket: string; contentType: string; key: string }): Promise<void>;
  put(input: { body: string; bucket: string; contentType: string; key: string }): Promise<void>;
}

export function s3TelemetryArchiveUploader(s3: S3Client): TelemetryArchiveUploader {
  return {
    async put(input) {
      await s3.send(new PutObjectCommand({ Body: input.body, Bucket: input.bucket, ContentType: input.contentType, Key: input.key }));
    },
    async upload(input) {
      await new Upload({
        client: s3,
        leavePartsOnError: false,
        params: { Body: input.body, Bucket: input.bucket, ContentType: input.contentType, Key: input.key },
        partSize: 16 * 1024 * 1024,
        queueSize: 2,
      }).done();
    },
  };
}

// Streams one file from ClickHouse to S3 and returns its size and row count.
// The server finishes the query before it answers, so a failed query returns
// an error instead of a truncated file, and its summary has the final count.
export async function exportTelemetryArchiveFile(input: {
  bucket: string;
  client: ClickHouseClient;
  file: TelemetryArchiveFile;
  organizationId: string;
  uploader: TelemetryArchiveUploader;
}): Promise<{ bytes: number; rows: number | undefined }> {
  const table = telemetryArchiveTable(input.file.signal);
  const { stream, summary } = await input.client.exec({
    clickhouse_settings: {
      max_execution_time: 60,
      output_format_parquet_compression_method: "zstd",
      wait_end_of_query: 1,
    },
    query: `${telemetryArchiveExportQuery(table)} FORMAT Parquet`,
    query_params: {
      end: Math.floor(Date.parse(input.file.end) / 1000),
      organizationId: input.organizationId,
      start: Math.floor(Date.parse(input.file.start) / 1000),
    },
  });
  const counter = parquetByteCounter();
  stream.on("error", (error) => counter.destroy(error));
  await input.uploader.upload({
    body: stream.pipe(counter),
    bucket: input.bucket,
    contentType: "application/vnd.apache.parquet",
    key: input.file.key,
  });
  const rows = Number(summary?.result_rows);
  return { bytes: counter.bytes(), rows: Number.isSafeInteger(rows) && rows >= 0 ? rows : undefined };
}

export async function writeTelemetryArchiveManifest(input: {
  bucket: string;
  plan: TelemetryArchiveHourPlan;
  prefix: string;
  uploader: TelemetryArchiveUploader;
}): Promise<void> {
  await input.uploader.put({
    body: telemetryArchiveManifest(input.plan),
    bucket: input.bucket,
    contentType: "application/json",
    key: telemetryArchiveManifestKey({ hour: new Date(input.plan.hour), prefix: input.prefix }),
  });
}
