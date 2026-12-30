import type { DaytonaSandboxSession } from "@openai/agents-extensions/sandbox/daytona";
import { runOnlyRefreshToken, subscriptionCliVersion } from "@responder/core/automations/chatgpt-subscription";
import { describe, expect, it, vi } from "vitest";
import {
  AutomationHarnessError,
  AutomationSubscriptionRefusalError,
  automationWorkspaceRoot,
} from "./automation-harness.js";
import {
  buildCodexAutomationCommand,
  codexCliVersion,
  prepareCodexAutomationHarness,
  runCodexAutomation,
  codexCapacityResumePrompt,
  codexCapacityRetryDelaysMs,
} from "./codex-automation-harness.js";

const input = {
  contextServers: [
    {
      name: "slack_61616161616141618161616161616161",
      url: "https://responder.test/api/automation-context-broker/v1/61616161-6161-4161-8161-616161616161",
    },
  ],
  model: {
    brokerBaseUrl: "https://models.responder.test/v1",
    model: "gpt-5.4",
    provider: "openai",
  },
  prompt: "Fix the flaky test; don't print CUSTOMER_PROVIDER_KEY.",
  workspacePath: "/home/daytona/workspace/repositories/responder",
};

const toolServer = {
  args: ["/home/daytona/workspace/.responder/tools/server.mjs"],
  command: "node",
  name: "superlog",
};

describe("Codex automation harness", () => {
  it("starts the worker's tool server with room for a slow tool call", () => {
    const command = buildCodexAutomationCommand({ ...input, toolServer });

    expect(command).toContain('mcp_servers.superlog.command="node"');
    expect(command).toContain('mcp_servers.superlog.args=["/home/daytona/workspace/.responder/tools/server.mjs"]');
    expect(command).toContain('mcp_servers.superlog.default_tools_approval_mode="approve"');
    expect(command).toContain("mcp_servers.superlog.tool_timeout_sec=150");
    expect(() => buildCodexAutomationCommand({
      ...input,
      toolServer: { ...toolServer, name: "slack_61616161616141618161616161616161" },
    })).toThrow("unique identifier");
  });

  it("uses a pinned CLI package inside the sandbox", async () => {
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValue(
          "Chunk ID: install\nProcess exited with code 0\nOutput:\n",
        ),
    } as unknown as DaytonaSandboxSession;

    await expect(
      prepareCodexAutomationHarness(session),
    ).resolves.toBe(`/home/daytona/workspace/.responder/codex/${codexCliVersion}/node_modules/.bin/codex`);

    expect(session.execCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        cmd: expect.stringContaining(`@openai/codex@${codexCliVersion}`),
        workdir: "/home/daytona/workspace",
      }),
    );
    const command = vi.mocked(session.execCommand).mock.calls[0]?.[0].cmd;
    expect(command).toContain("unset RESPONDER_MODEL_BROKER_TOKEN");
    expect(command?.indexOf("unset RESPONDER_MODEL_BROKER_TOKEN")).toBeLessThan(
      command?.indexOf("npm install") ?? -1,
    );
    expect(command).toContain("process.versions.node");
  });

  it("uses the snapshot's prebuilt CLI when it has the pinned version", async () => {
    const session = {
      execCommand: vi.fn().mockResolvedValue(
        "Chunk ID: install\nProcess exited with code 0\nOutput:\nresponder-harness=prebuilt\n",
      ),
    } as unknown as DaytonaSandboxSession;

    await expect(prepareCodexAutomationHarness(session)).resolves.toBe(
      `/opt/responder/codex/${codexCliVersion}/node_modules/.bin/codex`,
    );
    expect(buildCodexAutomationCommand(input, `/opt/responder/codex/${codexCliVersion}/node_modules/.bin/codex`))
      .toContain(`'/opt/responder/codex/${codexCliVersion}/node_modules/.bin/codex' 'exec'`);
  });

  it("prepares the subscription release for subscription runs and keeps broker runs on theirs", async () => {
    const execCommand = vi.fn().mockResolvedValue(
      "Chunk ID: install\nProcess exited with code 0\nOutput:\nresponder-harness=prebuilt\n",
    );
    const session = { execCommand } as unknown as DaytonaSandboxSession;

    await expect(prepareCodexAutomationHarness(session, true)).resolves.toBe(
      `/opt/responder/codex/${subscriptionCliVersion}/node_modules/.bin/codex`,
    );
    await expect(prepareCodexAutomationHarness(session)).resolves.toBe(
      `/opt/responder/codex/${codexCliVersion}/node_modules/.bin/codex`,
    );
    const [subscriptionCommand, brokerCommand] = execCommand.mock.calls.map(([call]) => call.cmd as string);
    expect(subscriptionCommand).toContain(`codex-cli ${subscriptionCliVersion}`);
    expect(subscriptionCommand).toContain(`@openai/codex@${subscriptionCliVersion}`);
    expect(brokerCommand).toContain(`codex-cli ${codexCliVersion}`);
    expect(brokerCommand).toContain(`@openai/codex@${codexCliVersion}`);
    expect(brokerCommand).not.toContain(`/opt/responder/codex/${subscriptionCliVersion}/`);
  });

  it("writes events to a file while it runs and prints them at the end", () => {
    const command = buildCodexAutomationCommand({
      ...input,
      eventsPath: "/home/daytona/workspace/.responder/harness-events-1.jsonl",
    });
    expect(command).toContain("> '/home/daytona/workspace/.responder/harness-events-1.jsonl' || harness_status=$?");
    expect(command.trimEnd().split("\n").slice(-2)).toEqual([
      "cat '/home/daytona/workspace/.responder/harness-events-1.jsonl'",
      'exit "$harness_status"',
    ]);
    expect(() => buildCodexAutomationCommand({ ...input, eventsPath: "/tmp/events.jsonl" }))
      .toThrow("inside the sandbox workspace");
  });

  it("fails safely when the pinned CLI cannot be prepared", async () => {
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValue(
          "Chunk ID: install\nProcess exited with code 1\nOutput:\nnpm failed with a private registry message\n",
        ),
    } as unknown as DaytonaSandboxSession;

    await expect(prepareCodexAutomationHarness(session)).rejects.toThrow(
      "Unable to prepare the pinned Codex automation harness",
    );
  });

  it("runs unattended against only the model broker", () => {
    const command = buildCodexAutomationCommand(input);

    expect(command).toContain("--ignore-user-config");
    expect(command).toContain("--ignore-rules");
    expect(command).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(command).toContain('model_provider="responder"');
    expect(command).toContain(
      'model_providers.responder.base_url="https://models.responder.test/v1"',
    );
    expect(command).toContain(
      'model_providers.responder.env_key="RESPONDER_MODEL_BROKER_TOKEN"',
    );
    expect(command).toContain('shell_environment_policy.inherit="core"');
    expect(command).toContain(
      "shell_environment_policy.ignore_default_excludes=false",
    );
    expect(command).toContain(
      'shell_environment_policy.filters={ RESPONDER_MODEL_BROKER_TOKEN = "exclude" }',
    );
    expect(command).toContain(
      "mcp_servers.slack_61616161616141618161616161616161.url",
    );
    expect(command).toContain("bearer_token_env_var");
    expect(command).toContain(
      'mcp_servers.slack_61616161616141618161616161616161.default_tools_approval_mode="approve"',
    );
    expect(command).not.toContain(input.prompt);
    expect(command).not.toContain("CUSTOMER_PROVIDER_KEY");
  });

  it("materializes the prompt without putting it in the shell command", async () => {
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValueOnce(
          "Chunk ID: install\nProcess exited with code 0\nOutput:\n",
        )
        .mockResolvedValueOnce(
          "Chunk ID: workspace\nProcess exited with code 0\nOutput:\n",
        )
        .mockResolvedValueOnce(
          'Chunk ID: run\nProcess exited with code 0\nOutput:\n{"type":"turn.completed"}\n',
        ),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;

    await expect(runCodexAutomation(session, input)).resolves.toEqual({
      eventStream:
        'Chunk ID: run\nProcess exited with code 0\nOutput:\n{"type":"turn.completed"}\n',
    });
    expect(session.materializeEntry).toHaveBeenCalledWith({
      entry: { type: "file", content: input.prompt },
      path: "/home/daytona/workspace/.responder/automation-prompt.txt",
    });
    const command = vi.mocked(session.execCommand).mock.calls[2]?.[0].cmd;
    expect(command).not.toContain(input.prompt);
    expect(command).toContain("trap");
  });

  it("rejects a workspace redirected through a symlink before writing the prompt", async () => {
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValueOnce(
          "Chunk ID: workspace\nProcess exited with code 1\nOutput:\n",
        ),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;

    await expect(runCodexAutomation(session, input)).rejects.toThrow(
      "Automation workspace cannot use symlink redirects",
    );
    expect(session.materializeEntry).not.toHaveBeenCalled();
  });

  it("reports a missing workspace separately from a symlink redirect", async () => {
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValueOnce(
          "Chunk ID: workspace\nProcess exited with code 42\nOutput:\n",
        ),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;

    await expect(runCodexAutomation(session, input)).rejects.toThrow(
      "Automation workspace does not exist",
    );
    expect(session.materializeEntry).not.toHaveBeenCalled();
  });

  it("returns a generic error instead of command output", async () => {
    const secretShapedOutput = "sk-customer-must-not-escape";
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValueOnce(
          "Chunk ID: install\nProcess exited with code 0\nOutput:\n",
        )
        .mockResolvedValueOnce(
          "Chunk ID: workspace\nProcess exited with code 0\nOutput:\n",
        )
        .mockResolvedValue(
          `Chunk ID: run\nProcess exited with code 1\nOutput:\n${secretShapedOutput}\n`,
        ),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;

    const run = runCodexAutomation(session, input);
    await expect(run).rejects.toThrow("Codex automation harness failed");
    await expect(run).rejects.not.toThrow(secretShapedOutput);
    // The output stays available for the run transcript.
    await expect(run).rejects.toBeInstanceOf(AutomationHarnessError);
    await expect(run).rejects.toHaveProperty("eventStream", expect.stringContaining("Process exited with code 1"));
  });

  it("names the error Codex reported", async () => {
    const events = [
      JSON.stringify({ type: "error", message: "Reconnecting... 1/5" }),
      JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit." } }),
    ].join("\n");
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValueOnce("Chunk ID: install\nProcess exited with code 0\nOutput:\n")
        .mockResolvedValueOnce("Chunk ID: workspace\nProcess exited with code 0\nOutput:\n")
        .mockResolvedValue(`Chunk ID: run\nProcess exited with code 1\nOutput:\n${events}\n`),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;

    await expect(runCodexAutomation(session, input)).rejects.toThrow(
      /^Codex automation harness failed: You've hit your usage limit\.$/u,
    );
  });

  it("names an error event when the turn reported no failure", async () => {
    const events = JSON.stringify({ type: "error", message: "stream disconnected before completion" });
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValueOnce("Chunk ID: install\nProcess exited with code 0\nOutput:\n")
        .mockResolvedValueOnce("Chunk ID: workspace\nProcess exited with code 0\nOutput:\n")
        .mockResolvedValue(`Chunk ID: run\nProcess exited with code 1\nOutput:\n${events}\n`),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;

    await expect(runCodexAutomation(session, input)).rejects.toThrow(
      /^Codex automation harness failed: stream disconnected before completion$/u,
    );
  });

  it("names the exit code when Codex reported no error", async () => {
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValueOnce("Chunk ID: install\nProcess exited with code 0\nOutput:\n")
        .mockResolvedValueOnce("Chunk ID: workspace\nProcess exited with code 0\nOutput:\n")
        .mockResolvedValue("Chunk ID: run\nProcess exited with code 137\nOutput:\n"),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;

    await expect(runCodexAutomation(session, input)).rejects.toThrow(
      /^Codex automation harness failed: Codex exited with code 137$/u,
    );
  });
});

it("uses managed ChatGPT inference without writing the login back, and removes the cache on failure", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id-token",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const nativeInput = {
    ...input,
    model: { ...input.model, subscription: { authJson } },
  };
  const command = buildCodexAutomationCommand(nativeInput);
  expect(command).toContain('forced_login_method="chatgpt"');
  expect(command).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  expect(command).toContain('default_permissions="subscription"');
  expect(command).toContain(
    '"/home/daytona/.responder-subscription-auth"="deny"',
  );
  expect(command).not.toContain("model_providers.responder");
  expect(command).not.toContain("dtn_secret_access");
  expect(command).toContain(
    "unset OPENAI_API_KEY CODEX_API_KEY CODEX_ACCESS_TOKEN",
  );
  const session = {
    execCommand: vi
      .fn()
      .mockResolvedValue("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 1\n"),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn(),
  } as unknown as DaytonaSandboxSession;
  await expect(runCodexAutomation(session, nativeInput)).rejects.toThrow(
    "harness failed",
  );
  expect(session.readFile).not.toHaveBeenCalled();
  // The sandbox API rejects writes outside the workspace root.
  for (const [entry] of vi.mocked(session.materializeEntry).mock.calls)
    expect(entry.path.startsWith(`${automationWorkspaceRoot}/`)).toBe(true);
  expect(session.materializeEntry).toHaveBeenCalledWith({
    entry: { type: "file", content: authJson },
    path: `${automationWorkspaceRoot}/.responder/subscription-auth.json`,
    runAs: "root",
  });
  const commands = vi.mocked(session.execCommand).mock.calls.map(([args]) => args.cmd);
  const moveIndex = commands.findIndex((cmd) =>
    cmd.includes(`mv -f ${automationWorkspaceRoot}/.responder/subscription-auth.json /home/daytona/.responder-subscription-auth/auth.json`));
  const codexIndex = commands.findIndex((cmd) => cmd.includes("exec"));
  expect(moveIndex).toBeGreaterThan(-1);
  expect(codexIndex).toBeGreaterThan(moveIndex);
  expect(session.execCommand).toHaveBeenLastCalledWith(
    expect.objectContaining({
      cmd: expect.stringContaining(
        "sudo -n rm -rf /home/daytona/.responder-subscription-auth",
      ),
    }),
  );
});

it("names the model when the ChatGPT subscription does not offer it", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id-token",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const refusal = JSON.stringify({
    type: "turn.failed",
    error: { message: JSON.stringify({ type: "error", status: 400, error: { type: "invalid_request_error", message: "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account." } }) },
  });
  const session = {
    execCommand: vi
      .fn()
      .mockResolvedValue("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce(`Process exited with code 1\nOutput:\n${refusal}\n`),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;

  const run = runCodexAutomation(session, {
    ...input,
    model: { ...input.model, subscription: { authJson } },
  });

  await expect(run).rejects.toBeInstanceOf(AutomationHarnessError);
  await expect(run).rejects.toThrow(
    "gpt-5.4 is not available with the connected ChatGPT subscription. Choose another model for this automation.",
  );
  await expect(run).rejects.toBeInstanceOf(AutomationSubscriptionRefusalError);
});

it("says so when the ChatGPT workspace behind the subscription is deactivated", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id-token",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const refusal = JSON.stringify({
    type: "turn.failed",
    error: { message: "unexpected status 402 Payment Required: Payment Required, url: https://chatgpt.com/backend-api/codex/responses, auth error: 402, auth error code: deactivated_workspace" },
  });
  const session = {
    execCommand: vi
      .fn()
      .mockResolvedValue("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce(`Process exited with code 1\nOutput:\n${refusal}\n`),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;

  const run = runCodexAutomation(session, {
    ...input,
    model: { ...input.model, subscription: { authJson } },
  });

  await expect(run).rejects.toThrow(
    "The ChatGPT workspace of the connected subscription is deactivated. Reconnect a ChatGPT account with an active plan.",
  );
  await expect(run).rejects.toBeInstanceOf(AutomationSubscriptionRefusalError);
});

it.each([
  ["the access token is rejected", [JSON.stringify({ type: "error", message: "workspace routing discovery unauthorized (401)" })]],
  ["the client cannot refresh the access token", [
    JSON.stringify({ type: "error", message: "Your access token could not be refreshed. Please log out and sign in again." }),
    JSON.stringify({ type: "turn.failed", error: { message: "Your access token could not be refreshed. Please log out and sign in again." } }),
  ]],
])("asks for a refresh of the stored login when %s", async (_case, events) => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id-token",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const rejection = events.join("\n");
  const session = {
    execCommand: vi
      .fn()
      .mockResolvedValue("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce(`Process exited with code 1\nOutput:\n${rejection}\n`),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;

  const run = runCodexAutomation(session, {
    ...input,
    model: { ...input.model, subscription: { authJson } },
  });

  await expect(run).rejects.toBeInstanceOf(AutomationSubscriptionRefusalError);
  await expect(run).rejects.toHaveProperty(
    "message",
    "ChatGPT rejected the login of the connected subscription. This happens when the ChatGPT plan or workspace changes. If the next run fails the same way, reconnect ChatGPT in model settings.",
  );
  await expect(run).rejects.toHaveProperty("loginRejected", true);
  await expect(run).rejects.toHaveProperty("workStarted", false);
});

describe("when the ChatGPT subscription has hit its usage limit", () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id-token",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const limit = "You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Nov 11th, 2026 4:57 PM.";
  const limitEvents = [
    JSON.stringify({ type: "error", message: limit }),
    JSON.stringify({ type: "turn.failed", error: { message: limit } }),
  ];

  function runWith(events: string[]) {
    const session = {
      execCommand: vi
        .fn()
        .mockResolvedValue("Process exited with code 0\n")
        .mockResolvedValueOnce("Process exited with code 0\n")
        .mockResolvedValueOnce("Process exited with code 0\n")
        .mockResolvedValueOnce("Process exited with code 0\n")
        .mockResolvedValueOnce("Process exited with code 0\n")
        .mockResolvedValueOnce(`Process exited with code 1\nOutput:\n${events.join("\n")}\n`),
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;
    return runCodexAutomation(session, {
      ...input,
      model: { ...input.model, subscription: { authJson } },
    });
  }

  it.each([
    ["an error and a failed turn", limitEvents],
    ["only an error", limitEvents.slice(0, 1)],
    ["a failed turn with the response body", [JSON.stringify({
      type: "turn.failed",
      error: { message: JSON.stringify({ type: "error", status: 429, error: { type: "usage_limit_reached", message: limit } }) },
    })]],
  ])("refuses the run as the subscription's own limit when Codex reports %s", async (_case, events) => {
    const run = runWith([JSON.stringify({ type: "turn.started" }), ...events]);

    await expect(run).rejects.toBeInstanceOf(AutomationSubscriptionRefusalError);
    await expect(run).rejects.toHaveProperty(
      "message",
      "The connected ChatGPT subscription has reached its usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Nov 11th, 2026 4:57 PM.",
    );
    await expect(run).rejects.toHaveProperty("workStarted", false);
  });

  const outOfCredits = "The ChatGPT workspace of the connected subscription is out of credits. Add credits in ChatGPT, or ask the workspace owner to add them.";
  const spendCap = "The connected ChatGPT subscription has reached the spend cap of its ChatGPT workspace. Raise the cap in ChatGPT, or ask the workspace owner to raise it.";
  it.each([
    ["Your workspace is out of credits. Add credits to continue.", outOfCredits],
    ["Your workspace is out of credits. Ask your workspace owner to refill in order to continue.", outOfCredits],
    ["You hit your spend cap set in your workspace. Increase your spend cap to continue.", spendCap],
    ["You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.", spendCap],
  ])("refuses the run when Codex reports %s", async (codexMessage, refusal) => {
    const run = runWith([
      JSON.stringify({ type: "turn.started" }),
      JSON.stringify({ type: "error", message: codexMessage }),
      JSON.stringify({ type: "turn.failed", error: { message: codexMessage } }),
    ]);

    await expect(run).rejects.toBeInstanceOf(AutomationSubscriptionRefusalError);
    await expect(run).rejects.toHaveProperty("message", refusal);
    await expect(run).rejects.toHaveProperty("workStarted", false);
  });

  it("records that the turn had already done work when the limit came partway through", async () => {
    const run = runWith([
      JSON.stringify({ type: "turn.started" }),
      JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "command_execution", command: "ls", status: "completed" } }),
      ...limitEvents,
    ]);

    await expect(run).rejects.toBeInstanceOf(AutomationSubscriptionRefusalError);
    await expect(run).rejects.toHaveProperty("workStarted", true);
  });

  it("does not count Codex's transport notice as work", async () => {
    const notSupported = JSON.stringify({ detail: "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account." });
    const run = runWith([
      JSON.stringify({ type: "turn.started" }),
      // Codex reports a failed WebSocket attempt as an error item before it
      // retries over HTTPS.
      JSON.stringify({
        type: "item.completed",
        item: { id: "item_0", type: "error", message: `Falling back from WebSockets to HTTPS transport. ${notSupported}` },
      }),
      JSON.stringify({ type: "error", message: notSupported }),
      JSON.stringify({ type: "turn.failed", error: { message: notSupported } }),
    ]);

    await expect(run).rejects.toBeInstanceOf(AutomationSubscriptionRefusalError);
    await expect(run).rejects.toHaveProperty(
      "message",
      "gpt-5.4 is not available with the connected ChatGPT subscription. Choose another model for this automation.",
    );
    await expect(run).rejects.toHaveProperty("workStarted", false);
  });
});

it("names only the refusal that ended the turn", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id-token",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  // The agent read a log that quotes a refusal; the turn failed for another reason.
  const quoted = JSON.stringify({
    type: "item.completed",
    item: { type: "agent_message", text: "The log says: model is not supported when using Codex with a ChatGPT account" },
  });
  const failed = JSON.stringify({ type: "turn.failed", error: { message: "stream disconnected before completion" } });
  const session = {
    execCommand: vi
      .fn()
      .mockResolvedValue("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce(`Process exited with code 1\nOutput:\n${quoted}\n${failed}\n`),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;

  const run = runCodexAutomation(session, {
    ...input,
    model: { ...input.model, subscription: { authJson } },
  });

  await expect(run).rejects.toThrow(/^Codex automation harness failed: stream disconnected before completion$/u);
  await expect(run).rejects.toHaveProperty("organizationFixable", false);
});

it("redacts native subscription tokens from persisted harness output", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "secret-id",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const session = {
    execCommand: vi
      .fn()
      .mockResolvedValue(
        "Process exited with code 0\ndtn_secret_access secret-id",
      ),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;
  const result = await runCodexAutomation(session, {
    ...input,
    model: { ...input.model, subscription: { authJson } },
  });
  expect(result.eventStream).not.toContain("secret-id");
  expect(result.eventStream).not.toContain("dtn_secret_access");
  expect(result.eventStream).toContain("[redacted]");
});

it("removes native credentials when materialization fails", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const session = {
    execCommand: vi.fn().mockResolvedValue("Process exited with code 0\n"),
    materializeEntry: vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("upload failed")),
  } as unknown as DaytonaSandboxSession;
  await expect(
    runCodexAutomation(session, {
      ...input,
      model: { ...input.model, subscription: { authJson } },
    }),
  ).rejects.toThrow("upload failed");
  expect(session.execCommand).toHaveBeenLastCalledWith(
    expect.objectContaining({
      cmd: expect.stringContaining(
        "sudo -n rm -rf /home/daytona/.responder-subscription-auth",
      ),
    }),
  );
});

it("refuses a credential cache that still holds the refresh token", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id",
      access_token: "access",
      refresh_token: "real-refresh",
      account_id: "account",
    },
  });
  const session = {
    execCommand: vi.fn().mockResolvedValue("Process exited with code 0\n"),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;
  await expect(
    runCodexAutomation(session, {
      ...input,
      model: { ...input.model, subscription: { authJson } },
    }),
  ).rejects.toThrow("run-only");
  expect(session.materializeEntry).not.toHaveBeenCalledWith(
    expect.objectContaining({ entry: { type: "file", content: authJson } }),
  );
});

it("refuses a credential cache that holds a real access token", async () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id",
      access_token: "real-access-token",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const session = {
    execCommand: vi.fn().mockResolvedValue("Process exited with code 0\n"),
    materializeEntry: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaytonaSandboxSession;
  await expect(
    runCodexAutomation(session, {
      ...input,
      model: { ...input.model, subscription: { authJson } },
    }),
  ).rejects.toThrow("run-only");
  expect(JSON.stringify(vi.mocked(session.materializeEntry).mock.calls)).not.toContain("real-access-token");
});

describe("capacity failures", () => {
  const authJson = JSON.stringify({
    tokens: {
      id_token: "id-token",
      access_token: "dtn_secret_access",
      refresh_token: runOnlyRefreshToken,
      account_id: "account",
    },
  });
  const subscriptionInput = {
    ...input,
    eventsPath: `${automationWorkspaceRoot}/.responder/harness-events-1.jsonl`,
    model: { ...input.model, subscription: { authJson } },
  };
  const threadId = "01a1cfe2-dde5-7401-99dc-70c8558e2218";
  const events = (...lines: unknown[]) => lines.map((line) => JSON.stringify(line)).join("\n");
  const started = { type: "thread.started", thread_id: threadId };
  const worked = { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Read the Sentry event." } };
  const atCapacity = { type: "turn.failed", error: { message: "Selected model is at capacity. Please try a different model." } };
  const finished = { type: "item.completed", item: { id: "item_1", type: "agent_message", text: "Posted the fix." } };
  // Symlink check, harness install, credential home, credential move.
  const setup = ["Process exited with code 0\n", "Process exited with code 0\n", "Process exited with code 0\n", "Process exited with code 0\n"];
  const sessionWith = (codexResults: string[]) => {
    const execCommand = vi.fn().mockResolvedValue("Process exited with code 0\n");
    for (const result of [...setup, ...codexResults]) execCommand.mockResolvedValueOnce(result);
    return {
      execCommand,
      materializeEntry: vi.fn().mockResolvedValue(undefined),
    } as unknown as DaytonaSandboxSession;
  };
  const codexCommands = (session: DaytonaSandboxSession) =>
    vi.mocked(session.execCommand).mock.calls.map(([args]) => args.cmd).filter((cmd) => cmd.includes("CODEX_HOME="));

  it("keeps the thread so it can resume", () => {
    expect(buildCodexAutomationCommand(subscriptionInput)).not.toContain("--ephemeral");
    expect(buildCodexAutomationCommand(input)).not.toContain("--ephemeral");
  });

  it("starts a broker run without the previous turn's thread, and keeps it when resuming", () => {
    const removeHome = `rm -rf '${automationWorkspaceRoot}/.responder/codex-home'`;
    expect(buildCodexAutomationCommand(input)).toContain(removeHome);
    expect(buildCodexAutomationCommand(input, undefined, threadId)).not.toContain(removeHome);
    expect(buildCodexAutomationCommand(subscriptionInput)).not.toContain(removeHome);
  });

  it("resumes a broker run when the model is at capacity", async () => {
    // Symlink check, harness install.
    const execCommand = vi.fn()
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce("Process exited with code 0\n")
      .mockResolvedValueOnce(`Process exited with code 1\nOutput:\n${events(started, worked, atCapacity)}\n`)
      .mockResolvedValueOnce(`Process exited with code 0\nOutput:\n${events(started, finished)}\n`);
    const session = { execCommand, materializeEntry: vi.fn().mockResolvedValue(undefined) } as unknown as DaytonaSandboxSession;

    const result = await runCodexAutomation(session, input, { capacityRetryDelaysMs: [0, 0] });

    expect(result.eventStream).toContain("Read the Sentry event.");
    expect(result.eventStream).toContain("Posted the fix.");
    const commands = codexCommands(session);
    expect(commands).toHaveLength(2);
    expect(commands[1]).toContain(`'resume' '${threadId}' '${codexCapacityResumePrompt}' < '/dev/null'`);
  });

  it("waits 30 s, then 60 s, before resuming", () => {
    expect(codexCapacityRetryDelaysMs).toEqual([30_000, 60_000]);
  });

  it("resumes the thread with a fixed prompt and prints only the new events", () => {
    const command = buildCodexAutomationCommand(subscriptionInput, undefined, threadId);
    expect(command).toContain(`'resume' '${threadId}' '${codexCapacityResumePrompt}' < '/dev/null'`);
    expect(command).toContain(`>> '${subscriptionInput.eventsPath}' || harness_status=$?`);
    expect(command).toContain(`tail -c +$((harness_offset + 1)) '${subscriptionInput.eventsPath}'`);
    expect(command).not.toContain("automation-prompt.txt' >");
    expect(() => buildCodexAutomationCommand(subscriptionInput, undefined, "x; rm -rf /"))
      .toThrow("Invalid Codex thread ID");
  });

  it("resumes the thread when the model is at capacity", async () => {
    const session = sessionWith([
      `Process exited with code 1\nOutput:\n${events(started, worked, atCapacity)}\n`,
      `Process exited with code 0\nOutput:\n${events(started, finished)}\n`,
    ]);

    const result = await runCodexAutomation(session, subscriptionInput, { capacityRetryDelaysMs: [0, 0] });

    expect(result.eventStream).toContain("Read the Sentry event.");
    expect(result.eventStream).toContain("Posted the fix.");
    const commands = codexCommands(session);
    expect(commands).toHaveLength(2);
    expect(commands[0]).not.toContain("resume");
    expect(commands[1]).toMatch(new RegExp(`resume'"'"' '"'"'${threadId}'"'"' `, "u"));
    expect(session.execCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ cmd: expect.stringContaining("rm -rf /home/daytona/.responder-subscription-auth") }),
    );
  });

  it("fails with the capacity error once the retries are used up", async () => {
    const failed = `Process exited with code 1\nOutput:\n${events(started, worked, atCapacity)}\n`;
    const session = sessionWith([failed, failed, failed]);

    const run = runCodexAutomation(session, subscriptionInput, { capacityRetryDelaysMs: [0, 0] });

    await expect(run).rejects.toThrow(
      /^Codex automation harness failed: Selected model is at capacity\. Please try a different model\.$/u,
    );
    await expect(run).rejects.not.toBeInstanceOf(AutomationSubscriptionRefusalError);
    expect(codexCommands(session)).toHaveLength(3);
  });

  it("names the resumed attempt's own failure instead of the earlier capacity error", async () => {
    const session = sessionWith([
      `Process exited with code 1\nOutput:\n${events(started, worked, atCapacity)}\n`,
      `Process exited with code 137\nOutput:\n${events(started)}\n`,
    ]);

    await expect(runCodexAutomation(session, subscriptionInput, { capacityRetryDelaysMs: [0, 0] }))
      .rejects.toThrow(/^Codex automation harness failed: Codex exited with code 137$/u);
    expect(codexCommands(session)).toHaveLength(2);
  });

  it("does not resume once the run has stopped", async () => {
    const session = sessionWith([`Process exited with code 1\nOutput:\n${events(started, worked, atCapacity)}\n`]);
    const stop = new AbortController();
    stop.abort(new Error("cancelled"));

    await expect(runCodexAutomation(session, { ...subscriptionInput, signal: stop.signal }, { capacityRetryDelaysMs: [60_000] }))
      .rejects.toThrow();
    expect(codexCommands(session)).toHaveLength(1);
    expect(session.execCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ cmd: expect.stringContaining("rm -rf /home/daytona/.responder-subscription-auth") }),
    );
  });

  it("does not resume after other failures", async () => {
    const disconnected = { type: "turn.failed", error: { message: "stream disconnected before completion" } };
    const session = sessionWith([`Process exited with code 1\nOutput:\n${events(started, disconnected)}\n`]);

    await expect(runCodexAutomation(session, subscriptionInput, { capacityRetryDelaysMs: [0, 0] }))
      .rejects.toThrow("stream disconnected before completion");
    expect(codexCommands(session)).toHaveLength(1);
  });
});
