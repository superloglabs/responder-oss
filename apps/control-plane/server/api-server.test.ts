import { Agent, get } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { closeApi, serveApi } from "./api-server.js";

it("keeps idle connections open for longer than the load balancer does", async () => {
  const server = serveApi({ fetch: () => new Response("ok"), hostname: "127.0.0.1", port: 0 });
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    const keepAlive = await new Promise<unknown>((resolve, reject) => {
      get({ headers: { connection: "keep-alive" }, host: "127.0.0.1", port }, (response) => {
        response.resume();
        resolve(response.headers["keep-alive"]);
      }).on("error", reject);
    });

    const loadBalancerIdleSeconds = 60;
    expect(Number(/timeout=(\d+)/u.exec(String(keepAlive))?.[1])).toBeGreaterThan(loadBalancerIdleSeconds);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it("closes soon after its last response, without waiting for the connection to go idle", async () => {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  let received!: () => void;
  const requested = new Promise<void>((resolve) => { received = resolve; });
  const server = serveApi({
    fetch: async () => {
      received();
      await answered;
      return new Response("ok");
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const agent = new Agent({ keepAlive: true });
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    const status = new Promise((resolve, reject) => {
      get({ agent, host: "127.0.0.1", port }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    await requested;

    const closed = new Promise<string>((resolve) => closeApi(server, () => resolve("closed")));
    answer();
    expect(await status).toBe(200);
    const waited = new Promise<string>((resolve) => setTimeout(() => resolve("still open"), 4_000));
    expect(await Promise.race([closed, waited])).toBe("closed");
  } finally {
    agent.destroy();
    server.closeAllConnections();
  }
}, 10_000);
