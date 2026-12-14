import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkTelemetryArchive,
  fetchTelemetryArchive,
  saveTelemetryArchiveDestination,
  telemetryArchiveLocation,
  telemetryArchiveStatusText,
} from "./telemetry-archive-api";

function respond(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchTelemetryArchive", () => {
  it("returns null when the workspace cannot archive here", async () => {
    respond(404, { error: "Telemetry archives are not available" });

    await expect(fetchTelemetryArchive()).resolves.toBeNull();
  });

  it("returns the archive state", async () => {
    respond(200, { archive: null, canManage: true });

    await expect(fetchTelemetryArchive()).resolves.toEqual({ archive: null, canManage: true });
  });

  it("throws the server's message on other failures", async () => {
    respond(500, { error: "Database unavailable" });

    await expect(fetchTelemetryArchive()).rejects.toThrow("Database unavailable");
  });
});

describe("saving and checking", () => {
  it("sends the destination and returns the saved archive", async () => {
    const fetchMock = respond(200, { archive: { bucket: "example-archive" } });

    await expect(
      saveTelemetryArchiveDestination({ bucket: "example-archive", createBucket: false, prefix: "", region: "eu-west-1" }),
    ).resolves.toEqual({ bucket: "example-archive" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/telemetry/archive",
      expect.objectContaining({ method: "PUT" }),
    );
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(init.body as string)).toEqual({
      bucket: "example-archive",
      createBucket: false,
      prefix: "",
      region: "eu-west-1",
    });
  });

  it("throws the server's message when a save or check is refused", async () => {
    respond(409, { error: "Another workspace already archives to this bucket and prefix" });

    await expect(checkTelemetryArchive("123456789012")).rejects.toThrow(
      "Another workspace already archives to this bucket and prefix",
    );
  });
});

describe("telemetryArchiveStatusText", () => {
  const format = (iso: string) => `at ${iso}`;

  it("describes each status", () => {
    expect(telemetryArchiveStatusText({ exportedThrough: null, status: "awaiting_stack" }, format)).toBe(
      "Waiting for the CloudFormation stack",
    );
    expect(telemetryArchiveStatusText({ exportedThrough: null, status: "checking" }, format)).toBe(
      "Checking access to the bucket…",
    );
    expect(telemetryArchiveStatusText({ exportedThrough: null, status: "failed" }, format)).toBe(
      "Superlog cannot write to the bucket",
    );
    expect(telemetryArchiveStatusText({ exportedThrough: null, status: "active" }, format)).toBe("Archiving");
    expect(
      telemetryArchiveStatusText({ exportedThrough: "2026-01-01T05:00:00.000Z", status: "active" }, format),
    ).toBe("Archiving. Complete through at 2026-01-01T05:00:00.000Z");
  });
});

describe("telemetryArchiveLocation", () => {
  it("joins the bucket and prefix", () => {
    expect(telemetryArchiveLocation({ bucket: "example-archive", prefix: "superlog/" })).toBe(
      "s3://example-archive/superlog/",
    );
  });
});
