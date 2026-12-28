import { createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { brotliDecompress, createGunzip, gunzip, inflate } from "node:zlib";
import { type Context, Hono } from "hono";
import { cors } from "hono/cors";
import {
  findTelemetryIngestKey,
  hashTelemetryIngestToken,
  recordTelemetryIngestKeyUse,
} from "../../../../packages/core/src/db/telemetry-ingest-keys.js";
import {
  TELEMETRY_TRIAL_PATH,
  telemetryIngestAllowed,
  telemetryIsMetered,
} from "../../../../packages/core/src/billing/telemetry-billing.js";
import { telemetryCollectorUrl } from "../../../../packages/core/src/telemetry/client.js";
import { telemetryUsageMeter } from "../../../../packages/core/src/telemetry/usage-meter.js";
import { type LogMasker, LogMaskingError, maskOtlpLogsBody, maskOtlpLogsJsonInTurns } from "../../../../packages/core/src/telemetry/log-masking.js";
import { workspaceLogMasking } from "../../../../packages/core/src/telemetry/log-masking-lookup.js";
import { findAwsLogSubscriptionWorkspace } from "../../../../packages/core/src/db/aws-log-subscriptions.js";
import { regionFromAwsLogSubscriptionPolicyName } from "../../../../packages/core/src/integrations/aws-log-subscriptions.js";
import {
  cloudWatchLogsMessagesToOtlp,
  cloudWatchLogsToOtlp,
  decodeCloudWatchLogsRecords,
  firehoseAnswer,
  firehoseRequestSchema,
  firehoseSource,
  metricStreamRequest,
} from "../../../../packages/core/src/telemetry/sources/aws-firehose.js";
import { otlpLogsBodies, type OtlpLogsRequest } from "../../../../packages/core/src/telemetry/sources/otlp-json.js";
import { parseVercelLogs, vercelLogsToOtlp } from "../../../../packages/core/src/telemetry/sources/vercel-logs.js";
import {
  ingestKeyFromSentryKey,
  parseSentryEnvelope,
  type SentryEnvelope,
  sentryEnvelopeToOtlp,
  sentryKeyFromAuthHeader,
  sentryServicePattern,
} from "../../../../packages/core/src/telemetry/sources/sentry-envelope.js";
import { cellOrigin } from "../integrations/urls.js";
import { type createConcurrencyLimiter, WorkspaceBusyError, workspaceFirehoseLogDeliveries, workspaceIngestRequests } from "../workspace-limits.js";

// OTLP over HTTP from applications, at /api/ingest/v1/{logs,traces,metrics}.
// The key decides the workspace. Its organization ID is stamped as the
// collector request's x-superlog-project-id header, and the collector writes
// it onto every resource as superlog.project_id, replacing any superlog.*
// attribute the application sent.
//
// Browsers send OTLP straight from the page, so the OTLP routes answer CORS
// requests from any origin. The ingest key only adds telemetry to its
// workspace, and no response carries workspace data.
//
// Cloud providers and SDKs that deliver in their own formats are converted to
// OTLP first: Vercel log drains at /api/ingest/vercel/logs, AWS Firehose
// streams of CloudWatch metrics and logs at /api/ingest/aws/firehose/*, and
// Sentry SDK envelopes at /api/ingest/sentry/[<service>/]api/<project>/envelope/
// (see sentry-envelope.ts).
//
// Superlog's own Firehose stream delivers CloudWatch Logs subscriptions from
// customer accounts (ADR 0015) at /api/ingest/aws/cloudwatch-logs, with a
// cell secret instead of an ingest key. Each record's owner and subscription
// name decide the workspace.
//
// Logs of a workspace with log masking turned on are decoded and masked
// before they are forwarded (see log-masking.ts). Logs that cannot be masked
// are refused with 400 rather than stored unmasked.
//
// A workspace billed per GB (see telemetry-billing.ts) is refused with 402
// until its trial has started, and the uncompressed OTLP bytes the collector
// accepts for it are counted.
export type TelemetryIngestBilling = {
  allowed: (organizationId: string) => Promise<boolean>;
  metered: (organizationId: string) => Promise<boolean>;
  record: (organizationId: string, signal: "logs" | "metrics" | "traces", bytes: number) => void;
};

export type IngestRouteDependencies = {
  billing?: TelemetryIngestBilling;
  cloudWatchLogsToken?: () => string | null;
  collectorUrl: () => string | null;
  findKey: typeof findTelemetryIngestKey;
  forward: typeof fetch;
  // Requests one workspace may have in flight; see workspace-limits.ts.
  inFlight?: { tryAcquire(organizationId: string): (() => void) | null };
  // Firehose log deliveries one workspace may have in flight.
  firehoseLogDeliveries?: Pick<ReturnType<typeof createConcurrencyLimiter>, "acquire" | "tryAcquire">;
  logSubscriptionWorkspace?: (awsAccountId: string, region: string) => Promise<string | null>;
  // The workspace's log masking, or null when it has none.
  logMasking?: (organizationId: string) => Promise<LogMasker | null>;
  now: () => number;
  recordUse: (keyId: string) => Promise<void>;
};

function cloudWatchLogsIngestToken(): string | null {
  return process.env.AWS_CLOUDWATCH_LOGS_INGEST_TOKEN?.trim() || null;
}

// Compares secrets in constant time, whatever their lengths.
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

const defaultDependencies: IngestRouteDependencies = {
  collectorUrl: telemetryCollectorUrl,
  findKey: findTelemetryIngestKey,
  forward: fetch,
  now: Date.now,
  recordUse: (keyId) => recordTelemetryIngestKeyUse(keyId),
};

const defaultBilling: TelemetryIngestBilling = {
  allowed: telemetryIngestAllowed,
  metered: telemetryIsMetered,
  record: (organizationId, signal, bytes) => telemetryUsageMeter.add(organizationId, signal, bytes),
};

function trialRequiredBody() {
  return {
    code: "telemetry_trial_required",
    error: `This workspace sends telemetry after its free trial starts. Start it at ${cellOrigin()}${TELEMETRY_TRIAL_PATH}`,
  };
}

const signals = new Set(["logs", "metrics", "traces"]);
const busyBody = { error: "This workspace has too many ingest requests in progress. Retry shortly." };
// How long a key lookup is reused. A revoked key stops working within it.
const keyCacheMs = 60_000;
const keyCacheLimit = 10_000;
// Decompressed request bodies larger than this are refused. Firehose streams
// buffer 1 MiB, and Vercel drains send smaller batches.
const maxDecompressedBytes = 16 * 1024 * 1024;
const gunzipAsync = promisify(gunzip);
const inflateAsync = promisify(inflate);
const brotliDecompressAsync = promisify(brotliDecompress);

// The uncompressed size of a gzip body, counted as it streams so a body of
// any size is measured without holding it decompressed. The forwarded body
// is not capped here, so its billed size isn't either.
function gunzippedSize(body: ArrayBuffer): Promise<number> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const stream = createGunzip();
    stream.on("data", (chunk: Buffer) => { size += chunk.length; });
    stream.on("end", () => resolve(size));
    stream.on("error", reject);
    stream.end(Buffer.from(body));
  });
}

// The request body, decompressed off the event loop when it was sent with
// gzip, deflate, or Brotli. Sentry SDKs send all three.
async function requestBody(request: Request): Promise<Buffer> {
  const body = Buffer.from(await request.arrayBuffer());
  const options = { maxOutputLength: maxDecompressedBytes };
  switch (request.headers.get("content-encoding")?.toLowerCase()) {
    case "gzip": return await gunzipAsync(body, options);
    case "deflate": return await inflateAsync(body, options);
    case "br": return await brotliDecompressAsync(body, options);
    default:
      if (body.length > maxDecompressedBytes) throw new RangeError(`The request body is larger than ${maxDecompressedBytes} bytes`);
      return body;
  }
}

function bearerToken(headers: Headers): string | null {
  const authorization = headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) return authorization.slice(7).trim();
  return headers.get("x-api-key")?.trim() || null;
}

export function createIngestRoutes(dependencies: IngestRouteDependencies = defaultDependencies) {
  const keys = new Map<string, { expires: number; keyId: string | null; organizationId: string | null }>();
  const lookups = new Map<string, Promise<{ keyId: string; organizationId: string } | null>>();
  const subscriptionWorkspaces = new Map<string, { expires: number; organizationId: string | null }>();
  const logSubscriptionWorkspace = dependencies.logSubscriptionWorkspace ?? findAwsLogSubscriptionWorkspace;
  const cloudWatchLogsToken = dependencies.cloudWatchLogsToken ?? cloudWatchLogsIngestToken;
  const inFlight = dependencies.inFlight ?? workspaceIngestRequests;
  const firehoseLogDeliveries = dependencies.firehoseLogDeliveries ?? workspaceFirehoseLogDeliveries;
  const billing = dependencies.billing ?? defaultBilling;
  const logMasking = dependencies.logMasking ?? workspaceLogMasking.masker;

  // Whether the workspace may send telemetry. A failed billing check lets it
  // through, as telemetry-billing.ts documents.
  async function allowed(organizationId: string): Promise<boolean> {
    try {
      return await billing.allowed(organizationId);
    } catch (error) {
      console.warn(JSON.stringify({
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "telemetry_billing_check_failed",
        organizationId,
      }));
      return true;
    }
  }

  // Counts accepted bytes for a workspace billed per GB. `size` is only
  // computed for those, since it may decompress the body.
  async function meter(organizationId: string, signal: "logs" | "metrics" | "traces", size: () => number | Promise<number>) {
    try {
      if (!(await billing.metered(organizationId))) return;
      billing.record(organizationId, signal, await size());
    } catch (error) {
      console.warn(JSON.stringify({
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "telemetry_usage_meter_failed",
        organizationId,
      }));
    }
  }

  // The workspace an AWS account's logs from a region belong to, cached like
  // ingest keys. A removed subscription stops being accepted within the cache
  // time.
  async function subscriptionWorkspaceFor(awsAccountId: string, region: string): Promise<string | null> {
    const key = `${awsAccountId}:${region}`;
    const cached = subscriptionWorkspaces.get(key);
    if (cached && cached.expires > dependencies.now()) return cached.organizationId;
    const organizationId = await logSubscriptionWorkspace(awsAccountId, region);
    if (subscriptionWorkspaces.size >= keyCacheLimit) subscriptionWorkspaces.clear();
    subscriptionWorkspaces.set(key, { expires: dependencies.now() + keyCacheMs, organizationId });
    return organizationId;
  }

  async function workspaceFor(token: string): Promise<{ keyId: string; organizationId: string } | null> {
    const hash = hashTelemetryIngestToken(token);
    const cached = keys.get(hash);
    if (cached && cached.expires > dependencies.now()) {
      return cached.organizationId && cached.keyId ? { keyId: cached.keyId, organizationId: cached.organizationId } : null;
    }
    // Requests that miss the cache together share one lookup, so a burst
    // with one key is one database query.
    const pending = lookups.get(hash);
    if (pending) return pending;
    const lookup = (async () => {
      const found = await dependencies.findKey(token);
      if (keys.size >= keyCacheLimit) keys.clear();
      keys.set(hash, {
        expires: dependencies.now() + keyCacheMs,
        keyId: found?.keyId ?? null,
        organizationId: found?.organizationId ?? null,
      });
      return found ? { keyId: found.keyId, organizationId: found.organizationId } : null;
    })().finally(() => lookups.delete(hash));
    lookups.set(hash, lookup);
    return lookup;
  }

  async function forward(input: {
    body: ArrayBuffer | Uint8Array<ArrayBuffer> | string;
    collector: string;
    contentEncoding?: string | null;
    contentType: string;
    // Logs already masked by forwardOtlpLogs.
    masked?: boolean;
    organizationId: string;
    signal: string;
  }): Promise<Response | null> {
    let body: ArrayBuffer | Uint8Array | string = input.body;
    let contentEncoding = input.contentEncoding;
    if (input.signal === "logs" && !input.masked) {
      try {
        const masker = await logMasking(input.organizationId);
        if (masker) {
          body = (await maskOtlpLogsBody({ body, contentEncoding, contentType: input.contentType }, masker, maxDecompressedBytes)).body;
          contentEncoding = null;
        }
      } catch (error) {
        if (error instanceof LogMaskingError) return Response.json({ error: error.message }, { status: error.status });
        console.warn(JSON.stringify({
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "telemetry_log_masking_failed",
          organizationId: input.organizationId,
        }));
        return null;
      }
    }
    const headers = new Headers({ "content-type": input.contentType, "x-superlog-project-id": input.organizationId });
    if (contentEncoding) headers.set("content-encoding", contentEncoding);
    try {
      return await dependencies.forward(`${input.collector}/v1/${input.signal}`, {
        body: body as BodyInit,
        headers,
        method: "POST",
      });
    } catch (error) {
      console.warn(JSON.stringify({ error: error instanceof Error ? error.message : String(error), event: "telemetry_ingest_forward_failed" }));
      return null;
    }
  }

  // OTLP JSON logs built here from CloudWatch Logs, masked as objects before
  // they are serialized, so the body is not parsed again to mask it. They are
  // sent in parts the collector accepts, one after another, up to the first
  // one it does not take; its answer is returned, with the masked bytes for
  // metering. Firehose then resends the whole delivery, so the parts before
  // it can arrive twice.
  async function forwardOtlpLogs(input: { collector: string; organizationId: string; payload: OtlpLogsRequest }): Promise<{ bytes: number; response: Response | null }> {
    let masker: LogMasker | null;
    try {
      masker = await logMasking(input.organizationId);
    } catch (error) {
      console.warn(JSON.stringify({
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "telemetry_log_masking_failed",
        organizationId: input.organizationId,
      }));
      return { bytes: 0, response: null };
    }
    if (masker) {
      try {
        await maskOtlpLogsJsonInTurns(input.payload, masker);
      } catch (error) {
        // Refused rather than stored unmasked, as maskOtlpLogsBody does.
        const message = error instanceof Error ? `Invalid OTLP logs: ${error.message}` : "Invalid OTLP logs";
        return { bytes: 0, response: Response.json({ error: message }, { status: 400 }) };
      }
    }
    let bytes = 0;
    let response: Response | null = null;
    for (const body of otlpLogsBodies(input.payload)) {
      response = await forward({ body, collector: input.collector, contentType: "application/json", masked: true, organizationId: input.organizationId, signal: "logs" });
      if (!response?.ok) break;
      bytes += Buffer.byteLength(body);
    }
    return { bytes, response };
  }

  // One Firehose delivery of CloudWatch metrics or logs, converted to OTLP and
  // forwarded to the workspace's collector.
  async function deliverFirehose(
    signal: "logs" | "metrics",
    collector: string,
    key: { keyId: string; organizationId: string },
    reply: (status: 200 | 400 | 401 | 402 | 503, errorMessage?: string, requestId?: string) => Response,
    headerRequestId: string,
    raw: Request,
    sourceArn: string | undefined,
  ): Promise<Response> {
    let request: ReturnType<typeof firehoseRequestSchema.parse>;
    try {
      request = firehoseRequestSchema.parse(JSON.parse((await requestBody(raw)).toString("utf8")));
    } catch {
      return reply(400, "Invalid Firehose request body");
    }
    const requestId = headerRequestId || request.requestId;
    let response: Response | null = null;
    try {
      if (signal === "metrics") {
        const body = metricStreamRequest(request);
        if (body.length > 0) {
          response = await forward({ body, collector, contentType: "application/x-protobuf", organizationId: key.organizationId, signal });
          if (!response) return reply(503, "Telemetry ingest is unavailable", requestId);
          if (response.ok) await meter(key.organizationId, signal, () => body.length);
        }
      } else {
        const logs = await cloudWatchLogsToOtlp(request, firehoseSource(sourceArn), dependencies.now());
        if (logs.records > 0) {
          const sent = await forwardOtlpLogs({ collector, organizationId: key.organizationId, payload: logs.payload });
          response = sent.response;
          if (!response) return reply(503, "Telemetry ingest is unavailable", requestId);
          if (response.ok) await meter(key.organizationId, signal, () => sent.bytes);
        }
      }
    } catch (error) {
      return reply(400, error instanceof Error ? error.message : "Invalid Firehose records", requestId);
    }
    // A rejected payload will not succeed on retry; a busy collector will.
    // Firehose resends both, and holds later deliveries back meanwhile.
    if (response && !response.ok) {
      console.warn(JSON.stringify({ event: "aws_firehose_delivery_rejected", organizationId: key.organizationId, signal, status: response.status }));
      return response.status >= 500 || response.status === 429
        ? reply(503, `Telemetry ingest answered HTTP ${response.status}`, requestId)
        : reply(400, `Telemetry ingest rejected the records with HTTP ${response.status}`, requestId);
    }
    void dependencies.recordUse(key.keyId).catch(() => undefined);
    return reply(200, undefined, requestId);
  }

  // One Sentry envelope, converted to OTLP logs and traces. Sentry SDKs send
  // the DSN's public key in the X-Sentry-Auth header, or, from JavaScript, as
  // the sentry_key query parameter. They do not retry a failed envelope.
  async function deliverSentryEnvelope(context: Context): Promise<Response> {
    const collector = dependencies.collectorUrl();
    const service = context.req.param("service");
    if (!collector || (service !== undefined && !sentryServicePattern.test(service))) {
      return context.json({ detail: "Not found" }, 404);
    }
    const sentryKey = sentryKeyFromAuthHeader(context.req.header("x-sentry-auth"))
      ?? sentryKeyFromAuthHeader(context.req.header("authorization"))
      ?? new URL(context.req.url).searchParams.get("sentry_key");
    const key = sentryKey ? await workspaceFor(ingestKeyFromSentryKey(sentryKey)) : null;
    if (!key) return context.json({ detail: "Use a Superlog DSN, whose public key is a Superlog ingest key" }, 401);
    if (!(await allowed(key.organizationId))) return context.json({ detail: trialRequiredBody().error }, 402);
    const release = inFlight.tryAcquire(key.organizationId);
    if (!release) return context.json({ detail: busyBody.error }, 429, { "retry-after": "1" });
    let envelope: SentryEnvelope;
    try {
      try {
        envelope = parseSentryEnvelope(await requestBody(context.req.raw));
      } catch (error) {
        return context.json({ detail: error instanceof Error ? error.message : "Invalid envelope" }, 400);
      }
      const otlp = sentryEnvelopeToOtlp(envelope, { defaultService: service, nowMs: dependencies.now() });
      const batches = [
        { payload: otlp.logs, signal: "logs" as const, size: otlp.logs.resourceLogs.length },
        { payload: otlp.traces, signal: "traces" as const, size: otlp.traces.resourceSpans.length },
      ];
      for (const batch of batches) {
        if (batch.size === 0) continue;
        const body = JSON.stringify(batch.payload);
        const response = await forward({ body, collector, contentType: "application/json", organizationId: key.organizationId, signal: batch.signal });
        if (!response || response.status >= 500 || response.status === 429) {
          return context.json({ detail: "Telemetry ingest is unavailable" }, 503, { "retry-after": "5" });
        }
        // Such as logs that could not be masked.
        if (!response.ok) return context.json({ detail: `Telemetry ingest rejected the envelope with HTTP ${response.status}` }, 400);
        await meter(key.organizationId, batch.signal, () => Buffer.byteLength(body));
      }
    } finally {
      release();
    }
    void dependencies.recordUse(key.keyId).catch(() => undefined);
    const eventId = envelope.header.event_id;
    return context.json({ id: typeof eventId === "string" ? eventId : null }, 200);
  }

  // Browsers send envelopes straight from the page, like OTLP.
  const app = new Hono().use(
    "/sentry/*",
    cors({
      allowHeaders: ["authorization", "content-encoding", "content-type", "x-sentry-auth"],
      allowMethods: ["POST", "OPTIONS"],
      exposeHeaders: ["retry-after", "x-sentry-rate-limits"],
      maxAge: 86_400,
      origin: "*",
    }),
  );
  // Sentry SDKs ask for <DSN path>/api/<project>/envelope/. The path is
  // /api/ingest/sentry, or /api/ingest/sentry/<service> to name the service.
  for (const prefix of ["/sentry", "/sentry/:service"]) {
    for (const suffix of ["/api/:project/envelope/", "/api/:project/envelope"]) {
      app.post(`${prefix}${suffix}`, deliverSentryEnvelope);
    }
  }

  return app
    .use(
      "/v1/*",
      cors({
        allowHeaders: ["authorization", "content-encoding", "content-type", "traceparent", "tracestate", "x-api-key"],
        allowMethods: ["POST", "OPTIONS"],
        exposeHeaders: ["retry-after"],
        maxAge: 86_400,
        origin: "*",
      }),
    )
    .post("/v1/:signal", async (context) => {
      const signal = context.req.param("signal");
      const collector = dependencies.collectorUrl();
      if (!collector || !signals.has(signal)) return context.json({ error: "Not found" }, 404);
      const token = bearerToken(context.req.raw.headers);
      const key = token ? await workspaceFor(token) : null;
      if (!key) return context.json({ error: "Send a valid ingest key as Authorization: Bearer <key>" }, 401);
      if (!(await allowed(key.organizationId))) return context.json(trialRequiredBody(), 402);
      const release = inFlight.tryAcquire(key.organizationId);
      if (!release) return context.json(busyBody, 429, { "retry-after": "1" });

      let response: Response | null;
      const body = await context.req.arrayBuffer().catch(() => null);
      const contentEncoding = context.req.header("content-encoding");
      try {
        if (!body) return context.json({ error: "Could not read the request body" }, 400);
        response = await forward({
          body,
          collector,
          contentEncoding,
          contentType: context.req.header("content-type") ?? "application/x-protobuf",
          organizationId: key.organizationId,
          signal,
        });
      } finally {
        release();
      }
      if (!response) return context.json({ error: "Telemetry ingest is unavailable" }, 503);
      void dependencies.recordUse(key.keyId).catch(() => undefined);
      if (response.ok) {
        await meter(key.organizationId, signal as "logs" | "metrics" | "traces", async () =>
          contentEncoding?.toLowerCase() === "gzip" ? await gunzippedSize(body) : body.byteLength);
      }
      // The collector's answer, such as a partial success or a retry hint.
      const answer = new Headers({ "content-type": response.headers.get("content-type") ?? "application/json" });
      const retryAfter = response.headers.get("retry-after");
      if (retryAfter) answer.set("retry-after", retryAfter);
      return new Response(response.body, { headers: answer, status: response.status });
    })
    // Vercel log drains: JSON or NDJSON records, with the key in x-api-key.
    .post("/vercel/logs", async (context) => {
      const collector = dependencies.collectorUrl();
      if (!collector) return context.json({ error: "Not found" }, 404);
      const token = bearerToken(context.req.raw.headers);
      const key = token ? await workspaceFor(token) : null;
      if (!key) return context.json({ error: "Send a valid ingest key as x-api-key" }, 401);
      if (!(await allowed(key.organizationId))) return context.json(trialRequiredBody(), 402);
      const release = inFlight.tryAcquire(key.organizationId);
      if (!release) return context.json(busyBody, 429, { "retry-after": "1" });
      try {
        let payload: ReturnType<typeof vercelLogsToOtlp>;
        try {
          const body = await requestBody(context.req.raw);
          payload = vercelLogsToOtlp(parseVercelLogs(body.toString("utf8"), context.req.header("content-type") ?? ""));
        } catch {
          return context.json({ error: "Send Vercel log drain records as JSON or NDJSON" }, 400);
        }
        if (payload.resourceLogs.length > 0) {
          const body = JSON.stringify(payload);
          const response = await forward({ body, collector, contentType: "application/json", organizationId: key.organizationId, signal: "logs" });
          if (!response || response.status >= 500 || response.status === 429) {
            return context.json({ error: "Telemetry ingest is unavailable" }, 503);
          }
          // A rejected batch, such as logs that could not be masked, will not
          // succeed on retry.
          if (!response.ok) return new Response(response.body, { headers: response.headers, status: response.status });
          await meter(key.organizationId, "logs", () => Buffer.byteLength(body));
        }
      } finally {
        release();
      }
      void dependencies.recordUse(key.keyId).catch(() => undefined);
      return context.body(null, 200);
    })
    // Firehose HTTP endpoint deliveries from the AWS telemetry stack. Firehose
    // retries any answer other than 200 for up to its retry duration.
    .post("/aws/firehose/:signal", async (context) => {
      const signal = context.req.param("signal");
      const collector = dependencies.collectorUrl();
      if (!collector || (signal !== "logs" && signal !== "metrics")) return context.json({ error: "Not found" }, 404);
      const headerRequestId = context.req.header("x-amz-firehose-request-id") ?? "";
      const reply = (status: 200 | 400 | 401 | 402 | 503, errorMessage?: string, requestId = headerRequestId) =>
        context.json(firehoseAnswer(requestId, errorMessage, dependencies.now()), status);
      const token = context.req.header("x-amz-firehose-access-key")?.trim();
      const key = token ? await workspaceFor(token) : null;
      if (!key) return reply(401, "Invalid Superlog ingest key in the Firehose access key");
      if (!(await allowed(key.organizationId))) return reply(402, trialRequiredBody().error);
      // Firehose retries any answer other than 200.
      const release = inFlight.tryAcquire(key.organizationId);
      if (!release) return reply(503, busyBody.error);
      const releaseLogs = signal === "logs" ? firehoseLogDeliveries.tryAcquire(key.organizationId) : () => undefined;
      if (!releaseLogs) {
        release();
        return reply(503, busyBody.error);
      }
      try {
        return await deliverFirehose(signal as "logs" | "metrics", collector, key, reply, headerRequestId, context.req.raw, context.req.header("x-amz-firehose-source-arn"));
      } finally {
        releaseLogs();
        release();
      }
    })
    // Superlog's own Firehose stream of customers' CloudWatch Logs
    // subscriptions. Records from accounts or regions without a subscription
    // are dropped. Every workspace's logs are forwarded before answering; if
    // the collector was busy for any of them, Firehose resends the whole
    // batch, so the others can arrive twice.
    .post("/aws/cloudwatch-logs", async (context) => {
      const collector = dependencies.collectorUrl();
      const expected = cloudWatchLogsToken();
      if (!collector || !expected) return context.json({ error: "Not found" }, 404);
      const headerRequestId = context.req.header("x-amz-firehose-request-id") ?? "";
      const reply = (status: 200 | 400 | 401 | 503, errorMessage?: string, requestId = headerRequestId) =>
        context.json(firehoseAnswer(requestId, errorMessage, dependencies.now()), status);
      const token = context.req.header("x-amz-firehose-access-key")?.trim();
      if (!token || !sameSecret(token, expected)) return reply(401, "Invalid access key");
      let request: ReturnType<typeof firehoseRequestSchema.parse>;
      try {
        request = firehoseRequestSchema.parse(JSON.parse((await requestBody(context.req.raw)).toString("utf8")));
      } catch {
        return reply(400, "Invalid Firehose request body");
      }
      const requestId = headerRequestId || request.requestId;
      const { messages } = await decodeCloudWatchLogsRecords(request);
      const groups = new Map<string, { awsAccountId: string; messages: typeof messages; region: string }>();
      for (const message of messages) {
        const region = message.subscriptionFilters
          .map(regionFromAwsLogSubscriptionPolicyName)
          .find((value): value is string => value !== null);
        if (!region || !/^\d{12}$/u.test(message.owner)) continue;
        const key = `${message.owner}:${region}`;
        const group = groups.get(key) ?? { awsAccountId: message.owner, messages: [], region };
        group.messages.push(message);
        groups.set(key, group);
      }
      let dropped = 0;
      let busy: string | null = null;
      for (const group of groups.values()) {
        const organizationId = await subscriptionWorkspaceFor(group.awsAccountId, group.region);
        if (!organizationId || !(await allowed(organizationId))) {
          dropped += group.messages.length;
          continue;
        }
        // A workspace at its in-flight limit is retried with the whole batch;
        // the other workspaces' logs are still sent now.
        const release = inFlight.tryAcquire(organizationId);
        if (!release) {
          busy = busyBody.error;
          continue;
        }
        let releaseLogs: (() => void) | null = null;
        let sent: { bytes: number; response: Response | null };
        try {
          releaseLogs = await firehoseLogDeliveries.acquire(organizationId);
          const logs = await cloudWatchLogsMessagesToOtlp(group.messages, { accountId: group.awsAccountId, region: group.region }, dependencies.now());
          sent = await forwardOtlpLogs({ collector, organizationId, payload: logs.payload });
        } catch (error) {
          if (!(error instanceof WorkspaceBusyError)) throw error;
          busy = busyBody.error;
          continue;
        } finally {
          releaseLogs?.();
          release();
        }
        const response = sent.response;
        if (response?.ok) await meter(organizationId, "logs", () => sent.bytes);
        if (!response || response.status >= 500 || response.status === 429) {
          busy = response ? `Telemetry ingest answered HTTP ${response.status}` : "Telemetry ingest is unavailable";
          continue;
        }
        if (!response.ok) {
          console.warn(JSON.stringify({ event: "aws_cloudwatch_logs_rejected", organizationId, status: response.status }));
        }
      }
      if (dropped > 0) console.info(JSON.stringify({ dropped, event: "aws_cloudwatch_logs_dropped" }));
      if (busy) return reply(503, busy, requestId);
      return reply(200, undefined, requestId);
    });
}
