import { describe, expect, it, vi } from "vitest";
import {
  automationRunGroupConcurrency,
  automationRunJobOptions,
  automationRunLocalConcurrency,
  automationRunQueue,
  createJobBoss,
  investigationJobSchema,
  investigationLocalConcurrency,
  investigationQueue,
  legacyAutomationRunQueue,
  legacySlackThreadInvestigationQueue,
  linearTicketQueue,
  migrateLegacyAutomationRunJobs,
  migrateLegacyInvestigationHeartbeats,
  migrateLegacySlackThreadInvestigationJobs,
  prepareWorkerQueues,
  remediationQueue,
  remediationJobSchema,
  slackThreadInvestigationJobOptions,
  slackThreadInvestigationQueue,
  slackThreadInvestigationWorkOptions,
  workerHealthJobSchema,
  workerHealthQueue,
} from "./jobs.js";

describe("background jobs", () => {
  it("allows two investigations to run concurrently on each worker", () => {
    expect(investigationLocalConcurrency).toBe(2);
  });

  it("allows eight automation runs to run concurrently on each worker", () => {
    expect(automationRunLocalConcurrency).toBe(8);
  });

  it("keeps one workspace's automation runs to half the slots", () => {
    expect(automationRunGroupConcurrency * 2).toBe(automationRunLocalConcurrency);
    expect(automationRunJobOptions("organization-1")).toEqual({
      group: { id: "organization-1" },
    });
  });

  it("migrates queued legacy investigations without reclassifying active work", async () => {
    const executeSql = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: "job-id" }] });

    await migrateLegacyInvestigationHeartbeats({
      getDb: () => ({ executeSql }),
    } as never, {
      handoffWaitMs: 0,
      now: () => 0,
    });

    expect(executeSql).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("state IN ('created', 'retry')"),
      [investigationQueue, 60],
    );
    expect(executeSql).toHaveBeenCalledTimes(2);
    expect(executeSql.mock.calls.flat().join("\n")).not.toContain(
      "heartbeat_on = now()",
    );
  });

  it("waits for the old worker to hand active legacy work back", async () => {
    const executeSql = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: "job-id" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const wait = vi.fn().mockResolvedValue(undefined);

    await migrateLegacyInvestigationHeartbeats({
      getDb: () => ({ executeSql }),
    } as never, {
      handoffWaitMs: 1,
      now: vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0),
      wait,
    });

    expect(wait).toHaveBeenCalledWith(1_000);
    expect(executeSql).toHaveBeenCalledTimes(4);
  });

  it("uses a stable worker health queue name", () => {
    expect(workerHealthQueue).toBe("responder-worker-health");
    expect(investigationQueue).toBe("responder-investigations");
  });

  it("enforces Linear request singleton keys at the queue policy boundary", async () => {
    const createQueue = vi.fn().mockResolvedValue(undefined);
    const executeSql = vi.fn().mockResolvedValue({ rows: [] });
    const updateQueue = vi.fn().mockResolvedValue(undefined);

    await prepareWorkerQueues({
      createQueue,
      getDb: () => ({ executeSql }),
      updateQueue,
    } as never);

    expect(linearTicketQueue).toBe("responder-linear-tickets-v2");
    expect(createQueue).toHaveBeenCalledWith(
      linearTicketQueue,
      expect.objectContaining({ policy: "exclusive" }),
    );
  });

  it("detects interrupted investigations without shortening their runtime limit", async () => {
    const createQueue = vi.fn().mockResolvedValue(undefined);
    const executeSql = vi.fn().mockResolvedValue({ rows: [] });
    const updateQueue = vi.fn().mockResolvedValue(undefined);

    await prepareWorkerQueues({
      createQueue,
      getDb: () => ({ executeSql }),
      updateQueue,
    } as never);

    expect(createQueue).toHaveBeenCalledWith(
      investigationQueue,
      expect.objectContaining({
        expireInSeconds: 3_600,
        heartbeatSeconds: 60,
        retryLimit: 2,
      }),
    );
    expect(updateQueue).toHaveBeenCalledWith(investigationQueue, {
      heartbeatSeconds: 60,
    });
  });

  it("uses a versioned exclusive queue for remediation side effects", async () => {
    const createQueue = vi.fn().mockResolvedValue(undefined);
    const executeSql = vi.fn().mockResolvedValue({ rows: [] });
    const updateQueue = vi.fn().mockResolvedValue(undefined);

    await prepareWorkerQueues({
      createQueue,
      getDb: () => ({ executeSql }),
      updateQueue,
    } as never);

    expect(remediationQueue).toBe("responder-remediations-v2");
    expect(createQueue).toHaveBeenCalledWith(
      remediationQueue,
      expect.objectContaining({ policy: "exclusive", retryLimit: 0 }),
    );
    expect(createQueue).not.toHaveBeenCalledWith(
      remediationQueue,
      expect.objectContaining({ retryBackoff: true }),
    );
  });

  it("runs automation jobs without per-automation ordering", async () => {
    const createQueue = vi.fn().mockResolvedValue(undefined);
    const executeSql = vi.fn().mockResolvedValue({ rows: [] });
    const updateQueue = vi.fn().mockResolvedValue(undefined);

    await prepareWorkerQueues({
      createQueue,
      getDb: () => ({ executeSql }),
      updateQueue,
    } as never);

    expect(automationRunQueue).toBe("responder-automation-runs-v2");
    const options = createQueue.mock.calls.find(
      ([name]) => name === automationRunQueue,
    )?.[1];
    expect(options).toMatchObject({ heartbeatSeconds: 60, retryLimit: 2 });
    expect(options).not.toHaveProperty("policy");
  });

  it("moves waiting legacy automation jobs, including failed ones that block their key", async () => {
    const executeSql = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          { data: { kind: "automation_run", queuedAt: "2026-09-25T14:46:05.000Z", runId: "9675b171-8931-4f9b-aaea-098f400f93b2" }, id: "job-1" },
          { data: { kind: "automation_run", queuedAt: "2026-09-25T14:46:29.000Z", runId: "d000a095-c747-40b6-8ce6-7894c63ba6ab" }, id: "job-2" },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    const insert = vi.fn().mockResolvedValue(null);

    await expect(migrateLegacyAutomationRunJobs({
      getDb: () => ({ executeSql }),
      insert,
    } as never)).resolves.toBe(2);

    expect(executeSql).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("state IN ('created', 'retry', 'failed')"),
      [legacyAutomationRunQueue],
    );
    expect(insert).toHaveBeenCalledWith(automationRunQueue, [
      { data: expect.objectContaining({ runId: "9675b171-8931-4f9b-aaea-098f400f93b2" }) },
      { data: expect.objectContaining({ runId: "d000a095-c747-40b6-8ce6-7894c63ba6ab" }) },
    ]);
    expect(executeSql).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("DELETE FROM pgboss.job"),
      [legacyAutomationRunQueue, ["job-1", "job-2"]],
    );
    expect(insert.mock.invocationCallOrder[0]).toBeLessThan(
      executeSql.mock.invocationCallOrder[1]!,
    );
  });

  it("leaves the legacy automation queue alone when nothing is waiting", async () => {
    const executeSql = vi.fn().mockResolvedValue({ rows: [] });
    const insert = vi.fn();

    await expect(migrateLegacyAutomationRunJobs({
      getDb: () => ({ executeSql }),
      insert,
    } as never)).resolves.toBe(0);

    expect(insert).not.toHaveBeenCalled();
    expect(executeSql).toHaveBeenCalledTimes(1);
  });

  it("orders Slack thread turns per thread without a strict FIFO queue", async () => {
    const createQueue = vi.fn().mockResolvedValue(undefined);
    const executeSql = vi.fn().mockResolvedValue({ rows: [] });
    const updateQueue = vi.fn().mockResolvedValue(undefined);

    await prepareWorkerQueues({
      createQueue,
      getDb: () => ({ executeSql }),
      updateQueue,
    } as never);

    expect(slackThreadInvestigationQueue).toBe("responder-slack-thread-investigations-v2");
    const options = createQueue.mock.calls.find(
      ([name]) => name === slackThreadInvestigationQueue,
    )?.[1];
    expect(options).toMatchObject({ heartbeatSeconds: 60, retryLimit: 2 });
    expect(options).not.toHaveProperty("policy");
    expect(slackThreadInvestigationJobOptions("session-1")).toEqual({
      group: { id: "session-1" },
    });
    expect(slackThreadInvestigationWorkOptions).toEqual({
      groupConcurrency: 1,
      localConcurrency: 1,
    });
  });

  it("moves waiting legacy Slack thread turns into their thread's group, leaving failed ones", async () => {
    const executeSql = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          { data: { investigationId: "investigation-1" }, id: "job-1", singleton_key: "session-1" },
          { data: { investigationId: "investigation-2" }, id: "job-2", singleton_key: "session-2" },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    const insert = vi.fn().mockResolvedValue(null);

    await expect(migrateLegacySlackThreadInvestigationJobs({
      getDb: () => ({ executeSql }),
      insert,
    } as never)).resolves.toBe(2);

    expect(executeSql).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("state IN ('created', 'retry')\n"),
      [legacySlackThreadInvestigationQueue],
    );
    expect(executeSql.mock.calls[0]![0]).not.toContain("failed");
    expect(insert).toHaveBeenCalledWith(slackThreadInvestigationQueue, [
      { data: { investigationId: "investigation-1" }, group: { id: "session-1" } },
      { data: { investigationId: "investigation-2" }, group: { id: "session-2" } },
    ]);
    expect(executeSql).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("DELETE FROM pgboss.job"),
      [legacySlackThreadInvestigationQueue, ["job-1", "job-2"]],
    );
    expect(insert.mock.invocationCallOrder[0]).toBeLessThan(
      executeSql.mock.invocationCallOrder[1]!,
    );
  });

  it("leaves the legacy Slack thread queue alone when nothing is waiting", async () => {
    const executeSql = vi.fn().mockResolvedValue({ rows: [] });
    const insert = vi.fn();

    await expect(migrateLegacySlackThreadInvestigationJobs({
      getDb: () => ({ executeSql }),
      insert,
    } as never)).resolves.toBe(0);

    expect(insert).not.toHaveBeenCalled();
    expect(executeSql).toHaveBeenCalledTimes(1);
  });

  it("accepts an investigation job", () => {
    expect(
      investigationJobSchema.parse({
        kind: "investigation",
        config: {
          agentId: "13131313-1313-4313-8313-131313131313",
          id: "08080808-0808-4808-8808-080808080808",
          model: "instance/default",
          organizationId: "15151515-1515-4515-8515-151515151515",
          prMode: "manual",
          prompt: "Investigate carefully.",
        },
        investigationId: "16161616-1616-4616-8616-161616161616",
        queuedAt: "2026-08-05T08:00:00.000Z",
        request: {
          agentId: "13131313-1313-4313-8313-131313131313",
          body: "The API is returning HTTP 500.",
          externalEventId: "event-1",
          provider: "sentry",
          title: "Production error",
        },
        runtimeProfileId: "19191919-1919-4919-8919-191919191919",
      }).investigationId,
    ).toBe("16161616-1616-4616-8616-161616161616");
  });

  it("accepts a no-issue Slack follow-up job", () => {
    const job = investigationJobSchema.parse({
      kind: "investigation",
      config: {
        agentId: "13131313-1313-4313-8313-131313131313",
        id: "08080808-0808-4808-8808-080808080808",
        model: "instance/default",
        organizationId: "15151515-1515-4515-8515-151515151515",
        prMode: "manual",
        prompt: "Investigate carefully.",
      },
      investigationId: "16161616-1616-4616-8616-161616161616",
      queuedAt: "2026-09-02T08:00:00.000Z",
      request: {
        agentId: "13131313-1313-4313-8313-131313131313",
        body: "Reconsider the no-issue conclusion.",
        externalEventId: "event-2",
        provider: "slack",
        title: "Follow-up",
      },
      runtimeProfileId: "19191919-1919-4919-8919-191919191919",
      slackIssueFollowup: {
        channelId: "C123",
        issueIds: [],
        originalInvestigationId: "17171717-1717-4717-8717-171717171717",
        threadTimestamp: "1788350000.000100",
      },
    });

    expect(job.slackIssueFollowup?.issueIds).toEqual([]);
  });

  it("accepts a remediation job", () => {
    expect(
      remediationJobSchema.parse({
        kind: "remediation",
        config: {
          agentId: "13131313-1313-4313-8313-131313131313",
          id: "08080808-0808-4808-8808-080808080808",
          model: "instance/default",
          organizationId: "15151515-1515-4515-8515-151515151515",
          prMode: "manual",
          prompt: "Investigate carefully.",
        },
        investigationId: "16161616-1616-4616-8616-161616161616",
        issue: {
          id: "10101010-1010-4010-8010-101010101010",
          title: "Broken route",
          description: "The route throws.",
          severity: "SEV-2",
          remediation: "Handle the missing value.",
          evidence: [],
        },
        queuedAt: "2026-08-05T08:00:00.000Z",
        remediationRequestId: "05050505-0505-4505-8505-050505050505",
        runtimeProfileId: "19191919-1919-4919-8919-191919191919",
      }).kind,
    ).toBe("remediation");
  });

  it("accepts a valid health job", () => {
    expect(
      workerHealthJobSchema.parse({
        marker: "test-123",
        requestedAt: "2026-08-05T08:00:00.000Z",
      }),
    ).toEqual({
      marker: "test-123",
      requestedAt: "2026-08-05T08:00:00.000Z",
    });
  });

  it("rejects an incomplete health job", () => {
    expect(() => workerHealthJobSchema.parse({ marker: "" })).toThrow();
  });

  it("requires database configuration", () => {
    expect(() => createJobBoss({})).toThrow(
      "Database configuration is required for background jobs",
    );
  });
});
