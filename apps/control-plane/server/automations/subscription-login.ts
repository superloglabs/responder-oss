import { z } from "zod";
import { parseSubscriptionAuth, type SubscriptionLoginTransport } from "../../../../packages/core/src/automations/chatgpt-subscription.js";
import {
  connectSubscriptionSandbox,
  createSubscriptionSandbox,
  subscriptionClientSetup,
  subscriptionSandboxRoot,
  SubscriptionSandboxNotFoundError,
} from "../../../../packages/core/src/automations/subscription-sandbox.js";

export class SubscriptionLoginError extends Error {
  constructor(readonly stage: "sandbox" | "status" | "authorization" | "credentials", readonly retryable: boolean) {
    super(stage === "authorization" ? "ChatGPT did not complete authorization. Start a new connection and approve the device code." : stage === "credentials" ? "ChatGPT authorization completed, but the credential cache could not be loaded." : "Could not reach the sign-in sandbox. Retrying…");
  }
}
const root = subscriptionSandboxRoot("subscription-login");
// The managed app server owns OAuth, PKCE, token exchange, and token refresh.
// Status files contain only UI state. Credential files are read through the SDK,
// never through a shell command or process output.
export const subscriptionLoginRunner = `
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { writeFileSync, renameSync } from "node:fs";
// The runner sits in the sandbox folder it works in.
const root = dirname(fileURLToPath(import.meta.url));
const status = (value) => { writeFileSync(root + "/status.tmp", JSON.stringify(value), { mode: 0o600 }); renameSync(root + "/status.tmp", root + "/status.json"); };
status({ status: "starting" });
const child = spawn(root + "/node_modules/.bin/codex", ["app-server", "--config", 'cli_auth_credentials_store="file"'], { env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: root + "/auth" }, stdio: ["pipe", "pipe", "ignore"] });
const send = (value) => child.stdin.write(JSON.stringify(value) + "\\n");
let done = false;
let loginId;
const fail = () => { if (!done) { done = true; status({ status: "failed" }); child.kill(); } };
const timeout = setTimeout(fail, 15 * 60 * 1000);
child.on("error", fail);
child.on("exit", () => { clearTimeout(timeout); if (!done) fail(); });
createInterface({ input: child.stdout }).on("line", (line) => {
  try {
    if (line.length > 1048576) return fail();
    const message = JSON.parse(line);
    if (message.error) return fail();
    if (message.id === 1) {
      send({ method: "initialized" });
      send({ id: 2, method: "account/login/start", params: { type: "chatgptDeviceCode" } });
    } else if (message.id === 2) {
      loginId = message.result.loginId;
      status({ status: "pending", userCode: message.result.userCode, verificationUrl: message.result.verificationUrl });
    } else if (message.method === "account/login/completed" && message.params.loginId === loginId) {
      if (!message.params.success) return fail();
      done = true; status({ status: "connected" }); clearTimeout(timeout); child.kill();
    }
  } catch { fail(); }
});
send({ id: 1, method: "initialize", params: { clientInfo: { name: "responder", version: "1.0.0" }, capabilities: {} } });
`;
const statusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("starting") }),
  z.object({ status: z.literal("pending"), userCode: z.string().min(1).max(64), verificationUrl: z.string().url().refine((value) => new URL(value).origin === "https://auth.openai.com") }),
  z.object({ status: z.literal("connected") }),
  z.object({ status: z.literal("failed") }),
]);
export const subscriptionLoginTransport: SubscriptionLoginTransport = {
  async start() {
    // The runner gives up after 15 minutes; the sandbox outlives it.
    const sandbox = await createSubscriptionSandbox({ name: "login", lifetimeMinutes: 20 });
    try {
      if (await sandbox.run(subscriptionClientSetup(root), 60) !== 0) throw new Error("Unable to prepare subscription sign-in");
      await sandbox.writeFile(`${root}/login.mjs`, subscriptionLoginRunner);
      await sandbox.start(`node ${root}/login.mjs`);
      for (let attempt = 0; attempt < 40; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        let status;
        try { status = statusSchema.parse(JSON.parse((await sandbox.readFile(`${root}/status.json`)).toString())); }
        catch { continue; }
        if (status.status === "failed") throw new Error("Unable to start ChatGPT sign-in");
        if (status.status === "pending") {
          await sandbox.close();
          return { sandboxId: sandbox.id, userCode: status.userCode, verificationUrl: status.verificationUrl };
        }
      }
      throw new Error("Subscription sign-in timed out");
    } catch (error) {
      await sandbox.delete().catch(() => {});
      throw error;
    }
  },
  async poll(sandboxId) {
    const sandbox = await connectSubscriptionSandbox(sandboxId).catch(() => { throw new SubscriptionLoginError("sandbox", true); });
    try {
      const status = await sandbox.readFile(`${root}/status.json`)
        .then(buffer => statusSchema.parse(JSON.parse(buffer.toString())))
        .catch(() => { throw new SubscriptionLoginError("status", true); });
      if (status.status === "failed") throw new SubscriptionLoginError("authorization", false);
      if (status.status !== "connected") return { status: "pending" };
      try {
        const authJson = (await sandbox.readFile(`${root}/auth/auth.json`)).toString();
        parseSubscriptionAuth(authJson);
        return { status: "connected", authJson };
      } catch { throw new SubscriptionLoginError("credentials", false); }
    } finally { await sandbox.close(); }
  },
  async cancel(sandboxId) {
    let sandbox;
    try { sandbox = await connectSubscriptionSandbox(sandboxId); }
    catch (error) { if (error instanceof SubscriptionSandboxNotFoundError) return; throw error; }
    await sandbox.delete();
  },
};
