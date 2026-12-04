# Superlog setup for coding agents

Superlog stores a project's logs, traces, and metrics, groups its errors into issues, and runs dashboards and alerts over them. Applications send telemetry with the standard OpenTelemetry SDKs over OTLP/HTTP.

This page is for coding agents that set up Superlog in a project. Examples use the EU region (https://superlog.sh); workspaces in the US region use https://us.superlog.sh in every URL instead.

## Ways to start

- **The Superlog MCP server.** Connect it, then run its `setup` prompt (in Claude Code, `/mcp__superlog__setup`). It signs the person up in the browser, creates ingest keys, checks that data arrives, and builds dashboards and alerts.

      claude mcp add --transport http superlog https://superlog.sh/api/mcp
      # US region: https://us.superlog.sh/api/mcp

- **An ingest key.** The web sign-up at https://superlog.sh/telemetry/start ends with a prompt that holds an ingest key. With the MCP connected, create_ingest_key returns one too. A key can only send telemetry to its workspace.

## OTLP settings

Server SDKs read these standard variables and add /v1/traces, /v1/logs, and /v1/metrics to the endpoint themselves:

    OTEL_EXPORTER_OTLP_ENDPOINT=https://superlog.sh/api/ingest   # US region: https://us.superlog.sh/api/ingest
    OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
    OTEL_EXPORTER_OTLP_HEADERS=x-api-key=<ingest key>

Put the key in the app's environment or secret manager, never in a committed file. Browser and mobile apps embed a separate key in the bundle; that is expected, like a Sentry DSN.

## Without the MCP

The guide below names MCP tools. Without the MCP:

- Skip the steps that need it: telemetry sources, check_telemetry_setup, Slack, dashboards, and alerts. Connect the MCP later for those.
- Verify by reading the exporter's HTTP responses: 2xx means Superlog accepted the data, 401 a wrong or revoked key, 402 a workspace whose trial has not started, and a connection error a wrong endpoint. No requests at all means the SDK never started or never flushed.
- Ask the person to open Logs, Traces, and Metrics in Superlog and confirm that every service appears.

## Set up Superlog

Follow these steps in order. Ask the person before each change to their code, their cloud accounts, or this workspace, and say what you changed after each step. Pass `goal` and `context` on every tool call.

### 1. Explain how Superlog works

Tell the person, in a few sentences:

- Superlog stores their logs, traces, and metrics in this workspace, groups errors into issues, and shows them in dashboards. Alerts check the data every minute and post to Slack when something breaks.
- Data gets in two ways, and they can use both:
  - **OpenTelemetry in their code.** The standard SDK for each language sends traces, logs linked to those traces, and metrics, including their own business events. This is the most complete data.
  - **Telemetry sources.** Superlog reads platform data with no code changes: Vercel deployments (drains), Railway environments, Render services, AWS CloudWatch logs and metrics, Google Cloud logging and monitoring, and PostHog error logs. This is fast to set up but covers only what the platform records.
- Using both is common: sources cover the platform today, OpenTelemetry adds traces and the app's own events.
- The workspace is billed per GB of telemetry received.

Then ask which way they want, and continue with step 2, step 3, or both.

### 2. Install OpenTelemetry in the code

1. **Map the project.** List every runnable app and service: web front ends, APIs, workers, queue consumers, cron jobs, CLIs, mobile apps, and serverless or edge functions. Check workspace manifests (pnpm-workspace.yaml, package.json workspaces, go.work, Cargo workspaces, pyproject files, apps/* and services/*) and deploy configuration (Dockerfiles, Procfile, vercel.json, fly.toml, railway.json, render.yaml, serverless.yml, Kubernetes manifests). Skip packages with no entry point. Note each service's language, framework, logger, and existing observability. Show the list and the stack you will use for each, and ask the person to correct it.
2. **Create ingest keys.** Call create_ingest_key for each deploy environment once there is a place to store its key (the key is shown once), named after what it is for, such as "api production"; for now, create the local one and say which to create when they deploy. Keys can only add telemetry to this workspace. The endpoint is https://superlog.sh/api/ingest. Server SDKs read it from these standard variables and add /v1/traces, /v1/logs, and /v1/metrics themselves:

       OTEL_EXPORTER_OTLP_ENDPOINT=https://superlog.sh/api/ingest
       OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
       OTEL_EXPORTER_OTLP_HEADERS=x-api-key=<ingest key>

   Servers: put the key in the local untracked env file (such as .env.local) and in the deploy platform's environment or secret manager, and add the variable names without the key to the example env file. Never commit the key. Browser and mobile apps embed a separate key in the bundle through the build's public variables; that is expected, like a Sentry DSN. Don't repeat a key in chat after writing it where it belongs.
3. **Install the SDK in each service.** Call get_telemetry_setup_guide with the service's `stack` for the exact packages and code. In every stack:
   - Use the official OpenTelemetry SDK with automatic instrumentation for the framework, HTTP clients, database clients, and queues, over OTLP/HTTP, with the project's package manager.
   - Start the SDK before the application loads its other modules.
   - Wire all three signals. Traces alone are not a complete install.
   - Connect the existing logger to the OpenTelemetry logs SDK and keep console output. Records written inside a span carry its trace ID. Error logs carry the exception: pass the caught error object so the record sets exception.type, exception.message, and exception.stacktrace.
   - Set service.name (one stable name per service), service.version, and deployment.environment.name.
   - Flush and shut down the SDK when the process exits.
   - Keep existing observability vendors; OpenTelemetry runs next to them.
4. **Instrument the work that matters.** Add spans named domain.verb (order.submit, invoice.sync) for business operations the instrumentation can't see, with the IDs that find the entity as attributes, and record exceptions on them. Add counters for state changes (created, completed, failed, retried) and histograms for durations and sizes, with low-cardinality attributes only. Model calls need gen_ai.operation.name, gen_ai.provider.name, gen_ai.request.model, gen_ai.usage.input_tokens, and gen_ai.usage.output_tokens; prefer the provider's OpenTelemetry instrumentation. Never put secrets, tokens, or full request bodies in attributes or logs.
5. **Run the project's build, type check, and tests.** Instrumentation that breaks startup is a regression; fix it.

### 3. Connect telemetry sources

1. Call list_telemetry_sources to see the sources and the connections that can become one.
2. If the platform isn't connected yet, call start_integration_connection for it (vercel, railway, render, posthog, or gcp). The person approves in their browser; check list_integrations afterward.
3. For Railway, Render, and PostHog, call list_telemetry_source_choices to see the environments, services, or projects, and ask which to read.
4. Call add_telemetry_source. Vercel drains need a Pro or Enterprise team. For AWS, add_telemetry_source returns a CloudFormation stack: show the person what it creates, and with their consent run the returned commands with their AWS credentials, or give them the quick-create link. Repeat per AWS region.

### 4. Verify

Drive real work through each service: request routes that write logs, run a job, open a page. Wait at least 60 seconds, since SDKs export metrics once a minute, then call check_telemetry_setup with range 15m. Every instrumented service should show spans, logs, and metrics. Read each service's own problems list as well as the top-level one; fix each problem and check again. Sources show as active in list_telemetry_sources once data arrives. If nothing arrived from the code, read the exporter's HTTP responses: 401 means a wrong or revoked key, 402 means the workspace's trial has not started, a connection error means a wrong endpoint, and no requests at all means the SDK never started or never flushed.

### 5. Connect Slack

Ask which Slack workspace and channels should receive alerts and error notifications. Call start_integration_connection with slack, then list_slack_channels. Turn on new and regressed error issue notifications with update_error_notifications for the channel they choose. Without Slack, create the alerts in step 7 without a channel: they still record when they fire and show in Superlog, and the person can add a channel later.

### 6. Build dashboards

Build every dashboard that is relevant to monitoring these services, not a fixed set. Typically: one per service (request rate, error rate, latency percentiles by route, log volume by severity, the service's own business metrics), one per important flow that crosses services (checkout, sign-up, a job pipeline), one for background work (queue depth, job durations, failures), one for model usage and cost when the app calls models, and one for each platform source. Before adding a widget, query the data it will chart (list_services, query_metrics, query_logs, query_traces) and use names that actually exist. Show the person the plan before creating them, and share each dashboard's url when done.

### 7. Add alerts

Add an alert for every fault that a person or an agent would need to look at: error rates and new exceptions per service, latency past what users tolerate, failed or stuck jobs and growing queues, a service or source that stops sending (an alert for fewer than one span fires on a service that has never sent, so create it disabled until the service is deployed), failed payments or sign-ups, model call failures and cost spikes, and anything the code's own metrics show going wrong. Check each rule and threshold with preview_alert against recent data so it would not fire constantly, post it to the Slack channel they chose, and list the alerts for the person to confirm. Add synthetic checks for public URLs and health endpoints.

### 8. Hand off

Summarize what you set up: sources, services and the files changed in each, dashboards with their urls, alerts, and where to set the ingest key in each deploy environment. Don't commit, push, or deploy unless the person asks. After they deploy, call check_telemetry_setup again to confirm telemetry from the deployed environment.

## Install by stack

- **node**: Node.js, Bun, and TypeScript servers, workers, and CLIs other than Next.js.
- **nextjs**: The server side of Next.js apps.
- **python**: Python, including FastAPI, Django, Flask, Celery, and scripts.
- **go**: Go services.
- **java**: Java and Kotlin, including Spring Boot.
- **dotnet**: .NET and ASP.NET Core.
- **ruby**: Ruby and Rails.
- **php**: PHP and Laravel.
- **rust**: Rust services.
- **elixir**: Elixir and Phoenix.
- **browser**: Web front ends: React, Vue, Svelte, plain JavaScript, and the client side of Next.js.
- **react-native**: React Native and Expo apps.
- **edge**: Cloudflare Workers, Vercel Edge Functions, Supabase Edge Functions, and Deno.
- **existing-opentelemetry**: Projects that already export OpenTelemetry somewhere else, or run an OpenTelemetry Collector.
- **no-sdk**: Runtimes with no usable OpenTelemetry SDK, such as shell scripts.

### Node.js

Packages: @opentelemetry/api, @opentelemetry/sdk-node, @opentelemetry/auto-instrumentations-node, @opentelemetry/exporter-trace-otlp-proto, @opentelemetry/exporter-metrics-otlp-proto, @opentelemetry/exporter-logs-otlp-proto, @opentelemetry/sdk-metrics, @opentelemetry/sdk-logs, @opentelemetry/resources, @opentelemetry/semantic-conventions.

Create instrumentation.ts (or .mjs) and load it before the app: `node --import ./instrumentation.mjs dist/server.js` for ES modules, `node --require ./instrumentation.js` for CommonJS. For TypeScript run through tsx, `tsx --import ./instrumentation.ts`. Put the flag in the start script and the Dockerfile CMD, or in NODE_OPTIONS.

```ts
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
```

Exporter packages read OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS, and add the signal path themselves. Don't pass a url unless the project can't set environment variables. @opentelemetry/sdk-logs 3.x takes the processor's options as an object (`{ exporter }`); passing the exporter directly, as older versions did, starts without an error and drops every log record. Older @opentelemetry/sdk-node versions take `metricReader` (singular). Match the installed versions' types. Use the platform's commit variable for service.version (VERCEL_GIT_COMMIT_SHA, RAILWAY_GIT_COMMIT_SHA, RENDER_GIT_COMMIT, GITHUB_SHA) if it has one.

Logs:
- pino and bunyan: the instrumentations in auto-instrumentations-node add trace IDs and send records to the logs SDK. Log errors as `logger.error({ err }, "message")` so the record carries the exception.
- winston: also install @opentelemetry/winston-transport; the winston instrumentation uses it to send records.
- console only: console output is not exported. Use the project's logger if it has one; otherwise add pino and write a log line per request (info, warn for 4xx, error with the error object for 5xx) and in error handlers, so the service has logs to send.

Business spans: `const tracer = trace.getTracer("checkout")` at module scope, then `tracer.startActiveSpan("order.submit", async (span) => { try { ... } catch (error) { span.recordException(error); span.setStatus({ code: SpanStatusCode.ERROR }); throw error; } finally { span.end(); } })`.

Bundled servers (esbuild, webpack, ncc): automatic instrumentation patches modules as they load, so keep instrumented libraries external or load instrumentation.ts outside the bundle.

Bun: the NodeSDK works with `bun --preload ./instrumentation.ts`; check that spans arrive, since some instrumentations rely on Node module hooks.

Short-lived scripts and serverless handlers: call `await sdk.shutdown()` (or forceFlush on each provider) before the process exits.

### Next.js (server)

Use @vercel/otel from instrumentation.ts at the project root (or in src/). Next.js calls register() in each server runtime. Also set up the browser side with the browser stack.

Packages: @vercel/otel, @opentelemetry/api, @opentelemetry/api-logs, @opentelemetry/sdk-logs, @opentelemetry/sdk-metrics, @opentelemetry/exporter-logs-otlp-proto, @opentelemetry/exporter-metrics-otlp-proto.

```ts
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
```

- @vercel/otel sends traces to OTEL_EXPORTER_OTLP_ENDPOINT on its own. Without logRecordProcessors and metricReaders, no logs or metrics leave the process.
- These are the option names in @vercel/otel 2.x. Version 1.x takes `logRecordProcessor` (singular) and no metric readers; upgrade to 2.x if you can.
- Next.js before 15 needs `experimental.instrumentationHook: true` in next.config.
- Don't replace registerOTel with a NodeSDK bootstrap; it breaks the bundling Next.js does for each runtime. Don't guard it behind NEXT_RUNTIME.
- On Vercel, set the three OTEL_EXPORTER_OTLP_* variables in the project's environment variables for Production and Preview.

Logs: console.* is not exported. Use pino with @opentelemetry/instrumentation-pino passed in `instrumentations`, or emit records with `logs.getLogger("storefront").emit({ severityNumber, severityText, body, attributes })` from @opentelemetry/api-logs where errors are handled. Records emitted inside a request carry its trace ID.

Route handlers and server actions: add spans with `trace.getTracer("storefront").startActiveSpan(...)` only for work that the automatic spans don't show.

### Python

The simplest complete install is the zero-code agent, which wires traces, metrics, and logs from environment variables.

```sh
pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http
opentelemetry-bootstrap -a requirements   # lists instrumentation for the installed libraries
# install only the lines for libraries the app imports (always opentelemetry-instrumentation-logging), and pin them
```

Run the app through the agent, in the start command and the Dockerfile:

    opentelemetry-instrument uvicorn app.main:app --host 0.0.0.0

With these variables, next to the OTEL_EXPORTER_OTLP_* ones:

    OTEL_SERVICE_NAME=checkout-api
    OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production,service.version=<commit sha>
    OTEL_TRACES_EXPORTER=otlp
    OTEL_METRICS_EXPORTER=otlp
    OTEL_LOGS_EXPORTER=otlp
    OTEL_SEMCONV_STABILITY_OPT_IN=http

opentelemetry-instrumentation-logging attaches a handler to the root logger, so stdlib logging records (and loguru or structlog routed through stdlib) are exported with their trace IDs. Don't set OTEL_PYTHON_LOGGING_AUTO_INSTRUMENTATION_ENABLED: it turns on the SDK's deprecated handler, which logs a warning on every start. The root logger defaults to WARNING, so an app with no logging configuration exports no INFO records: set a level (logging.basicConfig(level=logging.INFO)) and log each request's outcome if the app logs nothing. OTEL_SEMCONV_STABILITY_OPT_IN=http makes the HTTP instrumentations use the current attribute names (http.route, http.response.status_code) that dashboards and alerts filter on. `logger.exception(...)` and `exc_info=True` record the exception.

Pre-fork servers: the agent's export threads do not survive a fork, and uvicorn's --workers and --reload are not supported under it. Run one uvicorn worker per container, or use gunicorn (with uvicorn workers for ASGI) and initialize OpenTelemetry in its post_fork hook instead of running through opentelemetry-instrument. uWSGI needs the same in a postfork hook.

Configure in code when the agent doesn't fit (gunicorn, Celery workers, Lambda, notebooks): build a TracerProvider with BatchSpanProcessor(OTLPSpanExporter()), a MeterProvider with PeriodicExportingMetricReader(OTLPMetricExporter()), and a LoggerProvider with BatchLogRecordProcessor(OTLPLogExporter()) from opentelemetry.exporter.otlp.proto.http; set each globally; attach a logging handler for that provider to the root logger (current versions ship it in opentelemetry-instrumentation-logging; the SDK's own LoggingHandler is deprecated); then call the instrumentors (FastAPIInstrumentor.instrument_app(app), DjangoInstrumentor().instrument(), FlaskInstrumentor().instrument_app(app), CeleryInstrumentor().instrument() in worker_process_init, RequestsInstrumentor, SQLAlchemyInstrumentor, and so on). Shut the providers down at exit.

Business spans: `tracer = trace.get_tracer(__name__)` at module scope, then `@tracer.start_as_current_span("order.submit")` on the function, or `with tracer.start_as_current_span(...)` for part of one. Exceptions that leave the span are recorded on it.

### Go

Go has no automatic agent. Set up providers in main and wrap the server, clients, and database driver with contrib instrumentation.

Modules: go.opentelemetry.io/otel, go.opentelemetry.io/otel/sdk, go.opentelemetry.io/otel/sdk/metric, go.opentelemetry.io/otel/sdk/log, go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp, go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp, go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp, go.opentelemetry.io/contrib/bridges/otelslog, go.opentelemetry.io/contrib/instrumentation/runtime, and the instrumentation for the framework (for Gin, go.opentelemetry.io/contrib/instrumentation/github.com/gin-gonic/gin/otelgin). These need a recent Go and may upgrade the framework: tell the person which versions changed in go.mod.

Go does not read env files. Put the OTEL_* variables in the deploy platform's environment; for a local run, export them in the shell (for example `set -a; . ./.env.local; set +a`).

- In main, create the three exporters with no options (they read OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS), a resource from resource.New with service.name, service.version, and deployment.environment.name (or OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES with resource.WithFromEnv), then sdktrace.NewTracerProvider(WithBatcher, WithResource), metric.NewMeterProvider(WithReader(metric.NewPeriodicReader(exp))), and log.NewLoggerProvider(WithProcessor(log.NewBatchProcessor(exp))). Register the tracer and meter providers with otel.SetTracerProvider and otel.SetMeterProvider, and the log provider with global.SetLoggerProvider. Set the propagator to propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}).
- Shut each provider down with a timeout context when main returns or on SIGTERM.
- HTTP servers: wrap the handler with otelhttp.NewHandler, or use otelgin, otelecho, otelchi, or otelmux. HTTP clients: otelhttp.NewTransport. gRPC: otelgrpc stats handlers. Databases: otelsql or otelpgx. Redis: redisotel.
- Logs: with log/slog, make the default logger send to both the existing handler and otelslog.NewHandler(name) through a small fan-out handler, and log with the request context (slog.InfoContext(ctx, ...)) so records carry the trace ID. zap and zerolog have bridges in go.opentelemetry.io/contrib/bridges.
- Errors: span.RecordError(err) and span.SetStatus(codes.Error, err.Error()) on the active span, and log errors with an "error" attribute holding err.
- Runtime metrics: go.opentelemetry.io/contrib/instrumentation/runtime.Start().
- Business spans: `ctx, span := tracer.Start(ctx, "order.submit"); defer span.End()` with the tracer acquired once at package scope.

### Java and Kotlin

Use the OpenTelemetry Java agent. It instruments common frameworks, clients, and loggers with no code changes and exports traces, metrics, and logs.

- Download opentelemetry-javaagent.jar from the opentelemetry-java-instrumentation GitHub releases in the build (Dockerfile or Gradle/Maven task), pinned to a version.
- Start the JVM with `-javaagent:/path/opentelemetry-javaagent.jar` (in JAVA_TOOL_OPTIONS or the start command).
- Set OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production,service.version=<version> next to the OTEL_EXPORTER_OTLP_* variables. Agent 2.x exports all three signals over http/protobuf by default.
- Logs: the agent captures Logback, Log4j 2, and java.util.logging records with their trace IDs. Log errors with the throwable argument (`log.error("payment failed", e)`) so the record carries the exception.
- Spring Boot apps that can't take an agent (native images): use the OpenTelemetry Spring Boot starter (io.opentelemetry.instrumentation:opentelemetry-spring-boot-starter) instead.
- Business spans: add io.opentelemetry.instrumentation:opentelemetry-instrumentation-annotations and put @WithSpan("order.submit") on methods, or use GlobalOpenTelemetry.getTracer(...) for finer spans.

### .NET

Packages: OpenTelemetry.Extensions.Hosting, OpenTelemetry.Exporter.OpenTelemetryProtocol, OpenTelemetry.Instrumentation.AspNetCore, OpenTelemetry.Instrumentation.Http, OpenTelemetry.Instrumentation.Runtime, plus the instrumentation for the data access the app uses (OpenTelemetry.Instrumentation.SqlClient, EntityFrameworkCore, StackExchangeRedis).

```csharp
builder.Services.AddOpenTelemetry()
    .ConfigureResource(resource => resource
        .AddService("checkout-api", serviceVersion: Environment.GetEnvironmentVariable("GIT_COMMIT_SHA"))
        .AddAttributes(new Dictionary<string, object> { ["deployment.environment.name"] = builder.Environment.EnvironmentName }))
    .WithTracing(tracing => tracing.AddAspNetCoreInstrumentation().AddHttpClientInstrumentation().AddSource("Checkout"))
    .WithMetrics(metrics => metrics.AddAspNetCoreInstrumentation().AddHttpClientInstrumentation().AddRuntimeInstrumentation().AddMeter("Checkout"))
    .WithLogging()
    .UseOtlpExporter();
```

- UseOtlpExporter reads the OTEL_EXPORTER_OTLP_* variables, including the http/protobuf protocol, for all three signals.
- WithLogging exports ILogger records with their trace IDs. Log exceptions with `logger.LogError(ex, "...")`.
- Business spans: a static ActivitySource("Checkout") added with AddSource, then `using var activity = Source.StartActivity("order.submit");`. Record failures with activity?.AddException(ex) (.NET 9) or activity?.RecordException(ex) from the OpenTelemetry package, and SetStatus(ActivityStatusCode.Error).
- Apps that can't change code: the OpenTelemetry .NET automatic instrumentation installer does the same from environment variables.

### Ruby and Rails

Gems: opentelemetry-sdk, opentelemetry-exporter-otlp, opentelemetry-instrumentation-all.

```ruby
# config/initializers/opentelemetry.rb
require "opentelemetry/sdk"
require "opentelemetry/exporter/otlp"
require "opentelemetry/instrumentation/all"

OpenTelemetry::SDK.configure do |c|
  c.service_name = "checkout-api"
  c.use_all
end
```

- The OTLP exporter reads OTEL_EXPORTER_OTLP_* and sends over HTTP. Set OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production,service.version=<sha>.
- Puma in cluster mode and other forking servers: the SDK restarts its export thread after fork; check that spans arrive from workers.
- Logs and metrics: the Ruby logs and metrics SDKs are newer than tracing. Add the current opentelemetry-logs-sdk and opentelemetry-metrics-sdk gems with their OTLP exporter gems (check rubygems.org for the current names and versions), set OTEL_LOGS_EXPORTER=otlp and OTEL_METRICS_EXPORTER=otlp, and confirm with check_telemetry_setup. If the project can't take them, at least add the trace ID to every log line, and say in the hand-off that logs and metrics are not exported.
- Errors: `OpenTelemetry::Trace.current_span.record_exception(e)` and set the status to error before re-raising.
- Business spans: `Tracer = OpenTelemetry.tracer_provider.tracer("checkout")`, then `Tracer.in_span("order.submit") { |span| ... }`.

### PHP and Laravel

Install the opentelemetry PHP extension (pecl install opentelemetry, enabled in php.ini and the Docker image) for automatic instrumentation, then:

    composer require open-telemetry/sdk open-telemetry/exporter-otlp php-http/guzzle7-adapter

plus the auto-instrumentation packages for the framework and clients (open-telemetry/opentelemetry-auto-laravel, -slim, -symfony, -psr18, -pdo, and so on).

- Configure with environment variables: OTEL_PHP_AUTOLOAD_ENABLED=true, OTEL_SERVICE_NAME, OTEL_TRACES_EXPORTER=otlp, OTEL_METRICS_EXPORTER=otlp, OTEL_LOGS_EXPORTER=otlp, OTEL_RESOURCE_ATTRIBUTES, and the OTEL_EXPORTER_OTLP_* variables.
- Logs: open-telemetry/opentelemetry-logger-monolog adds a Monolog handler that exports records with their trace IDs; add it to Laravel's log stack. Pass the exception in the context (`Log::error("payment failed", ["exception" => $e])`).
- Under PHP-FPM the SDK flushes at the end of each request. Check that metrics arrive, since each worker exports its own.

### Rust

Crates: opentelemetry, opentelemetry_sdk (feature rt-tokio), opentelemetry-otlp (features http-proto, reqwest-client, trace, metrics, logs), tracing-opentelemetry, opentelemetry-appender-tracing, tracing-subscriber.

- Build span, metric, and log exporters with opentelemetry_otlp's builders using `.with_http()` (they read OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS). Create a Resource with service.name, service.version (env!("CARGO_PKG_VERSION")), and deployment.environment.name, and providers with batch exporters and a periodic metric reader.
- Register with the tracing crate: a tracing_subscriber registry with the existing fmt layer, tracing_opentelemetry::layer().with_tracer(...) for spans, and opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge for log events, so tracing::info! and tracing::error! are exported with trace IDs.
- HTTP: tower-http TraceLayer or axum-tracing-opentelemetry for servers; reqwest-tracing for clients. Propagate W3C trace context.
- Call shutdown on each provider before main returns.
- These crates change their builder APIs between minor versions; follow the examples in the opentelemetry-rust repository for the versions you install.

### Elixir and Phoenix

Deps: opentelemetry_api, opentelemetry, opentelemetry_exporter, opentelemetry_phoenix, opentelemetry_bandit or opentelemetry_cowboy, opentelemetry_ecto, opentelemetry_finch or opentelemetry_req, opentelemetry_oban when used.

- In config/runtime.exs: `config :opentelemetry, resource: [service: [name: "checkout"]], span_processor: :batch, traces_exporter: :otlp` and `config :opentelemetry_exporter, otlp_protocol: :http_protobuf`. The exporter reads OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS.
- In Application.start, before the supervisor: OpentelemetryPhoenix.setup(adapter: :bandit), OpentelemetryEcto.setup([:my_app, :repo]), and the others.
- Logs and metrics: the Erlang logs and metrics SDKs are experimental. Add the trace and span IDs to Logger metadata (opentelemetry_logger_metadata) at minimum, and say in the hand-off which signals are not exported.

### Browser apps

Use @superlog/browser. It sends errors (with breadcrumbs), page loads, navigations, Web Vitals, and fetch/XHR traces as OpenTelemetry, and continues traces into the API.

    npm install @superlog/browser @superlog/react @superlog/sourcemaps

Create a separate ingest key for the browser and pass it in through the build's public variables (VITE_SUPERLOG_INGEST_KEY, NEXT_PUBLIC_SUPERLOG_INGEST_KEY). The bundle holds it; that is expected.

```ts
import { init, setUser } from "@superlog/browser";

init({
  service: "storefront-web",
  ingestKey: import.meta.env.VITE_SUPERLOG_INGEST_KEY,
  endpoint: "https://superlog.sh/api/ingest",
  environment: import.meta.env.MODE,
  release: import.meta.env.VITE_RELEASE,
  // Other origins whose requests should continue the trace. Same-origin requests always do.
  tracePropagationTargets: ["https://api.example.com"],
});
```

- Call init before the app renders. Set `endpoint` explicitly; the default is the EU cell.
- Call setUser({ id }) after sign-in.
- The API's CORS configuration must allow the traceparent and tracestate request headers for the origins in tracePropagationTargets.
- React: pass reactErrorHandler() from @superlog/react to createRoot's onCaughtError and onRecoverableError, wrap the app in its ErrorBoundary, and call instrumentRouter(router) from @superlog/react/router (or use SuperlogRoutes for declarative routes) so traces use route patterns.
- Next.js client side: call init in a client component rendered by the root layout, guarded to run once.
- Source maps: add superlogSourceMaps({ release }) from @superlog/sourcemaps/vite to vite.config, or run `npx superlog-sourcemaps upload dist --release "$RELEASE" --delete` after other bundlers' builds. Uploading needs SUPERLOG_API_KEY, a workspace API key (not the ingest key) that a member creates in Superlog under Settings → API keys and stores as a CI secret. Ask the person to create it; never ask them to paste it in chat.
- Handled errors: captureException(error) from @superlog/browser.

### React Native and Expo

There is no Superlog mobile SDK yet. Use the OpenTelemetry JavaScript packages that run without Node APIs.

- Packages: @opentelemetry/api, @opentelemetry/sdk-trace-base, @opentelemetry/sdk-logs, @opentelemetry/sdk-metrics, @opentelemetry/resources, and the JSON exporters @opentelemetry/exporter-trace-otlp-http, @opentelemetry/exporter-logs-otlp-http, @opentelemetry/exporter-metrics-otlp-http.
- Pass the endpoint explicitly, since there is no process environment at run time: `url: "https://superlog.sh/api/ingest/v1/traces"` (and /v1/logs, /v1/metrics) with `headers: { "x-api-key": INGEST_KEY }`, where INGEST_KEY comes from EXPO_PUBLIC_SUPERLOG_INGEST_KEY or the app config. A separate key for the app.
- Initialize in the entry file before registerRootComponent and before other SDKs such as Sentry. Keep existing guards for Expo Go or unsupported runtimes.
- Report errors: wrap ErrorUtils.setGlobalHandler to emit an ERROR log record with exception.type, exception.message, and exception.stacktrace before calling the previous handler, and do the same from React error boundaries.
- Fetch spans: @opentelemetry/instrumentation-fetch works when the app polyfills the browser APIs it reads; if it doesn't load, wrap the app's API client with a span per request and inject traceparent with propagation.inject.
- Flush providers when the app goes to the background (AppState change), since the OS may kill it.
- Resource: service.name, service.version from the app version and build number, deployment.environment.name, and os.name.

### Edge and serverless runtimes

The Node SDK does not run in edge runtimes. Pick the path for the runtime:

- Vercel Edge Functions and Next.js middleware: @vercel/otel (see the nextjs stack) covers the edge runtime too.
- Deno 2.4 and later: built-in OpenTelemetry (2.2 and 2.3 also need the --unstable-otel flag). Set OTEL_DENO=true with the OTEL_EXPORTER_OTLP_* variables and OTEL_SERVICE_NAME. It exports traces for Deno.serve and fetch, console output as logs, and metrics.
- Cloudflare Workers: use @microlabs/otel-cf-workers with its instrument(handler, config) wrapper, configured with exporter `{ url: "https://superlog.sh/api/ingest/v1/traces", headers: { "x-api-key": env.SUPERLOG_INGEST_KEY } }`. Store the key with `wrangler secret put SUPERLOG_INGEST_KEY`. It covers traces; for errors, post OTLP log records from the handler's catch block with ctx.waitUntil. Workers Logs can't be read by Superlog yet.
- Supabase Edge Functions and other runtimes with no SDK: keep a small OpenTelemetry-shaped module (startActiveSpan, setAttributes, recordException, counter.add) that buffers spans and log records and posts OTLP JSON to https://superlog.sh/api/ingest/v1/traces and /v1/logs with the x-api-key header. Send it with EdgeRuntime.waitUntil (or the runtime's equivalent) so the response is not delayed and the export is not cut off. See the no-sdk stack for the payload.
- AWS Lambda: use the OpenTelemetry Lambda layers for the language with the OTEL_EXPORTER_OTLP_* variables, or the SDK with a forceFlush before the handler returns.

### Projects that already use OpenTelemetry

Add Superlog as one more destination. Keep every existing exporter and pipeline.

- With an OpenTelemetry Collector: add an exporter and put it in the traces, metrics, and logs pipelines.

```yaml
exporters:
  otlphttp/superlog:
    endpoint: https://superlog.sh/api/ingest
    headers:
      x-api-key: ${env:SUPERLOG_INGEST_KEY}
service:
  pipelines:
    traces:
      exporters: [otlp/existing, otlphttp/superlog]
    metrics:
      exporters: [otlp/existing, otlphttp/superlog]
    logs:
      exporters: [otlp/existing, otlphttp/superlog]
```

  The otlphttp exporter adds /v1/traces, /v1/metrics, and /v1/logs to the endpoint. Set SUPERLOG_INGEST_KEY in the Collector's environment from the secret store.
- With SDKs only: add a second OTLP/HTTP exporter (or span processor, metric reader, and log processor) next to the existing one in each service, with url https://superlog.sh/api/ingest/v1/<signal> and the x-api-key header read from SUPERLOG_INGEST_KEY. Changing OTEL_EXPORTER_OTLP_* would move the data instead of copying it.
- Check that every service sets service.name, service.version, and deployment.environment.name, and that logs go through OpenTelemetry, not only traces. Then add whatever check_telemetry_setup reports missing.

### Runtimes with no OpenTelemetry SDK

Post OTLP over HTTP with JSON directly. The format is stable.

- POST to https://superlog.sh/api/ingest/v1/traces, /v1/logs, or /v1/metrics with `content-type: application/json` and `x-api-key: <ingest key>`.
- Body: `{ "resourceSpans": [{ "resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "nightly-backup" } }] }, "scopeSpans": [{ "scope": { "name": "nightly-backup" }, "spans": [...] }] }] }`; logs use resourceLogs → scopeLogs → logRecords, metrics resourceMetrics → scopeMetrics → metrics.
- Trace IDs are 16 random bytes and span IDs 8, as lowercase hex. Times are nanoseconds since the Unix epoch, as strings.
- A log record: `{ "timeUnixNano": "...", "severityNumber": 17, "severityText": "ERROR", "body": { "stringValue": "backup failed" }, "attributes": [...], "traceId": "...", "spanId": "..." }`. Severity 9 is INFO, 13 WARN, 17 ERROR.
- Keep the code OpenTelemetry-shaped (startSpan, end, setAttributes, recordException) so an SDK can replace it later. Buffer and send in batches, and flush before exit.
- For a shell script, one curl per run that posts a span for the run and a log record for each failure is enough.
