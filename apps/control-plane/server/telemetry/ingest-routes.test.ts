import { brotliCompressSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { compileLogMasking } from "../../../../packages/core/src/telemetry/log-masking.js";
import { createConcurrencyLimiter } from "../workspace-limits.js";
import { createIngestRoutes, type IngestRouteDependencies } from "./ingest-routes.js";

const token = `sl_ingest_${"a".repeat(43)}`;
const organizationId = "b925b1df-5b78-43c8-a816-6f00afb174af";

function routes(overrides: Partial<IngestRouteDependencies> = {}) {
  let now = 0;
  const dependencies: IngestRouteDependencies = {
    collectorUrl: () => "http://collector.telemetry.internal:4318",
    findKey: vi.fn(async () => ({ keyId: "key-1", lastUsedAt: null, organizationId })),
    logMasking: async () => null,
    forward: vi.fn(async () => new Response("{}", { headers: { "content-type": "application/json" }, status: 200 })),
    now: () => now,
    recordUse: vi.fn(async () => undefined),
    ...overrides,
  };
  return { advance: (ms: number) => { now += ms; }, app: createIngestRoutes(dependencies), dependencies };
}

function send(app: ReturnType<typeof routes>["app"], path: string, headers: Record<string, string> = { authorization: `Bearer ${token}` }) {
  return app.request(path, {
    body: new Uint8Array([10, 1, 2]),
    headers: { "content-encoding": "gzip", "content-type": "application/x-protobuf", ...headers },
    method: "POST",
  });
}

describe("telemetry ingest", () => {
  it("forwards the body to the collector with the key's workspace", async () => {
    const { app, dependencies } = routes();

    const response = await send(app, "/v1/traces");

    expect(response.status).toBe(200);
    const [url, init] = vi.mocked(dependencies.forward).mock.calls[0]!;
    expect(url).toBe("http://collector.telemetry.internal:4318/v1/traces");
    const headers = init!.headers as Headers;
    expect(headers.get("x-superlog-project-id")).toBe(organizationId);
    expect(headers.get("content-encoding")).toBe("gzip");
    expect(headers.get("content-type")).toBe("application/x-protobuf");
    expect(new Uint8Array(init!.body as ArrayBuffer)).toEqual(new Uint8Array([10, 1, 2]));
    expect(dependencies.recordUse).toHaveBeenCalledWith("key-1");
  });

  it("accepts the key in x-api-key and reuses a lookup for a minute", async () => {
    const { advance, app, dependencies } = routes();

    expect((await send(app, "/v1/logs", { "x-api-key": token })).status).toBe(200);
    expect((await send(app, "/v1/metrics")).status).toBe(200);
    expect(dependencies.findKey).toHaveBeenCalledTimes(1);
    advance(61_000);
    await send(app, "/v1/logs");
    expect(dependencies.findKey).toHaveBeenCalledTimes(2);
  });

  it("rejects missing or unknown keys without forwarding", async () => {
    const { app, dependencies } = routes({ findKey: vi.fn(async () => null) });

    expect((await send(app, "/v1/logs", {})).status).toBe(401);
    expect((await send(app, "/v1/logs")).status).toBe(401);
    expect(dependencies.forward).not.toHaveBeenCalled();
  });

  it("passes the collector's answer through and reports an unreachable collector", async () => {
    const throttled = routes({
      forward: vi.fn(async () => new Response("slow down", { headers: { "retry-after": "5" }, status: 503 })),
    });
    const response = await send(throttled.app, "/v1/logs");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");

    const down = routes({ forward: vi.fn(async () => { throw new Error("ECONNREFUSED"); }) });
    expect((await send(down.app, "/v1/logs")).status).toBe(503);
  });

  it("is not there without a collector or for other signals", async () => {
    expect((await send(routes({ collectorUrl: () => null }).app, "/v1/logs")).status).toBe(404);
    expect((await send(routes().app, "/v1/profiles")).status).toBe(404);
  });

  it("answers browser preflights and lets pages read the answer", async () => {
    const { app, dependencies } = routes();

    const preflight = await app.request("/v1/traces", {
      headers: {
        "access-control-request-headers": "content-type,x-api-key",
        "access-control-request-method": "POST",
        origin: "https://shop.example.com",
      },
      method: "OPTIONS",
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("x-api-key");
    expect(dependencies.forward).not.toHaveBeenCalled();

    const response = await send(app, "/v1/logs", { origin: "https://shop.example.com", "x-api-key": token });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("Vercel log drain ingest", () => {
  it("converts NDJSON records to OTLP logs for the key's project", async () => {
    const { app, dependencies } = routes();
    const records = [{ level: "info", message: "hello", projectName: "shop", timestamp: 1 }, { message: "again", projectName: "shop", timestamp: 2 }];

    const response = await app.request("/vercel/logs", {
      body: gzipSync(records.map((record) => JSON.stringify(record)).join("\n")),
      headers: { "content-encoding": "gzip", "content-type": "application/x-ndjson", "x-api-key": token },
      method: "POST",
    });

    expect(response.status).toBe(200);
    const [url, init] = vi.mocked(dependencies.forward).mock.calls[0]!;
    expect(url).toBe("http://collector.telemetry.internal:4318/v1/logs");
    expect((init!.headers as Headers).get("content-type")).toBe("application/json");
    expect((init!.headers as Headers).get("x-superlog-project-id")).toBe(organizationId);
    const body = JSON.parse(init!.body as string);
    expect(body.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(2);
    expect(dependencies.recordUse).toHaveBeenCalledWith("key-1");
  });

  it("rejects bad keys and bodies", async () => {
    const { app, dependencies } = routes({ findKey: vi.fn(async () => null) });
    expect((await app.request("/vercel/logs", { body: "[]", headers: { "x-api-key": token }, method: "POST" })).status).toBe(401);
    const valid = routes();
    expect((await valid.app.request("/vercel/logs", { body: "{", headers: { "x-api-key": token }, method: "POST" })).status).toBe(400);
    expect(dependencies.forward).not.toHaveBeenCalled();
  });

  it("refuses a body that decompresses past 16 MiB", async () => {
    const { app, dependencies } = routes();
    const record = JSON.stringify({ message: "x".repeat(17 * 1024 * 1024), projectName: "shop", timestamp: 1 });

    const response = await app.request("/vercel/logs", {
      body: gzipSync(record),
      headers: { "content-encoding": "gzip", "content-type": "application/x-ndjson", "x-api-key": token },
      method: "POST",
    });

    expect(response.status).toBe(400);
    expect(dependencies.forward).not.toHaveBeenCalled();
  });
});

describe("AWS Firehose ingest", () => {
  function firehose(app: ReturnType<typeof routes>["app"], signal: string, records: Array<{ data: string }>, headers: Record<string, string> = {}) {
    return app.request(`/aws/firehose/${signal}`, {
      body: gzipSync(JSON.stringify({ records, requestId: "body-id", timestamp: 1 })),
      headers: {
        "content-encoding": "gzip",
        "content-type": "application/json",
        "x-amz-firehose-access-key": token,
        "x-amz-firehose-request-id": "req-1",
        "x-amz-firehose-source-arn": "arn:aws:firehose:eu-west-1:123456789012:deliverystream/superlog-ab-logs",
        ...headers,
      },
      method: "POST",
    });
  }

  it("forwards metric stream messages as one OTLP protobuf request", async () => {
    const { app, dependencies } = routes();
    const data = Buffer.from([2, 10, 0, 1, 10]).toString("base64");

    const response = await firehose(app, "metrics", [{ data }]);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ requestId: "req-1", timestamp: 0 });
    const [url, init] = vi.mocked(dependencies.forward).mock.calls[0]!;
    expect(url).toBe("http://collector.telemetry.internal:4318/v1/metrics");
    expect((init!.headers as Headers).get("content-type")).toBe("application/x-protobuf");
    expect([...(init!.body as Uint8Array)]).toEqual([10, 0, 10]);
  });

  it("converts CloudWatch Logs records and stamps the stream's region", async () => {
    const { app, dependencies } = routes();
    const data = gzipSync(JSON.stringify({
      logEvents: [{ id: "1", message: "ERROR boom", timestamp: 1 }],
      logGroup: "/aws/lambda/checkout",
      logStream: "s",
      messageType: "DATA_MESSAGE",
      owner: "123456789012",
    })).toString("base64");

    expect((await firehose(app, "logs", [{ data }])).status).toBe(200);
    const body = JSON.parse(vi.mocked(dependencies.forward).mock.calls[0]![1]!.body as string);
    expect(body.resourceLogs[0].resource.attributes).toContainEqual({ key: "cloud.region", value: { stringValue: "eu-west-1" } });
  });

  it("answers Firehose errors with the request ID", async () => {
    const unknown = routes({ findKey: vi.fn(async () => null) });
    const denied = await firehose(unknown.app, "logs", []);
    expect(denied.status).toBe(401);
    expect(await denied.json()).toMatchObject({ errorMessage: expect.any(String), requestId: "req-1" });

    const busy = routes({ forward: vi.fn(async () => new Response("", { status: 503 })) });
    const data = Buffer.from([1, 10]).toString("base64");
    expect((await firehose(busy.app, "metrics", [{ data }])).status).toBe(503);

    expect((await firehose(routes().app, "traces", [])).status).toBe(404);
  });

  it("acknowledges a delivery with nothing to send", async () => {
    const { app, dependencies } = routes();
    expect((await firehose(app, "logs", [])).status).toBe(200);
    expect(dependencies.forward).not.toHaveBeenCalled();
  });
});

describe("CloudWatch Logs subscriptions through Superlog's Firehose stream", () => {
  const secret = "cell-secret-token";
  const otherOrganizationId = "c925b1df-5b78-43c8-a816-6f00afb174af";

  function message(overrides: Record<string, unknown> = {}) {
    // The shape CloudWatch Logs delivered in a live cross-region test.
    return gzipSync(JSON.stringify({
      logEvents: [{ id: "40013018097123303965823654137420776125263956161457815552", message: "ERROR dest test 1", timestamp: 1794245786000 }],
      logGroup: "/x",
      logStream: "s1",
      messageType: "DATA_MESSAGE",
      owner: "121638211609",
      policyLevel: "ACCOUNT_LEVEL_POLICY",
      subscriptionFilters: ["superlog-eu-west-1"],
      ...overrides,
    })).toString("base64");
  }

  function subscriptionRoutes(overrides: Partial<IngestRouteDependencies> = {}) {
    return routes({
      cloudWatchLogsToken: () => secret,
      logSubscriptionWorkspace: vi.fn(async (account: string, region: string) =>
        account === "121638211609" && region === "eu-west-1" ? organizationId
          : account === "222233334444" && region === "us-east-1" ? otherOrganizationId
            : null),
      ...overrides,
    });
  }

  function deliver(app: ReturnType<typeof routes>["app"], records: Array<{ data: string }>, accessKey = secret) {
    return app.request("/aws/cloudwatch-logs", {
      body: gzipSync(JSON.stringify({ records, requestId: "body-id", timestamp: 1 })),
      headers: {
        "content-encoding": "gzip",
        "content-type": "application/json",
        "x-amz-firehose-access-key": accessKey,
        "x-amz-firehose-request-id": "req-2",
        "x-amz-firehose-source-arn": "arn:aws:firehose:eu-west-3:121638211609:deliverystream/superlog-cloudwatch-logs-eu",
      },
      method: "POST",
    });
  }

  it("sends each account's logs to its workspace with the account and the log region", async () => {
    const { app, dependencies } = subscriptionRoutes();
    const control = Buffer.from(gzipSync(JSON.stringify({ logEvents: [{ id: "", message: "CWL CONTROL MESSAGE", timestamp: 1 }], logGroup: "", logStream: "", messageType: "CONTROL_MESSAGE", owner: "CloudwatchLogs", subscriptionFilters: [] }))).toString("base64");
    const response = await deliver(app, [
      { data: control },
      { data: message() },
      { data: message({ owner: "222233334444", subscriptionFilters: ["superlog-us-east-1"] }) },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ requestId: "req-2", timestamp: 0 });
    const calls = vi.mocked(dependencies.forward).mock.calls;
    expect(calls.map(([, init]) => (init!.headers as Headers).get("x-superlog-project-id"))).toEqual([organizationId, otherOrganizationId]);
    const first = JSON.parse(calls[0]![1]!.body as string);
    expect(first.resourceLogs[0].resource.attributes).toEqual(expect.arrayContaining([
      { key: "cloud.account.id", value: { stringValue: "121638211609" } },
      { key: "cloud.region", value: { stringValue: "eu-west-1" } },
    ]));
    expect(first.resourceLogs[0].scopeLogs[0].logRecords[0].severityText).toBe("ERROR");
    const second = JSON.parse(calls[1]![1]!.body as string);
    expect(second.resourceLogs[0].resource.attributes).toContainEqual({ key: "cloud.region", value: { stringValue: "us-east-1" } });
  });

  it("sends the other workspaces' logs and asks for a retry when one workspace is at its limit", async () => {
    const inFlight = { tryAcquire: vi.fn((id: string) => (id === organizationId ? null : () => undefined)) };
    const { app, dependencies } = subscriptionRoutes({ inFlight });

    const response = await deliver(app, [
      { data: message() },
      { data: message({ owner: "222233334444", subscriptionFilters: ["superlog-us-east-1"] }) },
    ]);

    expect(response.status).toBe(503);
    const calls = vi.mocked(dependencies.forward).mock.calls;
    expect(calls.map(([, init]) => (init!.headers as Headers).get("x-superlog-project-id"))).toEqual([otherOrganizationId]);
  });

  it("waits for one of the workspace's log delivery slots, so the shared batch is not sent again", async () => {
    const firehoseLogDeliveries = createConcurrencyLimiter({ limit: 1, maxWaiting: 1, waitMs: 5_000 });
    const release = firehoseLogDeliveries.tryAcquire(organizationId)!;
    const acquire = vi.spyOn(firehoseLogDeliveries, "acquire");
    const { app, dependencies } = subscriptionRoutes({ firehoseLogDeliveries });

    const response = deliver(app, [{ data: message() }]);
    await vi.waitFor(() => expect(acquire).toHaveBeenCalledWith(organizationId));
    expect(dependencies.forward).not.toHaveBeenCalled();

    release();
    expect((await response).status).toBe(200);
    expect(dependencies.forward).toHaveBeenCalledTimes(1);
    expect(firehoseLogDeliveries.tryAcquire(organizationId)).not.toBeNull();
  });

  it("sends the other workspaces' logs and asks for a retry when one workspace gets no log delivery slot", async () => {
    const firehoseLogDeliveries = createConcurrencyLimiter({ limit: 1, maxWaiting: 0, waitMs: 0 });
    firehoseLogDeliveries.tryAcquire(organizationId);
    const releaseInFlight = vi.fn();
    const { app, dependencies } = subscriptionRoutes({ firehoseLogDeliveries, inFlight: { tryAcquire: () => releaseInFlight } });

    const response = await deliver(app, [
      { data: message() },
      { data: message({ owner: "222233334444", subscriptionFilters: ["superlog-us-east-1"] }) },
    ]);

    expect(response.status).toBe(503);
    const calls = vi.mocked(dependencies.forward).mock.calls;
    expect(calls.map(([, init]) => (init!.headers as Headers).get("x-superlog-project-id"))).toEqual([otherOrganizationId]);
    expect(releaseInFlight).toHaveBeenCalledTimes(2);
  });

  it("drops accounts and regions without a subscription, and policies that are not Superlog's", async () => {
    const { app, dependencies } = subscriptionRoutes();
    const response = await deliver(app, [
      { data: message({ owner: "999988887777" }) },
      { data: message({ subscriptionFilters: ["superlog-us-east-1"] }) },
      { data: message({ subscriptionFilters: ["datadog-forwarder"] }) },
    ]);
    expect(response.status).toBe(200);
    expect(dependencies.forward).not.toHaveBeenCalled();
  });

  it("caches the workspace lookup", async () => {
    const { advance, app, dependencies } = subscriptionRoutes();
    await deliver(app, [{ data: message() }]);
    await deliver(app, [{ data: message() }]);
    expect(dependencies.logSubscriptionWorkspace).toHaveBeenCalledTimes(1);
    advance(61_000);
    await deliver(app, [{ data: message() }]);
    expect(dependencies.logSubscriptionWorkspace).toHaveBeenCalledTimes(2);
  });

  it("refuses a wrong access key, asks for a retry when the collector is busy, and is off without a secret", async () => {
    const { app, dependencies } = subscriptionRoutes();
    const denied = await deliver(app, [{ data: message() }], "wrong");
    expect(denied.status).toBe(401);
    expect(await denied.json()).toMatchObject({ requestId: "req-2" });
    expect(dependencies.forward).not.toHaveBeenCalled();

    // Every workspace's logs are sent before the batch is answered as busy.
    const busy = subscriptionRoutes({
      forward: vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
        new Response("", { status: (init!.headers as Headers).get("x-superlog-project-id") === organizationId ? 503 : 200 })),
    });
    expect((await deliver(busy.app, [
      { data: message() },
      { data: message({ owner: "222233334444", subscriptionFilters: ["superlog-us-east-1"] }) },
    ])).status).toBe(503);
    expect(busy.dependencies.forward).toHaveBeenCalledTimes(2);

    const off = routes({ cloudWatchLogsToken: () => null });
    expect((await deliver(off.app, [{ data: message() }])).status).toBe(404);
  });
});

describe("ingest requests in flight per workspace", () => {
  it("refuses a workspace's request past its limit and frees the slot when done", async () => {
    let held = 0;
    const inFlight = {
      tryAcquire: vi.fn(() => {
        if (held >= 1) return null;
        held += 1;
        return () => { held -= 1; };
      }),
    };
    let finish!: () => void;
    const forward = vi.fn(() => new Promise<Response>((resolve) => {
      finish = () => resolve(new Response("{}", { status: 200 }));
    }));
    const { app } = routes({ forward, inFlight });

    const first = send(app, "/v1/logs");
    await vi.waitFor(() => expect(forward).toHaveBeenCalledTimes(1));
    const refused = await send(app, "/v1/logs");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("1");
    const firehoseRefused = await app.request("/aws/firehose/logs", {
      body: JSON.stringify({ records: [], requestId: "r" }),
      headers: { "content-type": "application/json", "x-amz-firehose-access-key": token },
      method: "POST",
    });
    expect(firehoseRefused.status).toBe(503);

    finish();
    expect((await first).status).toBe(200);
    expect(held).toBe(0);
  });
});

describe("Firehose log deliveries in flight per workspace", () => {
  it("refuses a workspace's Firehose log delivery past its limit, and leaves metrics alone", async () => {
    const firehoseLogDeliveries = createConcurrencyLimiter({ limit: 1, maxWaiting: 0, waitMs: 0 });
    let finish!: () => void;
    const forward = vi.fn(() => new Promise<Response>((resolve) => {
      finish = () => resolve(new Response("{}", { status: 200 }));
    }));
    const { app } = routes({ firehoseLogDeliveries, forward });
    const data = gzipSync(JSON.stringify({
      logEvents: [{ id: "1", message: "ERROR boom", timestamp: 1 }],
      logGroup: "/aws/lambda/checkout",
      logStream: "s",
      messageType: "DATA_MESSAGE",
      owner: "123456789012",
    })).toString("base64");
    const deliver = (signal: string, records: Array<{ data: string }>) => app.request(`/aws/firehose/${signal}`, {
      body: JSON.stringify({ records, requestId: "r" }),
      headers: { "content-type": "application/json", "x-amz-firehose-access-key": token },
      method: "POST",
    });

    const first = deliver("logs", [{ data }]);
    await vi.waitFor(() => expect(forward).toHaveBeenCalledTimes(1));
    expect((await deliver("logs", [{ data }])).status).toBe(503);
    expect((await deliver("metrics", [])).status).toBe(200);

    finish();
    expect((await first).status).toBe(200);
    expect(firehoseLogDeliveries.tryAcquire(organizationId)).not.toBeNull();
  });
});

describe("ingest key lookups", () => {
  it("shares one lookup among requests that miss the cache together", async () => {
    let finish!: (value: { keyId: string; lastUsedAt: null; organizationId: string }) => void;
    const findKey = vi.fn(() => new Promise<{ keyId: string; lastUsedAt: null; organizationId: string }>((resolve) => { finish = resolve; }));
    const { app } = routes({ findKey });

    const requests = Array.from({ length: 5 }, () => send(app, "/v1/logs"));
    await vi.waitFor(() => expect(findKey).toHaveBeenCalled());
    finish({ keyId: "key-1", lastUsedAt: null, organizationId });

    expect((await Promise.all(requests)).map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    expect(findKey).toHaveBeenCalledTimes(1);
  });
});

describe("ingest for a workspace billed per GB", () => {
  function billing(overrides: { allowed?: boolean; metered?: boolean } = {}) {
    return {
      allowed: vi.fn(async () => overrides.allowed ?? true),
      metered: vi.fn(async () => overrides.metered ?? true),
      record: vi.fn(),
    };
  }

  it("counts the uncompressed bytes of telemetry the collector accepts", async () => {
    const meter = billing();
    const { app } = routes({ billing: meter });
    const payload = new Uint8Array(1_000).fill(7);

    const response = await app.request("/v1/logs", {
      body: gzipSync(payload),
      headers: { authorization: `Bearer ${token}`, "content-encoding": "gzip", "content-type": "application/x-protobuf" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(meter.record).toHaveBeenCalledWith(organizationId, "logs", 1_000);

    await app.request("/v1/traces", {
      body: payload,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/x-protobuf" },
      method: "POST",
    });
    expect(meter.record).toHaveBeenLastCalledWith(organizationId, "traces", 1_000);
  });

  it("counts nothing the collector refused, or for a workspace that is not metered", async () => {
    const refused = billing();
    const rejected = routes({ billing: refused, forward: vi.fn(async () => new Response("bad", { status: 400 })) });
    expect((await send(rejected.app, "/v1/logs")).status).toBe(400);
    expect(refused.record).not.toHaveBeenCalled();

    const free = billing({ metered: false });
    expect((await send(routes({ billing: free }).app, "/v1/logs")).status).toBe(200);
    expect(free.record).not.toHaveBeenCalled();
  });

  it("refuses telemetry with 402 until the trial starts, pointing to the trial page", async () => {
    const meter = billing({ allowed: false });
    const { app, dependencies } = routes({ billing: meter });

    const response = await send(app, "/v1/logs");

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      code: "telemetry_trial_required",
      error: expect.stringContaining("/telemetry/trial"),
    });
    const drain = await app.request("/vercel/logs", { body: "[]", headers: { "x-api-key": token }, method: "POST" });
    expect(drain.status).toBe(402);
    expect(dependencies.forward).not.toHaveBeenCalled();
    expect(meter.record).not.toHaveBeenCalled();
  });

  it("counts a gzip body that decompresses past 16 MiB", async () => {
    const meter = billing();
    const { app } = routes({ billing: meter });
    const size = 17 * 1024 * 1024;

    const response = await app.request("/v1/logs", {
      body: gzipSync(new Uint8Array(size)),
      headers: { authorization: `Bearer ${token}`, "content-encoding": "gzip", "content-type": "application/x-protobuf" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(meter.record).toHaveBeenCalledWith(organizationId, "logs", size);
  });

  it("lets telemetry through when the billing check fails", async () => {
    const meter = { ...billing(), allowed: vi.fn(async () => { throw new Error("database down"); }) };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { app, dependencies } = routes({ billing: meter });

    expect((await send(app, "/v1/logs")).status).toBe(200);
    const drain = await app.request("/vercel/logs", { body: "[]", headers: { "x-api-key": token }, method: "POST" });
    expect(drain.status).toBe(200);
    expect(dependencies.forward).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("telemetry_billing_check_failed"));
    warn.mockRestore();
  });

  it("counts the converted OTLP of a Vercel drain", async () => {
    const meter = billing();
    const { app, dependencies } = routes({ billing: meter });

    await app.request("/vercel/logs", {
      body: JSON.stringify([{ message: "hello", projectName: "shop", timestamp: 1 }]),
      headers: { "content-type": "application/json", "x-api-key": token },
      method: "POST",
    });

    const [, init] = vi.mocked(dependencies.forward).mock.calls[0]!;
    expect(meter.record).toHaveBeenCalledWith(organizationId, "logs", Buffer.byteLength(init!.body as string));
  });
});

describe("log masking at ingest", () => {
  const masker = compileLogMasking({ detectors: ["email"], rules: [] });
  const logs = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "signup jane@example.com" } }] }] }] };

  it("masks a workspace's gzip logs and forwards them uncompressed", async () => {
    const { app, dependencies } = routes({ logMasking: async () => masker });
    const response = await app.request("/v1/logs", {
      body: gzipSync(JSON.stringify(logs)),
      headers: { authorization: `Bearer ${token}`, "content-encoding": "gzip", "content-type": "application/json" },
      method: "POST",
    });
    expect(response.status).toBe(200);
    const [, init] = vi.mocked(dependencies.forward).mock.calls[0]!;
    expect((init!.headers as Headers).get("content-encoding")).toBeNull();
    expect(JSON.parse(init!.body as string)).toEqual({
      resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "signup [EMAIL]" } }] }] }],
    });
  });

  it("masks logs converted from Vercel drains", async () => {
    const { app, dependencies } = routes({ logMasking: async () => masker });
    await app.request("/vercel/logs", {
      body: JSON.stringify([{ id: "1", message: "to bob@example.com", source: "lambda", timestamp: 1_700_000_000_000 }]),
      headers: { "content-type": "application/json", "x-api-key": token },
      method: "POST",
    });
    const [, init] = vi.mocked(dependencies.forward).mock.calls[0]!;
    expect(init!.body as string).toContain("to [EMAIL]");
    expect(init!.body as string).not.toContain("bob@example.com");
  });

  it("refuses logs it cannot mask, and asks for a retry when the rules cannot be read", async () => {
    const masked = routes({ logMasking: async () => masker });
    expect((await send(masked.app, "/v1/logs")).status).toBe(400);
    expect(masked.dependencies.forward).not.toHaveBeenCalled();

    const unreadable = routes({ logMasking: async () => { throw new Error("db down"); } });
    expect((await send(unreadable.app, "/v1/logs")).status).toBe(503);
    expect(unreadable.dependencies.forward).not.toHaveBeenCalled();
  });

  it("leaves traces and metrics alone", async () => {
    const lookup = vi.fn(async () => masker);
    const { app, dependencies } = routes({ logMasking: lookup });
    expect((await send(app, "/v1/traces")).status).toBe(200);
    expect((await send(app, "/v1/metrics")).status).toBe(200);
    expect(lookup).not.toHaveBeenCalled();
    for (const [, init] of vi.mocked(dependencies.forward).mock.calls) {
      expect((init!.headers as Headers).get("content-encoding")).toBe("gzip");
    }
  });

  // The collector refuses bodies over 20 MiB. Firehose resent a delivery that
  // became larger than that for an hour, and held later ones back.
  describe("a Firehose delivery whose OTLP form is larger than the collector takes", () => {
    const collectorLimit = 20 * 1024 * 1024;
    const deliver = (app: ReturnType<typeof routes>["app"]) => {
      const records = Array.from({ length: 24 }, (_, index) => ({
        data: gzipSync(JSON.stringify({
          logEvents: [{ id: String(index), message: "x".repeat(1_000_000), timestamp: 1 }],
          logGroup: "/aws/lambda/api",
          logStream: "s",
          messageType: "DATA_MESSAGE",
          owner: "123456789012",
        })).toString("base64"),
      }));
      return app.request("/aws/firehose/logs", {
        body: JSON.stringify({ records, requestId: "req-1" }),
        headers: { "content-type": "application/json", "x-amz-firehose-access-key": token },
        method: "POST",
      });
    };
    const billing = () => ({ allowed: async () => true, metered: async () => true, record: vi.fn() });

    it("arrives in parts, each log once, and is metered whole", async () => {
      const usage = billing();
      const bodies: string[] = [];
      const { app } = routes({
        billing: usage,
        forward: vi.fn<typeof fetch>(async (_url, init) => {
          const body = init!.body as string;
          if (Buffer.byteLength(body) > collectorLimit) return new Response("http: request body too large", { status: 400 });
          bodies.push(body);
          return new Response("{}");
        }),
      });

      expect((await deliver(app)).status).toBe(200);

      expect(bodies.length).toBeGreaterThan(1);
      for (const body of bodies) expect(Buffer.byteLength(body)).toBeLessThanOrEqual(8 * 1024 * 1024);
      const ids = bodies.join("").match(/"aws\.log\.event\.id","value":\{"stringValue":"\d+"/gu)!.map((match) => Number(/\d+/u.exec(match)![0]));
      expect(ids).toEqual(Array.from({ length: 24 }, (_, index) => index));
      expect(usage.record).toHaveBeenCalledExactlyOnceWith(organizationId, "logs", bodies.reduce((total, body) => total + Buffer.byteLength(body), 0));
    });

    it("is resent when the collector is busy for a later part, and is not metered", async () => {
      const usage = billing();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const forward = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("{}"))
        .mockResolvedValue(new Response("busy", { status: 503 }));
      const { app } = routes({ billing: usage, forward });

      expect((await deliver(app)).status).toBe(503);

      expect(forward).toHaveBeenCalledTimes(2);
      expect(usage.record).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ event: "aws_firehose_delivery_rejected", organizationId, signal: "logs", status: 503 }));
      warn.mockRestore();
    });
  });

  it("masks Firehose CloudWatch Logs whose OTLP form is larger than the cap on received bodies", async () => {
    const { app, dependencies } = routes({ logMasking: async () => masker });
    // About 6 MB of events, which is over 16 MiB once converted to OTLP JSON.
    const records = Array.from({ length: 10 }, (_, index) => ({
      data: gzipSync(JSON.stringify({
        logEvents: Array.from({ length: 10_000 }, (_, event) => ({ id: `${index}-${event}`, message: `login jane@example.com ${event}`, timestamp: 1 })),
        logGroup: "/aws/lambda/checkout",
        logStream: "s",
        messageType: "DATA_MESSAGE",
        owner: "123456789012",
      })).toString("base64"),
    }));

    const response = await app.request("/aws/firehose/logs", {
      body: gzipSync(JSON.stringify({ records, requestId: "body-id", timestamp: 1 })),
      headers: { "content-encoding": "gzip", "content-type": "application/json", "x-amz-firehose-access-key": token },
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = vi.mocked(dependencies.forward).mock.calls.map(([, init]) => init!.body as string).join("");
    expect(body.length).toBeGreaterThan(16 * 1024 * 1024);
    expect(body).not.toContain("jane@example.com");
    expect(body).toContain("login [EMAIL] 9999");
  });

  it("answers 413 for logs too large to mask, compressed or not", async () => {
    const { app, dependencies } = routes({ logMasking: async () => masker });
    const large = Buffer.alloc(20 * 1024 * 1024, 0x20);
    for (const [body, encoding] of [[gzipSync(large), { "content-encoding": "gzip" }], [large, {}]] as const) {
      const response = await app.request("/v1/logs", {
        body,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...encoding },
        method: "POST",
      });
      expect(response.status).toBe(413);
    }
    expect(dependencies.forward).not.toHaveBeenCalled();
  });

  it("passes a rejected Vercel drain batch through instead of asking for a retry", async () => {
    const { app } = routes({ forward: vi.fn(async () => Response.json({ error: "bad logs" }, { status: 400 })) });
    const response = await app.request("/vercel/logs", {
      body: JSON.stringify([{ message: "hello", projectName: "shop", timestamp: 1 }]),
      headers: { "content-type": "application/json", "x-api-key": token },
      method: "POST",
    });
    expect(response.status).toBe(400);
  });
});

describe("Sentry envelope ingest", () => {
  const hexKey = Buffer.from(token).toString("hex");
  const errorEnvelope = [
    JSON.stringify({ event_id: "9ec79c33ec9942ab8353589fcb2e04dc", sent_at: "2026-12-17T10:00:00Z" }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({
      exception: { values: [{ stacktrace: { frames: [{ abs_path: "/app/src/orders.ts", function: "loadOrder", lineno: 4 }] }, type: "TypeError", value: "x is undefined" }] },
      platform: "node",
      release: "checkout@1.0.0",
      timestamp: 1_765_000_000,
    }),
    JSON.stringify({ type: "transaction" }),
    JSON.stringify({
      contexts: { trace: { op: "http.server", span_id: "1111111111111111", trace_id: "0af7651916cd43dd8448eb211c80319c" } },
      start_timestamp: 1_765_000_000,
      timestamp: 1_765_000_001,
      transaction: "GET /orders",
    }),
    JSON.stringify({ type: "client_report" }),
    "{}",
  ].join("\n");

  function forwarded(dependencies: IngestRouteDependencies) {
    return vi.mocked(dependencies.forward).mock.calls.map(([url, init]) => ({
      body: JSON.parse(String(init!.body)) as Record<string, unknown>,
      headers: init!.headers as Headers,
      url: String(url),
    }));
  }

  it("takes the key from the JavaScript SDK's query string and forwards logs and traces", async () => {
    const { app, dependencies } = routes();

    const response = await app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}&sentry_version=7`, {
      body: errorEnvelope,
      headers: { "content-type": "text/plain;charset=UTF-8", origin: "https://shop.example" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "9ec79c33ec9942ab8353589fcb2e04dc" });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(dependencies.findKey).toHaveBeenCalledWith(token);
    const [logs, traces] = forwarded(dependencies);
    expect(logs!.url).toBe("http://collector.telemetry.internal:4318/v1/logs");
    expect(logs!.headers.get("x-superlog-project-id")).toBe(organizationId);
    expect(JSON.stringify(logs!.body)).toContain('"exception.type"');
    expect(traces!.url).toBe("http://collector.telemetry.internal:4318/v1/traces");
    expect(JSON.stringify(traces!.body)).toContain("GET /orders");
    expect(dependencies.recordUse).toHaveBeenCalledWith("key-1");
  });

  it("takes the key from X-Sentry-Auth, a gzip or Brotli body, and the service in the DSN path", async () => {
    const { app, dependencies } = routes();
    const auth = { "x-sentry-auth": `Sentry sentry_key=${hexKey}, sentry_version=7, sentry_client=sentry.python/2.40.0` };

    const gzip = await app.request("/sentry/checkout/api/1/envelope/", {
      body: gzipSync(errorEnvelope),
      headers: { ...auth, "content-encoding": "gzip", "content-type": "application/x-sentry-envelope" },
      method: "POST",
    });
    const brotli = await app.request("/sentry/api/1/envelope", {
      body: brotliCompressSync(errorEnvelope),
      headers: { ...auth, "content-encoding": "br" },
      method: "POST",
    });

    expect([gzip.status, brotli.status]).toEqual([200, 200]);
    const service = (call: { body: Record<string, unknown> }) =>
      JSON.stringify(call.body).match(/"service.name","value":\{"stringValue":"([^"]+)"/u)?.[1];
    const calls = forwarded(dependencies);
    expect(service(calls[0]!)).toBe("checkout");
    expect(service(calls[2]!)).toBe("checkout");
  });

  it("lets browsers send the key in an Authorization header", async () => {
    const { app, dependencies } = routes();
    const preflight = await app.request("/sentry/api/1/envelope/", {
      headers: {
        "access-control-request-headers": "authorization,content-type",
        "access-control-request-method": "POST",
        origin: "https://shop.example",
      },
      method: "OPTIONS",
    });
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");

    const response = await app.request("/sentry/api/1/envelope/", {
      body: errorEnvelope,
      headers: { authorization: `Sentry sentry_key=${hexKey}, sentry_version=7`, origin: "https://shop.example" },
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(dependencies.findKey).toHaveBeenCalledWith(token);
    expect(forwarded(dependencies).map((call) => call.url)).toEqual([
      "http://collector.telemetry.internal:4318/v1/logs",
      "http://collector.telemetry.internal:4318/v1/traces",
    ]);
  });

  it("refuses an uncompressed envelope larger than 16 MiB", async () => {
    const { app, dependencies } = routes();
    const response = await app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, {
      body: `{}\n{"type":"event"}\n{"message":"${"a".repeat(16 * 1024 * 1024)}"}`,
      method: "POST",
    });
    expect(response.status).toBe(400);
    expect(dependencies.forward).not.toHaveBeenCalled();
  });

  it("acknowledges an envelope with nothing to store without forwarding", async () => {
    const { app, dependencies } = routes();

    const response = await app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, {
      body: `{}\n{"type":"session"}\n{"status":"ok"}\n`,
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(dependencies.forward).not.toHaveBeenCalled();
  });

  it("rejects bad keys, bad envelopes, and bad service names", async () => {
    const missing = routes({ findKey: vi.fn(async () => null) });
    expect((await missing.app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, { body: errorEnvelope, method: "POST" })).status).toBe(401);
    expect((await missing.app.request("/sentry/api/1/envelope/", { body: errorEnvelope, method: "POST" })).status).toBe(401);

    const valid = routes();
    expect((await valid.app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, { body: "not an envelope", method: "POST" })).status).toBe(400);
    expect((await valid.app.request(`/sentry/bad%20name/api/1/envelope/?sentry_key=${hexKey}`, { body: errorEnvelope, method: "POST" })).status).toBe(404);
    expect(valid.dependencies.forward).not.toHaveBeenCalled();
  });

  it("asks the SDK to back off when the collector or the workspace is busy", async () => {
    const down = routes({ forward: vi.fn(async () => new Response("busy", { status: 503 })) });
    const response = await down.app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, { body: errorEnvelope, method: "POST" });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");

    const full = routes({ inFlight: { tryAcquire: () => null } });
    const busy = await full.app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, { body: errorEnvelope, method: "POST" });
    expect(busy.status).toBe(429);
    expect(busy.headers.get("retry-after")).toBe("1");
  });

  it("refuses with 402 before the trial and counts the converted OTLP after", async () => {
    const record = vi.fn();
    const closed = routes({ billing: { allowed: async () => false, metered: async () => true, record } });
    expect((await closed.app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, { body: errorEnvelope, method: "POST" })).status).toBe(402);

    const open = routes({ billing: { allowed: async () => true, metered: async () => true, record } });
    await open.app.request(`/sentry/api/1/envelope/?sentry_key=${hexKey}`, { body: errorEnvelope, method: "POST" });
    const [logs, traces] = forwarded(open.dependencies);
    expect(record.mock.calls).toEqual([
      [organizationId, "logs", Buffer.byteLength(JSON.stringify(logs!.body))],
      [organizationId, "traces", Buffer.byteLength(JSON.stringify(traces!.body))],
    ]);
  });
});
