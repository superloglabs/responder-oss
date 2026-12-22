import { describe, expect, it } from "vitest";
import { sentryDsn } from "../../../packages/core/src/telemetry/sources/sentry-envelope";
import {
  alertStep,
  collectorConfig,
  dashboardStep,
  movePrompt,
  shownTelemetrySteps,
  superlogDsn,
  telemetryOrigin,
  telemetryOrigins,
} from "./telemetry-onboarding";

const origin = "https://superlog.example";
const token = "sl_ingest_test-key_1";

describe("telemetry onboarding", () => {
  it("leaves the trial out where there is none to start", () => {
    expect(shownTelemetrySteps(true)).toEqual(["source", "trial", "send", "finish"]);
    expect(shownTelemetrySteps(false)).toEqual(["source", "send", "finish"]);
  });

  it("accepts only known sources from the URL", () => {
    expect(telemetryOrigin("datadog")).toBe("datadog");
    expect(telemetryOrigin("constructor")).toBeNull();
    expect(telemetryOrigin(null)).toBeNull();
    // Checkout carries the source back only when it is letters.
    for (const { id } of telemetryOrigins) expect(id).toMatch(/^[a-z]{1,32}$/u);
  });

  it("puts the key and endpoint in the prompt", () => {
    expect(movePrompt("datadog", `${origin}/`, token)).toBe(`Move this project's telemetry from Datadog to Superlog.
Follow https://superlog.example/setup.md.

Replace the Datadog agent, tracer, and log shipping with OpenTelemetry.
Keep the same service, environment, and version names.
Send to both until I confirm the data matches. Then remove Datadog.

Put these in the app's environment, never in a committed file:
OTEL_EXPORTER_OTLP_ENDPOINT=https://superlog.example/api/ingest
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_HEADERS=x-api-key=${token}`);
    expect(movePrompt("nowhere", origin, token)).not.toContain("Datadog");
    expect(collectorConfig(origin, token)).toContain(`      x-api-key: ${token}`);
  });

  it("writes the same DSN as the server", () => {
    expect(superlogDsn(origin, token)).toBe(sentryDsn(origin, token));
  });

  it("names the tool dashboards and alerts come from", () => {
    expect(dashboardStep("datadog", origin).description).toBe("Your coding agent rebuilds your Datadog dashboards from the data you now send.");
    expect(alertStep("datadog", origin).description).toBe("Your coding agent turns your Datadog monitors into Superlog alerts.");
    expect(alertStep("sentry", origin).prompt).toContain("Sentry alerts");
    expect(dashboardStep(null, origin).description).toContain("each service");
  });
});
