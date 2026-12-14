import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it, vi } from "vitest";
import {
  assumeTelemetryArchiveRole,
  checkTelemetryArchiveAccess,
  exportTelemetryArchiveFile,
  isTelemetryArchiveAccessError,
  parquetByteCounter,
  planTelemetryArchiveHourFromStore,
  TelemetryArchiveAccessError,
  telemetryArchiveSessionPolicy,
  type TelemetryArchiveTarget,
} from "./export.js";

const target: TelemetryArchiveTarget = {
  accountId: "111122223333",
  bucket: "acme-archive",
  externalId: "e".repeat(48),
  organizationId: "00000000-0000-4000-8000-000000000001",
  prefix: "superlog/",
  region: "eu-west-1",
  roleName: "SuperlogTelemetryArchive-abc123",
};
const config = { principalArn: "arn:aws:iam::999988887777:role/ArchiveBroker" };
const credentials = {
  AccessKeyId: "AKIAEXAMPLE",
  Expiration: new Date("2030-01-01T00:00:00Z"),
  SecretAccessKey: "secret",
  SessionToken: "token",
};

function parquet(body = "rows"): Buffer {
  return Buffer.from(`PAR1${body}PAR1`);
}

describe("archive role", () => {
  it("assumes the broker, then the customer's role with the external ID and a put-only session policy", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const sts = () => ({ send: vi.fn(async (command: { input: Record<string, unknown> }) => {
      sent.push(command.input);
      return { Credentials: credentials };
    }) });
    await assumeTelemetryArchiveRole(target, { config, sts: sts as never });
    expect(sent[0]).toMatchObject({ RoleArn: config.principalArn });
    expect(sent[1]).toMatchObject({
      ExternalId: target.externalId,
      RoleArn: "arn:aws:iam::111122223333:role/SuperlogTelemetryArchive-abc123",
    });
    const policy = JSON.parse(sent[1]!.Policy as string) as { Statement: Array<{ Action: string[]; Resource: string }> };
    expect(policy.Statement[0]).toEqual({
      Action: ["s3:PutObject", "s3:AbortMultipartUpload"],
      Effect: "Allow",
      Resource: "arn:aws:s3:::acme-archive/superlog/*",
    });
    expect(telemetryArchiveSessionPolicy(target)).not.toContain("s3:GetObject");
    // KMS keys work only through S3 in the bucket's region.
    expect(policy.Statement[1]).toMatchObject({
      Condition: { StringEquals: { "kms:ViaService": "s3.eu-west-1.amazonaws.com" } },
    });
  });

  it("reports a refused role as an access error", async () => {
    let calls = 0;
    const sts = () => ({ send: vi.fn(async () => {
      calls += 1;
      if (calls === 1) return { Credentials: credentials };
      throw Object.assign(new Error("not authorized"), { name: "AccessDenied" });
    }) });
    const error = await assumeTelemetryArchiveRole(target, { config, sts: sts as never }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(TelemetryArchiveAccessError);
    expect((error as Error).message).toContain("SuperlogTelemetryArchive-abc123");
  });

  it("checks access by writing a small object under the prefix", async () => {
    const sts = () => ({ send: vi.fn(async () => ({ Credentials: credentials })) });
    const put = vi.fn<(command: { input: Record<string, unknown> }) => Promise<object>>(async () => ({}));
    await checkTelemetryArchiveAccess(target, { config, s3: () => ({ send: put }) as never, sts: sts as never });
    expect(put.mock.calls[0]![0].input).toMatchObject({
      Bucket: "acme-archive",
      Key: "superlog/_superlog/connection-check.txt",
    });

    const denied = vi.fn(async () => {
      throw Object.assign(new Error("no bucket"), { name: "NoSuchBucket" });
    });
    await expect(
      checkTelemetryArchiveAccess(target, { config, s3: () => ({ send: denied }) as never, sts: sts as never }),
    ).rejects.toBeInstanceOf(TelemetryArchiveAccessError);
  });

  it("treats only refusals as access errors", () => {
    expect(isTelemetryArchiveAccessError(Object.assign(new Error("x"), { name: "AccessDenied" }))).toBe(true);
    expect(isTelemetryArchiveAccessError(Object.assign(new Error("x"), { name: "SlowDown" }))).toBe(false);
    expect(isTelemetryArchiveAccessError(new Error("timeout"))).toBe(false);
  });
});

describe("parquet byte counter", () => {
  it("passes a whole Parquet file through and counts it", async () => {
    const counter = parquetByteCounter();
    const output = await buffer(Readable.from([Buffer.from("PA"), Buffer.from("R1abc"), Buffer.from("PAR1")]).pipe(counter));
    expect(output.toString()).toBe("PAR1abcPAR1");
    expect(counter.bytes()).toBe(11);
  });

  it("fails a cut-off or non-Parquet response", async () => {
    await expect(buffer(Readable.from([Buffer.from("PAR1abc")]).pipe(parquetByteCounter()))).rejects.toThrow(
      /complete Parquet/u,
    );
    await expect(buffer(Readable.from([Buffer.from("Code: 241. DB::Exception")]).pipe(parquetByteCounter()))).rejects.toThrow(
      /complete Parquet/u,
    );
    // A whole header but no footer.
    await expect(buffer(Readable.from([Buffer.from("PAR1abcdefgh")]).pipe(parquetByteCounter()))).rejects.toThrow(
      /complete Parquet/u,
    );
  });
});

describe("archive export", () => {
  it("streams one file's query as Parquet to its key", async () => {
    const exec = vi.fn<
      (params: { clickhouse_settings: Record<string, unknown>; query: string; query_params: Record<string, unknown> }) => Promise<object>
    >(async () => ({
      query_id: "q",
      response_headers: {},
      stream: Readable.from([parquet()]),
      summary: { result_rows: "10" },
    }));
    const uploaded: Array<{ body: Buffer; key: string }> = [];
    const written = await exportTelemetryArchiveFile({
      bucket: "acme-archive",
      client: { exec } as unknown as ClickHouseClient,
      file: {
        done: false,
        end: "2026-03-05T07:30:00.000Z",
        key: "superlog/logs/date=2026-03-05/hour=07/part-000.parquet",
        plannedRows: 10,
        signal: "logs",
        start: "2026-03-05T07:00:00.000Z",
      },
      organizationId: target.organizationId,
      uploader: {
        put: vi.fn(),
        upload: async (input) => {
          uploaded.push({ body: await buffer(input.body), key: input.key });
        },
      },
    });
    expect(written).toEqual({ bytes: 12, rows: 10 });
    expect(uploaded).toEqual([{ body: parquet(), key: "superlog/logs/date=2026-03-05/hour=07/part-000.parquet" }]);
    const params = exec.mock.calls[0]![0];
    expect(params.query).toMatch(/FROM otel_logs WHERE .* FORMAT Parquet$/u);
    expect(params.query_params).toEqual({
      end: Date.parse("2026-03-05T07:30:00.000Z") / 1000,
      organizationId: target.organizationId,
      start: Date.parse("2026-03-05T07:00:00.000Z") / 1000,
    });
    expect(params.clickhouse_settings).toMatchObject({ wait_end_of_query: 1 });
  });

  it("plans files from the rollups and skips tables without rows", async () => {
    const query = vi.fn(async (params: { query: string; query_params: Record<string, unknown> }) => ({
      json: async () => {
        if (params.query.includes("events_per_minute")) {
          return params.query_params.signal === "logs" ? [{ c: "300", m: 5 }, { c: "300", m: 40 }] : [];
        }
        if (params.query.includes("metric_names_per_hour")) {
          return [{ c: params.query_params.kind === "sum" ? "50" : "0" }];
        }
        return [{ c: "0" }];
      },
    }));
    const plan = await planTelemetryArchiveHourFromStore({
      client: { query } as unknown as ClickHouseClient,
      hour: new Date("2026-03-05T07:00:00.000Z"),
      maxRows: 500,
      organizationId: target.organizationId,
      prefix: "",
    });
    expect(plan.files.map((file) => [file.signal, file.start, file.end, file.plannedRows])).toEqual([
      ["logs", "2026-03-05T07:00:00.000Z", "2026-03-05T07:40:00.000Z", 300],
      ["logs", "2026-03-05T07:40:00.000Z", "2026-03-05T08:00:00.000Z", 300],
      ["metrics_sum", "2026-03-05T07:00:00.000Z", "2026-03-05T08:00:00.000Z", 50],
    ]);
    for (const call of query.mock.calls) expect(call[0].query_params.organizationId).toBe(target.organizationId);
  });
});
