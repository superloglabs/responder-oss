import { describe, expect, it } from "vitest";
import { agentSetupPrompt, defaultIngestKeyName, existingOpenTelemetryPrompt, ingestKeyPlaceholder, ingestKeyUsage, openTelemetryPrompt, otlpEnvironment } from "./ingest-keys-api";

describe("otlpEnvironment", () => {
  it("points an SDK at this cell's ingest endpoint with the key", () => {
    expect(otlpEnvironment("https://superlog.sh/", "sl_ingest_x")).toBe(
      [
        "export OTEL_EXPORTER_OTLP_ENDPOINT=https://superlog.sh/api/ingest",
        "export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf",
        "export OTEL_EXPORTER_OTLP_HEADERS=x-api-key=sl_ingest_x",
      ].join("\n"),
    );
  });
});

describe("openTelemetryPrompt", () => {
  it("asks for all three signals over OTLP with the key", () => {
    const prompt = openTelemetryPrompt("https://superlog.sh", "sl_ingest_x");

    expect(prompt).toContain("logs, traces and metrics");
    expect(prompt).toContain("   OTEL_EXPORTER_OTLP_ENDPOINT=https://superlog.sh/api/ingest");
    expect(prompt).toContain("   OTEL_EXPORTER_OTLP_HEADERS=x-api-key=sl_ingest_x");
    expect(prompt).not.toContain("export ");
  });

  it("uses a placeholder until a key exists", () => {
    expect(openTelemetryPrompt("https://superlog.sh")).toContain(`x-api-key=${ingestKeyPlaceholder}`);
  });
});

describe("existingOpenTelemetryPrompt", () => {
  it("adds Superlog next to the exporters a project already has", () => {
    const prompt = existingOpenTelemetryPrompt("https://superlog.sh/", "sl_ingest_x");

    expect(prompt).toContain("keep every existing exporter working");
    expect(prompt).toContain("   endpoint: https://superlog.sh/api/ingest");
    expect(prompt).toContain("   header:   x-api-key=sl_ingest_x");
    expect(prompt).toContain("otlphttp/superlog");
  });

  it("uses a placeholder until a key exists", () => {
    expect(existingOpenTelemetryPrompt("https://superlog.sh")).toContain(`x-api-key=${ingestKeyPlaceholder}`);
  });
});

describe("ingestKeyUsage", () => {
  const now = new Date("2026-10-15T12:00:00Z");

  it("says when the key last sent telemetry", () => {
    expect(ingestKeyUsage({ lastUsedAt: null }, now)).toBe("Never used");
    expect(ingestKeyUsage({ lastUsedAt: "2026-10-15T11:59:30Z" }, now)).toBe("Used just now");
    expect(ingestKeyUsage({ lastUsedAt: "2026-10-15T11:45:00Z" }, now)).toBe("Used 15 minutes ago");
    expect(ingestKeyUsage({ lastUsedAt: "2026-10-15T11:00:00Z" }, now)).toBe("Used 1 hour ago");
    expect(ingestKeyUsage({ lastUsedAt: "2026-10-12T12:00:00Z" }, now)).toBe("Used 3 days ago");
  });
});

describe("defaultIngestKeyName", () => {
  it("names the key after when it was created", () => {
    expect(defaultIngestKeyName(new Date("2026-10-15T14:32:00Z"), "UTC")).toBe("Created Oct 15, 14:32");
  });
});

describe("agentSetupPrompt", () => {
  it("points the agent at this cell's setup page, ingest endpoint, and MCP with the key", () => {
    expect(agentSetupPrompt("https://us.superlog.sh/", "sl_ingest_x")).toBe(
      [
        "Set up Superlog telemetry in this project.",
        "Follow https://us.superlog.sh/setup.md.",
        "",
        "Put these in the app's environment, never in a committed file:",
        "OTEL_EXPORTER_OTLP_ENDPOINT=https://us.superlog.sh/api/ingest",
        "OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf",
        "OTEL_EXPORTER_OTLP_HEADERS=x-api-key=sl_ingest_x",
        "",
        "For dashboards and alerts, connect the Superlog MCP:",
        "claude mcp add --transport http superlog https://us.superlog.sh/api/mcp",
      ].join("\n"),
    );
  });
});
