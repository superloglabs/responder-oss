import { captureAnalyticsEvent } from "@responder/core/analytics";
import {
  getRuntimeRepositories,
  type RuntimeRepository,
} from "@responder/core/db/investigations";
import {
  getExecutableIssuePullRequest,
  markIssuePullRequestCreated,
  markIssuePullRequestStarted,
} from "@responder/core/db/pull-requests";
import {
  getExecutableSuggestionPullRequest,
  markSuggestionPullRequestCreated,
  markSuggestionPullRequestStarted,
} from "@responder/core/db/suggestion-pull-requests";
import { requireSandboxConfig, sandboxWorkspaceRoot } from "@responder/core/sandbox-config";
import type { RemediationJob } from "@responder/core/jobs";
import type { IssueRemediationSubmission } from "@responder/core/investigations/report";
import { refreshIssuePullRequestSlackMessages } from "@responder/core/integrations/slack-remediations";
import { createPullRequestFromSandbox } from "./github-pull-request.js";
import {
  checkoutRuntimeRepository,
  checkoutRuntimeRepositoryAtRef,
} from "./repositories.js";
import {
  prepareDaytonaPatchSandbox,
} from "./sandbox.js";
import {
  closeSandbox,
  configureSandbox,
  createSandboxClient,
  createSandboxSession,
} from "./sandbox-runtime.js";
import type { SandboxSession } from "./sandbox-session.js";
import { assertNoDaytonaSecretPlaceholders } from "./secret-safety.js";
import { agentUsageIsBillable, requireUsageAllowance } from "./agent-usage.js";
import { startSandboxMeter, type SandboxMeter } from "./sandbox-metering.js";
import { workspaceSandboxNetwork } from "./sandbox-network.js";

type CodeChangeRemediation = Extract<
  IssueRemediationSubmission,
  { type: "code_change" }
>;

interface SelectedProposedChange {
  base?: { branch: string; sha: string };
  diff: string;
  pullRequest?: { body: string; title: string };
  repository: RuntimeRepository;
}

export function selectProposedChange(
  remediation: IssueRemediationSubmission | undefined,
  targetRepository: string | undefined,
  repositories: RuntimeRepository[],
): SelectedProposedChange {
  if (remediation?.type !== "code_change") {
    throw new Error("The pull request does not have a proposed code diff");
  }

  let change: CodeChangeRemediation["changes"][number] | undefined;
  if (targetRepository) {
    change = remediation.changes.find(
      (candidate) => candidate.repository === targetRepository,
    );
    if (!change && remediation.changes.length === 1) {
      const onlyChange = remediation.changes[0];
      if (onlyChange?.repository === null) change = onlyChange;
    }
  } else if (remediation.changes.length === 1) {
    change = remediation.changes[0];
  }
  if (!change) {
    throw new Error("The pull request does not have one target repository diff");
  }

  const repositoryName = targetRepository ?? change.repository;
  const repository = repositoryName
    ? repositories.find((candidate) => candidate.fullName === repositoryName)
    : repositories.length === 1
      ? repositories[0]
      : undefined;
  if (!repository) {
    throw new Error("The proposed diff does not identify one attached repository");
  }
  if (change.repository && change.repository !== repository.fullName) {
    throw new Error("The proposed diff does not match the target repository");
  }
  return {
    ...(change.base ? { base: change.base } : {}),
    diff: change.diff,
    ...(change.pullRequest ? { pullRequest: change.pullRequest } : {}),
    repository,
  };
}

export function proposedPullRequestContent(
  remediation: CodeChangeRemediation,
  selected: SelectedProposedChange,
): { body: string; title: string } {
  return selected.pullRequest ?? {
    body: remediation.description,
    title: remediation.title,
  };
}

// Proposed diffs are written by the model, which often miscounts the lines in
// a hunk header, ends a hunk without trailing context, or adds outer context
// lines that are not in the file. It also retypes long lines, such as padded
// Markdown table rows, with a different amount of whitespace. `--recount` and
// `--unidiff-zero` relax only those header checks, `-C3` lets git drop outer
// context beyond three lines on each side, and `--ignore-whitespace` lets runs
// of whitespace differ in length when git looks for the context. Every removed
// line and the context nearest each change must still match the checked-out
// code apart from whitespace, and context lines keep the file's whitespace.
const gitApplyCommands = [
  "git apply --whitespace=nowarn",
  "git apply --whitespace=nowarn --recount",
  "git apply --whitespace=nowarn --recount --unidiff-zero",
  "git apply --whitespace=nowarn --recount --unidiff-zero -C3",
  "git apply --whitespace=nowarn --recount --unidiff-zero -C3 --ignore-whitespace",
] as const;

function commandSucceeded(output: string): boolean {
  return /(?:^|\n)Process exited with code 0(?:\n|$)/u.test(output);
}

export async function applyProposedDiff(
  session: SandboxSession,
  repositoryPath: string,
  diff: string,
): Promise<void> {
  assertNoDaytonaSecretPlaceholders(diff, "Proposed diff");
  const patchPath = `${sandboxWorkspaceRoot}/.responder/proposed.patch`;
  await session.materializeEntry({
    entry: { type: "file", content: `${diff.trim()}\n` },
    path: patchPath,
  });
  const output = await session.execCommand({
    // `git apply` changes nothing when it fails, so each attempt starts clean.
    cmd: gitApplyCommands
      .map((command) => `${command} ${patchPath}`)
      .join(" || "),
    maxOutputTokens: 2_000,
    workdir: repositoryPath,
  });
  if (!commandSucceeded(output)) {
    throw new Error("The proposed diff no longer applies cleanly");
  }
}

export async function runProposedRemediation(
  job: RemediationJob,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const suggestionJob = "suggestion" in job;
  const request = suggestionJob
    ? await getExecutableSuggestionPullRequest({
        agentConfigVersionId: job.config.id,
        investigationId: job.investigationId,
        organizationId: job.config.organizationId,
        requestId: job.remediationRequestId,
        suggestionId: job.suggestion.id,
      })
    : await getExecutableIssuePullRequest({
        agentConfigVersionId: job.config.id,
        investigationId: job.investigationId,
        issueId: job.issue.id,
        organizationId: job.config.organizationId,
        requestId: job.remediationRequestId,
      });
  const repositories = await getRuntimeRepositories(job.config.id);
  const selected = selectProposedChange(
    ("codeChange" in request ? request.codeChange : request.selectedRemediation) ??
      job.selectedRemediation,
    job.targetRepository,
    repositories,
  );

  const usageBillable = await agentUsageIsBillable(job.config.organizationId);
  if (usageBillable) await requireUsageAllowance(job.config.organizationId);

  if (suggestionJob) {
    await markSuggestionPullRequestStarted(request.requestId);
  } else {
    await markIssuePullRequestStarted(request.requestId);
    await refreshIssuePullRequestSlackMessages(request.requestId);
  }

  const config = requireSandboxConfig(environment);
  const sandboxName = `responder-remediation-${job.remediationRequestId}`;
  const client = createSandboxClient(config, {
    name: sandboxName,
    pauseOnExit: false,
  });
  let session: SandboxSession | null = null;
  let meter: SandboxMeter | null = null;

  try {
    session = await createSandboxSession(client, config, sandboxName);
    meter = startSandboxMeter({
      billable: usageBillable,
      organizationId: job.config.organizationId,
      snapshot: Boolean(config.sandboxSnapshotName),
      workload: "remediation",
      workloadId: job.remediationRequestId,
    });
    await configureSandbox(
      session,
      config,
      [],
      0,
      await workspaceSandboxNetwork(job.config.organizationId, environment),
    );
    await prepareDaytonaPatchSandbox(session);
    const checkout = selected.base
      ? await checkoutRuntimeRepositoryAtRef(
          session,
          job.config.id,
          selected.repository.fullName,
          selected.base,
        )
      : await checkoutRuntimeRepository(
          session,
          job.config.id,
          selected.repository.fullName,
        );
    await applyProposedDiff(session, checkout.path, selected.diff);

    const remediation =
      ("codeChange" in request ? request.codeChange : request.selectedRemediation) ??
      job.selectedRemediation;
    if (remediation?.type !== "code_change") {
      throw new Error("The pull request does not have a proposed code diff");
    }
    const pullRequest = proposedPullRequestContent(remediation, selected);
    const result = await createPullRequestFromSandbox(
      {
        baseBranch: checkout.branch,
        baseSha: checkout.sha,
        body: pullRequest.body,
        installationId: selected.repository.installationId,
        organizationId: job.config.organizationId,
        repository: selected.repository.fullName,
        repositoryPath: checkout.path,
        requestId: request.requestId,
        // This sandbox receives no workspace secrets. The exact stored diff is
        // scanned before application, so an unchanged placeholder fixture in a
        // touched file is safe and must not block publication.
        scanChangedFileContents: false,
        title: pullRequest.title,
        // Investigations answer alerts, tickets, and channel messages.
        untrustedTrigger: true,
        workspaceBaseSha: checkout.workspaceBaseSha,
      },
      session,
    );
    const createdInput = {
      requestId: request.requestId,
      repositoryFullName: selected.repository.fullName,
      branch: result.branch,
      pullRequestNumber: result.number,
      pullRequestUrl: result.url,
    };
    if (suggestionJob) {
      await markSuggestionPullRequestCreated(createdInput);
    } else {
      await markIssuePullRequestCreated(createdInput);
      await refreshIssuePullRequestSlackMessages(request.requestId);
    }
    await captureAnalyticsEvent({
      distinctId: `investigation:${job.investigationId}`,
      event: "pr opened",
      organizationId: job.config.organizationId,
      properties: {
        $process_person_profile: false,
        agent_config_version_id: job.config.id,
        investigation_id: job.investigationId,
        ...(suggestionJob
          ? { suggestion_id: job.suggestion.id }
          : { issue_id: job.issue.id }),
        pr_number: result.number,
        pr_url: result.url,
        repository: selected.repository.fullName,
      },
    });
    return result.url;
  } finally {
    if (session) {
      await closeSandbox(session, config, {
        investigationId: job.investigationId,
        organizationId: job.config.organizationId,
        requestId: job.remediationRequestId,
      });
    }
    await meter?.stop();
  }
}
