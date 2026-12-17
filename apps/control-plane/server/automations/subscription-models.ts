import { createModelCatalogCache } from "./model-catalog-cache.js";
import { z } from "zod";
import { parseSubscriptionAuth } from "../../../../packages/core/src/automations/chatgpt-subscription.js";
import {
  createSubscriptionSandbox,
  subscriptionClientSetup,
  subscriptionSandboxRoot,
  type SubscriptionSandbox,
} from "../../../../packages/core/src/automations/subscription-sandbox.js";
import { acquireSubscriptionCredential, persistSubscriptionCredential, releaseSubscriptionCredential } from "../../../../packages/core/src/db/automation-model-credentials.js";

const root = subscriptionSandboxRoot("model-catalog");
// The managed client discovers subscription models and refreshes its own credentials.
export const subscriptionModelsRunner = `
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
// The runner sits in the sandbox folder it works in.
const root = dirname(fileURLToPath(import.meta.url));
const child = spawn(root + "/node_modules/.bin/codex", ["app-server", "--config", 'cli_auth_credentials_store="file"'], { env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: root + "/auth" }, stdio: ["pipe", "pipe", "ignore"] });
const send = (value) => child.stdin.write(JSON.stringify(value) + "\\n");
const models = [];
let done = false;
let pages = 0;
const fail = () => { if (!done) { done = true; process.exitCode = 1; child.kill(); } };
const timer = setTimeout(fail, 45000);
child.on("error", fail);
child.on("exit", () => { clearTimeout(timer); if (!done) fail(); });
createInterface({ input: child.stdout }).on("line", line => {
  try {
    if (line.length > 1048576) return fail();
    const message = JSON.parse(line);
    if (message.error) return fail();
    if (message.id === 1) {
      send({ method: "initialized" });
      send({ id: 2, method: "account/read", params: { refreshToken: true } });
    } else if (message.id === 2) {
      if (message.result.account?.type !== "chatgpt") return fail();
      send({ id: 3, method: "model/list", params: { limit: 100, includeHidden: false } });
    } else if (message.id === 3) {
      for (const model of message.result.data) if (!model.hidden) models.push({ id: model.model, name: model.displayName });
      if (message.result.nextCursor) {
        if (++pages > 100) return fail();
        send({ id: 3, method: "model/list", params: { limit: 100, includeHidden: false, cursor: message.result.nextCursor } });
      } else {
        writeFileSync(root + "/models.json", JSON.stringify(models), { mode: 0o600 });
        done = true; clearTimeout(timer); child.kill();
      }
    }
  } catch { fail(); }
});
send({ id: 1, method: "initialize", params: { clientInfo: { name: "responder", version: "1.0.0" }, capabilities: {} } });
`;
const modelsSchema = z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u), name: z.string().min(1) })).max(10000);
// Runs a script against the managed client in a short-lived sandbox of its own
// and returns the file it writes. The client may refresh the login on the way,
// so the stored credential is updated from the sandbox afterwards.
export async function runSubscriptionClient(
  owner: { organizationId: string; credentialId: string },
  task: { name: string; output: string; root: string; runner: string },
): Promise<string> {
  const { output, root } = task;
  const lease = { ...owner, leaseId: crypto.randomUUID() };
  let sandbox: SubscriptionSandbox | undefined;
  let originalAccountId: string | undefined;
  try {
    const authJson = await acquireSubscriptionCredential({ ...lease, expiresAt: new Date(Date.now() + 180_000) });
    originalAccountId = parseSubscriptionAuth(authJson).tokens.account_id;
    sandbox = await createSubscriptionSandbox({ name: task.name, lifetimeMinutes: 5 });
    if (await sandbox.run(subscriptionClientSetup(root), 60) !== 0) throw new Error("Unable to prepare the subscription client");
    await sandbox.writeFile(`${root}/auth/auth.json`, authJson);
    await sandbox.writeFile(`${root}/run.mjs`, task.runner);
    if (await sandbox.run(`chmod 600 ${root}/auth/auth.json; node ${root}/run.mjs`, 55) !== 0) throw new Error("The subscription client failed");
    return (await sandbox.readFile(`${root}/${output}`)).toString();
  } finally {
    try {
      if (sandbox && originalAccountId) {
        // Preserve managed refreshes even if the script itself failed.
        const updated = await sandbox.readFile(`${root}/auth/auth.json`).catch(() => null);
        if (updated) await persistSubscriptionCredential({ ...lease, authJson: updated.toString(), previousAccountId: originalAccountId });
      }
    } finally {
      // Do not hand credentials to another operation unless the old sandbox is gone.
      if (sandbox) await sandbox.delete();
      await releaseSubscriptionCredential(lease);
    }
  }
}

async function loadSubscriptionModels(owner: { organizationId: string; credentialId: string }) {
  const models = await runSubscriptionClient(owner, { name: "models", output: "models.json", root, runner: subscriptionModelsRunner });
  return modelsSchema.parse(JSON.parse(models));
}

const catalogCache = createModelCatalogCache();
export function listSubscriptionModels(owner: { organizationId: string; credentialId: string }, refresh = false) {
  return catalogCache(`${owner.organizationId}:${owner.credentialId}`, () => loadSubscriptionModels(owner), refresh);
}
