import { expect, it } from "vitest";
import {
  connectSubscriptionSandbox,
  createSubscriptionSandbox,
  subscriptionClientSetup,
  subscriptionSandboxRoot,
  SubscriptionSandboxNotFoundError,
} from "./subscription-sandbox.js";

// Opt-in: creates one disposable sandbox on the configured provider with
// synthetic credentials. Run with LIVE_SUBSCRIPTION_SANDBOX_TEST=1 and the
// runtime environment.
it.skipIf(process.env.LIVE_SUBSCRIPTION_SANDBOX_TEST !== "1")(
  "runs the subscription client steps in a provider sandbox",
  async () => {
    const root = subscriptionSandboxRoot("subscription-test");
    const sandbox = await createSubscriptionSandbox({ name: "test", lifetimeMinutes: 5 });
    let deleted = false;
    try {
      expect(await sandbox.run(subscriptionClientSetup(root), 120)).toBe(0);
      expect(await sandbox.run(`${root}/node_modules/.bin/codex --version`, 30)).toBe(0);
      await sandbox.writeFile(`${root}/auth/auth.json`, '{"tokens":"synthetic"}');
      await sandbox.writeFile(
        `${root}/run.mjs`,
        `import { readFileSync, writeFileSync } from "node:fs";
const auth = JSON.parse(readFileSync(${JSON.stringify(`${root}/auth/auth.json`)}, "utf8"));
writeFileSync(${JSON.stringify(`${root}/auth/auth.json`)}, JSON.stringify({ tokens: "rotated" }), { mode: 0o600 });
writeFileSync(${JSON.stringify(`${root}/out.json`)}, JSON.stringify({ read: auth.tokens }), { mode: 0o600 });`,
      );
      expect(await sandbox.run(`chmod 600 ${root}/auth/auth.json; node ${root}/run.mjs`, 30)).toBe(0);
      expect(JSON.parse((await sandbox.readFile(`${root}/out.json`)).toString())).toEqual({ read: "synthetic" });
      expect(JSON.parse((await sandbox.readFile(`${root}/auth/auth.json`)).toString())).toEqual({ tokens: "rotated" });
      await expect(sandbox.readFile(`${root}/missing.json`)).rejects.toThrow();

      await sandbox.start(`sleep 1; echo started > ${root}/started`);
      let started = "";
      for (let attempt = 0; attempt < 20 && !started; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        started = await sandbox.readFile(`${root}/started`).then(String).catch(() => "");
      }
      expect(started.trim()).toBe("started");

      const again = await connectSubscriptionSandbox(sandbox.id);
      try {
        expect((await again.readFile(`${root}/started`)).toString().trim()).toBe("started");
      } finally {
        await again.close();
      }

      await sandbox.delete();
      deleted = true;
      await expect(connectSubscriptionSandbox(sandbox.id)).rejects.toBeInstanceOf(SubscriptionSandboxNotFoundError);
    } finally {
      if (!deleted) await sandbox.delete();
    }
  },
  240_000,
);
