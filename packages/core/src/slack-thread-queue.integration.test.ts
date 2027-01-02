import { randomUUID } from "node:crypto";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  prepareWorkerQueues,
  slackThreadInvestigationJobOptions,
  slackThreadInvestigationQueue,
  slackThreadInvestigationWorkOptions,
} from "./jobs.js";

// Run against a disposable PostgreSQL database only.
const testUrl = process.env.TEST_JOB_LISTENER_DATABASE_URL;

describe.skipIf(!testUrl)("Slack thread investigation queue (PostgreSQL)", () => {
  let boss: PgBoss;

  beforeAll(async () => {
    boss = new PgBoss({
      connectionString: testUrl,
      schedule: false,
      schema: `slack_thread_${randomUUID().replaceAll("-", "")}`,
      supervise: false,
    });
    await boss.start();
    await prepareWorkerQueues(boss);
  });

  afterAll(async () => {
    await boss.stop({ graceful: false }).catch(() => undefined);
  });

  const fetchNext = async () =>
    (await boss.fetch<{ turn: string }>(slackThreadInvestigationQueue, {
      groupConcurrency: slackThreadInvestigationWorkOptions.groupConcurrency,
    })).map((job) => ({ id: job.id, turn: job.data.turn }));

  it("runs other threads while one thread has a turn running or failed", async () => {
    const threadA = randomUUID();
    const threadB = randomUUID();
    await boss.send(slackThreadInvestigationQueue, { turn: "A1" }, slackThreadInvestigationJobOptions(threadA));
    const [first] = await fetchNext();
    expect(first?.turn).toBe("A1");

    await boss.send(slackThreadInvestigationQueue, { turn: "A2" }, slackThreadInvestigationJobOptions(threadA));
    await boss.send(slackThreadInvestigationQueue, { turn: "B1" }, slackThreadInvestigationJobOptions(threadB));

    // A1 is still running: its thread waits, the other thread does not.
    expect((await fetchNext()).map((job) => job.turn)).toEqual(["B1"]);
    expect(await fetchNext()).toEqual([]);

    // A1 fails: the thread's next turn runs, and no thread waits on A1's retry.
    await boss.fail(slackThreadInvestigationQueue, first!.id, { message: "boom" });
    expect((await fetchNext()).map((job) => job.turn)).toEqual(["A2"]);
  });
});
