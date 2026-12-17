import { parseError } from "@clickhouse/client";
import { describe, expect, it } from "vitest";
import { telemetryWindow, timedRead } from "./reads.js";

describe("telemetryWindow", () => {
  const now = new Date("2026-10-16T10:00:00.000Z");

  it("reads back from now, or from an explicit start", () => {
    expect(telemetryWindow({ range: "1h" }, now)).toEqual({
      since: "2026-10-16T09:00:00.000Z",
      until: "2026-10-16T10:00:00.000Z",
    });
    expect(telemetryWindow({ range: "1h", since: "2026-10-01T00:00:00+02:00" }, now)).toEqual({
      since: "2026-09-30T22:00:00.000Z",
      until: "2026-10-16T10:00:00.000Z",
    });
    expect(telemetryWindow({ range: "15m", until: "2026-10-15T12:00:00Z" }, now)).toEqual({
      since: "2026-10-15T11:45:00.000Z",
      until: "2026-10-15T12:00:00.000Z",
    });
  });

  it("rejects backwards windows and windows over 30 days", () => {
    expect(() => telemetryWindow({ range: "1h", since: "2026-10-16T11:00:00Z" }, now))
      .toThrow("`since` must be before `until`.");
    expect(() => telemetryWindow({ range: "1h", since: "2026-09-01T00:00:00Z" }, now))
      .toThrow("The window can be at most 30 days.");
  });
});

describe("timedRead", () => {
  // The text ClickHouse 26.8.21 answered with while a table held an empty
  // part left by a TTL drop.
  const storageReadFailure = parseError(
    "Code: 33. DB::Exception: Cannot read all data. Bytes read: 0. Bytes expected: 8: (while reading prefix of column ResourceAttributes.key_superlog.project_id). (CANNOT_READ_ALL_DATA) (version 26.8.21.10 (official build))",
  );

  it("asks for a later retry when ClickHouse can't read its stored data", async () => {
    expect(storageReadFailure).toMatchObject({ code: "33", type: "CANNOT_READ_ALL_DATA" });

    await expect(timedRead(() => Promise.reject(storageReadFailure))).rejects.toMatchObject({
      code: "telemetry_storage_unavailable",
      message: "Telemetry storage could not be read just now. Retry the same request in a few minutes.",
      name: "TelemetryReadError",
    });
  });

  it("asks for a narrower query when ClickHouse times out", async () => {
    await expect(timedRead(() => Promise.reject(Object.assign(new Error("Timeout error."), { code: "159" }))))
      .rejects.toMatchObject({
        code: "telemetry_query_timeout",
        message: "The query did not finish in time. Retry with a shorter window, more filters, or a lower limit.",
        name: "TelemetryReadError",
      });
  });

  it("passes other ClickHouse errors on unchanged", async () => {
    const unknownTable = parseError("Code: 60. DB::Exception: Unknown table expression identifier 'otel_missing'. (UNKNOWN_TABLE) (version 26.8.21.10 (official build))");

    await expect(timedRead(() => Promise.reject(unknownTable))).rejects.toBe(unknownTable);
  });
});
