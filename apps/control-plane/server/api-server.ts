import type { Server } from "node:http";
import { serve } from "@hono/node-server";

// How long an idle connection stays open. It has to be longer than the load
// balancer's idle timeout (60 seconds), so the load balancer is the side that
// closes it. With Node's default of 5 seconds, a connection that expired while
// the event loop was busy was closed with the load balancer's next request
// already on it, and the client got a 502.
export const apiKeepAliveTimeoutMs = 65_000;

export function serveApi(...parameters: Parameters<typeof serve>): Server {
  const server = serve(...parameters) as Server;
  server.keepAliveTimeout = apiKeepAliveTimeoutMs;
  return server;
}

// Stops accepting requests, and calls back once the open ones are answered.
// Closing ends idle connections at once, but one that is still answering a
// request stays open for the keep-alive timeout afterwards. That is made
// short here, so the process does not run out of time to shut down.
export function closeApi(server: Server, onClosed: (error?: Error) => void): void {
  server.keepAliveTimeout = 1;
  server.close(onClosed);
}
