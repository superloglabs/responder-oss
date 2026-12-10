// The guide an agent follows to install OpenTelemetry in a project so it
// sends logs, traces, and metrics to the workspace. get_telemetry_setup_guide
// returns the general steps, or the steps for one stack. Both take the
// cell's ingest endpoint, since ingest is not routed between cells.

export const telemetrySetupStacks = [
  "node",
  "nextjs",
  "python",
  "go",
  "java",
  "dotnet",
  "ruby",
  "php",
  "rust",
  "elixir",
  "browser",
  "react-native",
  "edge",
  "existing-opentelemetry",
  "no-sdk",
] as const;

export type TelemetrySetupStack = (typeof telemetrySetupStacks)[number];

export const telemetrySetupStackSummaries: Record<TelemetrySetupStack, string> = {
  browser: "Web front ends: React, Vue, Svelte, plain JavaScript, and the client side of Next.js.",
  dotnet: ".NET and ASP.NET Core.",
  edge: "Cloudflare Workers, Vercel Edge Functions, Supabase Edge Functions, and Deno.",
  elixir: "Elixir and Phoenix.",
  "existing-opentelemetry": "Projects that already export OpenTelemetry somewhere else, or run an OpenTelemetry Collector.",
  go: "Go services.",
  java: "Java and Kotlin, including Spring Boot.",
  nextjs: "The server side of Next.js apps.",
  "no-sdk": "Runtimes with no usable OpenTelemetry SDK, such as shell scripts.",
  node: "Node.js, Bun, and TypeScript servers, workers, and CLIs other than Next.js.",
  php: "PHP and Laravel.",
  python: "Python, including FastAPI, Django, Flask, Celery, and scripts.",
  "react-native": "React Native and Expo apps.",
  ruby: "Ruby and Rails.",
  rust: "Rust services.",
};

// The guide's steps, shared by the MCP tool and the public setup.md: an
// agent with the MCP calls tools, one with an API key calls the REST API.
export type TelemetrySetupGuideMode = "api" | "mcp";

export const telemetrySetupMotivation = "Superlog tells the team when their app breaks, before users do. It collects the app's logs, traces, and metrics, groups errors into issues, watches them with alerts that post to Slack, and shows them on dashboards. Once the data flows, coding agents (including you) can read real production logs and traces through Superlog to find the cause of a bug and fix it, instead of guessing.";

const calls = {
  api: {
    addSource: "then `POST $apiBase/telemetry/sources`",
    alertPreview: "`POST $apiBase/alerts/preview`",
    connect: (provider: string) => `\`POST $apiBase/integrations/connect\` with \`{"provider": "${provider}"}\` returns a link; open it for the person`,
    createAlert: "`POST $apiBase/alerts`",
    createDashboard: "`POST $apiBase/dashboards`",
    createKey: "`POST $apiBase/ingest-keys`",
    emailNotifications: "`GET $apiBase/email-notifications`",
    errorNotifications: "`PATCH $apiBase/error-notifications` with `enabled: true` and the same `slack`",
    listSources: "`GET $apiBase/telemetry/sources`",
    setupCheck: "`GET $apiBase/telemetry/setup-check?range=15m`",
    slackChannels: "`GET $apiBase/slack-channels`",
    sourceMapKey: "`POST $apiBase/source-map-keys`",
    sourceChoices: "`GET $apiBase/telemetry/sources/choices` (Railway, Render, PostHog)",
    stack: "its stack section below",
    syntheticCheck: "`POST $apiBase/synthetic-checks`",
  },
  mcp: {
    addSource: "then add_telemetry_source",
    alertPreview: "preview_alert",
    connect: (provider: string) => `start_integration_connection with ${provider} returns a link; open it for the person`,
    createAlert: "create_alert",
    createDashboard: "create_dashboard",
    createKey: "create_ingest_key",
    emailNotifications: "get_email_notifications",
    errorNotifications: "update_error_notifications with the same channel",
    listSources: "list_telemetry_sources",
    setupCheck: "check_telemetry_setup with range 15m",
    slackChannels: "list_slack_channels",
    sourceMapKey: "create_source_map_key",
    sourceChoices: "list_telemetry_source_choices (Railway, Render, PostHog)",
    stack: "get_telemetry_setup_guide with its `stack`",
    syntheticCheck: "create_synthetic_check",
  },
} as const;

// Sections 2 to 7: plan, instrument, dashboards and alerts, platforms,
// verify and deploy, and what to tell the person.
export function telemetrySetupSteps(mode: TelemetrySetupGuideMode): string {
  const call = calls[mode];
  const exampleDashboard = mode === "api"
    ? `\`POST $apiBase/dashboards\`:

    {"name": "checkout-api",
     "widgets": [{"title": "p95 latency by route", "type": "timeseries_count",
                  "config": {"source": "traces", "aggregation": "p95", "field": "duration", "unit": "duration_ms",
                             "groupBy": "span.http.route", "display": "timeseries", "chartType": "line",
                             "filter": {"resourceAttrs": [{"key": "service.name", "value": "checkout-api"}]}}}]}`
    : `create_dashboard, with widgets such as:

    {"title": "p95 latency by route", "type": "timeseries_count",
     "config": {"source": "traces", "aggregation": "p95", "field": "duration", "unit": "duration_ms",
                "groupBy": "span.http.route", "display": "timeseries", "chartType": "line",
                "filter": {"resourceAttrs": [{"key": "service.name", "value": "checkout-api"}]}}}`;
  const exampleAlert = `${call.createAlert}:

    {"name": "checkout-api: error spans", "source": "traces", "aggregation": "count",
     "filter": {"service": "checkout-api", "statusCode": "STATUS_CODE_ERROR"},
     "groupMode": "single", "comparator": "gt", "threshold": 0, "windowMinutes": 5,
     "description": "Spans with error status: server errors and unhandled exceptions. What broke and where to look first."}

\`statusCode\` matches the span's status, not the HTTP code; filter \`span.http.response.status_code\` in \`resourceAttrs\` to alert on specific HTTP responses.`;
  return `## 2. Plan what to watch

Map every runnable app and service: web front ends, APIs, workers, queue consumers, cron jobs, CLIs, mobile apps, and serverless functions. Use the workspace manifests (pnpm-workspace.yaml, package.json workspaces, go.work, pyproject files, apps/* and services/*) and deploy configuration (Dockerfiles, vercel.json, fly.toml, railway.json, render.yaml, Kubernetes manifests). Note each one's language, framework, logger, and existing observability.

Then decide, from the code, what would tell the team something is wrong: failing requests and slow routes, exceptions, failed or stuck jobs, payments or sign-ups that fail, model calls that fail or cost too much, and the app's own critical operations. For each, write down the span, log, or metric that will show it and the alert and dashboard chart you will build on it. Post this plan in one message, then build it.

## 3. Instrument every service

Install OpenTelemetry in every service with ${call.stack}, and @superlog/browser in every web front end (the browser stack). In every stack:

- Use the official SDK with automatic instrumentation for the framework, HTTP clients, databases, and queues. Export over OTLP/HTTP. Start it before the app loads its other modules; flush it on exit.
- Send traces, logs, and metrics. Connect the existing logger so records carry trace IDs, and log errors with the error object so they carry the exception.
- Set service.name, service.version, and deployment.environment.name.
- Add everything the plan needs that instrumentation doesn't give you: spans around business operations (domain.verb names, entity IDs as attributes, exceptions recorded with error status), counters and histograms for the states and durations you will alert on (low-cardinality attributes only), and token usage on model calls (gen_ai.usage.input_tokens and gen_ai.usage.output_tokens).
- Keep existing observability vendors. Never put secrets or full request bodies in telemetry.
- Web front ends: upload source maps from CI so errors show the original code. Create a key that can only upload source maps with ${call.sourceMapKey}, and store what it returns as CI secrets (SUPERLOG_API_KEY, and SUPERLOG_URL for this region). Never upload with a full-access API key${mode === "api" ? " or the 24-hour setup key" : ""}.

Run the project's build, type check, and tests; instrumentation that breaks startup is a regression.

## 4. Build dashboards and alerts

Create them now, from the names you just added; the data arrives after you run or deploy the app.

Dashboards are not optional: build one per service (request rate, errors, latency percentiles, recent errors) and one for each area in the plan before you move on. ${exampleDashboard}

Widget types are \`timeseries_count\` (logs or spans), \`timeseries_metric\`, \`log_table\`, \`trace_table\`, and \`markdown\`. Span and log attribute keys take a \`span.\` or \`log.\` prefix; bare keys are resource attributes.

Alerts: one for every fault in the plan. ${exampleAlert}

An alert for a service that stops sending fires on one that has never sent: create it with \`"enabled": false\` and turn it on after deploy. Add synthetic checks for public URLs and health endpoints with ${call.syntheticCheck}.

Slack: ${call.connect("slack")}. Then pick the channel meant for alerts from ${call.slackChannels}, add it to each alert as \`"slack": {"channelId": ..., "integrationAccountId": ...}\`, and turn on error notifications for new and returning error issues with ${call.errorNotifications}. Say which channel you picked. Without Slack, the alerts still record when they fire and show in Superlog.

Email: ${call.emailNotifications} says whether every workspace member gets an email when an alert or synthetic check fires and when it recovers, and when an error issue is new or comes back. It works with or without Slack. Leave the setting as it is unless the person asks to change it.

## 5. Connect the platforms

For each platform the project deploys to that Superlog reads (Vercel, Railway, Render, AWS, Google Cloud, PostHog), add a source: ${call.listSources}, connect the platform first if it isn't (${call.connect("<provider>")}), read ${call.sourceChoices} and add every environment, service, or project of this project, ${call.addSource}. Vercel drains need a Pro or Enterprise team. For AWS this returns a CloudFormation stack and the command to deploy it with the person's AWS credentials, once per region. A region holds one account-level CloudWatch Logs subscription policy: first run \`aws logs describe-account-policies --policy-type SUBSCRIPTION_FILTER_POLICY --region <region>\`, and if another stack's policy is there, leave it alone and add \`EnableLogs=false\` to the deploy command's parameter overrides, so the stack streams metrics only.

## 6. Verify and deploy

1. Run each service locally with the env file and drive real work through it. After a minute (SDKs export metrics once a minute), ${call.setupCheck} shows what arrived per service; fix every problem it lists, including each service's own list. Check each alert with ${call.alertPreview} and fix names that don't match the data. If nothing arrived, read the exporter's HTTP responses: 401 is a wrong or revoked key, 402 a workspace whose trial has not started, a connection error a wrong endpoint, and no requests at all an SDK that never started or never flushed.
2. Set the three OTLP variables in each deploy environment (a separate key per environment from ${call.createKey}) and deploy: commit, push, or run the project's deploy command.
3. After the deploy, run the setup check again for production and enable the "stops sending" alerts.

## 7. Tell the person what they have now

End with one message the person can read on its own, in plain words, with these parts in this order:

1. **How Superlog catches problems now.** Walk through what happens when something breaks: an error a service records becomes an error issue in Superlog, grouped with every repeat of the same error: an exception on a span or in a log, a log at ERROR level, or a request log line with a server error status. The issue shows the stack trace and the request's trace when the service sent them. With Slack connected, its first occurrence posts to the channel with the error, the service, and a link to the issue, and an issue that comes back after it was resolved posts again. With notification emails on, every member gets the same as an email, up to 30 new alert and error emails an hour per workspace. With neither, issues show in Superlog only. Then each alert as one line: what it watches and when it fires; with Slack, it posts to the channel once and the recovery in the same thread; with notification emails on, every member gets an email when it fires and when it recovers; with neither, it records in Superlog only.
2. **Where to look.** The dashboard to open first, with its URL, and what it shows. List the other dashboards with their URLs.
3. **What you changed.** One line per service: what sends telemetry now and where the setup code is.
4. **When something breaks.** They can ask you, or any coding agent connected to Superlog, to find the cause from their production logs and traces.
5. **What's left.** Only what they must do themselves, such as setting the variables in a deploy environment, each as one line.

Don't end with a list of files or commands.`;
}

// The MCP version: ingest keys come from create_ingest_key.
export function telemetrySetupGuide(endpoint: string): string {
  return `# Set up Superlog

${telemetrySetupMotivation}

You are setting it up end to end: instrumentation, dashboards, alerts, and deploy. Don't stop to ask the person what to set up; set up everything below and say what you are doing as you go. Pass \`goal\` and \`context\` on every tool call.

## 1. Create ingest keys

Call create_ingest_key for local development now, and one per deploy environment before you deploy. The endpoint is ${endpoint}. Server SDKs read it from these standard variables and add /v1/traces, /v1/logs, and /v1/metrics themselves:

    OTEL_EXPORTER_OTLP_ENDPOINT=${endpoint}
    OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
    OTEL_EXPORTER_OTLP_HEADERS=x-api-key=<ingest key>

Write them into the app's untracked env file (such as \`.env.local\`, in \`.gitignore\`) and the variable names, without values, into the example env file. Never commit a key or repeat it in chat. Browser and mobile apps embed a separate key through the build's public variables; that is expected, like a Sentry DSN.

${telemetrySetupSteps("mcp")}
`;
}

const javascriptExporters = `Exporter packages read OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS, and add the signal path themselves. Don't pass a url unless the project can't set environment variables.`;

export function telemetrySetupStackGuide(stack: TelemetrySetupStack, endpoint: string): string {
  switch (stack) {
    case "node":
      return `# Node.js

Packages: @opentelemetry/api, @opentelemetry/sdk-node, @opentelemetry/auto-instrumentations-node, @opentelemetry/exporter-trace-otlp-proto, @opentelemetry/exporter-metrics-otlp-proto, @opentelemetry/exporter-logs-otlp-proto, @opentelemetry/sdk-metrics, @opentelemetry/sdk-logs, @opentelemetry/resources, @opentelemetry/semantic-conventions.

Create instrumentation.ts (or .mjs) and load it before the app: \`node --import ./instrumentation.mjs dist/server.js\` for ES modules, \`node --require ./instrumentation.js\` for CommonJS. For TypeScript run through tsx, \`tsx --import ./instrumentation.ts\`. Put the flag in the start script and the Dockerfile CMD, or in NODE_OPTIONS.

\`\`\`ts
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";

const sdk = new NodeSDK({
  resource: resourceFromAttributes({
    "service.name": "checkout-api",
    "service.version": process.env.GIT_COMMIT_SHA ?? "dev",
    "deployment.environment.name": process.env.NODE_ENV ?? "development",
  }),
  traceExporter: new OTLPTraceExporter(),
  metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })],
  logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
  instrumentations: [getNodeAutoInstrumentations({
    "@opentelemetry/instrumentation-fs": { enabled: false },
  })],
});
sdk.start();

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void sdk.shutdown().finally(() => process.exit(0)));
}
\`\`\`

${javascriptExporters} @opentelemetry/sdk-logs 3.x takes the processor's options as an object (\`{ exporter }\`); passing the exporter directly, as older versions did, starts without an error and drops every log record. Older @opentelemetry/sdk-node versions take \`metricReader\` (singular). Match the installed versions' types. Use the platform's commit variable for service.version (VERCEL_GIT_COMMIT_SHA, RAILWAY_GIT_COMMIT_SHA, RENDER_GIT_COMMIT, GITHUB_SHA) if it has one.

Logs:
- pino and bunyan: the instrumentations in auto-instrumentations-node add trace IDs and send records to the logs SDK. Log errors as \`logger.error({ err }, "message")\` so the record carries the exception.
- winston: also install @opentelemetry/winston-transport; the winston instrumentation uses it to send records.
- console only: console output is not exported. Use the project's logger if it has one; otherwise add pino and write a log line per request (info, warn for 4xx, error with the error object for 5xx) and in error handlers, so the service has logs to send.

Business spans: \`const tracer = trace.getTracer("checkout")\` at module scope, then \`tracer.startActiveSpan("order.submit", async (span) => { try { ... } catch (error) { span.recordException(error); span.setStatus({ code: SpanStatusCode.ERROR }); throw error; } finally { span.end(); } })\`.

Bundled servers (esbuild, webpack, ncc): automatic instrumentation patches modules as they load, so keep instrumented libraries external or load instrumentation.ts outside the bundle.

Bun: the NodeSDK works with \`bun --preload ./instrumentation.ts\`; check that spans arrive, since some instrumentations rely on Node module hooks.

Short-lived scripts and serverless handlers: call \`await sdk.shutdown()\` (or forceFlush on each provider) before the process exits.`;

    case "nextjs":
      return `# Next.js (server)

Use @vercel/otel from instrumentation.ts, in src/ when the app has a src/ directory and at the project root otherwise; Next.js ignores the file in the other place without an error. Next.js calls register() in each server runtime. Also set up the browser side with the browser stack.

@vercel/otel 2.x supports OpenTelemetry API 1.9 with the 0.2xx logs and 2.x metrics packages. The latest releases (API 1.10, logs 3.x, exporters 0.3xx) are outside that range, and an unpinned install fails with ERESOLVE. Install with these ranges:

\`\`\`sh
npm install @vercel/otel@^2 @opentelemetry/api@~1.9 @opentelemetry/api-logs@^0.223 @opentelemetry/sdk-logs@^0.223 @opentelemetry/sdk-metrics@^2 @opentelemetry/exporter-logs-otlp-proto@^0.223 @opentelemetry/exporter-metrics-otlp-proto@^0.223
\`\`\`

\`\`\`ts
// instrumentation.ts
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { registerOTel } from "@vercel/otel";

export function register() {
  registerOTel({
    serviceName: "storefront-web",
    attributes: {
      "deployment.environment.name": process.env.VERCEL_ENV ?? process.env.NODE_ENV,
      "service.version": process.env.VERCEL_GIT_COMMIT_SHA ?? "dev",
    },
    logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })],
  });
}
\`\`\`

- @vercel/otel sends traces to OTEL_EXPORTER_OTLP_ENDPOINT on its own. Without logRecordProcessors and metricReaders, no logs or metrics leave the process.
- These are the option names in @vercel/otel 2.x. Version 1.x takes \`logRecordProcessor\` (singular) and no metric readers; upgrade to 2.x if you can.
- Next.js before 15 needs \`experimental.instrumentationHook: true\` in next.config.
- Don't replace registerOTel with a NodeSDK bootstrap; it breaks the bundling Next.js does for each runtime. Don't guard it behind NEXT_RUNTIME.
- On Vercel, set the three OTEL_EXPORTER_OTLP_* variables in the project's environment variables for Production and Preview.

Logs: console.* is not exported. Use pino with @opentelemetry/instrumentation-pino@~0.69 (0.70 and later need API 1.10) passed as \`instrumentations: ["auto", new PinoInstrumentation()]\`, or emit records with \`logs.getLogger("storefront").emit({ severityNumber, severityText, body, attributes })\` from @opentelemetry/api-logs where errors are handled. Records emitted inside a request carry its trace ID.

Errors: Next.js catches what route handlers, pages, and server actions throw, so the app has no catch block for them. Export \`onRequestError\` from instrumentation.ts and emit an ERROR record there with the route (\`context.routePath\`). @vercel/otel registers its own bundled logs SDK, which ignores the \`exception\` field of emit(); set exception.type, exception.message, and exception.stacktrace as attributes instead.

Route handlers and server actions: add spans with \`trace.getTracer("storefront").startActiveSpan(...)\` only for work that the automatic spans don't show.`;

    case "python":
      return `# Python

The simplest complete install is the zero-code agent, which wires traces, metrics, and logs from environment variables.

\`\`\`sh
pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http
opentelemetry-bootstrap -a requirements   # lists instrumentation for the installed libraries
# install only the lines for libraries the app imports (always opentelemetry-instrumentation-logging), and pin them
\`\`\`

Run the app through the agent, in the start command and the Dockerfile:

    opentelemetry-instrument uvicorn app.main:app --host 0.0.0.0

With these variables, next to the OTEL_EXPORTER_OTLP_* ones:

    OTEL_SERVICE_NAME=checkout-api
    OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production,service.version=<commit sha>
    OTEL_TRACES_EXPORTER=otlp
    OTEL_METRICS_EXPORTER=otlp
    OTEL_LOGS_EXPORTER=otlp
    OTEL_SEMCONV_STABILITY_OPT_IN=http

opentelemetry-instrumentation-logging attaches a handler to the root logger, so stdlib logging records (and loguru or structlog routed through stdlib) are exported with their trace IDs. Don't set OTEL_PYTHON_LOGGING_AUTO_INSTRUMENTATION_ENABLED: it turns on the SDK's deprecated handler, which logs a warning on every start. The root logger defaults to WARNING, so an app with no logging configuration exports no INFO records: set a level (logging.basicConfig(level=logging.INFO)) and log each request's outcome if the app logs nothing. OTEL_SEMCONV_STABILITY_OPT_IN=http makes the HTTP instrumentations use the current attribute names (http.route, http.response.status_code) that dashboards and alerts filter on. \`logger.exception(...)\` and \`exc_info=True\` record the exception.

Pre-fork servers: the agent's export threads do not survive a fork, and uvicorn's --workers and --reload are not supported under it. Run one uvicorn worker per container, or use gunicorn (with uvicorn workers for ASGI) and initialize OpenTelemetry in its post_fork hook instead of running through opentelemetry-instrument. uWSGI needs the same in a postfork hook.

Configure in code when the agent doesn't fit (gunicorn, Celery workers, Lambda, notebooks): build a TracerProvider with BatchSpanProcessor(OTLPSpanExporter()), a MeterProvider with PeriodicExportingMetricReader(OTLPMetricExporter()), and a LoggerProvider with BatchLogRecordProcessor(OTLPLogExporter()) from opentelemetry.exporter.otlp.proto.http; set each globally; attach a logging handler for that provider to the root logger (current versions ship it in opentelemetry-instrumentation-logging; the SDK's own LoggingHandler is deprecated); then call the instrumentors (FastAPIInstrumentor.instrument_app(app), DjangoInstrumentor().instrument(), FlaskInstrumentor().instrument_app(app), CeleryInstrumentor().instrument() in worker_process_init, RequestsInstrumentor, SQLAlchemyInstrumentor, and so on). Shut the providers down at exit.

Business spans: \`tracer = trace.get_tracer(__name__)\` at module scope, then \`@tracer.start_as_current_span("order.submit")\` on the function, or \`with tracer.start_as_current_span(...)\` for part of one. Exceptions that leave the span are recorded on it.`;

    case "go":
      return `# Go

Go has no automatic agent. Set up providers in main and wrap the server, clients, and database driver with contrib instrumentation.

Modules: go.opentelemetry.io/otel, go.opentelemetry.io/otel/sdk, go.opentelemetry.io/otel/sdk/metric, go.opentelemetry.io/otel/sdk/log, go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp, go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp, go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp, go.opentelemetry.io/contrib/bridges/otelslog, go.opentelemetry.io/contrib/instrumentation/runtime, and the instrumentation for the framework (for Gin, go.opentelemetry.io/contrib/instrumentation/github.com/gin-gonic/gin/otelgin). These need a recent Go and may upgrade the framework: tell the person which versions changed in go.mod.

Go does not read env files. Put the OTEL_* variables in the deploy platform's environment; for a local run, export them in the shell (for example \`set -a; . ./.env.local; set +a\`).

- In main, create the three exporters with no options (they read OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS), a resource from resource.New with service.name, service.version, and deployment.environment.name (or OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES with resource.WithFromEnv), then sdktrace.NewTracerProvider(WithBatcher, WithResource), metric.NewMeterProvider(WithReader(metric.NewPeriodicReader(exp))), and log.NewLoggerProvider(WithProcessor(log.NewBatchProcessor(exp))). Register the tracer and meter providers with otel.SetTracerProvider and otel.SetMeterProvider, and the log provider with global.SetLoggerProvider. Set the propagator to propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}).
- Shut each provider down with a timeout context when main returns or on SIGTERM.
- HTTP servers: wrap the handler with otelhttp.NewHandler, or use otelgin, otelecho, otelchi, or otelmux. HTTP clients: otelhttp.NewTransport. gRPC: otelgrpc stats handlers. Databases: otelsql or otelpgx. Redis: redisotel.
- Logs: with log/slog, make the default logger send to both the existing handler and otelslog.NewHandler(name) through a small fan-out handler, and log with the request context (slog.InfoContext(ctx, ...)) so records carry the trace ID. zap and zerolog have bridges in go.opentelemetry.io/contrib/bridges.
- Errors: span.RecordError(err) and span.SetStatus(codes.Error, err.Error()) on the active span, and log errors with an "error" attribute holding err.
- Runtime metrics: go.opentelemetry.io/contrib/instrumentation/runtime.Start().
- Business spans: \`ctx, span := tracer.Start(ctx, "order.submit"); defer span.End()\` with the tracer acquired once at package scope.`;

    case "java":
      return `# Java and Kotlin

Use the OpenTelemetry Java agent. It instruments common frameworks, clients, and loggers with no code changes and exports traces, metrics, and logs.

- Download opentelemetry-javaagent.jar from the opentelemetry-java-instrumentation GitHub releases in the build (Dockerfile or Gradle/Maven task), pinned to a version.
- Start the JVM with \`-javaagent:/path/opentelemetry-javaagent.jar\` (in JAVA_TOOL_OPTIONS or the start command).
- Set OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production,service.version=<version> next to the OTEL_EXPORTER_OTLP_* variables. Agent 2.x exports all three signals over http/protobuf by default.
- Logs: the agent captures Logback, Log4j 2, and java.util.logging records with their trace IDs. Log errors with the throwable argument (\`log.error("payment failed", e)\`) so the record carries the exception.
- Spring Boot apps that can't take an agent (native images): use the OpenTelemetry Spring Boot starter (io.opentelemetry.instrumentation:opentelemetry-spring-boot-starter) instead.
- Business spans: add io.opentelemetry.instrumentation:opentelemetry-instrumentation-annotations and put @WithSpan("order.submit") on methods, or use GlobalOpenTelemetry.getTracer(...) for finer spans.`;

    case "dotnet":
      return `# .NET

Packages: OpenTelemetry.Extensions.Hosting, OpenTelemetry.Exporter.OpenTelemetryProtocol, OpenTelemetry.Instrumentation.AspNetCore, OpenTelemetry.Instrumentation.Http, OpenTelemetry.Instrumentation.Runtime, plus the instrumentation for the data access the app uses (OpenTelemetry.Instrumentation.SqlClient, EntityFrameworkCore, StackExchangeRedis).

\`\`\`csharp
builder.Services.AddOpenTelemetry()
    .ConfigureResource(resource => resource
        .AddService("checkout-api", serviceVersion: Environment.GetEnvironmentVariable("GIT_COMMIT_SHA"))
        .AddAttributes(new Dictionary<string, object> { ["deployment.environment.name"] = builder.Environment.EnvironmentName }))
    .WithTracing(tracing => tracing.AddAspNetCoreInstrumentation().AddHttpClientInstrumentation().AddSource("Checkout"))
    .WithMetrics(metrics => metrics.AddAspNetCoreInstrumentation().AddHttpClientInstrumentation().AddRuntimeInstrumentation().AddMeter("Checkout"))
    .WithLogging()
    .UseOtlpExporter();
\`\`\`

- UseOtlpExporter reads the OTEL_EXPORTER_OTLP_* variables, including the http/protobuf protocol, for all three signals.
- WithLogging exports ILogger records with their trace IDs. Log exceptions with \`logger.LogError(ex, "...")\`.
- Business spans: a static ActivitySource("Checkout") added with AddSource, then \`using var activity = Source.StartActivity("order.submit");\`. Record failures with activity?.AddException(ex) (.NET 9) or activity?.RecordException(ex) from the OpenTelemetry package, and SetStatus(ActivityStatusCode.Error).
- Apps that can't change code: the OpenTelemetry .NET automatic instrumentation installer does the same from environment variables.`;

    case "ruby":
      return `# Ruby and Rails

Gems: opentelemetry-sdk, opentelemetry-exporter-otlp, opentelemetry-instrumentation-all.

\`\`\`ruby
# config/initializers/opentelemetry.rb
require "opentelemetry/sdk"
require "opentelemetry/exporter/otlp"
require "opentelemetry/instrumentation/all"

OpenTelemetry::SDK.configure do |c|
  c.service_name = "checkout-api"
  c.use_all
end
\`\`\`

- The OTLP exporter reads OTEL_EXPORTER_OTLP_* and sends over HTTP. Set OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production,service.version=<sha>.
- Puma in cluster mode and other forking servers: the SDK restarts its export thread after fork; check that spans arrive from workers.
- Logs and metrics: the Ruby logs and metrics SDKs are newer than tracing. Add the current opentelemetry-logs-sdk and opentelemetry-metrics-sdk gems with their OTLP exporter gems (check rubygems.org for the current names and versions), set OTEL_LOGS_EXPORTER=otlp and OTEL_METRICS_EXPORTER=otlp, and confirm with the setup check (step 6). If the project can't take them, at least add the trace ID to every log line, and say in the hand-off that logs and metrics are not exported.
- Errors: \`OpenTelemetry::Trace.current_span.record_exception(e)\` and set the status to error before re-raising.
- Business spans: \`Tracer = OpenTelemetry.tracer_provider.tracer("checkout")\`, then \`Tracer.in_span("order.submit") { |span| ... }\`.`;

    case "php":
      return `# PHP and Laravel

Install the opentelemetry PHP extension (pecl install opentelemetry, enabled in php.ini and the Docker image) for automatic instrumentation, then:

    composer require open-telemetry/sdk open-telemetry/exporter-otlp php-http/guzzle7-adapter

plus the auto-instrumentation packages for the framework and clients (open-telemetry/opentelemetry-auto-laravel, -slim, -symfony, -psr18, -pdo, and so on).

- Configure with environment variables: OTEL_PHP_AUTOLOAD_ENABLED=true, OTEL_SERVICE_NAME, OTEL_TRACES_EXPORTER=otlp, OTEL_METRICS_EXPORTER=otlp, OTEL_LOGS_EXPORTER=otlp, OTEL_RESOURCE_ATTRIBUTES, and the OTEL_EXPORTER_OTLP_* variables.
- Logs: open-telemetry/opentelemetry-logger-monolog adds a Monolog handler that exports records with their trace IDs; add it to Laravel's log stack. Pass the exception in the context (\`Log::error("payment failed", ["exception" => $e])\`).
- Under PHP-FPM the SDK flushes at the end of each request. Check that metrics arrive, since each worker exports its own.`;

    case "rust":
      return `# Rust

Crates: opentelemetry, opentelemetry_sdk (feature rt-tokio), opentelemetry-otlp (features http-proto, reqwest-client, trace, metrics, logs), tracing-opentelemetry, opentelemetry-appender-tracing, tracing-subscriber.

- Build span, metric, and log exporters with opentelemetry_otlp's builders using \`.with_http()\` (they read OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS). Create a Resource with service.name, service.version (env!("CARGO_PKG_VERSION")), and deployment.environment.name, and providers with batch exporters and a periodic metric reader.
- Register with the tracing crate: a tracing_subscriber registry with the existing fmt layer, tracing_opentelemetry::layer().with_tracer(...) for spans, and opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge for log events, so tracing::info! and tracing::error! are exported with trace IDs.
- HTTP: tower-http TraceLayer or axum-tracing-opentelemetry for servers; reqwest-tracing for clients. Propagate W3C trace context.
- Call shutdown on each provider before main returns.
- These crates change their builder APIs between minor versions; follow the examples in the opentelemetry-rust repository for the versions you install.`;

    case "elixir":
      return `# Elixir and Phoenix

Deps: opentelemetry_api, opentelemetry, opentelemetry_exporter, opentelemetry_phoenix, opentelemetry_bandit or opentelemetry_cowboy, opentelemetry_ecto, opentelemetry_finch or opentelemetry_req, opentelemetry_oban when used.

- In config/runtime.exs: \`config :opentelemetry, resource: [service: [name: "checkout"]], span_processor: :batch, traces_exporter: :otlp\` and \`config :opentelemetry_exporter, otlp_protocol: :http_protobuf\`. The exporter reads OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS.
- In Application.start, before the supervisor: OpentelemetryPhoenix.setup(adapter: :bandit), OpentelemetryEcto.setup([:my_app, :repo]), and the others.
- Logs and metrics: the Erlang logs and metrics SDKs are experimental. Add the trace and span IDs to Logger metadata (opentelemetry_logger_metadata) at minimum, and say in the hand-off which signals are not exported.`;

    case "browser":
      return `# Browser apps

Use @superlog/browser. It sends errors (with breadcrumbs), page loads, navigations, Web Vitals, and fetch/XHR traces as OpenTelemetry, and continues traces into the API.

    npm install @superlog/browser @superlog/react @superlog/sourcemaps

Create a separate ingest key for the browser and pass it in through the build's public variables (VITE_SUPERLOG_INGEST_KEY, NEXT_PUBLIC_SUPERLOG_INGEST_KEY). The bundle holds it; that is expected.

\`\`\`ts
import { init, setUser } from "@superlog/browser";

init({
  service: "storefront-web",
  ingestKey: import.meta.env.VITE_SUPERLOG_INGEST_KEY,
  endpoint: "${endpoint}",
  environment: import.meta.env.MODE,
  release: import.meta.env.VITE_RELEASE,
  // Other origins whose requests should continue the trace. Same-origin requests always do.
  tracePropagationTargets: ["https://api.example.com"],
});
\`\`\`

- Call init before the app renders. Set \`endpoint\` explicitly; the default is the EU cell.
- Call setUser({ id }) after sign-in.
- The API's CORS configuration must allow the traceparent and tracestate request headers for the origins in tracePropagationTargets.
- React: pass reactErrorHandler() from @superlog/react to createRoot's onCaughtError and onRecoverableError, wrap the app in its ErrorBoundary, and call instrumentRouter(router) from @superlog/react/router (or use SuperlogRoutes for declarative routes) so traces use route patterns.
- Next.js client side: call init in a client component rendered by the root layout, guarded to run once.
- Source maps: add superlogSourceMaps({ release }) from @superlog/sourcemaps/vite to vite.config, or run \`npx superlog-sourcemaps upload dist --release "$RELEASE" --delete\` after other bundlers' builds. Uploading needs SUPERLOG_API_KEY set to a key that can only upload source maps (step 3 says how to create one; members can also create one under Settings → API keys), and SUPERLOG_URL set to this region's origin, both as CI secrets. Never upload with a full-access API key or a temporary setup key, and never put a key in chat or a committed file.
- Handled errors: captureException(error) from @superlog/browser.`;

    case "react-native":
      return `# React Native and Expo

There is no Superlog mobile SDK yet. Use the OpenTelemetry JavaScript packages that run without Node APIs.

- Packages: @opentelemetry/api, @opentelemetry/sdk-trace-base, @opentelemetry/sdk-logs, @opentelemetry/sdk-metrics, @opentelemetry/resources, and the JSON exporters @opentelemetry/exporter-trace-otlp-http, @opentelemetry/exporter-logs-otlp-http, @opentelemetry/exporter-metrics-otlp-http.
- Pass the endpoint explicitly, since there is no process environment at run time: \`url: "${endpoint}/v1/traces"\` (and /v1/logs, /v1/metrics) with \`headers: { "x-api-key": INGEST_KEY }\`, where INGEST_KEY comes from EXPO_PUBLIC_SUPERLOG_INGEST_KEY or the app config. A separate key for the app.
- Initialize in the entry file before registerRootComponent and before other SDKs such as Sentry. Keep existing guards for Expo Go or unsupported runtimes.
- Report errors: wrap ErrorUtils.setGlobalHandler to emit an ERROR log record with exception.type, exception.message, and exception.stacktrace before calling the previous handler, and do the same from React error boundaries.
- Fetch spans: @opentelemetry/instrumentation-fetch works when the app polyfills the browser APIs it reads; if it doesn't load, wrap the app's API client with a span per request and inject traceparent with propagation.inject.
- Flush providers when the app goes to the background (AppState change), since the OS may kill it.
- Resource: service.name, service.version from the app version and build number, deployment.environment.name, and os.name.`;

    case "edge":
      return `# Edge and serverless runtimes

The Node SDK does not run in edge runtimes. Pick the path for the runtime:

- Vercel Edge Functions and Next.js middleware: @vercel/otel (see the nextjs stack) covers the edge runtime too.
- Deno 2.4 and later: built-in OpenTelemetry (2.2 and 2.3 also need the --unstable-otel flag). Set OTEL_DENO=true with the OTEL_EXPORTER_OTLP_* variables and OTEL_SERVICE_NAME. It exports traces for Deno.serve and fetch, console output as logs, and metrics.
- Cloudflare Workers: use @microlabs/otel-cf-workers with its instrument(handler, config) wrapper, configured with exporter \`{ url: "${endpoint}/v1/traces", headers: { "x-api-key": env.SUPERLOG_INGEST_KEY } }\`. Store the key with \`wrangler secret put SUPERLOG_INGEST_KEY\`. It covers traces; for errors, post OTLP log records from the handler's catch block with ctx.waitUntil. Workers Logs can't be read by Superlog yet.
- Supabase Edge Functions and other runtimes with no SDK: keep a small OpenTelemetry-shaped module (startActiveSpan, setAttributes, recordException, counter.add) that buffers spans and log records and posts OTLP JSON to ${endpoint}/v1/traces and /v1/logs with the x-api-key header. Send it with EdgeRuntime.waitUntil (or the runtime's equivalent) so the response is not delayed and the export is not cut off. See the no-sdk stack for the payload.
- AWS Lambda: use the OpenTelemetry Lambda layers for the language with the OTEL_EXPORTER_OTLP_* variables, or the SDK with a forceFlush before the handler returns.`;

    case "existing-opentelemetry":
      return `# Projects that already use OpenTelemetry

Add Superlog as one more destination. Keep every existing exporter and pipeline.

- With an OpenTelemetry Collector: add an exporter and put it in the traces, metrics, and logs pipelines.

\`\`\`yaml
exporters:
  otlphttp/superlog:
    endpoint: ${endpoint}
    headers:
      x-api-key: \${env:SUPERLOG_INGEST_KEY}
service:
  pipelines:
    traces:
      exporters: [otlp/existing, otlphttp/superlog]
    metrics:
      exporters: [otlp/existing, otlphttp/superlog]
    logs:
      exporters: [otlp/existing, otlphttp/superlog]
\`\`\`

  The otlphttp exporter adds /v1/traces, /v1/metrics, and /v1/logs to the endpoint. Set SUPERLOG_INGEST_KEY in the Collector's environment from the secret store.
- With SDKs only: add a second OTLP/HTTP exporter (or span processor, metric reader, and log processor) next to the existing one in each service, with url ${endpoint}/v1/<signal> and the x-api-key header read from SUPERLOG_INGEST_KEY. Changing OTEL_EXPORTER_OTLP_* would move the data instead of copying it.
- Check that every service sets service.name, service.version, and deployment.environment.name, and that logs go through OpenTelemetry, not only traces. Then add whatever the setup check (step 6) reports missing.`;

    case "no-sdk":
      return `# Runtimes with no OpenTelemetry SDK

Post OTLP over HTTP with JSON directly. The format is stable.

- POST to ${endpoint}/v1/traces, /v1/logs, or /v1/metrics with \`content-type: application/json\` and \`x-api-key: <ingest key>\`.
- Body: \`{ "resourceSpans": [{ "resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "nightly-backup" } }] }, "scopeSpans": [{ "scope": { "name": "nightly-backup" }, "spans": [...] }] }] }\`; logs use resourceLogs → scopeLogs → logRecords, metrics resourceMetrics → scopeMetrics → metrics.
- Trace IDs are 16 random bytes and span IDs 8, as lowercase hex. Times are nanoseconds since the Unix epoch, as strings.
- A log record: \`{ "timeUnixNano": "...", "severityNumber": 17, "severityText": "ERROR", "body": { "stringValue": "backup failed" }, "attributes": [...], "traceId": "...", "spanId": "..." }\`. Severity 9 is INFO, 13 WARN, 17 ERROR.
- Keep the code OpenTelemetry-shaped (startSpan, end, setAttributes, recordException) so an SDK can replace it later. Buffer and send in batches, and flush before exit.
- For a shell script, one curl per run that posts a span for the run and a log record for each failure is enough.`;
  }
}
