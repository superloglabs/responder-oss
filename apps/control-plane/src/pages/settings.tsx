import { useEffect, useLayoutEffect, useState } from "react";
import { connectionHandoffUrl } from "../connection-handoff";
import { pendingAutomationDraft } from "./automation-draft";
import { AppShell } from "../components/app-shell";
import {
  DatadogConnectionDialog,
} from "../components/datadog-site-dialog";
import { ClickStackConnectionDialog } from "../components/clickstack-connection-dialog";
import { GrafanaConnectionDialog } from "../components/grafana-connection-dialog";
import { AwsConnectionDialog } from "../components/aws-connection-dialog";
import { AwsLogStreamingSettings } from "../components/aws-log-streaming";
import { GcpConnectionDialog } from "../components/gcp-connection-dialog";
import { GcpSetupStepper } from "../components/gcp-setup-progress";
import { gcpSetupProgressLabel, type GcpSetupStatus } from "../gcp-setup-status";
import { CustomMcpConnectionDialog } from "../components/custom-mcp-dialog";
import { CustomMcpToolsDialog } from "../components/custom-mcp-tools-dialog";
import { UpstashConnectionDialog } from "../components/upstash-connection-dialog";
import { BraintrustConnectionDialog } from "../components/braintrust-connection-dialog";
import { LangfuseConnectionDialog } from "../components/langfuse-connection-dialog";
import { DevRevConnectionDialog } from "../components/devrev-connection-dialog";
import { SignozConnectionDialog } from "../components/signoz-connection-dialog";
import { HoneycombConnectionDialog } from "../components/honeycomb-connection-dialog";
import { BetterStackConnectionDialog } from "../components/betterstack-connection-dialog";
import { SupabaseConnectionDialog } from "../components/supabase-connection-dialog";
import { PostHogConnectionDialog } from "../components/posthog-connection-dialog";
import { RailwayConnectionDialog } from "../components/railway-connection-dialog";
import { RailwayLogReadingSettings } from "../components/railway-log-reading";
import { currentProjectSelectionState } from "../project-selection";
import {
  Dash0ConnectionDialog,
  Dash0WebhookSetupDialog,
} from "../components/dash0-connection-dialog";
import { ProviderGlyph } from "../components/icons";
import { MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { providerDisplayName } from "../components/provider-glyphs";
import { connectionErrorDetail } from "../connection-errors";
import { SettingsHeading } from "../components/settings-heading";
import { IntegrationSettingsSkeleton } from "../components/screen-skeletons";
import { useDocumentTitle } from "../use-document-title";
import { githubNeedsReconnect, integrationActionUrl } from "./settings-presentation";

type IntegrationState =
  | "available"
  | "coming_soon"
  | "connected"
  | "setup_required";

interface IntegrationSummary {
  id:
    | "aws"
    | "gcp"
    | "github"
    | "slack"
    | "sentry"
    | "datadog"
    | "dash0"
    | "posthog"
    | "grafana"
    | "cloudflare"
    | "railway"
    | "axiom"
    | "upstash"
    | "langfuse"
    | "braintrust"
    | "supabase"
    | "vercel"
    | "custom_mcp"
    | "clickstack"
    | "linear"
    | "discord"
    | "devrev"
    | "signoz"
    | "honeycomb"
    | "betterstack"
    | "jira"
    | "render";
  name: string;
  description: string;
  state: IntegrationState;
  accountCount: number;
  resourceCount: number;
  accounts: Array<{
    allowedTools?: string[] | null;
    details?: { accessLevel?: string };
    id: string;
    displayName: string;
    status: "connected" | "error" | "pending";
    resourceCount: number;
    updatedAt: string;
    projectId?: string;
    projectNumber?: string;
    reconnectRecommended?: boolean;
    setup?: GcpSetupStatus | null;
  }>;
  connectUrl: string | null;
  configurationUrl: string | null;
}

interface IntegrationResponse {
  integrations: IntegrationSummary[];
}

type SentryHealth =
  | "checking"
  | "working"
  | "needs_reconnect"
  | "unavailable";

interface SentryCheckResponse {
  accounts: Array<{
    id: string;
    resourceCount?: number;
    status: Exclude<SentryHealth, "checking">;
  }>;
}

function connectionNotice(): {
  tone: "error" | "success" | "warning";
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
    const disabledAgentCount = Number(search.get("disabled_agents"));
    if (
      provider === "github" &&
      Number.isSafeInteger(disabledAgentCount) &&
      disabledAgentCount > 0
    ) {
      const agentLabel = disabledAgentCount === 1 ? "agent was" : "agents were";
      return {
        tone: "warning",
        message: `GitHub access updated. ${disabledAgentCount} ${agentLabel} paused because GitHub no longer gives them access to every configured repository. Open Agents to review them.`,
      };
    }
    return { tone: "success", message: `${name} connected successfully.` };
  }
  if (status === "finishing") {
    return {
      tone: "success",
      message: `${name} is finishing its connection. Projects will appear shortly.`,
    };
  }

  const reason = search.get("reason");
  const detail =
    connectionErrorDetail(reason) ??
    (reason === "already_connected"
      ? "That account is already connected to another workspace."
      : reason === "cancelled"
        ? "The connection was cancelled."
        : reason === "no_projects"
          ? "That Google account cannot see any active projects."
          : reason === "write_scopes"
            ? "Choose read-only permissions on the consent screen. Responder connects only with permissions that cannot change resources."
            : "The connection could not be completed.");
  return { tone: "error", message: `${name}: ${detail}` };
}

export function SettingsPage() {
  useLayoutEffect(() => {
    const handoff = connectionHandoffUrl({ search: window.location.search, windowName: window.name, pendingDraft: pendingAutomationDraft() });
    if (handoff) window.location.replace(handoff);
  }, []);
  useDocumentTitle("Settings");
  const [query, setQuery] = useState("");
  const [integrations, setIntegrations] = useState<IntegrationSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sentryHealth, setSentryHealth] = useState<SentryHealth | null>(null);
  const [notice] = useState(connectionNotice);
  const isFinishingSentryConnection =
    new URLSearchParams(window.location.search).get("integration") === "sentry" &&
    new URLSearchParams(window.location.search).get("status") === "finishing";

  useEffect(() => {
    let active = true;
    let retryTimer: number | undefined;
    let sentryRetryTimer: number | undefined;
    let retryCount = 0;
    let sentryCheckAttempts = 0;
    let sentryCheckStarted = false;

    function retrySentryCheck() {
      if (sentryCheckAttempts >= 2 || sentryRetryTimer !== undefined) return;
      sentryCheckStarted = false;
      sentryRetryTimer = window.setTimeout(() => {
        sentryRetryTimer = undefined;
        if (active) loadIntegrations();
      }, 2_000);
    }

    function checkSentryConnection() {
      sentryCheckStarted = true;
      sentryCheckAttempts += 1;
      setSentryHealth("checking");
      void fetch("/api/integrations/sentry/check", { method: "POST" })
        .then(async (response) => {
          if (!response.ok) throw new Error("Unable to check Sentry");
          return (await response.json()) as SentryCheckResponse;
        })
        .then((response) => {
          if (!active) return;
          const statuses = response.accounts.map((account) => account.status);
          if (statuses.includes("needs_reconnect")) {
            setSentryHealth("needs_reconnect");
            loadIntegrations();
          } else if (statuses.includes("unavailable") || statuses.length === 0) {
            setSentryHealth("unavailable");
            retrySentryCheck();
          } else {
            setSentryHealth("working");
            loadIntegrations();
          }
        })
        .catch(() => {
          if (active) {
            setSentryHealth("unavailable");
            retrySentryCheck();
          }
        });
    }

    function loadIntegrations() {
      void fetch("/api/integrations")
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to load integrations");
        return (await response.json()) as IntegrationResponse;
      })
      .then((response) => {
        if (!active) return;
        setIntegrations(response.integrations);
        const sentry = response.integrations.find(
          (integration) => integration.id === "sentry",
        );
        const sentryConnected = sentry?.state === "connected";
        if (sentry?.accounts.some((account) => account.status === "error")) {
          setSentryHealth("needs_reconnect");
        }
        if (sentryConnected && !sentryCheckStarted) {
          checkSentryConnection();
        }
        if (isFinishingSentryConnection && !sentryConnected && retryCount < 8) {
          retryCount += 1;
          retryTimer = window.setTimeout(loadIntegrations, 750);
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(
            cause instanceof Error ? cause.message : "Unable to load integrations",
          );
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    }

    loadIntegrations();

    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (sentryRetryTimer !== undefined) {
        window.clearTimeout(sentryRetryTimer);
      }
    };
  }, [isFinishingSentryConnection]);

  const connected = integrations.filter((integration) => integration.accountCount > 0);
  const marketplace = integrations.filter((integration) =>
    integration.accountCount === 0 &&
    `${integration.name} ${integration.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  return (
    <AppShell active="integrations" density="settings" redesigned>
      <SettingsHeading active="integrations" />

      {notice ? (
        <p
          className={`settingsNotice settingsNotice--${notice.tone}`}
          role={notice.tone === "success" ? undefined : "alert"}
        >
          {notice.message}
        </p>
      ) : null}

      <section aria-labelledby="integrations-title" className="integrationBento">
        <h2 className="srOnly" id="integrations-title">
          Integrations
        </h2>
        {isLoading ? <IntegrationSettingsSkeleton /> : null}
        {error ? <p className="integrationMessage integrationMessage--error">{error}</p> : null}

        {!isLoading && !error ? (
          <div className="integrationRows">
            <section className="settingsIntegrationSection" aria-labelledby="connected-integrations-title">
              <header className="settingsSectionHeading"><h2 id="connected-integrations-title">Connected integrations</h2><span>{connected.length} connected</span></header>
              <div className="settingsConnectedIntegrations">
                {connected.map((integration) => <IntegrationCard integration={integration} key={integration.id} sentryHealth={sentryHealth} />)}
                {connected.length === 0 ? <p className="settingsEmpty">No integrations connected yet. Add a service from the marketplace below.</p> : null}
              </div>
            </section>
            <section className="settingsIntegrationSection" aria-labelledby="marketplace-title">
              <header className="settingsSectionHeading"><div><h2 id="marketplace-title">Marketplace</h2><p>Add connected services as context for your investigations.</p></div></header>
              <div className="settingsMarketplaceSearch">
                <MagnifyingGlassIcon size={16} aria-hidden="true" />
                <label className="srOnly" htmlFor="integration-search">Search integrations</label>
                <input id="integration-search" type="search" placeholder="Search integrations…" value={query} onChange={(event) => setQuery(event.target.value)} />
                {query ? <button type="button" aria-label="Clear integration search" onClick={() => setQuery("")}><XIcon size={14} /></button> : null}
              </div>
              <div className="settingsMarketplace">
                {marketplace.map((integration) => <IntegrationCard integration={integration} key={integration.id} sentryHealth={sentryHealth} />)}
                {marketplace.length === 0 ? <p className="settingsEmpty">{query ? `No integrations match “${query}”.` : "All available integrations are connected."}</p> : null}
              </div>
            </section>
          </div>
        ) : null}
      </section>
    </AppShell>
  );
}

function displayedHealth(
  integration: IntegrationSummary,
  health: SentryHealth | null,
): SentryHealth | null {
  if (integration.id === "github") {
    return githubNeedsReconnect(integration) ? "needs_reconnect" : null;
  }
  if (integration.id !== "sentry") return null;
  if (integration.accounts.some((account) => account.status === "error")) {
    return "needs_reconnect";
  }
  return health ?? (integration.state === "connected" ? "checking" : null);
}

function integrationReconnectRecommended(integration: IntegrationSummary): boolean {
  return integration.accounts.some((account) => account.reconnectRecommended);
}

function integrationDetail(
  integration: IntegrationSummary,
  sentryHealth: SentryHealth | null,
): string {
  const health = displayedHealth(integration, sentryHealth);
  if (health === "checking") return "Checking the connection…";
  if (health === "working") {
    const projectLabel = integration.resourceCount === 1 ? "project" : "projects";
    return `Connection works · ${integration.resourceCount} ${projectLabel}`;
  }
  if (health === "needs_reconnect") {
    const failedCount = Math.max(
      1,
      integration.accounts.filter((account) => account.status === "error").length,
    );
    return failedCount === 1
      ? "1 connection failed · Select to reconnect"
      : `${failedCount} connections failed · Select to reconnect`;
  }
  if (health === "unavailable") return "Could not verify the connection right now";
  if (integrationReconnectRecommended(integration)) {
    return "Select to reconnect · Lets people mention Responder in Linear";
  }
  if (integration.state === "connected") {
    const accountLabel = integration.accountCount === 1 ? "account" : "accounts";
    const resourceLabel = integration.resourceCount === 1 ? "resource" : "resources";
    return `${integration.resourceCount} ${resourceLabel} · ${integration.accountCount} ${accountLabel}`;
  }
  if (integration.state === "setup_required") {
    return "Provider app credentials required";
  }
  if (integration.state === "coming_soon") {
    return "Connection flow coming next";
  }
  return integration.description;
}

function IntegrationCard({
  integration,
  sentryHealth,
}: {
  integration: IntegrationSummary;
  sentryHealth: SentryHealth | null;
}) {
  if (integration.id === "gcp") {
    return <GcpIntegrationCard integration={integration} />;
  }
  if (integration.id === "custom_mcp" && integration.accountCount > 0) {
    return <CustomMcpIntegrationCard integration={integration} />;
  }
  if (integration.id === "aws" && integration.accountCount > 0) {
    return <AwsIntegrationCard integration={integration} />;
  }
  if (integration.id === "railway" && integration.accountCount > 0) {
    return <RailwayIntegrationCard integration={integration} />;
  }
  return <DefaultIntegrationCard integration={integration} sentryHealth={sentryHealth} />;
}

function DefaultIntegrationCard({
  integration,
  sentryHealth,
}: {
  integration: IntegrationSummary;
  sentryHealth: SentryHealth | null;
}) {
  const actionUrl = integrationActionUrl(integration);
  const health = displayedHealth(integration, sentryHealth);
  const canConnect = Boolean(actionUrl);
  const [isConnecting, setIsConnecting] = useState(false);
  const [choosingDatadogSite, setChoosingDatadogSite] = useState(false);
  const [configuringCustomMcp, setConfiguringCustomMcp] = useState(false);
  const [connectingUpstash, setConnectingUpstash] = useState(false);
  const [connectingLangfuse, setConnectingLangfuse] = useState(false);
  const [connectingBraintrust, setConnectingBraintrust] = useState(false);
  const [connectingDevRev, setConnectingDevRev] = useState(false);
  const [connectingSignoz, setConnectingSignoz] = useState(false);
  const [connectingHoneycomb, setConnectingHoneycomb] = useState(false);
  const [connectingBetterStack, setConnectingBetterStack] = useState(false);
  const supabaseSelectionState = currentProjectSelectionState("supabase");
  const [connectingSupabase, setConnectingSupabase] = useState(
    integration.id === "supabase" && Boolean(supabaseSelectionState),
  );
  const [connectingDash0, setConnectingDash0] = useState(false);
  const [connectingPostHog, setConnectingPostHog] = useState(false);
  const [connectingRailway, setConnectingRailway] = useState(false);
  const returnedAccountId = new URLSearchParams(window.location.search).get(
    "integration_account_id",
  );
  const [configuringDash0Webhook, setConfiguringDash0Webhook] = useState(
    integration.id === "dash0" &&
      new URLSearchParams(window.location.search).get("integration") === "dash0" &&
      new URLSearchParams(window.location.search).get("status") === "connected",
  );
  const [connectingClickStack, setConnectingClickStack] = useState(false);
  const [connectingGrafana, setConnectingGrafana] = useState(false);
  const [connectingAws, setConnectingAws] = useState(false);

  function startConnection() {
    if (!actionUrl || isConnecting) return;
    // Jira is connected and set up from Signal's own pages.
    if (integration.id === "jira") {
      window.location.assign("/signal/setup/context/jira");
      return;
    }
    // Render is connected and set up from Signal's own pages, which also
    // choose the services to read.
    if (integration.id === "render") {
      window.location.assign("/signal/setup/telemetry/render");
      return;
    }
    if (integration.id === "datadog") {
      setChoosingDatadogSite(true);
      return;
    }
    if (integration.id === "dash0") {
      if (integration.state === "connected") setConfiguringDash0Webhook(true);
      else setConnectingDash0(true);
      return;
    }
    if (integration.id === "custom_mcp") {
      setConfiguringCustomMcp(true);
      return;
    }
    if (integration.id === "upstash") {
      setConnectingUpstash(true);
      return;
    }
    if (integration.id === "langfuse") {
      setConnectingLangfuse(true);
      return;
    }
    if (integration.id === "braintrust") {
      setConnectingBraintrust(true);
      return;
    }
    if (integration.id === "devrev") {
      setConnectingDevRev(true);
      return;
    }
    if (integration.id === "signoz") {
      setConnectingSignoz(true);
      return;
    }
    if (integration.id === "honeycomb") {
      setConnectingHoneycomb(true);
      return;
    }
    if (integration.id === "betterstack") {
      setConnectingBetterStack(true);
      return;
    }
    if (integration.id === "supabase") {
      setConnectingSupabase(true);
      return;
    }
    if (integration.id === "posthog") {
      setConnectingPostHog(true);
      return;
    }
    if (integration.id === "railway") {
      setConnectingRailway(true);
      return;
    }
    if (integration.id === "clickstack") {
      setConnectingClickStack(true);
      return;
    }
    if (integration.id === "grafana") {
      setConnectingGrafana(true);
      return;
    }
    if (integration.id === "aws") {
      setConnectingAws(true);
      return;
    }
    setChoosingDatadogSite(false);
    setIsConnecting(true);
    const url = new URL(actionUrl, window.location.origin);
    window.location.assign(`${url.pathname}${url.search}`);
  }

  return (
    <>
      <button
        aria-busy={isConnecting}
        aria-disabled={!canConnect}
        className="integrationCard"
        id={`integration-${integration.id}`}
        disabled={!canConnect || isConnecting}
        onClick={() => startConnection()}
        type="button"
      >
          <ProviderGlyph
            className={`integrationLogo integrationLogo--${integration.id === "custom_mcp" ? "mcp" : integration.id}`}
            decorative
            provider={integration.id}
          />
        <span className="integrationCard__body">
          <strong>{integration.name}</strong>
          <small>{integrationDetail(integration, sentryHealth)}</small>
        </span>
          {health === "needs_reconnect" || integrationReconnectRecommended(integration) ? (
            <span className="connectedBadge connectedBadge--warning">Reconnect</span>
          ) : health === "unavailable" ? (
            <span className="connectedBadge connectedBadge--muted">Not verified</span>
          ) : health === "checking" ? (
            <span className="connectedBadge connectedBadge--muted">Checking</span>
          ) : health === "working" ? (
            <span className="connectedBadge">Working</span>
          ) : integration.state === "connected" ? (
            <span className="connectedBadge">Connected</span>
          ) : integration.state === "coming_soon" ? (
            <span className="connectedBadge connectedBadge--muted">Coming next</span>
          ) : null}
        <span className="integrationCard__action">
          {isConnecting ? <span aria-hidden="true" className="buttonSpinner" /> : integration.accountCount > 0 ? "Manage" : integration.state === "coming_soon" ? "Soon" : !canConnect ? "Unavailable" : "Add"}
        </span>
      </button>
      <DatadogConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setChoosingDatadogSite(false)}
        open={choosingDatadogSite}
        returnTo="/settings"
      />
      <CustomMcpConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConfiguringCustomMcp(false)}
        open={configuringCustomMcp}
        returnTo="/settings"
      />
      <UpstashConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingUpstash(false)}
        open={connectingUpstash}
        returnTo="/settings"
      />
      <LangfuseConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingLangfuse(false)}
        open={connectingLangfuse}
        returnTo="/settings"
      />
      <BraintrustConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingBraintrust(false)}
        open={connectingBraintrust}
        returnTo="/settings"
      />
      <DevRevConnectionDialog
        onCancel={() => setConnectingDevRev(false)}
        open={connectingDevRev}
        returnTo="/settings"
      />
      <SignozConnectionDialog
        onCancel={() => setConnectingSignoz(false)}
        open={connectingSignoz}
        returnTo="/settings"
      />
      <HoneycombConnectionDialog
        onCancel={() => setConnectingHoneycomb(false)}
        open={connectingHoneycomb}
        returnTo="/settings"
      />
      <BetterStackConnectionDialog
        onCancel={() => setConnectingBetterStack(false)}
        open={connectingBetterStack}
        returnTo="/settings"
      />
      <SupabaseConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingSupabase(false)}
        open={connectingSupabase}
        returnTo="/settings"
        selectionState={supabaseSelectionState}
      />
      <Dash0ConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingDash0(false)}
        open={connectingDash0}
        returnTo="/settings"
      />
      <PostHogConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingPostHog(false)}
        open={connectingPostHog}
        returnTo="/settings"
      />
      <RailwayConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingRailway(false)}
        open={connectingRailway}
        returnTo="/settings"
      />
      <Dash0WebhookSetupDialog
        accountId={
          returnedAccountId ?? integration.accounts[0]?.id ?? ""
        }
        onClose={() => setConfiguringDash0Webhook(false)}
        open={configuringDash0Webhook}
      />
      <ClickStackConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingClickStack(false)}
        open={connectingClickStack}
        returnTo="/settings"
      />
      <GrafanaConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingGrafana(false)}
        open={connectingGrafana}
        returnTo="/settings"
      />
      <AwsConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setConnectingAws(false)}
        open={connectingAws}
        returnTo="/settings"
      />
    </>
  );
}

function customMcpToolAccessLabel(allowedTools: string[] | null | undefined): string {
  if (!allowedTools) return "All tools";
  if (allowedTools.length === 0) return "No tools";
  return `${allowedTools.length} tool${allowedTools.length === 1 ? "" : "s"}`;
}

function CustomMcpIntegrationCard({
  integration,
}: {
  integration: IntegrationSummary;
}) {
  const [showAccounts, setShowAccounts] = useState(
    new URLSearchParams(window.location.search).get("integration") === "custom_mcp",
  );
  const [adding, setAdding] = useState(false);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [allowedTools, setAllowedTools] = useState<Record<string, string[] | null>>({});
  const canConnect = Boolean(integration.connectUrl);
  const accounts = integration.accounts.map((account) => ({
    ...account,
    allowedTools: account.id in allowedTools
      ? allowedTools[account.id]
      : account.allowedTools ?? null,
  }));
  const editing = accounts.find((account) => account.id === editingAccountId);

  return (
    <article
      className="integrationCard integrationCard--managed"
      id={`integration-${integration.id}`}
    >
      <ProviderGlyph
        className="integrationLogo integrationLogo--mcp"
        decorative
        provider="custom_mcp"
      />
      <div className="integrationCard__body">
        <strong>{integration.name}</strong>
        <small>
          {integration.accountCount} server{integration.accountCount === 1 ? "" : "s"}
        </small>
      </div>
      {accounts.some((account) => account.status === "error") ? (
        <span className="connectedBadge connectedBadge--warning">Action needed</span>
      ) : integration.state === "connected" ? (
        <span className="connectedBadge">Connected</span>
      ) : null}
      <div className="integrationCard__actions">
        <button
          aria-expanded={showAccounts}
          className="button button--secondary button--small"
          onClick={() => setShowAccounts((value) => !value)}
          type="button"
        >
          Manage
        </button>
      </div>
      {showAccounts ? (
        <ul className="integrationCard__accounts" aria-label="Connected MCP servers">
          {accounts.map((account) => (
            <li key={account.id}>
              <span>
                <strong>{account.displayName}</strong>
                <small>{customMcpToolAccessLabel(account.allowedTools)}</small>
              </span>
              <span
                className={`integrationCard__accountStatus${
                  account.status === "error" ? " integrationCard__accountStatus--error" : ""
                }`}
              >
                {account.status === "connected"
                  ? "Connected"
                  : account.status === "pending"
                    ? "Pending"
                    : "Error"}
              </span>
              <span className="integrationCard__accountActions">
                <button
                  className="button button--secondary button--small"
                  disabled={account.status !== "connected"}
                  onClick={() => setEditingAccountId(account.id)}
                  type="button"
                >
                  Tools
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {showAccounts && canConnect ? (
        <div className="integrationCard__actions integrationCard__manageActions">
          <button
            className="button button--primary button--small"
            onClick={() => setAdding(true)}
            type="button"
          >
            Add server
          </button>
        </div>
      ) : null}
      <CustomMcpConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setAdding(false)}
        open={adding && canConnect}
        returnTo="/settings"
      />
      {editing ? (
        <CustomMcpToolsDialog
          accountId={editing.id}
          displayName={editing.displayName}
          key={editing.id}
          onClose={() => setEditingAccountId(null)}
          onSaved={(saved) => {
            setAllowedTools((current) => ({ ...current, [editing.id]: saved }));
            setEditingAccountId(null);
          }}
        />
      ) : null}
    </article>
  );
}

// Connected AWS accounts, each with the CloudWatch Logs regions that send
// new errors to Superlog.
function AwsIntegrationCard({
  integration,
}: {
  integration: IntegrationSummary;
}) {
  const [showAccounts, setShowAccounts] = useState(
    new URLSearchParams(window.location.search).get("integration") === "aws",
  );
  const [adding, setAdding] = useState(false);
  const canConnect = Boolean(integration.connectUrl);
  const accounts = integration.accounts;

  return (
    <article
      className="integrationCard integrationCard--managed"
      id={`integration-${integration.id}`}
    >
      <ProviderGlyph className="integrationLogo" decorative provider="aws" />
      <div className="integrationCard__body">
        <strong>{integration.name}</strong>
        <small>
          {integration.accountCount} account{integration.accountCount === 1 ? "" : "s"}
        </small>
      </div>
      {accounts.some((account) => account.status === "error") ? (
        <span className="connectedBadge connectedBadge--warning">Action needed</span>
      ) : (
        <span className="connectedBadge">Connected</span>
      )}
      <div className="integrationCard__actions">
        <button
          aria-expanded={showAccounts}
          className="button button--secondary button--small"
          onClick={() => setShowAccounts((value) => !value)}
          type="button"
        >
          Manage
        </button>
      </div>
      {showAccounts ? (
        <ul className="integrationCard__accounts" aria-label="Connected AWS accounts">
          {accounts.map((account) => (
            <li key={account.id} className="integrationCard__account--stacked">
              <span>
                <strong>{account.displayName}</strong>
                <small>Read-only investigation role</small>
              </span>
              <span
                className={`integrationCard__accountStatus${
                  account.status === "error" ? " integrationCard__accountStatus--error" : ""
                }`}
              >
                {account.status === "connected" ? "Connected" : account.status === "pending" ? "Pending" : "Error"}
              </span>
              {account.status === "connected" ? <AwsLogStreamingSettings integrationAccountId={account.id} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {showAccounts && canConnect ? (
        <div className="integrationCard__actions integrationCard__manageActions">
          <button className="button button--primary button--small" onClick={() => setAdding(true)} type="button">
            Add account
          </button>
        </div>
      ) : null}
      <AwsConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setAdding(false)}
        open={adding && canConnect}
        returnTo="/settings"
      />
    </article>
  );
}

// Connected Railway users, each with its access and the environments whose
// logs Superlog reads.
function RailwayIntegrationCard({
  integration,
}: {
  integration: IntegrationSummary;
}) {
  const [showAccounts, setShowAccounts] = useState(
    new URLSearchParams(window.location.search).get("integration") === "railway",
  );
  const [adding, setAdding] = useState(false);
  const canConnect = Boolean(integration.connectUrl);
  const accounts = integration.accounts;

  return (
    <article
      className="integrationCard integrationCard--managed"
      id={`integration-${integration.id}`}
    >
      <ProviderGlyph className="integrationLogo integrationLogo--railway" decorative provider="railway" />
      <div className="integrationCard__body">
        <strong>{integration.name}</strong>
        <small>
          {integration.accountCount} connection{integration.accountCount === 1 ? "" : "s"}
        </small>
      </div>
      {accounts.some((account) => account.status === "error") || integrationReconnectRecommended(integration) ? (
        <span className="connectedBadge connectedBadge--warning">Reconnect</span>
      ) : (
        <span className="connectedBadge">Connected</span>
      )}
      <div className="integrationCard__actions">
        <button
          aria-expanded={showAccounts}
          className="button button--secondary button--small"
          onClick={() => setShowAccounts((value) => !value)}
          type="button"
        >
          Manage
        </button>
      </div>
      {showAccounts ? (
        <ul className="integrationCard__accounts" aria-label="Connected Railway users">
          {accounts.map((account) => (
            <li key={account.id} className="integrationCard__account--stacked">
              <span>
                <strong>{account.displayName}</strong>
                <small>{account.details?.accessLevel === "redeploy" ? "Read and redeploy" : "Read only"}</small>
              </span>
              <span
                className={`integrationCard__accountStatus${
                  account.status === "error" ? " integrationCard__accountStatus--error" : ""
                }`}
              >
                {account.status === "connected" ? "Connected" : account.status === "pending" ? "Pending" : "Error"}
              </span>
              {account.status === "connected" ? <RailwayLogReadingSettings integrationAccountId={account.id} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {showAccounts && canConnect ? (
        <div className="integrationCard__actions integrationCard__manageActions">
          <button className="button button--primary button--small" onClick={() => setAdding(true)} type="button">
            Add connection
          </button>
        </div>
      ) : null}
      <RailwayConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setAdding(false)}
        open={adding && canConnect}
        returnTo="/settings"
      />
    </article>
  );
}

function GcpIntegrationCard({
  integration,
}: {
  integration: IntegrationSummary;
}) {
  const selectionState = currentProjectSelectionState("gcp");
  const [dialogOpen, setDialogOpen] = useState(Boolean(selectionState));
  const [showAccounts, setShowAccounts] = useState(false);
  const [removingAccountId, setRemovingAccountId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const canConnect = Boolean(integration.connectUrl);
  const [polledSetups, setPolledSetups] = useState<Record<string, GcpSetupStatus>>({});
  const accounts = integration.accounts.map((account) => {
    const setup = polledSetups[account.id] ?? account.setup ?? null;
    return {
      ...account,
      setup,
      status: setup?.status === "succeeded" ? "connected" as const : account.status,
    };
  });
  const runningAccountIds = accounts
    .filter((account) => account.setup?.status === "running")
    .map((account) => account.id)
    .join(",");
  const settingUp = accounts.filter((account) => account.setup?.status === "running");

  // Setup runs in the background, so the tile keeps showing its progress
  // after the connection dialog closes.
  useEffect(() => {
    if (!runningAccountIds) return;
    let cancelled = false;
    const poll = () => {
      for (const accountId of runningAccountIds.split(",")) {
        void fetch(`/api/integrations/gcp/${accountId}/setup`)
          .then(async (response) => {
            if (!response.ok) return;
            const setup = (await response.json().catch(() => null)) as GcpSetupStatus | null;
            if (!cancelled && setup?.status) {
              setPolledSetups((current) => ({ ...current, [accountId]: setup }));
            }
          })
          .catch(() => undefined);
      }
    };
    const timer = setInterval(poll, 2_500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [runningAccountIds]);

  return (
    <article
      className="integrationCard integrationCard--managed"
      id={`integration-${integration.id}`}
    >
        <ProviderGlyph
          className="integrationLogo integrationLogo--gcp"
          decorative
          provider="gcp"
        />
      <div className="integrationCard__body">
        <strong>Google Cloud</strong>
        <small aria-live="polite">
          {settingUp[0]
            ? `Setting up ${settingUp[0].projectId ?? settingUp[0].displayName.replace(/^GCP · /u, "")} · ${gcpSetupProgressLabel(settingUp[0].setup!)}`
            : integration.accountCount > 0
              ? `${integration.accountCount} project${integration.accountCount === 1 ? "" : "s"}`
              : "Read-only infrastructure, logs, metrics, and alert context."}
        </small>
      </div>
        {settingUp.length > 0 ? (
          <span className="connectedBadge connectedBadge--muted">Setting up</span>
        ) : accounts.some((account) =>
            account.status === "error" || account.setup?.status === "failed"
          ) ? (
          <span className="connectedBadge connectedBadge--warning">Action needed</span>
        ) : integration.accountCount > 0 ? (
          <span className="connectedBadge">Connected</span>
        ) : null}
      <div className="integrationCard__actions">
        {integration.accountCount > 0 ? <button className="button button--secondary button--small" type="button" aria-expanded={showAccounts} onClick={() => setShowAccounts((value) => !value)}>Manage</button> : null}
        {integration.accountCount === 0 && canConnect ? <button className="button button--secondary button--small" type="button" onClick={() => setDialogOpen(true)}>Add</button> : null}
        {!canConnect && integration.accountCount === 0 ? <small>Unavailable</small> : null}
      </div>
      {settingUp.length > 0 && !showAccounts ? (
        <div className="gcpSetupTile">
          <GcpSetupStepper setup={settingUp[0]!.setup!} />
        </div>
      ) : null}
      {showAccounts && accounts.length > 0 ? (
          <ul className="integrationCard__accounts" aria-label="Connected Google Cloud projects">
            {accounts.map((account) => (
              <li key={account.id}>
                <span>
                  <strong>{account.displayName.replace(/^GCP · /u, "")}</strong>
                  <small>
                    {account.setup && account.setup.status !== "succeeded"
                      ? gcpSetupProgressLabel(account.setup)
                      : account.projectNumber
                        ? `Project number ${account.projectNumber}`
                        : account.status === "pending"
                          ? "Setup pending"
                          : account.status === "error"
                            ? "Needs attention"
                            : "Read-only access"}
                  </small>
                </span>
                <span
                  className={`integrationCard__accountStatus${
                    account.setup?.status !== "running" &&
                    account.status !== "connected" &&
                    account.status !== "pending"
                      ? " integrationCard__accountStatus--error"
                      : ""
                  }`}
                >
                  {account.setup?.status === "running"
                    ? "Setting up"
                    : account.status === "connected"
                      ? "Connected"
                      : account.status === "pending"
                        ? "Pending"
                        : "Error"}
                </span>
                <span className="integrationCard__accountActions">
                  {canConnect ? (
                    <button
                      className="button button--secondary button--small"
                      onClick={() => setDialogOpen(true)}
                      type="button"
                    >
                      Reconnect
                    </button>
                  ) : null}
                  <button
                    className="button button--secondary button--small"
                    disabled={removingAccountId === account.id}
                    onClick={() => {
                      if (!window.confirm(
                        `Remove ${account.displayName.replace(/^GCP · /u, "")} from Responder? This does not revoke IAM in Google Cloud.`,
                      )) return;
                      setRemoveError(null);
                      setRemovingAccountId(account.id);
                      void fetch(`/api/integrations/gcp/${account.id}`, { method: "DELETE" })
                        .then(async (response) => {
                          if (!response.ok) {
                            const body = (await response.json().catch(() => null)) as { error?: string } | null;
                            throw new Error(body?.error ?? "Unable to remove the project");
                          }
                          window.location.reload();
                        })
                        .catch((cause: unknown) => {
                          setRemoveError(cause instanceof Error ? cause.message : "Unable to remove the project");
                          setRemovingAccountId(null);
                        });
                    }}
                    type="button"
                  >
                    {removingAccountId === account.id ? "Removing…" : "Remove"}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      {removeError ? <p className="integrationCard__error" role="alert">{removeError}</p> : null}
      {showAccounts ? <div className="integrationCard__actions integrationCard__manageActions">
        {canConnect ? (
          <button
            className="button button--primary button--small"
            onClick={() => setDialogOpen(true)}
            type="button"
          >
            Add project
          </button>
        ) : (
          <small>Provider configuration required</small>
        )}
      </div> : null}
      <GcpConnectionDialog
        connectUrl={integration.connectUrl ?? ""}
        onCancel={() => setDialogOpen(false)}
        open={dialogOpen && canConnect}
        returnTo="/settings"
        selectionState={selectionState}
      />
    </article>
  );
}
