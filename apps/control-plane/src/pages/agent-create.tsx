import {
  CaretDownIcon,
  CaretDownIcon as ChevronDownIcon,
  CaretRightIcon,
  FloppyDiskIcon,
  MagnifyingGlassIcon as SearchIcon,
  PencilSimpleIcon,
  PlusIcon,
  GitBranchIcon as RepositoryIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  AGENT_PROMPT_MAX_LENGTH,
  defaultLinearIssueTemplate,
} from "@responder/core/agents/config";
import { Link, useMatch, useNavigate, useParams } from "react-router-dom";
import {
  type AgentDetail,
  type AgentConfiguration,
  type AgentOptions,
  type IntegrationSummary,
  createWorkspaceSecret,
  refreshGitHubAgentOptions,
  refreshSlackAgentOptions,
  refreshSentryAgentOptions,
  saveAgent,
  setAgentEnabled,
  slackChannelLabel,
} from "../agents-api";
import {
  defaultAgentContext,
  filterSlackSearchChannels,
  resolveSlackSearchContext,
} from "../agent-context-defaults";
import { AppShell } from "../components/app-shell";
import {
  AgentContextIntegrationControls as ContextIntegrationControls,
  AgentContextProviderMark as ProviderMark,
  AgentContextRow as ContextRow,
} from "../components/agent-context-controls";
import { AgentSettingsSkeleton, AgentSetupSkeleton } from "../components/screen-skeletons";
import {
  DatadogConnectionDialog,
} from "../components/datadog-site-dialog";
import { ClickStackConnectionDialog } from "../components/clickstack-connection-dialog";
import { GrafanaConnectionDialog } from "../components/grafana-connection-dialog";
import { AwsConnectionDialog } from "../components/aws-connection-dialog";
import { GcpConnectionDialog } from "../components/gcp-connection-dialog";
import { CustomMcpConnectionDialog } from "../components/custom-mcp-dialog";
import { UpstashConnectionDialog } from "../components/upstash-connection-dialog";
import { BraintrustConnectionDialog } from "../components/braintrust-connection-dialog";
import { LangfuseConnectionDialog } from "../components/langfuse-connection-dialog";
import { SupabaseConnectionDialog } from "../components/supabase-connection-dialog";
import { RailwayConnectionDialog } from "../components/railway-connection-dialog";
import { currentProjectSelectionState } from "../project-selection";
import {
  Dash0ConnectionDialog,
  Dash0WebhookSetupDialog,
} from "../components/dash0-connection-dialog";
import { ProviderGlyph } from "../components/icons";
import {
  contextCategoryDescriptions as CONTEXT_CATEGORY_DESCRIPTIONS,
  contextCategoryOrder as CONTEXT_CATEGORY_ORDER,
  contextProviderMetadata as CONTEXT_PROVIDER_METADATA,
  contextProviderSearchText,
  providerDisplayName,
} from "../components/provider-glyphs";
import { connectionErrorDetail } from "../connection-errors";
import {
  Alert,
  Button,
  Checkbox,
  IconButton,
  Panel,
  SegmentedControl,
  SelectField,
  Switch,
  TextAreaField,
} from "../design-system";
import { loadAgentEditorData, unsupportedAgentConfiguration } from "./agent-editor-data";
import { AgentRunHistory } from "../components/agent-run-history";
import "./agent-editor.css";
import { useDocumentTitle } from "../use-document-title";
import {
  draftForSessionStorage,
  restoreTriggerSelection,
  restoredSentryProjects,
  workspaceSecretRecordIdsForDraft,
  type CreateDraft,
  type OutputMode,
  type SavedCreateDraft,
  type Severity,
} from "./agent-create-draft";

const MULTI_ACCOUNT_CONTEXT_PROVIDERS = new Set<IntegrationSummary["id"]>([
  "aws",
  "gcp",
  "custom_mcp",
  "langfuse",
  "braintrust",
  "supabase",
  "dash0",
  "posthog",
  "grafana",
  "cloudflare",
  "railway",
]);

const EMPTY_OPTIONS: AgentOptions = {
  accounts: [],
  resources: [],
  repositories: [],
  secrets: [],
};

const DEFAULT_INSTRUCTIONS =
  "Investigate the root cause, assess severity and customer impact, then post a concise summary with evidence and recommended next steps. Use connected repositories and observability tools before proposing a fix.";
const DRAFT_STORAGE_KEY = "responder:new-agent-draft";
const DRAFT_STEP_STORAGE_KEY = "responder:new-agent-step";
const SEVERITY_OPTIONS: Array<{
  description: string;
  severity: Severity;
}> = [
  {
    severity: "SEV-1",
    description: "Critical outage or widespread customer impact.",
  },
  {
    severity: "SEV-2",
    description: "Significant degradation or limited customer impact.",
  },
  {
    severity: "SEV-3",
    description: "Minor impact with no immediate operational urgency.",
  },
];
const SEVERITIES = SEVERITY_OPTIONS.map(({ severity }) => severity);

function resourcesOfKind(
  options: AgentOptions,
  kind: AgentOptions["resources"][number]["kind"],
) {
  return options.resources.filter((resource) => resource.kind === kind);
}

function accountsFor(
  options: AgentOptions,
  provider: AgentOptions["accounts"][number]["provider"],
) {
  return options.accounts.filter((account) => account.provider === provider);
}

function storageKey(base: string, agentId: string | undefined): string {
  return agentId ? `${base}:${agentId}` : base;
}

function saveDraftToSessionStorage(
  key: string,
  draft: CreateDraft,
  options: AgentOptions,
): void {
  const persistedDraft = draftForSessionStorage(draft, options);
  window.sessionStorage.setItem(key, JSON.stringify(persistedDraft));
}

function readSavedDraft(key: string): SavedCreateDraft {
  try {
    const value = window.sessionStorage.getItem(key);
    return value ? (JSON.parse(value) as SavedCreateDraft) : {};
  } catch {
    return {};
  }
}

function draftFromConfiguration(
  options: AgentOptions,
  configuration: AgentConfiguration | null,
): Partial<CreateDraft> {
  if (!configuration) return {};

  const sentryTrigger =
    configuration.trigger.kind === "sentry_issue"
      ? configuration.trigger
      : null;
  const slackTrigger =
    configuration.trigger.kind === "slack_channel"
      ? configuration.trigger
      : null;
  const dash0Trigger =
    configuration.trigger.kind === "dash0_alert"
      ? configuration.trigger
      : null;
  const outputReporting =
    configuration.reporting.mode === "thread"
      ? null
      : configuration.reporting;
  const selectedRepository = options.repositories.find((repository) =>
    configuration.repositoryIds.includes(repository.id),
  );

  return {
    inputKind: sentryTrigger
      ? "sentry_issue"
      : dash0Trigger
        ? "dash0_alert"
        : "slack_channel",
    sentryAccountId: sentryTrigger?.integrationAccountId,
    sentryProjectResourceIds: sentryTrigger
      ? options.resources
          .filter(
            (resource) =>
              resource.kind === "sentry_project" &&
              resource.integrationAccountId === sentryTrigger.integrationAccountId &&
              sentryTrigger.projectIds.includes(resource.externalId),
          )
          .map((resource) => resource.id)
      : undefined,
    dash0AccountId: dash0Trigger?.integrationAccountId,
    slackInputResourceId: slackTrigger
      ? options.resources.find(
          (resource) =>
            resource.kind === "slack_channel" &&
            resource.integrationAccountId === slackTrigger.integrationAccountId &&
            resource.externalId === slackTrigger.channelId,
        )?.id
      : undefined,
    outputMode: configuration.reporting.mode === "thread"
      ? "thread"
      : "output_channel",
    outputChannelResourceId: outputReporting
      ? options.resources.find(
          (resource) =>
            resource.kind === "slack_channel" &&
            resource.integrationAccountId ===
              outputReporting.integrationAccountId &&
            resource.externalId === outputReporting.outputChannelId,
        )?.id
      : undefined,
    severities: outputReporting
      ? outputReporting.severities ?? [...SEVERITIES]
      : undefined,
    githubAccountId: selectedRepository?.integrationAccountId,
    repositoryIds: configuration.repositoryIds,
    prMode: configuration.prMode,
    contextAccountIds: configuration.contextAccountIds,
    contextResourceIds: configuration.contextResourceIds,
    workspaceSecretRecordIds: configuration.secretIds,
    initialTriageEnabled: configuration.initialTriageEnabled,
    createLinearTickets: configuration.createLinearTickets,
    linearIssueTemplate: configuration.linearIssueTemplate,
    instructions: configuration.instructions,
  };
}

function createInitialDraft(
  options: AgentOptions,
  saved: SavedCreateDraft,
  configuration: AgentConfiguration | null,
  isEditing: boolean,
): CreateDraft {
  const configured = draftFromConfiguration(options, configuration);
  const defaultContext = defaultAgentContext(options);
  const sentryAccounts = accountsFor(options, "sentry");
  const dash0Accounts = accountsFor(options, "dash0");
  const sentryProjects = resourcesOfKind(options, "sentry_project");
  const slackChannels = resourcesOfKind(options, "slack_channel");
  const vercelProjects = resourcesOfKind(options, "vercel_project");
  const contextResources = [...slackChannels, ...vercelProjects];
  const githubAccounts = accountsFor(options, "github");
  const firstSentryAccount =
    sentryAccounts.find((account) =>
      sentryProjects.some(
        (project) => project.integrationAccountId === account.id,
      ),
    ) ?? sentryAccounts[0];
  const projectsForAccount = sentryProjects.filter(
    (project) => project.integrationAccountId === firstSentryAccount?.id,
  );
  const repositoryIds =
    saved.repositoryIds?.filter((id) =>
      options.repositories.some((repository) => repository.id === id),
    ) ??
    configured.repositoryIds?.filter((id) =>
      options.repositories.some((repository) => repository.id === id),
    ) ??
    (isEditing ? defaultContext.repositoryIds : []);
  const configuredPrMode = saved.prMode ?? configured.prMode;
  const workspaceSecretRecordIds = workspaceSecretRecordIdsForDraft(
    options,
    saved,
    configured,
  );

  return {
    name: saved.name ?? configuration?.name ?? "",
    ...restoreTriggerSelection(saved, configured),
    sentryAccountId:
      sentryAccounts.some((account) => account.id === saved.sentryAccountId)
        ? saved.sentryAccountId!
        : sentryAccounts.some(
              (account) => account.id === configured.sentryAccountId,
            )
          ? configured.sentryAccountId!
        : firstSentryAccount?.id ?? "",
    sentryProjectResourceIds:
      saved.sentryProjectResourceIds?.filter((id) =>
        sentryProjects.some((project) => project.id === id),
      ) ??
      configured.sentryProjectResourceIds?.filter((id) =>
        sentryProjects.some((project) => project.id === id),
      ) ??
      projectsForAccount.slice(0, 1).map((project) => project.id),
    dash0AccountId:
      dash0Accounts.some((account) => account.id === saved.dash0AccountId)
        ? saved.dash0AccountId!
        : dash0Accounts.some(
              (account) => account.id === configured.dash0AccountId,
            )
          ? configured.dash0AccountId!
          : dash0Accounts[0]?.id ?? "",
    slackInputResourceId:
      slackChannels.some((channel) => channel.id === saved.slackInputResourceId)
        ? saved.slackInputResourceId!
        : slackChannels.some(
              (channel) => channel.id === configured.slackInputResourceId,
            )
          ? configured.slackInputResourceId!
        : slackChannels[0]?.id ?? "",
    outputChannelResourceId:
      slackChannels.some(
        (channel) => channel.id === saved.outputChannelResourceId,
      )
        ? saved.outputChannelResourceId!
        : slackChannels.some(
              (channel) => channel.id === configured.outputChannelResourceId,
            )
          ? configured.outputChannelResourceId!
        : slackChannels[0]?.id ?? "",
    severities:
      saved.postScope === "all"
        ? [...SEVERITIES]
        : saved.severities?.filter((severity) =>
              SEVERITIES.includes(severity),
            ) ??
          configured.severities?.filter((severity) =>
            SEVERITIES.includes(severity),
          ) ??
          [...SEVERITIES],
    githubAccountId:
      githubAccounts.some((account) => account.id === saved.githubAccountId)
        ? saved.githubAccountId!
        : githubAccounts.some(
              (account) => account.id === configured.githubAccountId,
            )
          ? configured.githubAccountId!
        : githubAccounts[0]?.id ?? "",
    repositoryIds,
    prMode:
      repositoryIds.length === 0
        ? "disabled"
        : configuredPrMode === "always"
          ? "always"
          : "manual",
    contextAccountIds:
      saved.contextAccountIds?.filter((id) =>
        options.accounts.some((account) => account.id === id),
      ) ??
      configured.contextAccountIds?.filter((id) =>
        options.accounts.some((account) => account.id === id),
      ) ??
      (isEditing ? defaultContext.contextAccountIds : []),
    contextResourceIds:
      saved.contextResourceIds?.filter((id) =>
        contextResources.some((resource) => resource.id === id),
      ) ??
      configured.contextResourceIds?.filter((id) =>
        contextResources.some((resource) => resource.id === id),
      ) ??
      (isEditing ? defaultContext.contextResourceIds : []),
    workspaceSecretRecordIds,
    initialTriageEnabled:
      saved.initialTriageEnabled ?? configured.initialTriageEnabled ?? false,
    createLinearTickets:
      saved.createLinearTickets ?? configured.createLinearTickets ?? false,
    linearIssueTemplate:
      saved.linearIssueTemplate ??
      configured.linearIssueTemplate ??
      defaultLinearIssueTemplate,
    instructions: saved.instructions ?? configured.instructions ?? DEFAULT_INSTRUCTIONS,
  };
}

function connectionNotice(): {
  tone: "error" | "success";
  message: string;
} | null {
  const search = new URLSearchParams(window.location.search);
  const provider = search.get("integration");
  const status = search.get("status");
  if (!provider || !status) return null;
  if (
    (provider === "supabase" || provider === "gcp") &&
    status === "select_project"
  ) return null;

  const name = providerDisplayName(provider);
  if (status === "connected") {
    if (provider === "slack") return null;
    return { tone: "success", message: `${name} connected. Continue setup.` };
  }
  return {
    tone: "error",
    message:
      search.get("reason") === "cancelled"
        ? `${name} connection was cancelled.`
        : search.get("reason") === "write_scopes"
          ? `${name} could not be connected. Choose read-only permissions on the consent screen.`
          : [`${name} could not be connected.`, connectionErrorDetail(search.get("reason"))].filter(Boolean).join(" "),
  };
}

function successfulConnectionReturn(provider: IntegrationSummary["id"]): boolean {
  const search = new URLSearchParams(window.location.search);
  return (
    search.get("integration") === provider &&
    search.get("status") === "connected"
  );
}

export function AgentCreatePage({ initialAgent }: { initialAgent?: AgentDetail } = {}) {
  const { agentId } = useParams();
  const navigate = useNavigate();
  const isEditing = Boolean(agentId);
  const draftStorageKey = storageKey(DRAFT_STORAGE_KEY, agentId);
  const stepStorageKey = storageKey(DRAFT_STEP_STORAGE_KEY, agentId);
  const returnTo = agentId ? `/agents/${agentId}/settings` : "/agents/new";
  // A saved agent opens on its run history; settings have their own URL.
  const settingsMatch = useMatch("/agents/:agentId/settings");
  const activeTab = !isEditing || settingsMatch ? "settings" : "history";
  const sentryJustConnected = successfulConnectionReturn("sentry");
  const slackJustConnected = successfulConnectionReturn("slack");
  const githubJustConnected = successfulConnectionReturn("github");
  const datadogJustConnected = successfulConnectionReturn("datadog");
  const dash0JustConnected = successfulConnectionReturn("dash0");
  const postHogJustConnected = successfulConnectionReturn("posthog");
  const grafanaJustConnected = successfulConnectionReturn("grafana");
  const cloudflareJustConnected = successfulConnectionReturn("cloudflare");
  const railwayJustConnected = successfulConnectionReturn("railway");
  const axiomJustConnected = successfulConnectionReturn("axiom");
  const upstashJustConnected = successfulConnectionReturn("upstash");
  const langfuseJustConnected = successfulConnectionReturn("langfuse");
  const braintrustJustConnected = successfulConnectionReturn("braintrust");
  const supabaseJustConnected = successfulConnectionReturn("supabase");
  const customMcpJustConnected = successfulConnectionReturn("custom_mcp");
  const clickStackJustConnected = successfulConnectionReturn("clickstack");
  const linearJustConnected = successfulConnectionReturn("linear");
  const vercelJustConnected = successfulConnectionReturn("vercel");
  const awsJustConnected = successfulConnectionReturn("aws");
  const gcpJustConnected = successfulConnectionReturn("gcp");
  const returnedIntegrationAccountId = new URLSearchParams(
    window.location.search,
  ).get("integration_account_id");
  const [options, setOptions] = useState<AgentOptions>(EMPTY_OPTIONS);
  const [integrations, setIntegrations] = useState<IntegrationSummary[]>([]);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [existingConfiguration, setExistingConfiguration] =
    useState<AgentConfiguration | null>(initialAgent?.configuration ?? null);
  const [draft, setDraft] = useState<CreateDraft | null>(() => initialAgent ? createInitialDraft(EMPTY_OPTIONS, {}, initialAgent.configuration, true) : null);
  const triggerPickerRef = useRef<HTMLDetailsElement>(null);
  const [agentDetail, setAgentDetail] = useState<AgentDetail | null>(initialAgent ?? null);
  const [updatingEnabled, setUpdatingEnabled] = useState(false);
  const [refreshingInput, setRefreshingInput] = useState(false);
  const [inputRefreshError, setInputRefreshError] = useState<string | null>(null);
  const [githubDialogOpen, setGithubDialogOpen] = useState(githubJustConnected);
  const [slackContextDialogOpen, setSlackContextDialogOpen] = useState(false);
  const [vercelDialogOpen, setVercelDialogOpen] = useState(vercelJustConnected);
  const [vercelAccountId, setVercelAccountId] = useState(
    returnedIntegrationAccountId ?? "",
  );
  const [secretDialogOpen, setSecretDialogOpen] = useState(false);
  const [linearDialogOpen, setLinearDialogOpen] = useState(linearJustConnected);
  const [linearAccountId, setLinearAccountId] = useState(
    linearJustConnected ? returnedIntegrationAccountId ?? "" : "",
  );
  const [repositoryQuery, setRepositoryQuery] = useState("");
  const [slackContextQuery, setSlackContextQuery] = useState("");
  const [integrationQuery, setIntegrationQuery] = useState("");
  const [connectionSettingsOpen, setConnectionSettingsOpen] = useState<
    AgentOptions["accounts"][number] | null
  >(null);
  const [loading, setLoading] = useState(!initialAgent);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [connectingProvider, setConnectingProvider] =
    useState<IntegrationSummary["id"] | null>(null);
  const [choosingDatadogSite, setChoosingDatadogSite] = useState(false);
  const [configuringCustomMcp, setConfiguringCustomMcp] = useState(false);
  const [connectingUpstash, setConnectingUpstash] = useState(false);
  const [connectingLangfuse, setConnectingLangfuse] = useState(false);
  const [connectingBraintrust, setConnectingBraintrust] = useState(false);
  const supabaseSelectionState = currentProjectSelectionState("supabase");
  const [connectingRailway, setConnectingRailway] = useState(false);
  const [connectingSupabase, setConnectingSupabase] = useState(
    Boolean(supabaseSelectionState),
  );
  const [connectingClickStack, setConnectingClickStack] = useState(false);
  const [connectingGrafana, setConnectingGrafana] = useState(false);
  const [connectingAws, setConnectingAws] = useState(false);
  const gcpSelectionState = currentProjectSelectionState("gcp");
  const [connectingGcp, setConnectingGcp] = useState(Boolean(gcpSelectionState));
  const [connectingDash0, setConnectingDash0] = useState(false);
  const [dash0WebhookAccountId, setDash0WebhookAccountId] = useState(
    dash0JustConnected ? returnedIntegrationAccountId ?? "" : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [refreshingGithubRepositories, setRefreshingGithubRepositories] =
    useState(false);
  const [githubRefreshError, setGithubRefreshError] = useState<string | null>(
    null,
  );
  const [refreshingSlackChannels, setRefreshingSlackChannels] = useState(false);
  const [slackRefreshError, setSlackRefreshError] = useState<string | null>(null);
  const [secretName, setSecretName] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [secretHosts, setSecretHosts] = useState("");
  const [creatingSecret, setCreatingSecret] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);
  const githubRefreshInFlight = useRef<Promise<void> | null>(null);
  const slackRefreshInFlight = useRef<Promise<void> | null>(null);
  const connectingProviderRef = useRef<IntegrationSummary["id"] | null>(null);
  const [notice, setNotice] = useState(connectionNotice);
  useDocumentTitle(isEditing ? agentDetail?.name ?? "Agent" : "Create agent");

  const refreshGithubRepositories = useCallback((): Promise<void> => {
    if (githubRefreshInFlight.current) return githubRefreshInFlight.current;

    setRefreshingGithubRepositories(true);
    setGithubRefreshError(null);
    const refresh = refreshGitHubAgentOptions()
      .then((freshOptions) => {
        const freshRepositoryIds = new Set(
          freshOptions.repositories.map((repository) => repository.id),
        );
        setOptions(freshOptions);
        setDraft((current) => {
          if (!current) return current;
          const repositoryIds = current.repositoryIds.filter((id) =>
            freshRepositoryIds.has(id),
          );
          return {
            ...current,
            repositoryIds,
            prMode: repositoryIds.length === 0 ? "disabled" : current.prMode,
          };
        });
      })
      .catch((caught: unknown) => {
        setGithubRefreshError(
          caught instanceof Error
            ? caught.message
            : "Unable to refresh GitHub repositories",
        );
      })
      .finally(() => {
        setRefreshingGithubRepositories(false);
        if (githubRefreshInFlight.current === refresh) {
          githubRefreshInFlight.current = null;
        }
      });
    githubRefreshInFlight.current = refresh;
    return refresh;
  }, []);

  useEffect(() => {
    if (
      !githubDialogOpen &&
      !linearDialogOpen &&
      !slackContextDialogOpen &&
      !vercelDialogOpen &&
      !connectionSettingsOpen &&
      !secretDialogOpen
    ) {
      return;
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setGithubDialogOpen(false);
        setLinearDialogOpen(false);
        setSlackContextDialogOpen(false);
        setVercelDialogOpen(false);
        setConnectionSettingsOpen(null);
        if (!creatingSecret) {
          setSecretDialogOpen(false);
          setSecretName("");
          setSecretValue("");
          setSecretHosts("");
          setSecretError(null);
        }
      }
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [
    creatingSecret,
    connectionSettingsOpen,
    githubDialogOpen,
    linearDialogOpen,
    secretDialogOpen,
    slackContextDialogOpen,
    vercelDialogOpen,
  ]);

  useEffect(() => {
    let cancelled = false;
    void loadAgentEditorData(agentId, initialAgent)
      .then(({ options: loadedOptions, integrations: loadedIntegrations, agent, settingsError: loadError }) => {
        if (cancelled) return;
        const loadedConfiguration = agent?.configuration ?? null;
        setSettingsError(loadError);
        setOptions(loadedOptions);
        setIntegrations(loadedIntegrations);
        setExistingConfiguration(loadedConfiguration);
        setAgentDetail(agent);
        const loadedDraft = createInitialDraft(
          loadedOptions,
          readSavedDraft(draftStorageKey),
          loadedConfiguration,
          isEditing,
        );
        const connectedSentry = accountsFor(loadedOptions, "sentry").find((account) => account.id === returnedIntegrationAccountId) ?? accountsFor(loadedOptions, "sentry")[0];
        if (sentryJustConnected && connectedSentry && loadedDraft.inputKind === "sentry_issue") {
          loadedDraft.sentryAccountId = connectedSentry.id;
          loadedDraft.sentryProjectResourceIds = restoredSentryProjects(loadedDraft.sentryProjectResourceIds, resourcesOfKind(loadedOptions, "sentry_project").filter((project) => project.integrationAccountId === connectedSentry.id).map((project) => project.id));
        }
        if (
          sentryJustConnected &&
          connectedSentry &&
          !loadedDraft.contextAccountIds.includes(connectedSentry.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedSentry.id);
        }
        const connectedSlackAccount = accountsFor(loadedOptions, "slack").find(
          (account) => account.slackContextAvailable,
        );
        const connectedSlackChannel = resourcesOfKind(
          loadedOptions,
          "slack_channel",
        ).find(
          (channel) =>
            channel.integrationAccountId === connectedSlackAccount?.id,
        );
        if (
          slackJustConnected &&
          connectedSlackChannel &&
          !loadedDraft.contextResourceIds.some((id) =>
            loadedOptions.resources.some(
              (resource) => resource.id === id && resource.kind === "slack_channel",
            ),
          )
        ) {
          loadedDraft.contextResourceIds.push(connectedSlackChannel.id);
        }
        const connectedGithubRepository = loadedOptions.repositories.find(
          (repository) =>
            !returnedIntegrationAccountId ||
            repository.integrationAccountId === returnedIntegrationAccountId,
        );
        if (
          githubJustConnected &&
          connectedGithubRepository &&
          loadedDraft.repositoryIds.length === 0
        ) {
          loadedDraft.repositoryIds.push(connectedGithubRepository.id);
          loadedDraft.prMode = "manual";
        }
        const connectedDatadog = accountsFor(
          loadedOptions,
          "datadog",
        )[0];
        if (
          datadogJustConnected &&
          connectedDatadog &&
          !loadedDraft.contextAccountIds.includes(connectedDatadog.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedDatadog.id);
        }
        const connectedDash0 = returnedIntegrationAccountId
          ? loadedOptions.accounts.find(
              (account) =>
                account.id === returnedIntegrationAccountId &&
                account.provider === "dash0",
            )
          : accountsFor(loadedOptions, "dash0")[0];
        if (
          dash0JustConnected &&
          connectedDash0 &&
          !loadedDraft.contextAccountIds.includes(connectedDash0.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedDash0.id);
          loadedDraft.dash0AccountId = connectedDash0.id;
          setDash0WebhookAccountId(connectedDash0.id);
        }
        const connectedPostHog = returnedIntegrationAccountId
          ? loadedOptions.accounts.find(
              (account) =>
                account.id === returnedIntegrationAccountId &&
                account.provider === "posthog",
            )
          : accountsFor(loadedOptions, "posthog")[0];
        if (
          postHogJustConnected &&
          connectedPostHog &&
          !loadedDraft.contextAccountIds.includes(connectedPostHog.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedPostHog.id);
        }
        const connectedGrafana = returnedIntegrationAccountId
          ? loadedOptions.accounts.find(
              (account) =>
                account.id === returnedIntegrationAccountId &&
                account.provider === "grafana",
            )
          : accountsFor(loadedOptions, "grafana")[0];
        if (
          grafanaJustConnected &&
          connectedGrafana &&
          !loadedDraft.contextAccountIds.includes(connectedGrafana.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedGrafana.id);
        }
        const connectedCloudflare = returnedIntegrationAccountId
          ? loadedOptions.accounts.find(
              (account) =>
                account.id === returnedIntegrationAccountId &&
                account.provider === "cloudflare",
            )
          : accountsFor(loadedOptions, "cloudflare")[0];
        if (
          cloudflareJustConnected &&
          connectedCloudflare &&
          !loadedDraft.contextAccountIds.includes(connectedCloudflare.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedCloudflare.id);
        }
        const connectedRailway = returnedIntegrationAccountId
          ? loadedOptions.accounts.find(
              (account) =>
                account.id === returnedIntegrationAccountId &&
                account.provider === "railway",
            )
          : accountsFor(loadedOptions, "railway")[0];
        if (
          railwayJustConnected &&
          connectedRailway &&
          !loadedDraft.contextAccountIds.includes(connectedRailway.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedRailway.id);
        }
        const connectedAxiom = accountsFor(loadedOptions, "axiom")[0];
        if (
          axiomJustConnected &&
          connectedAxiom &&
          !loadedDraft.contextAccountIds.includes(connectedAxiom.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedAxiom.id);
        }
        const connectedCustomMcpId = returnedIntegrationAccountId;
        if (
          customMcpJustConnected &&
          connectedCustomMcpId &&
          loadedOptions.accounts.some(
            (account) =>
              account.id === connectedCustomMcpId &&
              account.provider === "custom_mcp",
          ) &&
          !loadedDraft.contextAccountIds.includes(connectedCustomMcpId)
        ) {
          loadedDraft.contextAccountIds.push(connectedCustomMcpId);
        }
        const connectedUpstashId = new URLSearchParams(
          window.location.search,
        ).get("integration_account_id");
        if (
          upstashJustConnected &&
          connectedUpstashId &&
          loadedOptions.accounts.some(
            (account) =>
              account.id === connectedUpstashId &&
              account.provider === "upstash",
          ) &&
          !loadedDraft.contextAccountIds.includes(connectedUpstashId)
        ) {
          loadedDraft.contextAccountIds.push(connectedUpstashId);
        }
        if (
          langfuseJustConnected &&
          returnedIntegrationAccountId &&
          loadedOptions.accounts.some(
            (account) =>
              account.id === returnedIntegrationAccountId &&
              account.provider === "langfuse",
          ) &&
          !loadedDraft.contextAccountIds.includes(returnedIntegrationAccountId)
        ) {
          loadedDraft.contextAccountIds.push(returnedIntegrationAccountId);
        }
        if (
          braintrustJustConnected &&
          returnedIntegrationAccountId &&
          loadedOptions.accounts.some(
            (account) =>
              account.id === returnedIntegrationAccountId &&
              account.provider === "braintrust",
          ) &&
          !loadedDraft.contextAccountIds.includes(returnedIntegrationAccountId)
        ) {
          loadedDraft.contextAccountIds.push(returnedIntegrationAccountId);
        }
        if (
          supabaseJustConnected &&
          returnedIntegrationAccountId &&
          loadedOptions.accounts.some(
            (account) =>
              account.id === returnedIntegrationAccountId &&
              account.provider === "supabase",
          ) &&
          !loadedDraft.contextAccountIds.includes(returnedIntegrationAccountId)
        ) {
          loadedDraft.contextAccountIds.push(returnedIntegrationAccountId);
        }
        const connectedClickStack = accountsFor(
          loadedOptions,
          "clickstack",
        )[0];
        if (
          clickStackJustConnected &&
          connectedClickStack &&
          !loadedDraft.contextAccountIds.includes(connectedClickStack.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedClickStack.id);
        }
        const connectedLinear = accountsFor(loadedOptions, "linear")[0];
        if (
          linearJustConnected &&
          connectedLinear &&
          !loadedDraft.contextAccountIds.includes(connectedLinear.id)
        ) {
          loadedDraft.contextAccountIds.push(connectedLinear.id);
        }
        if (
          vercelJustConnected &&
          returnedIntegrationAccountId &&
          loadedOptions.accounts.some(
            (account) =>
              account.id === returnedIntegrationAccountId &&
              account.provider === "vercel",
          )
        ) {
          const firstConnectedProject = resourcesOfKind(
            loadedOptions,
            "vercel_project",
          ).find(
            (project) =>
              project.integrationAccountId === returnedIntegrationAccountId,
          );
          if (
            firstConnectedProject &&
            !loadedDraft.contextResourceIds.includes(firstConnectedProject.id)
          ) {
            loadedDraft.contextResourceIds.push(firstConnectedProject.id);
            if (
              !loadedDraft.contextAccountIds.includes(returnedIntegrationAccountId)
            ) {
              loadedDraft.contextAccountIds.push(returnedIntegrationAccountId);
            }
          }
          setVercelAccountId(returnedIntegrationAccountId);
          setVercelDialogOpen(true);
        }
        const connectedAwsId = returnedIntegrationAccountId;
        if (
          awsJustConnected &&
          connectedAwsId &&
          loadedOptions.accounts.some(
            (account) => account.id === connectedAwsId && account.provider === "aws",
          ) &&
          !loadedDraft.contextAccountIds.includes(connectedAwsId)
        ) {
          loadedDraft.contextAccountIds.push(connectedAwsId);
        }
        const connectedGcpId = returnedIntegrationAccountId;
        if (
          gcpJustConnected &&
          connectedGcpId &&
          loadedOptions.accounts.some(
            (account) => account.id === connectedGcpId && account.provider === "gcp",
          ) &&
          !loadedDraft.contextAccountIds.includes(connectedGcpId)
        ) {
          loadedDraft.contextAccountIds.push(connectedGcpId);
        }
        setDraft(loadedDraft);
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load agent setup",
          );
        }
      })
      .finally(() => {
        if (!cancelled) { setLoading(false); setSettingsLoading(false); }
      });
    return () => {
      cancelled = true;
    };
  }, [
    initialAgent,
    agentId,
    axiomJustConnected,
    awsJustConnected,
    gcpJustConnected,
    clickStackJustConnected,
    customMcpJustConnected,
    datadogJustConnected,
    dash0JustConnected,
    postHogJustConnected,
    grafanaJustConnected,
    cloudflareJustConnected,
    railwayJustConnected,
    draftStorageKey,
    githubJustConnected,
    isEditing,
    upstashJustConnected,
    langfuseJustConnected,
    braintrustJustConnected,
    supabaseJustConnected,
    linearJustConnected,
    returnedIntegrationAccountId,
    sentryJustConnected,
    slackJustConnected,
    vercelJustConnected,
  ]);

  useEffect(() => {
    function closeTriggerPicker(event: PointerEvent | KeyboardEvent) {
      const picker = triggerPickerRef.current;
      if (!picker?.open) return;
      if ((event instanceof KeyboardEvent && event.key === "Escape") || (event instanceof PointerEvent && event.target instanceof Node && !picker.contains(event.target))) picker.open = false;
    }
    document.addEventListener("pointerdown", closeTriggerPicker);
    document.addEventListener("keydown", closeTriggerPicker);
    return () => { document.removeEventListener("pointerdown", closeTriggerPicker); document.removeEventListener("keydown", closeTriggerPicker); };
  }, []);

  useEffect(() => {
    if (!draft || settingsLoading || settingsError || unsupportedAgentConfiguration(existingConfiguration)) return;
    saveDraftToSessionStorage(draftStorageKey, draft, options);
  }, [draft, draftStorageKey, options, settingsLoading, settingsError, existingConfiguration]);

  useEffect(() => {
    if (!githubJustConnected || loading) return;
    void refreshGithubRepositories();
  }, [githubJustConnected, loading, refreshGithubRepositories]);

  const sentryAccounts = useMemo(
    () => accountsFor(options, "sentry"),
    [options],
  );
  const awsAccounts = useMemo(
    () => accountsFor(options, "aws"),
    [options],
  );
  const gcpAccounts = useMemo(
    () => accountsFor(options, "gcp"),
    [options],
  );
  const datadogAccounts = useMemo(
    () => accountsFor(options, "datadog"),
    [options],
  );
  const dash0Accounts = useMemo(
    () => accountsFor(options, "dash0"),
    [options],
  );
  const postHogAccounts = useMemo(
    () => accountsFor(options, "posthog"),
    [options],
  );
  const grafanaAccounts = useMemo(
    () => accountsFor(options, "grafana"),
    [options],
  );
  const cloudflareAccounts = useMemo(
    () => accountsFor(options, "cloudflare"),
    [options],
  );
  const railwayAccounts = useMemo(
    () => accountsFor(options, "railway"),
    [options],
  );
  const axiomAccounts = useMemo(
    () => accountsFor(options, "axiom"),
    [options],
  );
  const customMcpAccounts = useMemo(
    () => accountsFor(options, "custom_mcp"),
    [options],
  );
  const upstashAccounts = useMemo(
    () => accountsFor(options, "upstash"),
    [options],
  );
  const langfuseAccounts = useMemo(
    () => accountsFor(options, "langfuse"),
    [options],
  );
  const braintrustAccounts = useMemo(
    () => accountsFor(options, "braintrust"),
    [options],
  );
  const supabaseAccounts = useMemo(
    () => accountsFor(options, "supabase"),
    [options],
  );
  const clickStackAccounts = useMemo(
    () => accountsFor(options, "clickstack"),
    [options],
  );
  const linearAccounts = useMemo(
    () => accountsFor(options, "linear"),
    [options],
  );
  const vercelAccounts = useMemo(
    () => accountsFor(options, "vercel"),
    [options],
  );
  const githubAccounts = useMemo(
    () => accountsFor(options, "github"),
    [options],
  );
  const slackSearchContext = useMemo(
    () => resolveSlackSearchContext(options),
    [options],
  );
  const slackAccounts = slackSearchContext.connectedAccounts;
  const searchableSlackAccounts = slackSearchContext.searchableAccounts;
  const searchableSlackChannels = slackSearchContext.searchableChannels;
  const filteredSlackContextChannels = filterSlackSearchChannels(
    searchableSlackChannels,
    slackContextQuery,
  );
  const slackSearchReconnectRequired = slackSearchContext.reconnectRequired;
  const sentryProjects = useMemo(
    () => resourcesOfKind(options, "sentry_project"),
    [options],
  );
  const slackChannels = useMemo(
    () => resourcesOfKind(options, "slack_channel"),
    [options],
  );
  const vercelProjects = useMemo(
    () => resourcesOfKind(options, "vercel_project"),
    [options],
  );

  if (!loading && !draft) {
    return <AppShell redesigned active="agents" density="create"><section className="emptyState"><h1>Unable to load agent</h1><p>{error ?? "Try again in a moment."}</p><Button onClick={() => window.location.reload()} variant="secondary">Retry</Button><Link to="/agents">Back to agents</Link></section></AppShell>;
  }
  if (loading || !draft) {
    return (
      <AppShell redesigned active="agents" density="create">
        <AgentSetupSkeleton />
      </AppShell>
    );
  }
  const currentDraft = draft;

  const selectedSentryProjects = sentryProjects.filter(
    (project) =>
      project.integrationAccountId === draft.sentryAccountId &&
      draft.sentryProjectResourceIds.includes(project.id),
  );
  const selectedSlackInput = slackChannels.find(
    (channel) => channel.id === draft.slackInputResourceId,
  );
  const selectedOutputChannel = slackChannels.find(
    (channel) => channel.id === draft.outputChannelResourceId,
  );
  const slackConnected = slackAccounts.length > 0;
  const effectiveOutputMode: OutputMode = draft.inputKind === "slack_channel"
      ? draft.outputMode
      : "output_channel";
  const activeSentryAccount =
    sentryAccounts.find((account) => account.id === draft.sentryAccountId) ??
    sentryAccounts[0];
  const activeDash0Account =
    dash0Accounts.find((account) => account.id === draft.dash0AccountId) ??
    dash0Accounts[0];
  const activeGithubAccount =
    githubAccounts.find((account) => account.id === draft.githubAccountId) ??
    githubAccounts[0];
  const activeLinearAccount =
    linearAccounts.find((account) => account.id === linearAccountId) ??
    linearAccounts[0];
  const selectedVercelProjects = vercelProjects.filter((project) =>
    draft.contextResourceIds.includes(project.id),
  );
  const activeVercelAccount =
    vercelAccounts.find((account) => account.id === vercelAccountId) ??
    vercelAccounts.find((account) =>
      selectedVercelProjects.some(
        (project) => project.integrationAccountId === account.id,
      ),
    ) ??
    vercelAccounts[0];
  const activeVercelProjects = vercelProjects.filter(
    (project) =>
      project.integrationAccountId === activeVercelAccount?.id,
  );
  const githubRepositories = options.repositories.filter(
    (repository) =>
      repository.integrationAccountId === activeGithubAccount?.id,
  );
  const filteredGithubRepositories = githubRepositories.filter((repository) =>
    repository.fullName
      .toLocaleLowerCase()
      .includes(repositoryQuery.trim().toLocaleLowerCase()),
  );
  const inputRequirement =
    draft.inputKind === "sentry_issue" && selectedSentryProjects.length === 0
      ? "Connect Sentry and choose at least one project."
      : draft.inputKind === "dash0_alert" && !activeDash0Account
        ? "Connect Dash0 and choose an account."
      : draft.inputKind === "slack_channel" && !selectedSlackInput
        ? "Connect Slack and choose an alert channel."
        : null;
  const outputRequirement =
    effectiveOutputMode === "output_channel" && !selectedOutputChannel
      ? "Connect Slack and choose an output channel."
      : effectiveOutputMode === "output_channel" &&
          draft.severities.length === 0
        ? "Choose at least one severity."
        : null;
  const promptRequirement = !draft.instructions.trim()
    ? "Add an agent prompt."
    : null;
  const selectedLinearContext = options.accounts.some(
    (account) =>
      account.provider === "linear" &&
      draft.contextAccountIds.includes(account.id),
  );
  const contextRequirement =
    draft.prMode !== "disabled" && draft.repositoryIds.length === 0
      ? "Choose at least one repository for pull request fixes."
      : draft.createLinearTickets && !selectedLinearContext
        ? "Add a Linear connection to create tickets."
      : draft.createLinearTickets && !draft.linearIssueTemplate.trim()
        ? "Add a Linear issue description template."
      : null;
  const unsupportedReason = unsupportedAgentConfiguration(existingConfiguration);
  const missingRequirement = (settingsLoading ? "Loading agent settings…" : null) ?? settingsError ?? unsupportedReason ?? inputRequirement ?? outputRequirement ?? contextRequirement ?? promptRequirement;

  function updateDraft(update: Partial<CreateDraft>) {
    setDraft((current) => (current ? { ...current, ...update } : current));
    setError(null);
    setNotice(null);
  }

  function refreshSlackChannels(): Promise<void> {
    if (slackRefreshInFlight.current) return slackRefreshInFlight.current;

    setRefreshingSlackChannels(true);
    setSlackRefreshError(null);
    const refresh = refreshSlackAgentOptions()
      .then((freshOptions) => {
        const freshChannels = resourcesOfKind(freshOptions, "slack_channel");
        const freshChannelIds = new Set(
          freshChannels.map((channel) => channel.id),
        );
        setOptions(freshOptions);
        setDraft((current) => {
          if (!current) return current;
          return {
            ...current,
            slackInputResourceId: freshChannelIds.has(
              current.slackInputResourceId,
            )
              ? current.slackInputResourceId
              : freshChannels[0]?.id ?? "",
            outputChannelResourceId: freshChannelIds.has(
              current.outputChannelResourceId,
            )
              ? current.outputChannelResourceId
              : freshChannels[0]?.id ?? "",
            contextResourceIds: current.contextResourceIds.filter(
              (id) =>
                !slackChannels.some((channel) => channel.id === id) ||
                freshChannelIds.has(id),
            ),
          };
        });
      })
      .catch((caught: unknown) => {
        setSlackRefreshError(
          caught instanceof Error
            ? caught.message
            : "Unable to refresh Slack channels",
        );
      })
      .finally(() => {
        setRefreshingSlackChannels(false);
        if (slackRefreshInFlight.current === refresh) {
          slackRefreshInFlight.current = null;
        }
      });
    slackRefreshInFlight.current = refresh;
    return refresh;
  }

  async function refreshInputResources() {
    setRefreshingInput(true);
    setInputRefreshError(null);
    try { setOptions(await refreshSentryAgentOptions(currentDraft.sentryAccountId)); }
    catch (caught) { setInputRefreshError(caught instanceof Error ? caught.message : "Couldn’t load projects"); }
    finally { setRefreshingInput(false); }
  }

  function openGithubDialog() {
    setGithubDialogOpen(true);
    void refreshGithubRepositories();
  }

  function integrationFor(provider: IntegrationSummary["id"]) {
    return integrations.find((integration) => integration.id === provider);
  }

  function connect(provider: IntegrationSummary["id"]) {
    if (connectingProviderRef.current) return;

    const integration = integrationFor(provider);
    const connectionUrl = integration?.state === "connected"
      ? integration.configurationUrl ?? integration.connectUrl
      : integration?.connectUrl;
    if (!integration || !connectionUrl) {
      setError(
        integration?.state === "coming_soon"
          ? `${integration.name} connection support is coming soon.`
          : `${integration?.name ?? provider} is not configured for this deployment.`,
      );
      return;
    }
    if (
      provider === "aws" ||
      provider === "gcp" ||
      provider === "datadog" ||
      provider === "dash0" ||
      provider === "grafana" ||
      provider === "clickstack" ||
      provider === "upstash" ||
      provider === "langfuse" ||
      provider === "braintrust" ||
      provider === "supabase" ||
      provider === "railway"
    ) {
      saveDraftToSessionStorage(draftStorageKey, currentDraft, options);
      if (provider === "aws") setConnectingAws(true);
      else if (provider === "gcp") setConnectingGcp(true);
      else if (provider === "datadog") setChoosingDatadogSite(true);
      else if (provider === "dash0") setConnectingDash0(true);
      else if (provider === "clickstack") setConnectingClickStack(true);
      else if (provider === "grafana") setConnectingGrafana(true);
      else if (provider === "langfuse") setConnectingLangfuse(true);
      else if (provider === "braintrust") setConnectingBraintrust(true);
      else if (provider === "supabase") setConnectingSupabase(true);
      else if (provider === "railway") setConnectingRailway(true);
      else setConnectingUpstash(true);
      return;
    }
    if (provider === "custom_mcp") {
      saveDraftToSessionStorage(draftStorageKey, currentDraft, options);
      setConfiguringCustomMcp(true);
      return;
    }
    connectingProviderRef.current = provider;
    setConnectingProvider(provider);
    saveDraftToSessionStorage(draftStorageKey, currentDraft, options);
    const separator = connectionUrl.includes("?") ? "&" : "?";
    const params = new URLSearchParams({ returnTo });
    window.location.assign(`${connectionUrl}${separator}${params}`);
  }

  function toggleContextAccount(accountId: string) {
    const removing = currentDraft.contextAccountIds.includes(accountId);
    const isLinear = options.accounts.some(
      (account) => account.id === accountId && account.provider === "linear",
    );
    updateDraft({
      contextAccountIds: removing
        ? currentDraft.contextAccountIds.filter((id) => id !== accountId)
        : [...currentDraft.contextAccountIds, accountId],
      ...(removing && isLinear ? { createLinearTickets: false } : {}),
    });
  }

  function toggleSlackContextResource(resourceId: string) {
    const resource = slackChannels.find((channel) => channel.id === resourceId);
    if (!resource) return;
    const selected = currentDraft.contextResourceIds.includes(resourceId);
    updateDraft({
      contextResourceIds: selected
        ? currentDraft.contextResourceIds.filter((id) => id !== resourceId)
        : [
            ...currentDraft.contextResourceIds.filter((id) => {
              const channel = slackChannels.find((item) => item.id === id);
              return (
                !channel ||
                channel.integrationAccountId === resource.integrationAccountId
              );
            }),
            resourceId,
          ],
    });
  }

  function toggleVercelProject(resourceId: string) {
    const resource = vercelProjects.find(
      (project) => project.id === resourceId,
    );
    if (!resource) return;

    const selected = currentDraft.contextResourceIds.includes(resourceId);
    const contextResourceIds = selected
      ? currentDraft.contextResourceIds.filter((id) => id !== resourceId)
      : [...currentDraft.contextResourceIds, resourceId];
    const selectedAccountIds = new Set(
      vercelProjects
        .filter((project) => contextResourceIds.includes(project.id))
        .map((project) => project.integrationAccountId),
    );

    updateDraft({
      contextResourceIds,
      contextAccountIds: [
        ...currentDraft.contextAccountIds.filter(
          (id) =>
            !vercelAccounts.some((account) => account.id === id) ||
            selectedAccountIds.has(id),
        ),
        ...[...selectedAccountIds].filter(
          (id) => !currentDraft.contextAccountIds.includes(id),
        ),
      ],
    });
  }

  function toggleSlackContextIntegration() {
    const selectedSlackIds = new Set(
      slackChannels
        .filter((channel) => currentDraft.contextResourceIds.includes(channel.id))
        .map((channel) => channel.id),
    );
    if (selectedSlackIds.size > 0) {
      updateDraft({
        contextResourceIds: currentDraft.contextResourceIds.filter(
          (id) => !selectedSlackIds.has(id),
        ),
      });
      return;
    }
    const firstAccount = searchableSlackAccounts[0];
    const firstChannel = searchableSlackChannels.find(
      (channel) => channel.integrationAccountId === firstAccount?.id,
    );
    if (!firstChannel) {
      setSlackContextDialogOpen(true);
      if (!slackSearchReconnectRequired) {
        void refreshSlackChannels();
      }
      return;
    }
    updateDraft({
      contextResourceIds: [...currentDraft.contextResourceIds, firstChannel.id],
    });
  }

  function toggleVercelContextIntegration() {
    const selectedVercelIds = new Set(
      vercelProjects
        .filter((project) => currentDraft.contextResourceIds.includes(project.id))
        .map((project) => project.id),
    );
    if (selectedVercelIds.size > 0) {
      const vercelAccountIds = new Set(vercelAccounts.map((account) => account.id));
      updateDraft({
        contextAccountIds: currentDraft.contextAccountIds.filter(
          (id) => !vercelAccountIds.has(id),
        ),
        contextResourceIds: currentDraft.contextResourceIds.filter(
          (id) => !selectedVercelIds.has(id),
        ),
      });
      return;
    }

    const firstProject = vercelProjects[0];
    if (!firstProject) {
      setVercelDialogOpen(true);
      return;
    }
    setVercelAccountId(firstProject.integrationAccountId);
    updateDraft({
      contextAccountIds: currentDraft.contextAccountIds.includes(
        firstProject.integrationAccountId,
      )
        ? currentDraft.contextAccountIds
        : [...currentDraft.contextAccountIds, firstProject.integrationAccountId],
      contextResourceIds: [...currentDraft.contextResourceIds, firstProject.id],
    });
  }

  function toggleSecret(secretId: string) {
    updateDraft({
      workspaceSecretRecordIds:
        currentDraft.workspaceSecretRecordIds.includes(secretId)
          ? currentDraft.workspaceSecretRecordIds.filter(
              (id) => id !== secretId,
            )
          : [...currentDraft.workspaceSecretRecordIds, secretId],
    });
  }

  function closeSecretDialog() {
    if (creatingSecret) return;
    setSecretDialogOpen(false);
    setSecretName("");
    setSecretValue("");
    setSecretHosts("");
    setSecretError(null);
  }

  async function storeSecret() {
    const allowedHosts = [
      ...new Set(
        secretHosts
          .split(/[\s,]+/u)
          .map((host) => host.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    if (!secretName.trim() || !secretValue || allowedHosts.length === 0) {
      setSecretError("Add a name, value, and at least one allowed host.");
      return;
    }

    setCreatingSecret(true);
    setSecretError(null);
    try {
      const secret = await createWorkspaceSecret({
        name: secretName.trim().toUpperCase(),
        value: secretValue,
        allowedHosts,
      });
      setOptions((current) => ({
        ...current,
        secrets: [...current.secrets, secret].sort((left, right) =>
          left.name.localeCompare(right.name),
        ),
      }));
      setDraft((current) =>
        current
          ? {
              ...current,
              workspaceSecretRecordIds:
                current.workspaceSecretRecordIds.includes(secret.id)
                  ? current.workspaceSecretRecordIds
                  : [...current.workspaceSecretRecordIds, secret.id],
            }
          : current,
      );
      setSecretName("");
      setSecretValue("");
      setSecretHosts("");
      setSecretDialogOpen(false);
    } catch (caught) {
      setSecretError(
        caught instanceof Error ? caught.message : "Unable to store secret",
      );
    } finally {
      setCreatingSecret(false);
    }
  }

  async function saveConfiguration() {
    if (saving) return;
    if (missingRequirement) {
      setError(missingRequirement);
      return;
    }

    const trigger =
      currentDraft.inputKind === "sentry_issue"
        ? {
            kind: "sentry_issue" as const,
            integrationAccountId: activeSentryAccount!.id,
            projectIds: selectedSentryProjects.map(
              (project) => project.externalId,
            ),
          }
        : currentDraft.inputKind === "dash0_alert"
          ? {
              kind: "dash0_alert" as const,
              integrationAccountId: activeDash0Account!.id,
            }
          : {
            kind: "slack_channel" as const,
            integrationAccountId: selectedSlackInput!.integrationAccountId,
            channelId: selectedSlackInput!.externalId,
          };
    const reporting =
      effectiveOutputMode === "thread"
        ? ({ mode: "thread" } as const)
        : {
            mode: "output_channel" as const,
            integrationAccountId:
              selectedOutputChannel!.integrationAccountId,
            outputChannelId: selectedOutputChannel!.externalId,
            severities: currentDraft.severities,
          };
    const inputLabel =
      trigger.kind === "sentry_issue"
        ? "Sentry error"
        : trigger.kind === "dash0_alert"
          ? "Dash0 alert"
          : slackChannelLabel(selectedSlackInput!.displayName);
    const configuration: AgentConfiguration = {
      name: currentDraft.name?.trim() || existingConfiguration?.name || `${inputLabel} responder`,
      description:
        existingConfiguration?.description ??
        (trigger.kind === "sentry_issue"
          ? "Investigates new and regressed errors and reports actionable findings."
          : trigger.kind === "dash0_alert"
            ? "Investigates ongoing failed checks from Dash0 and reports actionable findings."
            : `Investigates alerts posted in ${slackChannelLabel(selectedSlackInput!.displayName)}.`),
      model: existingConfiguration?.model ?? "instance/default",
      instructions: currentDraft.instructions.trim(),
      enabled: existingConfiguration?.enabled ?? true,
      prMode: currentDraft.prMode,
      repositoryIds: currentDraft.repositoryIds,
      contextAccountIds: currentDraft.contextAccountIds,
      contextResourceIds: currentDraft.contextResourceIds,
      secretIds: currentDraft.workspaceSecretRecordIds,
      initialTriageEnabled: currentDraft.initialTriageEnabled,
      createLinearTickets: currentDraft.createLinearTickets,
      linearIssueTemplate: currentDraft.linearIssueTemplate.trim(),
      trigger,
      reporting,
    };

    setSaving(true);
    setError(null);
    try {
      const savedAgentId = await saveAgent(agentId, configuration);
      window.sessionStorage.removeItem(draftStorageKey);
      window.sessionStorage.removeItem(stepStorageKey);
      if (isEditing) {
        setExistingConfiguration(configuration);
        setAgentDetail((current) => current ? { ...current, name: configuration.name, description: configuration.description, enabled: configuration.enabled, configuration } : current);
        setNotice({ tone: "success", message: "Agent settings saved." });
      } else navigate(`/agents/${savedAgentId}`);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : isEditing
            ? "Unable to save agent"
            : "Unable to create agent",
      );
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    // Saving is explicit; Enter in a picker or text input never creates an agent.
    event.preventDefault();
  }

  const sentryConnected = sentryAccounts.length > 0;
  const outputChannelSelected = effectiveOutputMode === "output_channel";
  const vercelContextConnected = selectedVercelProjects.length > 0;
  const selectedSlackContextChannels = slackChannels.filter((channel) =>
    draft.contextResourceIds.includes(channel.id),
  );
  const selectedWorkspaceSecrets = options.secrets.filter((secret) =>
    draft.workspaceSecretRecordIds.includes(secret.id),
  );
  const connectedContextCount =
    Number(draft.repositoryIds.length > 0) +
    sentryAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    Number(selectedSlackContextChannels.length > 0) +
    datadogAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    dash0Accounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    postHogAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    grafanaAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    cloudflareAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    railwayAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    axiomAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    upstashAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    langfuseAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    braintrustAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    supabaseAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    Number(vercelContextConnected) +
    customMcpAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    awsAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    gcpAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    clickStackAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length +
    linearAccounts.filter((account) =>
      draft.contextAccountIds.includes(account.id),
    ).length;
  const normalizedIntegrationQuery = integrationQuery.trim().toLocaleLowerCase();
  const visibleContextIntegrations = integrations.filter((integration) => {
    if (
      integration.accountCount > 0 &&
      integration.id !== "sentry" &&
      integration.id !== "slack" &&
      !MULTI_ACCOUNT_CONTEXT_PROVIDERS.has(integration.id)
    ) {
      return false;
    }
    const searchText = contextProviderSearchText(
      integration.id,
      integration.name,
      integration.description,
    );
    return searchText !== null && searchText
      .toLocaleLowerCase()
      .includes(normalizedIntegrationQuery);
  });
  const supabaseConnectUrl = integrationFor("supabase")?.connectUrl ?? "";

  return (
    <AppShell redesigned active="agents" density="create">
      <DatadogConnectionDialog
        connectUrl={integrationFor("datadog")?.connectUrl ?? ""}
        onCancel={() => setChoosingDatadogSite(false)}
        open={choosingDatadogSite}
        returnTo={returnTo}
      />
      <Dash0ConnectionDialog
        connectUrl={integrationFor("dash0")?.connectUrl ?? ""}
        onCancel={() => setConnectingDash0(false)}
        open={connectingDash0}
        returnTo={returnTo}
      />
      <Dash0WebhookSetupDialog
        accountId={dash0WebhookAccountId}
        onClose={() => setDash0WebhookAccountId("")}
        open={Boolean(dash0WebhookAccountId)}
      />
      <CustomMcpConnectionDialog
        connectUrl={integrationFor("custom_mcp")?.connectUrl ?? ""}
        onCancel={() => setConfiguringCustomMcp(false)}
        open={configuringCustomMcp}
        returnTo={returnTo}
      />
      <UpstashConnectionDialog
        connectUrl={integrationFor("upstash")?.connectUrl ?? ""}
        onCancel={() => setConnectingUpstash(false)}
        open={connectingUpstash}
        returnTo={returnTo}
      />
      <LangfuseConnectionDialog
        connectUrl={integrationFor("langfuse")?.connectUrl ?? ""}
        onCancel={() => setConnectingLangfuse(false)}
        open={connectingLangfuse}
        returnTo={returnTo}
      />
      <BraintrustConnectionDialog
        connectUrl={integrationFor("braintrust")?.connectUrl ?? ""}
        onCancel={() => setConnectingBraintrust(false)}
        open={connectingBraintrust}
        returnTo={returnTo}
      />
      <SupabaseConnectionDialog
        connectUrl={supabaseConnectUrl}
        onCancel={() => setConnectingSupabase(false)}
        open={connectingSupabase && Boolean(supabaseConnectUrl)}
        returnTo={returnTo}
        selectionState={supabaseSelectionState}
      />
      <RailwayConnectionDialog
        connectUrl={integrationFor("railway")?.connectUrl ?? ""}
        onCancel={() => setConnectingRailway(false)}
        open={connectingRailway}
        returnTo={returnTo}
      />
      <ClickStackConnectionDialog
        connectUrl={integrationFor("clickstack")?.connectUrl ?? ""}
        onCancel={() => setConnectingClickStack(false)}
        open={connectingClickStack}
        returnTo={returnTo}
      />
      <GrafanaConnectionDialog
        connectUrl={integrationFor("grafana")?.connectUrl ?? ""}
        onCancel={() => setConnectingGrafana(false)}
        open={connectingGrafana}
        returnTo={returnTo}
      />
      <AwsConnectionDialog
        connectUrl={integrationFor("aws")?.connectUrl ?? ""}
        onCancel={() => setConnectingAws(false)}
        open={connectingAws}
        returnTo={returnTo}
      />
      <GcpConnectionDialog
        connectUrl={integrationFor("gcp")?.connectUrl ?? ""}
        onCancel={() => setConnectingGcp(false)}
        open={connectingGcp}
        returnTo={returnTo}
        selectionState={gcpSelectionState}
      />
      <header className="agentEditorHeading">
        <h1 className="srOnly">{isEditing ? agentDetail?.name ?? "Agent" : "Create agent"}</h1>
        <nav className="workspaceBreadcrumb" aria-label="Breadcrumb">
          <Link to="/agents">Agents</Link><CaretRightIcon size={12} aria-hidden="true" />
          <span>{isEditing ? agentDetail?.name ?? "Agent" : "Create agent"}</span>
        </nav>
        <div className="agentEditorHeading__row">
          <label className="agentEditorName">
            <span className="srOnly">Agent name</span>
            <input readOnly={activeTab === "history" || settingsLoading || Boolean(settingsError || unsupportedReason)} style={{ width: `${Math.max(10, (draft.name || existingConfiguration?.name || "New agent").length + 1)}ch` }} value={draft.name ?? ""} maxLength={80} placeholder={isEditing ? existingConfiguration?.name : "New agent"} onChange={(event) => updateDraft({ name: event.target.value })} />
            <PencilSimpleIcon size={14} aria-hidden="true" />
          </label>
          {isEditing && agentDetail ? <Switch checked={agentDetail.enabled} disabled={settingsLoading || updatingEnabled || saving} label={agentDetail.enabled ? "Active" : "Inactive"} onCheckedChange={async (enabled) => {
            setUpdatingEnabled(true);
            try {
              await setAgentEnabled(agentDetail.id, enabled);
              setAgentDetail({ ...agentDetail, enabled });
              setExistingConfiguration((current) => current ? { ...current, enabled } : current);
            } catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to update agent status"); }
            finally { setUpdatingEnabled(false); }
          }} /> : null}
          {activeTab === "settings" ? <Button disabled={saving || updatingEnabled || Boolean(missingRequirement)} loading={saving} onClick={() => void saveConfiguration()} size="small" variant="primary">
            <FloppyDiskIcon size={14} aria-hidden="true" />{saving ? "Saving…" : "Save"}
          </Button> : null}
        </div>
        {isEditing ? <div className="agentDetailTabs" role="tablist" aria-label="Agent sections">
          <button type="button" role="tab" aria-selected={activeTab === "history"} onClick={() => { if (activeTab !== "history") navigate(`/agents/${agentId}`); }}>Run history</button>
          <button type="button" role="tab" aria-selected={activeTab === "settings"} onClick={() => { if (activeTab !== "settings") navigate(`/agents/${agentId}/settings`); }}>Settings</button>
        </div> : null}
      </header>

      {notice ? (
        <Alert
          className="createNotice"
          role="status"
          title={notice.message}
          tone={notice.tone === "error" ? "danger" : "success"}
        />
      ) : null}
      {error ? (
        <Alert className="createNotice" role="alert" title={error} tone="danger" />
      ) : null}

      {activeTab === "history" && agentDetail ? <AgentRunHistory agent={agentDetail} /> : null}
      {activeTab === "settings" && settingsLoading ? <AgentSettingsSkeleton /> : null}
      {activeTab === "settings" && !settingsLoading && (settingsError || unsupportedReason) ? <section className="agentSettingsUnavailable" role="status"><p>{settingsError ?? unsupportedReason}</p>{settingsError ? <Button onClick={() => window.location.reload()} variant="secondary">Retry settings</Button> : <><h2>Agent instructions</h2><p>{existingConfiguration?.instructions}</p></>}</section> : null}
      <form hidden={activeTab !== "settings" || settingsLoading || Boolean(settingsError || unsupportedReason)} className="createAgentForm agentEditor" onSubmit={submit}>
        <CreateSection title="Input" description="Choose what starts an investigation.">
          <div className="agentInputPanel">
            <div className="agentInputHeader">
              <ProviderMark provider={draft.inputKind === "sentry_issue" ? "sentry" : draft.inputKind === "dash0_alert" ? "dash0" : "slack"} />
              <details className="agentTriggerPicker" ref={triggerPickerRef}>
                <summary aria-label="Choose a trigger">
                  {draft.inputKind === "sentry_issue" ? "Sentry" : draft.inputKind === "dash0_alert" ? "Dash0" : "Slack"}
                  <CaretDownIcon size={12} aria-hidden="true" />
                </summary>
                <div className="agentTriggerPicker__menu">
                  <strong>Choose a trigger</strong>
                  {([
                    { kind: "slack_channel", provider: "slack", title: "Slack", description: "Alerts in a channel", connected: slackConnected },
                    { kind: "sentry_issue", provider: "sentry", title: "Sentry", description: "New or regressed errors", connected: sentryConnected },
                    { kind: "dash0_alert", provider: "dash0", title: "Dash0", description: "Ongoing failed checks", connected: Boolean(activeDash0Account) },
                  ] as const).map((source) => (
                    <button type="button" key={source.kind} onClick={(event) => {
                      updateDraft({ inputKind: source.kind, initialTriageEnabled: source.kind === "slack_channel" && draft.initialTriageEnabled, outputMode: source.kind === "slack_channel" ? draft.outputMode : "output_channel" });
                      event.currentTarget.closest("details")?.removeAttribute("open");
                    }}>
                      <ProviderMark provider={source.provider} />
                      <span><b>{source.title}</b><small>{source.description}</small></span>
                      <small className={source.connected ? "isConnected" : ""}>{source.connected ? "Connected" : "Connect"}</small>
                      <CaretRightIcon size={12} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </details>
              <span>{draft.inputKind === "sentry_issue" ? "New or regressed errors" : draft.inputKind === "dash0_alert" ? "Ongoing failed checks" : "Alerts in a channel"}</span>
            </div>
          {draft.inputKind === "sentry_issue" ? (
            sentryConnected ? (
              <div className="connectedSetup">
                <ProviderMark provider="sentry" />
                <SelectField
                  className="createField createField--account"
                  label="Sentry account · connected"
                  onChange={(accountId) => {
                    const firstProject = sentryProjects.find(
                      (project) => project.integrationAccountId === accountId,
                    );
                    updateDraft({
                      sentryAccountId: accountId,
                      sentryProjectResourceIds: firstProject
                        ? [firstProject.id]
                        : [],
                    });
                  }}
                  options={sentryAccounts.map((account) => ({
                    label: account.displayName,
                    value: account.id,
                  }))}
                  value={draft.sentryAccountId}
                />
                <div className="projectPicker">
                  <span>Projects</span>
                  {inputRefreshError || !sentryProjects.some((project) => project.integrationAccountId === draft.sentryAccountId) ? <div className="agentResourceNotice" role="status">
                    <p>{inputRefreshError ?? "No projects available. Check the account’s project access, then refresh."}</p>
                    <Button size="small" variant="secondary" disabled={refreshingInput} onClick={() => void refreshInputResources()}>{refreshingInput ? "Refreshing…" : "Refresh"}</Button>
                    <Button size="small" variant="ghost" onClick={() => connect("sentry")}>Manage connection</Button>
                  </div> : null}
                  <div>
                    {sentryProjects
                      .filter(
                        (project) =>
                          project.integrationAccountId ===
                          draft.sentryAccountId,
                      )
                      .map((project) => (
                        <Checkbox
                          checked={draft.sentryProjectResourceIds.includes(
                            project.id,
                          )}
                          key={project.id}
                          label={project.displayName}
                          onChange={(event) =>
                            updateDraft({
                              sentryProjectResourceIds: event.target.checked
                                ? [
                                    ...draft.sentryProjectResourceIds,
                                    project.id,
                                  ]
                                : draft.sentryProjectResourceIds.filter(
                                    (id) => id !== project.id,
                                  ),
                            })
                          }
                        />
                      ))}
                  </div>
                </div>
              </div>
            ) : (
              <ConnectionPrompt
                actionLabel="Connect"
                integration={integrationFor("sentry")}
                isConnecting={connectingProvider === "sentry"}
                onConnect={() => connect("sentry")}
                provider="sentry"
                title="Connect Sentry to continue"
              />
            )
          ) : draft.inputKind === "dash0_alert" ? (
            activeDash0Account ? (
              <div className="connectedSetup">
                <ProviderMark provider="dash0" />
                <SelectField
                  className="createField createField--account"
                  label="Dash0 organization · connected"
                  onChange={(accountId) =>
                    updateDraft({ dash0AccountId: accountId })
                  }
                  options={dash0Accounts.map((account) => ({
                    label: account.displayName,
                    value: account.id,
                  }))}
                  value={activeDash0Account.id}
                />
                <Button
                  onClick={() => setDash0WebhookAccountId(activeDash0Account.id)}
                  size="small"
                  type="button"
                  variant="secondary"
                >
                  Webhook setup
                </Button>
              </div>
            ) : (
              <ConnectionPrompt
                actionLabel="Connect"
                integration={integrationFor("dash0")}
                isConnecting={connectingDash0}
                onConnect={() => connect("dash0")}
                provider="dash0"
                title="Connect Dash0 to continue"
              />
            )
          ) : slackConnected ? (
              <Panel
                className="connectedSetup connectedSetup--channel"
                padding="compact"
                surface="raised"
              >
                <SlackConnectionSummary
                  displayName={
                    options.accounts.find(
                      (account) =>
                        account.id === selectedSlackInput?.integrationAccountId,
                    )?.displayName ?? "Slack"
                  }
                  onReconnect={() => connect("slack")}
                />
                {slackChannels.length === 0 ? <div className="agentResourceNotice" role="status"><p>{slackRefreshError ?? "No channels available. Check Slack channel access, then refresh."}</p><Button disabled={refreshingSlackChannels} onClick={() => void refreshSlackChannels()} size="small" variant="secondary">{refreshingSlackChannels ? "Refreshing…" : "Refresh channels"}</Button></div> : null}
                <ChannelPicker
                  channels={slackChannels}
                  label="Alert channel"
                  onChange={(value) =>
                    updateDraft({ slackInputResourceId: value })
                  }
                  onOpen={refreshSlackChannels}
                  refreshError={slackRefreshError}
                  refreshing={refreshingSlackChannels}
                  value={draft.slackInputResourceId}
                />
                <Checkbox
                  checked={draft.initialTriageEnabled}
                  description="Assess the alert with up to eight recent incidents and add a severity reaction. Unclear alerts receive no reaction."
                  label="Add an initial triage reaction"
                  onChange={(event) =>
                    updateDraft({
                      initialTriageEnabled: event.target.checked,
                    })
                  }
                />
              </Panel>
          ) : (
            <ConnectionPrompt
              actionLabel="Connect"
              flat
              integration={integrationFor("slack")}
              isConnecting={connectingProvider === "slack"}
              onConnect={() => connect("slack")}
              provider="slack"
              title="Connect Slack to continue"
            />
          )}
          </div>
        </CreateSection>
        <CreateSection
              description="Where should results be posted?"
              title="Output"
            >
          <div className="agentOutputPanel">
          {draft.inputKind !== "slack_channel" ? (
            <div className="requiredOutput">
              <div className="requiredOutput__label">
                <span className="radioMark radioMark--selected" />
                <strong>Post to a Slack channel</strong>
                <small>Required for Sentry and Dash0</small>
              </div>
              {slackConnected ? (
                <ChannelPicker
                  channels={slackChannels}
                  label="Output channel"
                  onChange={(value) =>
                    updateDraft({ outputChannelResourceId: value })
                  }
                  onOpen={refreshSlackChannels}
                  refreshError={slackRefreshError}
                  refreshing={refreshingSlackChannels}
                  value={draft.outputChannelResourceId}
                />
              ) : (
                <ConnectionPrompt
                  actionLabel="Connect"
                  compact
                  integration={integrationFor("slack")}
                  isConnecting={connectingProvider === "slack"}
                  onConnect={() => connect("slack")}
                  provider="slack"
                  title="Connect Slack for output"
                />
              )}
            </div>
          ) : (
            <>
              <div className="agentOutputChoice">
                <SelectField label="Output destination" value={draft.outputMode} onChange={(value) => updateDraft({ outputMode: value as OutputMode })} options={[{ label: "Reply to the alert thread", value: "thread" }, { label: "Post to a Slack channel", value: "output_channel" }]} />
                <p>{draft.outputMode === "thread" ? "Keep the investigation beside the original alert." : "Route findings to another Slack channel."}</p>
              </div>
              {draft.outputMode === "output_channel" ? (
                slackConnected ? (
                  <ChannelPicker
                    channels={slackChannels}
                    label="Output channel"
                    onChange={(value) =>
                      updateDraft({ outputChannelResourceId: value })
                    }
                    onOpen={refreshSlackChannels}
                    refreshError={slackRefreshError}
                    refreshing={refreshingSlackChannels}
                    value={draft.outputChannelResourceId}
                  />
                ) : (
                  <ConnectionPrompt
                    actionLabel="Connect"
                    compact
                    integration={integrationFor("slack")}
                    isConnecting={connectingProvider === "slack"}
                    onConnect={() => connect("slack")}
                    provider="slack"
                    title="Connect Slack for output"
                  />
                )
              ) : null}
            </>
          )}

          {outputChannelSelected && slackConnected ? (
            <SeverityFilter draft={draft} updateDraft={updateDraft} />
          ) : null}
          </div>
            </CreateSection>
            <CreateSection
              description="Tell the agent how to investigate and respond."
              title="Agent instructions"
            >
              <div className="agentInstructionsField">
              <TextAreaField
                className="promptField"
                error={
                  error === promptRequirement
                    ? promptRequirement ?? undefined
                    : undefined
                }
                label="Agent instructions"
                maxLength={AGENT_PROMPT_MAX_LENGTH}
                onChange={(event) =>
                  updateDraft({ instructions: event.target.value })
                }
                rows={5}
                placeholder="Describe what the agent should do."
                value={draft.instructions}
              />
              <div className="agentRuntimeInfo"><span>Model: {existingConfiguration?.model && existingConfiguration.model !== "instance/default" ? existingConfiguration.model : "Auto"}</span><span>Harness: Default</span></div>
              </div>
            </CreateSection>
        <section className="agentEditorRepositories">
          <h2>Repositories</h2>
          <div className="agentEditorRepositories__list">
            {options.repositories.filter((repository) => draft.repositoryIds.includes(repository.id)).map((repository) => (
              <div className="agentEditorRepository" key={repository.id}>
                <RepositoryIcon size={16} aria-hidden="true" />
                <span>{repository.fullName}</span>
                <IconButton aria-label={`Remove ${repository.fullName}`} onClick={() => {
                  const repositoryIds = draft.repositoryIds.filter((id) => id !== repository.id);
                  updateDraft({ repositoryIds, ...(repositoryIds.length === 0 ? { prMode: "disabled" } : {}) });
                }} size="small" variant="ghost"><TrashIcon size={14} aria-hidden="true" /></IconButton>
              </div>
            ))}
            <button className="agentEditorAdd" type="button" onClick={() => githubAccounts.length ? openGithubDialog() : connect("github")}>
              <PlusIcon size={16} aria-hidden="true" />{draft.repositoryIds.length ? "Manage repositories" : "Add repository"}
            </button>
          </div>
        </section>
            <CreateSection
              description="Choose the integrations and resources this agent can use."
              title="Connectors"
            >
              <div className="contextPanel">
                <div className="contextToolbar">
                  <span className="configurationDialog__copy">
                    <strong>Connected integrations</strong>
                    <small>
                      The agent can inspect {connectedContextCount}{" "}
                      {connectedContextCount === 1 ? "source" : "sources"}.
                    </small>
                  </span>
                </div>

                <div className="contextList">
                  {options.accounts.length === 0 ? (
                    <div className="contextIntegrationsEmpty">
                      No integrations connected yet. Add one below.
                    </div>
                  ) : null}
                  {sentryAccounts.map((account) => {
                    const enabled = draft.contextAccountIds.includes(account.id);
                    const label = sentryAccounts.length > 1 ? account.displayName : "Sentry";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={enabled}
                            label={label}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Issues, events, and traces`}
                        key={account.id}
                        label={label}
                        provider="sentry"
                      />
                    );
                  })}

                  {slackAccounts.length > 0 ? (
                    <ContextRow
                      action={
                        <ContextIntegrationControls
                            showConfigureLabel
                          enabled={selectedSlackContextChannels.length > 0}
                          label="Slack"
                          onConfigure={() => {
                            setSlackContextDialogOpen(true);
                            if (!slackSearchReconnectRequired) {
                              void refreshSlackChannels();
                            }
                          }}
                          onToggle={toggleSlackContextIntegration}
                        />
                      }
                      detail={
                        selectedSlackContextChannels.length > 0
                          ? `${selectedSlackContextChannels.length} ${
                              selectedSlackContextChannels.length === 1
                                ? "channel"
                                : "channels"
                            } selected · Searchable messages`
                          : slackSearchReconnectRequired
                            ? `${slackAccounts[0]!.displayName} · Reconnect to enable channel search`
                            : `${slackAccounts[0]!.displayName} · Choose channels for search`
                      }
                      label="Slack"
                      provider="slack"
                    />
                  ) : null}

                  {slackContextDialogOpen ? (
                    <div
                      className="configurationDialogBackdrop"
                      onMouseDown={(event) => {
                        if (event.target === event.currentTarget) {
                          setSlackContextDialogOpen(false);
                        }
                      }}
                    >
                      <section
                        aria-labelledby="slack-context-configuration-title"
                        aria-modal="true"
                        className="configurationDialog"
                        role="dialog"
                      >
                        <header className="configurationDialog__header">
                          <ProviderMark provider="slack" />
                          <span className="configurationDialog__copy">
                            <strong id="slack-context-configuration-title">
                              Configure Slack search
                            </strong>
                            <small>
                              Choose one or more channels this agent may search.
                            </small>
                          </span>
                          <IconButton
                            aria-label="Close Slack context configuration"
                            onClick={() => setSlackContextDialogOpen(false)}
                            size="small"
                            variant="ghost"
                          >
                            <XIcon size={16} aria-hidden="true" />
                          </IconButton>
                        </header>
                        <div className="configurationDialog__body">
                          <div className="slackContextPicker">
                            {!slackSearchReconnectRequired &&
                            searchableSlackChannels.length > 0 ? (
                              <>
                                <div className="slackContextSearch">
                                  <SearchIcon />
                                  <label
                                    className="srOnly"
                                    htmlFor="slack-context-channel-search"
                                  >
                                    Search Slack channels
                                  </label>
                                  <input
                                    aria-describedby="slack-context-result-count"
                                    autoComplete="off"
                                    autoFocus
                                    id="slack-context-channel-search"
                                    onChange={(event) =>
                                      setSlackContextQuery(event.target.value)
                                    }
                                    placeholder="Search channels…"
                                    type="search"
                                    value={slackContextQuery}
                                  />
                                  {slackContextQuery ? (
                                    <button
                                      aria-label="Clear Slack channel search"
                                      onClick={() => setSlackContextQuery("")}
                                      type="button"
                                    >
                                      <XIcon size={16} aria-hidden="true" />
                                    </button>
                                  ) : null}
                                </div>
                                <div className="slackContextPicker__meta">
                                  <span>All channels</span>
                                  <span
                                    aria-live="polite"
                                    id="slack-context-result-count"
                                    role="status"
                                  >
                                    {refreshingSlackChannels
                                      ? "Refreshing channels…"
                                      : slackContextQuery.trim()
                                        ? `${filteredSlackContextChannels.length} ${
                                            filteredSlackContextChannels.length === 1
                                              ? "result"
                                              : "results"
                                          }`
                                        : `${searchableSlackChannels.length} ${
                                            searchableSlackChannels.length === 1
                                              ? "channel"
                                              : "channels"
                                          }`}
                                  </span>
                                </div>
                                <fieldset className="slackContextChannelList">
                                  <legend className="srOnly">Slack channels</legend>
                                  {filteredSlackContextChannels.map((channel) => {
                                    const account = slackAccounts.find(
                                      (item) =>
                                        item.id === channel.integrationAccountId,
                                    );
                                    return (
                                      <Checkbox
                                        checked={draft.contextResourceIds.includes(
                                          channel.id,
                                        )}
                                        className="slackContextChannelRow"
                                        description={
                                          slackAccounts.length > 1
                                            ? account?.displayName
                                            : undefined
                                        }
                                        key={channel.id}
                                        label={slackChannelLabel(channel.displayName)}
                                        onChange={() =>
                                          toggleSlackContextResource(channel.id)
                                        }
                                      />
                                    );
                                  })}
                                  {filteredSlackContextChannels.length === 0 ? (
                                    <div className="slackContextPicker__noResults">
                                      <span>
                                        <strong>
                                          No channels match “{slackContextQuery.trim()}”
                                        </strong>
                                        <small>
                                          Try another channel name or clear the search.
                                        </small>
                                      </span>
                                      <Button
                                        onClick={() => setSlackContextQuery("")}
                                        size="small"
                                        type="button"
                                        variant="secondary"
                                      >
                                        Clear search
                                      </Button>
                                    </div>
                                  ) : null}
                                </fieldset>
                              </>
                            ) : null}
                            {slackSearchReconnectRequired ? (
                              <div className="slackContextPicker__empty">
                                <span>
                                  <strong>Reconnect Slack to search messages</strong>
                                  <small>
                                    Your existing connection needs permission to search
                                    the channels you select.
                                  </small>
                                </span>
                                <Button
                                  disabled={connectingProvider === "slack"}
                                  loading={connectingProvider === "slack"}
                                  onClick={() => connect("slack")}
                                  size="small"
                                  type="button"
                                  variant="primary"
                                >
                                  {connectingProvider === "slack"
                                    ? "Reconnecting…"
                                    : "Reconnect Slack"}
                                </Button>
                              </div>
                            ) : null}
                            {!slackSearchReconnectRequired &&
                            searchableSlackChannels.length === 0 ? (
                              <div className="slackContextPicker__empty">
                                <span>
                                  <strong>
                                    {refreshingSlackChannels
                                      ? "Refreshing Slack channels…"
                                      : "No Slack channels are available"}
                                  </strong>
                                  <small>
                                    {refreshingSlackChannels
                                      ? "This should only take a moment."
                                      : "Invite Responder to a channel, then refresh the list."}
                                  </small>
                                </span>
                                {!refreshingSlackChannels ? (
                                  <Button
                                    onClick={() => void refreshSlackChannels()}
                                    size="small"
                                    type="button"
                                    variant="secondary"
                                  >
                                    Refresh
                                  </Button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                          {slackRefreshError ? (
                            <Alert role="alert" title={slackRefreshError} tone="danger" />
                          ) : null}
                        </div>
                        <footer className="configurationDialog__footer">
                          <span>
                            {slackSearchReconnectRequired
                              ? "Reconnect required"
                              : `${selectedSlackContextChannels.length} selected`}
                          </span>
                          <Button
                            onClick={() => setSlackContextDialogOpen(false)}
                            size="small"
                            variant="primary"
                          >
                            Done
                          </Button>
                        </footer>
                      </section>
                    </div>
                  ) : null}

                      {githubDialogOpen && activeGithubAccount ? (
                        <div
                          className="configurationDialogBackdrop"
                          onMouseDown={(event) => {
                            if (event.target === event.currentTarget) {
                              setGithubDialogOpen(false);
                            }
                          }}
                        >
                          <section
                            aria-labelledby="github-configuration-title"
                            aria-modal="true"
                            className="configurationDialog"
                            role="dialog"
                          >
                            <header className="configurationDialog__header">
                              <ProviderMark provider="github" />
                              <span className="configurationDialog__copy">
                                <strong id="github-configuration-title">
                                  Configure GitHub
                                </strong>
                                <small>
                                  Choose the repositories and pull request behavior
                                  for this agent.
                                </small>
                              </span>
                              <IconButton
                                aria-label="Close GitHub configuration"
                                onClick={() => setGithubDialogOpen(false)}
                                size="small"
                                variant="ghost"
                              >
                                <XIcon size={16} aria-hidden="true" />
                              </IconButton>
                            </header>
                            <div className="configurationDialog__body">
                          <div className="contextSettingRow">
                            <span>
                              <strong>Repositories</strong>
                              <small>
                                {draft.repositoryIds.length > 0
                                  ? `${draft.repositoryIds.length} selected`
                                  : "Choose the code this agent may inspect"}
                              </small>
                            </span>
                          </div>

                          <div className="repositoryPicker">
                              <div className="repositoryPicker__controls">
                                <GitHubOrganizationPicker
                                  accounts={githubAccounts}
                                  onChange={(accountId) => {
                                    updateDraft({ githubAccountId: accountId });
                                    setRepositoryQuery("");
                                  }}
                                  value={activeGithubAccount.id}
                                />
                                <label className="repositorySearch">
                                  <SearchIcon />
                                  <input
                                    aria-label="Search repositories"
                                    onChange={(event) =>
                                      setRepositoryQuery(event.target.value)
                                    }
                                    placeholder="Search repositories"
                                    type="search"
                                    value={repositoryQuery}
                                  />
                                </label>
                              </div>
                              <div className="repositoryConnectList">
                                {refreshingGithubRepositories ? (
                                  <p>Refreshing repositories…</p>
                                ) : null}
                                {filteredGithubRepositories.map((repository) => {
                                  const selected = draft.repositoryIds.includes(
                                    repository.id,
                                  );
                                  const repositoryName =
                                    repository.fullName.split("/").at(-1) ??
                                    repository.fullName;

                                  return (
                                    <div
                                      className="repositoryConnectRow"
                                      key={repository.id}
                                    >
                                      <span className="repositoryConnectRow__icon">
                                        <RepositoryIcon />
                                      </span>
                                      <span className="repositoryConnectRow__copy">
                                        <strong>{repositoryName}</strong>
                                        <small>
                                          {repository.private ? "Private" : "Public"} ·{" "}
                                          {repository.defaultBranch}
                                        </small>
                                      </span>
                                      <Button
                                        aria-pressed={selected}
                                        className={`repositoryConnectButton ${
                                          selected ? "isConnected" : ""
                                        }`}
                                        onClick={() => {
                                          const repositoryIds = selected
                                            ? draft.repositoryIds.filter(
                                                (id) => id !== repository.id,
                                              )
                                            : [
                                                ...draft.repositoryIds,
                                                repository.id,
                                              ];
                                          updateDraft({
                                            repositoryIds,
                                            prMode:
                                              repositoryIds.length === 0
                                                ? "disabled"
                                                : draft.prMode === "always"
                                                  ? "always"
                                                  : "manual",
                                          });
                                        }}
                                        size="small"
                                        variant={
                                          selected ? "secondary" : "primary"
                                        }
                                      >
                                        {selected ? "Selected" : "Select"}
                                      </Button>
                                    </div>
                                  );
                                })}
                                {githubRepositories.length === 0 ? (
                                  <p>No repositories are available for this organization.</p>
                                ) : filteredGithubRepositories.length === 0 ? (
                                  <p>No repositories match “{repositoryQuery}”.</p>
                                ) : null}
                              </div>
                            </div>

                          {!refreshingGithubRepositories && githubRefreshError ? (
                            <Alert
                              role="alert"
                              title={`${githubRefreshError}. Showing the last available list.`}
                              tone="danger"
                            />
                          ) : null}

                          <div className="contextSettingRow">
                            <span>
                              <strong>Pull request fixes</strong>
                              <small>
                                What should happen when the agent finds a safe fix?
                              </small>
                            </span>
                            <SegmentedControl
                              aria-label="Pull request fix behavior"
                              onChange={(prMode) => updateDraft({ prMode })}
                              options={[
                                { label: "On request", value: "manual" },
                                { label: "Always", value: "always" },
                              ]}
                              value={draft.prMode === "always" ? "always" : "manual"}
                            />
                          </div>
                            </div>
                            <footer className="configurationDialog__footer">
                              <span>
                                {draft.repositoryIds.length} selected
                              </span>
                              <Button
                                onClick={() => setGithubDialogOpen(false)}
                                size="small"
                                variant="primary"
                              >
                                Done
                              </Button>
                            </footer>
                          </section>
                        </div>
                      ) : null}

                  {awsAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={account.displayName}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail="Infrastructure, telemetry, configuration, and service health"
                        key={account.id}
                        label={account.displayName}
                        provider="aws"
                      />
                    );
                  })}
                  {gcpAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={account.displayName}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail="Asset inventory, logs, metrics, and alerting state"
                        key={account.id}
                        label={account.displayName}
                        provider="gcp"
                      />
                    );
                  })}
                  {upstashAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = upstashAccounts.length > 1 ? account.displayName : "Upstash";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Redis, Vector, Search, QStash, and Workflow`}
                        key={account.id}
                        label={label}
                        provider="upstash"
                      />
                    );
                  })}

                  {langfuseAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={account.displayName}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail="Traces, observations, scores, metrics, prompts, and alerts"
                        key={account.id}
                        label={account.displayName}
                        provider="langfuse"
                      />
                    );
                  })}

                  {braintrustAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={account.displayName}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail="LLM logs, traces, scores, and experiments"
                        key={account.id}
                        label={account.displayName}
                        provider="braintrust"
                      />
                    );
                  })}

                  {supabaseAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={account.displayName}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail="Project logs and scoped PostgreSQL access"
                        key={account.id}
                        label={account.displayName}
                        provider="supabase"
                      />
                    );
                  })}

                  {vercelAccounts.length > 0 ? (
                    <ContextRow
                    action={
                      <ContextIntegrationControls
                            showConfigureLabel
                        enabled={vercelContextConnected}
                        label="Vercel"
                        onConfigure={() => {
                          if (!vercelAccountId && activeVercelAccount) {
                            setVercelAccountId(activeVercelAccount.id);
                          }
                          setVercelDialogOpen(true);
                        }}
                        onToggle={toggleVercelContextIntegration}
                      />
                    }
                    detail={
                      selectedVercelProjects.length > 0
                        ? `${selectedVercelProjects.length} ${
                            selectedVercelProjects.length === 1
                              ? "project"
                              : "projects"
                          } selected · Deployments, domains, and logs`
                        : vercelAccounts.length > 0
                          ? "Choose which projects the agent may inspect"
                        : "Read-only projects, deployments, domains, and logs"
                    }
                    label="Vercel"
                    provider="vercel"
                  />
                  ) : null}

                  {vercelDialogOpen && vercelAccounts.length > 0 ? (
                    <div
                      className="configurationDialogBackdrop"
                      onMouseDown={(event) => {
                        if (event.target === event.currentTarget) {
                          setVercelDialogOpen(false);
                        }
                      }}
                    >
                      <section
                        aria-labelledby="vercel-context-configuration-title"
                        aria-modal="true"
                        className="configurationDialog"
                        role="dialog"
                      >
                        <header className="configurationDialog__header">
                          <ProviderMark provider="vercel" />
                          <span className="configurationDialog__copy">
                            <strong id="vercel-context-configuration-title">
                              Configure Vercel context
                            </strong>
                            <small>
                              Choose only the projects this agent may inspect.
                            </small>
                          </span>
                          <IconButton
                            aria-label="Close Vercel context configuration"
                            autoFocus
                            onClick={() => setVercelDialogOpen(false)}
                            size="small"
                            variant="ghost"
                          >
                            <XIcon size={16} aria-hidden="true" />
                          </IconButton>
                        </header>
                        <div className="configurationDialog__body">
                          {vercelAccounts.length > 1 ? (
                            <SelectField
                              className="createField createField--account"
                              label="Vercel account"
                              onChange={setVercelAccountId}
                              options={vercelAccounts.map((account) => ({
                                label: account.displayName,
                                value: account.id,
                              }))}
                              value={activeVercelAccount?.id ?? ""}
                            />
                          ) : null}
                          <div className="projectPicker">
                            <span>Projects</span>
                            <div>
                              {activeVercelProjects.length > 0 ? (
                                activeVercelProjects.map((project) => (
                                  <Checkbox
                                    checked={draft.contextResourceIds.includes(
                                      project.id,
                                    )}
                                    key={project.id}
                                    label={project.displayName}
                                    onChange={() =>
                                      toggleVercelProject(project.id)
                                    }
                                  />
                                ))
                              ) : (
                                <p className="workspaceSecretsEmpty">
                                  No projects are available for this account.
                                </p>
                              )}
                            </div>
                          </div>
                        </div>
                        <footer className="configurationDialog__footer">
                          <span>{selectedVercelProjects.length} selected</span>
                          <Button
                            onClick={() => setVercelDialogOpen(false)}
                            size="small"
                            variant="primary"
                          >
                            Done
                          </Button>
                        </footer>
                      </section>
                    </div>
                  ) : null}

                  {datadogAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = datadogAccounts.length > 1 ? account.displayName : "Datadog";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Logs, traces, monitors, and service health`}
                        key={account.id}
                        label={label}
                        provider="datadog"
                      />
                    );
                  })}
                  {dash0Accounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = dash0Accounts.length > 1 ? account.displayName : "Dash0";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onConfigure={() => setDash0WebhookAccountId(account.id)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Logs, metrics, traces, checks, and dashboards`}
                        key={account.id}
                        label={label}
                        provider="dash0"
                      />
                    );
                  })}
                  {postHogAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = postHogAccounts.length > 1 ? account.displayName : "PostHog";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Errors, logs, traces, replays, and product analytics`}
                        key={account.id}
                        label={label}
                        provider="posthog"
                      />
                    );
                  })}
                  {grafanaAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = grafanaAccounts.length > 1 ? account.displayName : "Grafana";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Dashboards, alerts, metrics, logs, and traces`}
                        key={account.id}
                        label={label}
                        provider="grafana"
                      />
                    );
                  })}
                  {cloudflareAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = cloudflareAccounts.length > 1 ? account.displayName : "Cloudflare";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Workers logs and analytics, deployments, and zones`}
                        key={account.id}
                        label={label}
                        provider="cloudflare"
                      />
                    );
                  })}
                  {railwayAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = railwayAccounts.length > 1 ? account.displayName : "Railway";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Deployments, logs, and metrics`}
                        key={account.id}
                        label={label}
                        provider="railway"
                      />
                    );
                  })}
                  {axiomAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = axiomAccounts.length > 1 ? account.displayName : "Axiom";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Logs, traces, metrics, and monitor history`}
                        key={account.id}
                        label={label}
                        provider="axiom"
                      />
                    );
                  })}
                  {linearAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = linearAccounts.length > 1 ? account.displayName : "Linear";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onConfigure={() => {
                              setLinearAccountId(account.id);
                              setLinearDialogOpen(true);
                            }}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Projects and issues · ${
                          draft.createLinearTickets
                            ? "Automatic ticket creation"
                            : "Context only"
                        }`}
                        key={account.id}
                        label={label}
                        provider="linear"
                      />
                    );
                  })}

                  {linearDialogOpen && activeLinearAccount ? (
                    <div
                      className="configurationDialogBackdrop"
                      onMouseDown={(event) => {
                        if (event.target === event.currentTarget) {
                          setLinearDialogOpen(false);
                        }
                      }}
                    >
                      <section
                        aria-labelledby="linear-configuration-title"
                        aria-modal="true"
                        className="configurationDialog"
                        role="dialog"
                      >
                        <header className="configurationDialog__header">
                          <ProviderMark provider="linear" />
                          <span className="configurationDialog__copy">
                            <strong id="linear-configuration-title">
                              Configure Linear
                            </strong>
                            <small>
                              Control ticket creation and the issue description.
                            </small>
                          </span>
                          <IconButton
                            aria-label="Close Linear configuration"
                            onClick={() => setLinearDialogOpen(false)}
                            size="small"
                            variant="ghost"
                          >
                            <XIcon size={16} aria-hidden="true" />
                          </IconButton>
                        </header>
                        <div className="configurationDialog__body">
                          <Checkbox
                            checked={draft.createLinearTickets}
                            description="After saving the Responder issue, let the agent choose the best Linear project and create a matching ticket."
                            label="Create Linear tickets for issues"
                            onChange={(event) =>
                              updateDraft({
                                createLinearTickets: event.target.checked,
                              })
                            }
                          />
                          <TextAreaField
                            disabled={!draft.createLinearTickets}
                            hint="Available placeholders: {{issue_id}}, {{issue_url}}, {{title}}, {{description}}, {{severity}}, {{evidence}}, {{remediation}}"
                            label="Linear issue description template"
                            maxLength={10_000}
                            onChange={(event) =>
                              updateDraft({
                                linearIssueTemplate: event.target.value,
                              })
                            }
                            rows={10}
                            value={draft.linearIssueTemplate}
                          />
                        </div>
                        <footer className="configurationDialog__footer">
                          <span>{activeLinearAccount.displayName}</span>
                          <Button
                            onClick={() => setLinearDialogOpen(false)}
                            size="small"
                            variant="primary"
                          >
                            Done
                          </Button>
                        </footer>
                      </section>
                    </div>
                  ) : null}
                  {customMcpAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={account.displayName}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail="Remote tools exposed by this MCP server"
                        key={account.id}
                        label={account.displayName}
                        provider="custom_mcp"
                      />
                    );
                  })}
                  {clickStackAccounts.map((account) => {
                    const connected = draft.contextAccountIds.includes(account.id);
                    const label = clickStackAccounts.length > 1
                      ? account.displayName
                      : "ClickStack / HyperDX";
                    return (
                      <ContextRow
                        action={
                          <ContextIntegrationControls
                            showConfigureLabel
                            enabled={connected}
                            label={label}
                            onConfigure={() => setConnectionSettingsOpen(account)}
                            onToggle={() => toggleContextAccount(account.id)}
                          />
                        }
                        detail={`${account.displayName} · Logs, traces, metrics, and service health`}
                        key={account.id}
                        label={label}
                        provider="clickstack"
                      />
                    );
                  })}
                </div>

                <details className="contextIntegrationCatalog">
                  <summary><PlusIcon size={16} aria-hidden="true" />Add connector</summary>
                  <header className="contextIntegrationCatalog__header">
                    <span className="configurationDialog__copy">
                      <strong id="add-context-integration-title">Add integration</strong>
                      <small>Browse by category or search by the context you need.</small>
                    </span>
                    <label className="contextIntegrationSearch">
                      <SearchIcon />
                      <span className="srOnly">Search integrations</span>
                      <input
                        onChange={(event) => setIntegrationQuery(event.target.value)}
                        placeholder="Search integrations…"
                        type="search"
                        value={integrationQuery}
                      />
                      {integrationQuery ? (
                        <button
                          aria-label="Clear integration search"
                          onClick={() => setIntegrationQuery("")}
                          type="button"
                        >
                          ×
                        </button>
                      ) : null}
                    </label>
                  </header>

                  {visibleContextIntegrations.length > 0 ? (
                    <div className="contextIntegrationCategories">
                      {CONTEXT_CATEGORY_ORDER.map((category) => {
                        const categoryIntegrations = visibleContextIntegrations.filter(
                          (integration) =>
                            CONTEXT_PROVIDER_METADATA[integration.id].category === category,
                        );
                        if (categoryIntegrations.length === 0) return null;
                        return (
                          <section className="contextIntegrationCategory" key={category}>
                            <header>
                              <strong>{category}</strong>
                              <small>{CONTEXT_CATEGORY_DESCRIPTIONS[category]}</small>
                            </header>
                            <div className="contextIntegrationGrid">
                              {categoryIntegrations.map((integration) => {
                                const adding = connectingProvider === integration.id;
                                const unavailable =
                                  integration.state === "coming_soon" ||
                                  integration.state === "setup_required";
                                return (
                                  <article className="contextIntegrationCard" key={integration.id}>
                                    <ProviderMark provider={integration.id} />
                                    <span className="contextIntegrationCard__copy">
                                      <strong>{integration.name}</strong>
                                      <small>{integration.description}</small>
                                    </span>
                                    <footer>
                                      <Button
                                        disabled={unavailable}
                                        loading={adding}
                                        onClick={() => connect(integration.id)}
                                        size="small"
                                        type="button"
                                        variant="primary"
                                      >
                                        {integration.state === "coming_soon"
                                          ? "Coming soon"
                                          : integration.state === "setup_required"
                                            ? "Setup required"
                                            : "Add"}
                                      </Button>
                                    </footer>
                                  </article>
                                );
                              })}
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="contextIntegrationsEmpty">
                      No integrations match “{integrationQuery}”.
                    </div>
                  )}
                </details>
              </div>

              {connectionSettingsOpen ? (
                <div
                  className="configurationDialogBackdrop"
                  onMouseDown={(event) => {
                    if (event.target === event.currentTarget) {
                      setConnectionSettingsOpen(null);
                    }
                  }}
                >
                  <section
                    aria-labelledby="context-connection-settings-title"
                    aria-modal="true"
                    className="configurationDialog"
                    role="dialog"
                  >
                    <header className="configurationDialog__header">
                      <ProviderMark provider={connectionSettingsOpen.provider} />
                      <span className="configurationDialog__copy">
                        <strong id="context-connection-settings-title">
                          Configure {connectionSettingsOpen.displayName}
                        </strong>
                        <small>
                          {providerDisplayName(connectionSettingsOpen.provider)} connection
                        </small>
                      </span>
                      <IconButton
                        aria-label="Close integration configuration"
                        onClick={() => setConnectionSettingsOpen(null)}
                        size="small"
                        type="button"
                        variant="ghost"
                      >
                        ×
                      </IconButton>
                    </header>
                    <div className="configurationDialog__body">
                      <div className="contextConnectionSummary">
                        <span>Connected account</span>
                        <strong>{connectionSettingsOpen.displayName}</strong>
                        <small>
                          This integration is enabled as a whole. Manage credentials and
                          provider access from integration settings.
                        </small>
                      </div>
                    </div>
                    <footer className="configurationDialog__footer">
                      <Button
                        onClick={() => navigate("/settings")}
                        size="small"
                        type="button"
                        variant="secondary"
                      >
                        Manage integration
                      </Button>
                      <Button
                        onClick={() => setConnectionSettingsOpen(null)}
                        size="small"
                        type="button"
                        variant="primary"
                      >
                        Done
                      </Button>
                    </footer>
                  </section>
                </div>
              ) : null}

              <div className="workspaceSecretsPanel">
                <div className="contextToolbar">
                  <span className="configurationDialog__copy">
                    <strong>Workspace secrets</strong>
                    <small>
                      Selected secrets are exposed as opaque environment
                      variables and only resolve for allowed hosts.
                    </small>
                  </span>
                  <Button
                    onClick={() => setSecretDialogOpen(true)}
                    size="small"
                    type="button"
                    variant="secondary"
                  >
                    Add secret
                  </Button>
                </div>

                {selectedWorkspaceSecrets.length > 0 ? (
                  <div className="workspaceSelectedSecretList">
                    {selectedWorkspaceSecrets.map((secret) => (
                      <div className="workspaceSelectedSecret" key={secret.id}>
                        <span className="configurationDialog__copy">
                          <strong>{secret.name}</strong>
                          <small>
                            Allowed for {secret.allowedHosts.join(", ")}
                          </small>
                        </span>
                        <Button
                          onClick={() => toggleSecret(secret.id)}
                          size="small"
                          type="button"
                          variant="ghost"
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="workspaceSecretsEmpty">
                    No secrets added to this agent.
                  </div>
                )}

                {secretDialogOpen ? (
                  <div
                    className="configurationDialogBackdrop"
                    onMouseDown={(event) => {
                      if (event.target === event.currentTarget) {
                        closeSecretDialog();
                      }
                    }}
                  >
                    <section
                      aria-labelledby="workspace-secret-dialog-title"
                      aria-modal="true"
                      className="configurationDialog workspaceSecretDialog"
                      role="dialog"
                    >
                      <header className="configurationDialog__header">
                        <div
                          aria-hidden="true"
                          className="workspaceSecretDialogIcon"
                        >
                          •••
                        </div>
                        <span className="configurationDialog__copy">
                          <strong id="workspace-secret-dialog-title">
                            Add a workspace secret
                          </strong>
                          <small>
                            Select an existing secret or create a write-only one.
                          </small>
                        </span>
                        <IconButton
                          aria-label="Close workspace secret dialog"
                          disabled={creatingSecret}
                          onClick={closeSecretDialog}
                          size="small"
                          variant="ghost"
                        >
                          ×
                        </IconButton>
                      </header>
                      <div className="configurationDialog__body">
                        <div className="workspaceSecretDialogSection">
                          <span className="workspaceSecretDialogSection__title">
                            Existing workspace secrets
                          </span>
                          {options.secrets.length > 0 ? (
                            <div className="workspaceSecretList">
                              {options.secrets.map((secret) => (
                                <Checkbox
                                  checked={draft.workspaceSecretRecordIds.includes(
                                    secret.id,
                                  )}
                                  description={`Allowed for ${secret.allowedHosts.join(", ")}`}
                                  key={secret.id}
                                  label={secret.name}
                                  onChange={() => toggleSecret(secret.id)}
                                />
                              ))}
                            </div>
                          ) : (
                            <p className="workspaceSecretsEmpty">
                              This workspace does not have any secrets yet.
                            </p>
                          )}
                        </div>

                        <div className="workspaceSecretDialogSection">
                          <span className="workspaceSecretDialogSection__title">
                            Create a new secret
                          </span>
                          <div className="workspaceSecretForm">
                            <label className="createField">
                              <span>Environment variable</span>
                              <input
                                autoComplete="off"
                                autoFocus
                                onChange={(event) =>
                                  setSecretName(event.target.value.toUpperCase())
                                }
                                placeholder="SERVICE_API_KEY"
                                value={secretName}
                              />
                            </label>
                            <label className="createField">
                              <span>Secret value</span>
                              <input
                                autoComplete="new-password"
                                onChange={(event) =>
                                  setSecretValue(event.target.value)
                                }
                                placeholder="Stored once and never shown again"
                                type="password"
                                value={secretValue}
                              />
                            </label>
                            <label className="createField workspaceSecretHosts">
                              <span>Allowed hosts</span>
                              <input
                                autoComplete="off"
                                onChange={(event) =>
                                  setSecretHosts(event.target.value)
                                }
                                placeholder="api.example.com, *.example.net"
                                value={secretHosts}
                              />
                            </label>
                            <Button
                              disabled={creatingSecret}
                              loading={creatingSecret}
                              onClick={() => void storeSecret()}
                              type="button"
                              variant="secondary"
                            >
                              Store and add
                            </Button>
                          </div>
                          {secretError ? (
                            <p className="workspaceSecretError" role="alert">
                              {secretError}
                            </p>
                          ) : null}
                          <p className="workspaceSecretHint">
                            The value cannot be viewed after storage. Rotate it by
                            creating a replacement secret.
                          </p>
                        </div>
                      </div>
                      <footer className="configurationDialog__footer">
                        <span>
                          {selectedWorkspaceSecrets.length} selected
                        </span>
                        <Button
                          disabled={creatingSecret}
                          onClick={closeSecretDialog}
                          size="small"
                          variant="primary"
                        >
                          Done
                        </Button>
                      </footer>
                    </section>
                  </div>
                ) : null}
              </div>
            </CreateSection>
      </form>
    </AppShell>
  );
}

function CreateSection({
  children,
  description,
  title,
}: {
  children: ReactNode;
  description: string;
  title: string;
}) {
  return (
    <section className="createSection">
      <header>
        <h2>{title}</h2>
        <p>{description}</p>
      </header>
      <Panel className="createSection__body" padding="default" surface="base">
        {children}
      </Panel>
    </section>
  );
}

function SlackConnectionSummary({
  displayName,
  onReconnect,
}: {
  displayName: string;
  onReconnect: () => void;
}) {
  return (
    <div className="slackConnectionHeader">
      <div className="slackConnectionIdentity">
        <div className="connectedAccount"><strong>{displayName}</strong><span className="agentConnectedLabel">Connected</span></div>
      </div>
      <Button
        className="slackReconnectButton"
        onClick={onReconnect}
        size="small"
        variant="secondary"
      >
        Reconnect
      </Button>
    </div>
  );
}
function ConnectionPrompt({
  actionLabel,
  compact = false,
  flat = false,
  integration,
  isConnecting,
  onConnect,
  provider,
  title,
}: {
  actionLabel: string;
  compact?: boolean;
  flat?: boolean;
  integration: IntegrationSummary | undefined;
  isConnecting: boolean;
  onConnect: () => void;
  provider: "dash0" | "slack" | "sentry";
  title: string;
}) {
  const comingSoon = integration?.state === "coming_soon";
  return (
    <div
      className={`connectionPrompt ${compact ? "isCompact" : ""} ${flat ? "isFlat" : ""}`}
    >
      <ProviderMark provider={provider} />
      <span className="connectionPrompt__copy">
        <strong>{title}</strong>
        <small>Authorize access to {providerDisplayName(provider)}. You’ll return here to finish setup. Your draft will be kept.</small>
      </span>
      <Button
        disabled={comingSoon || isConnecting}
        loading={isConnecting}
        onClick={onConnect}
        size="small"
        variant="primary"
      >
        {isConnecting ? "Connecting…" : comingSoon ? "Coming soon" : `${actionLabel} ${providerDisplayName(provider)}`}
      </Button>
    </div>
  );
}

function ChannelPicker({
  channels,
  label,
  onChange,
  onOpen,
  placeholder = "Choose a channel",
  refreshError,
  refreshing = false,
  value,
}: {
  channels: AgentOptions["resources"];
  label: string;
  onChange: (value: string) => void;
  onOpen?: () => void | Promise<void>;
  placeholder?: string;
  refreshError?: string | null;
  refreshing?: boolean;
  value: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = channels.find((channel) => channel.id === value);
  const filteredChannels = channels.filter((channel) =>
    channel.displayName
      .replace(/^#/, "")
      .toLocaleLowerCase()
      .includes(query.trim().replace(/^#/, "").toLocaleLowerCase()),
  );

  useEffect(() => {
    if (!open) return;
    function closeOnOutsideClick(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target)
      ) {
        setOpen(false);
        setQuery("");
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div className="channelPicker createField createField--grow" ref={rootRef}>
      <span>{label}</span>
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        className="channelPicker__trigger"
        onClick={() => {
          const opening = !open;
          setOpen(opening);
          if (opening) void onOpen?.();
        }}
        type="button"
      >
        <span className={selected ? undefined : "channelPicker__placeholder"}>
          {selected
            ? slackChannelLabel(selected.displayName)
            : placeholder}
        </span>
        <ChevronDownIcon />
      </button>
      {open ? (
        <div className="channelPicker__popover">
          <input
            aria-label="Search channels"
            autoFocus
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search channels…"
            type="search"
            value={query}
          />
          <div className="channelPicker__options" role="listbox">
            {refreshing ? <p>Refreshing channels…</p> : null}
            {!refreshing && refreshError ? (
              <div className="agentResourceNotice"><p>{refreshError}. Showing the last available list.</p><button type="button" onClick={() => void onOpen?.()}>Retry</button></div>
            ) : null}
            {filteredChannels.map((channel) => (
              <button
                aria-selected={channel.id === value}
                className={channel.id === value ? "isSelected" : ""}
                key={channel.id}
                onClick={() => {
                  onChange(channel.id);
                  setOpen(false);
                  setQuery("");
                }}
                role="option"
                type="button"
              >
                <span>{slackChannelLabel(channel.displayName)}</span>
                {channel.id === value ? <span aria-hidden="true">✓</span> : null}
              </button>
            ))}
            {filteredChannels.length === 0 ? (
              <p>{query ? `No channels match “${query}”.` : "No channels available. Check channel access or refresh."}</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function GitHubOrganizationPicker({
  accounts,
  onChange,
  value,
}: {
  accounts: AgentOptions["accounts"];
  onChange: (value: string) => void;
  value: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const selected = accounts.find((account) => account.id === value);

  useEffect(() => {
    if (!open) return;
    function closeOnOutsideClick(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div className="repositoryOrganizationPicker" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        className="channelPicker__trigger repositoryOrganizationPicker__trigger"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <ProviderGlyph provider="github" />
        <span className="repositoryOrganizationPicker__label">
          {selected?.displayName ?? "Choose an organization"}
        </span>
        <ChevronDownIcon />
      </button>
      {open ? (
        <div className="channelPicker__popover repositoryOrganizationPicker__popover">
          <div className="channelPicker__options" role="listbox">
            {accounts.map((account) => (
              <button
                aria-selected={account.id === value}
                className={account.id === value ? "isSelected" : ""}
                key={account.id}
                onClick={() => {
                  onChange(account.id);
                  setOpen(false);
                }}
                role="option"
                type="button"
              >
                <span>{account.displayName}</span>
                {account.id === value ? (
                  <span aria-hidden="true">✓</span>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SeverityFilter({
  draft,
  updateDraft,
}: {
  draft: CreateDraft;
  updateDraft: (update: Partial<CreateDraft>) => void;
}) {
  return (
    <fieldset className="severityFilter">
      <legend>Report findings</legend>
      <div className="severityChecks">
        {SEVERITY_OPTIONS.map(({ description, severity }) => (
          <Checkbox
            checked={draft.severities.includes(severity)}
            className="severityChoice"
            description={description}
            key={severity}
            label={severity}
            onChange={(event) =>
              updateDraft({
                severities: event.target.checked
                  ? [...draft.severities, severity]
                  : draft.severities.filter((item) => item !== severity),
              })
            }
          />
        ))}
      </div>
    </fieldset>
  );
}
