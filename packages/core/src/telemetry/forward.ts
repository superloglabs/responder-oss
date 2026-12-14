import { telemetryIngestAllowed } from "../billing/telemetry-billing.js";
import { LogMaskingError, maskOtlpLogsBody } from "./log-masking.js";
import { workspaceLogMasking } from "./log-masking-lookup.js";
import { recordTelemetryUsage } from "./usage-meter.js";

// Sends OTLP over HTTP to this cell's collector for one workspace. The
// collector writes the x-superlog-project-id header onto every resource.
// Accepted telemetry counts toward a workspace billed per GB; one that has
// not started its trial is answered 402 without forwarding, so the source
// keeps its cursor and catches up once the trial starts. A billing check that
// fails lets the telemetry through. Bodies are counted only when sent
// uncompressed, since what is billed is the uncompressed size; the sources
// that call this send uncompressed OTLP. Logs of a workspace with log masking
// are masked first; logs that cannot be masked are answered 400 unsent.
// Decompressed logs larger than this are refused when they must be masked.
const maxMaskedBytes = 64 * 1024 * 1024;

export async function forwardToCollector(
  input: {
    body: string;
    collectorUrl: string;
    contentEncoding?: string;
    contentType: "application/json" | "application/x-protobuf";
    organizationId: string;
    signal: "logs" | "metrics" | "traces";
  },
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!(await telemetryIngestAllowed(input.organizationId).catch(() => true))) {
    return Response.json({ error: "Start the telemetry trial to send telemetry." }, { status: 402 });
  }
  let body: string | Uint8Array = input.body;
  let contentEncoding = input.contentEncoding;
  const masker = input.signal === "logs" ? await workspaceLogMasking.masker(input.organizationId) : null;
  if (masker) {
    try {
      body = (await maskOtlpLogsBody({ body, contentEncoding, contentType: input.contentType }, masker, maxMaskedBytes)).body;
      contentEncoding = undefined;
    } catch (error) {
      if (error instanceof LogMaskingError) return Response.json({ error: error.message }, { status: 400 });
      throw error;
    }
  }
  const headers = new Headers({ "content-type": input.contentType, "x-superlog-project-id": input.organizationId });
  if (contentEncoding) headers.set("content-encoding", contentEncoding);
  const response = await fetchImpl(`${input.collectorUrl}/v1/${input.signal}`, {
    body: body as BodyInit,
    headers,
    method: "POST",
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok && !input.contentEncoding) {
    await recordTelemetryUsage(input.organizationId, input.signal, Buffer.byteLength(input.body)).catch((error: unknown) => {
      console.warn(JSON.stringify({
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "telemetry_usage_record_failed",
        organizationId: input.organizationId,
      }));
    });
  }
  return response;
}
