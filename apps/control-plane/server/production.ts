import { cellDirectory } from "@responder/core/cells";
import { loadResponderSecrets } from "@responder/core/secrets";
import { closeApi, serveApi } from "./api-server.js";

loadResponderSecrets();
// Invalid regional cell configuration stops the server before it serves.
cellDirectory();

const { flushServerMonitoring, initializeServerMonitoring } = await import(
  "./monitoring.js"
);
initializeServerMonitoring();

const { productionApp } = await import("./production-app.js");
const { closeInvestigationQueue } = await import("./investigations/queue.js");
const { closeAutomationQueue } = await import("./automations/queue.js");
const { startScanScheduler, stopScanScheduler } = await import(
  "./scans/scheduler.js"
);
startScanScheduler();
const { startAutomationScheduler, stopAutomationScheduler } = await import(
  "./automations/scheduler.js"
);
startAutomationScheduler();
const { startAwsLogSubscriptionScheduler, stopAwsLogSubscriptionScheduler } = await import(
  "./integrations/aws-log-subscriptions.js"
);
startAwsLogSubscriptionScheduler();
const { flushTelemetryUsage } = await import(
  "../../../packages/core/src/telemetry/usage-meter.js"
);
const { startQueueHealthMetrics } = await import("./queue-health-metrics.js");
startQueueHealthMetrics();

const port = Number(
  process.env.PORT ?? process.env.CONTROL_PLANE_API_PORT ?? 3000,
);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const server = serveApi(
  {
    fetch: productionApp.fetch,
    hostname: process.env.HOST ?? "0.0.0.0",
    port,
  },
  ({ address, port: listeningPort }) => {
    console.info(
      JSON.stringify({
        address,
        event: "control_plane_listening",
        port: listeningPort,
      }),
    );
  },
);

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(JSON.stringify({ event: "control_plane_shutdown", signal }));

  const timeout = setTimeout(() => {
    console.error(JSON.stringify({ event: "control_plane_shutdown_timeout" }));
    process.exit(1);
  }, 25_000);
  timeout.unref();

  await stopScanScheduler();
  await stopAutomationScheduler();
  await stopAwsLogSubscriptionScheduler();
  closeApi(server, async (error) => {
    clearTimeout(timeout);
    if (error) {
      console.error(
        JSON.stringify({
          event: "control_plane_shutdown_error",
          errorCode: error.constructor.name,
        }),
      );
      process.exitCode = 1;
    }
    await Promise.all([
      closeInvestigationQueue(),
      closeAutomationQueue(),
    ]).catch((queueError: unknown) => {
      console.error(
        JSON.stringify({
          event: "control_plane_queue_shutdown_error",
          errorCode:
            queueError instanceof Error
              ? queueError.constructor.name
              : "unknown",
        }),
      );
      process.exitCode = 1;
    });
    // Bytes counted for workspaces billed per GB are written before exit.
    await flushTelemetryUsage().catch((error: unknown) => {
      console.error(JSON.stringify({
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "telemetry_usage_shutdown_flush_failed",
      }));
      // Billable bytes were lost; exit non-zero like the other shutdown
      // failures so the orchestrator sees it.
      process.exitCode = 1;
    });
    await flushServerMonitoring();
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
