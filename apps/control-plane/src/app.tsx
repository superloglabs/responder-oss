import { SuperlogRoutes } from "@superlog/react/router";
import { type ComponentType, lazy, Suspense, useState } from "react";
import { Navigate, Outlet, Route, useLocation } from "react-router-dom";
import { editionSeoMetadataForPath } from "./edition-metadata";
import { blogArticlePath } from "./public-routes";
import { usePageMetadata } from "./use-page-metadata";
import { useOrganizationCapabilities } from "./organization-capabilities";
import { homePath } from "./primary-navigation";
import { isFreebuffLanding } from "./freebuff-landing";
import { SignUpSkeleton } from "./components/sign-up-skeleton";

function PageLoading() {
  return (
    <div
      className="flex min-h-[50vh] items-center justify-center text-sm opacity-60"
      role="status"
    >
      Loading…
    </div>
  );
}

// Product screens load on first visit, so public pages do not download them.
function lazyNamed<Module, Name extends keyof Module>(
  load: () => Promise<Module>,
  name: Name,
): Module[Name] {
  const Page = lazy(async () => ({
    default: (await load())[name] as ComponentType<object>,
  }));
  function LazyPage(props: object) {
    return (
      <Suspense fallback={<PageLoading />}>
        <Page {...props} />
      </Suspense>
    );
  }
  return LazyPage as Module[Name];
}

// Product screens suspend to the one boundary around the routes. Navigation
// runs in a transition, so the current screen stays up while the next one's
// code loads, and a first load shows the workspace frame.
function lazyProduct<Module, Name extends keyof Module>(
  load: () => Promise<Module>,
  name: Name,
): Module[Name] {
  return lazy(async () => ({
    default: (await load())[name] as ComponentType<object>,
  })) as unknown as Module[Name];
}

// The frame needs the workspace styles. They load with it here, not in
// AuthGate, so standalone auth pages that import AuthGate do not get them.
const AppFrameFallback = lazy(async () => {
  const [{ AppFrameFallback: Fallback }] = await Promise.all([
    import("./components/app-frame-fallback"),
    import("./components/workspace.css"),
  ]);
  return { default: Fallback };
});

// Public pages load as one chunk, so the application does not download them.
// The build prerenders each public page with its content and preloads this
// chunk, so a public page hydrates without showing the fallback.
const loadEditionPages = () => import("./edition-pages");
const BlogArticlePage = lazyNamed(loadEditionPages, "BlogArticlePage");
const BlogIndexPage = lazyNamed(loadEditionPages, "BlogIndexPage");
const BlogPostPage = lazyNamed(loadEditionPages, "BlogPostPage");
const ChangelogPage = lazyNamed(loadEditionPages, "ChangelogPage");
const ComparisonIndexPage = lazyNamed(loadEditionPages, "ComparisonIndexPage");
const ComparisonPage = lazyNamed(loadEditionPages, "ComparisonPage");
const DpaPage = lazyNamed(loadEditionPages, "DpaPage");
const EnterprisePage = lazyNamed(loadEditionPages, "EnterprisePage");
const FirewallPage = lazyNamed(loadEditionPages, "FirewallPage");
const HomePage = lazyNamed(loadEditionPages, "HomePage");
const IntegrationPage = lazyNamed(loadEditionPages, "IntegrationPage");
const IntegrationsPage = lazyNamed(loadEditionPages, "IntegrationsPage");
const NotFoundPage = lazyNamed(loadEditionPages, "NotFoundPage");
const ObservabilityPage = lazyNamed(loadEditionPages, "ObservabilityPage");
const OpenSourcePage = lazyNamed(loadEditionPages, "OpenSourcePage");
const PrivacyPage = lazyNamed(loadEditionPages, "PrivacyPage");
const PricingPage = lazyNamed(loadEditionPages, "PricingPage");
const ProductUpdateArticlePage = lazyNamed(loadEditionPages, "ProductUpdateArticlePage");
const ResourcePage = lazyNamed(loadEditionPages, "ResourcePage");
const ResourcesIndexPage = lazyNamed(loadEditionPages, "ResourcesIndexPage");
const SecurityPage = lazyNamed(loadEditionPages, "SecurityPage");
const SmsConsentPage = lazyNamed(loadEditionPages, "SmsConsentPage");
const SubprocessorsPage = lazyNamed(loadEditionPages, "SubprocessorsPage");
const SupportPage = lazyNamed(loadEditionPages, "SupportPage");
const TeamPage = lazyNamed(loadEditionPages, "TeamPage");
const TermsPage = lazyNamed(loadEditionPages, "TermsPage");

const AuthGate = lazyProduct(() => import("./components/auth-gate"), "AuthGate");
const AgentDetailPage = lazyProduct(() => import("./pages/agent-detail"), "AgentDetailPage");
const AgentEditRedirect = lazyProduct(() => import("./pages/agent-detail"), "AgentEditRedirect");
const AgentCreatePage = lazyProduct(() => import("./pages/agent-create"), "AgentCreatePage");
const AgentContextStoryboardPage = lazyNamed(() => import("./pages/agent-context-storyboard"), "AgentContextStoryboardPage");
const AgentsPage = lazyProduct(() => import("./pages/agents"), "AgentsPage");
const AutomationsPage = lazyProduct(() => import("./pages/automations"), "AutomationsPage");
const AutomationConnectionCompletePage = lazyProduct(() => import("./pages/automation-connection-complete"), "AutomationConnectionCompletePage");
const AutomationCreatePage = lazyProduct(() => import("./pages/automation-create"), "AutomationCreatePage");
const AutomationDetailPage = lazyProduct(() => import("./pages/automation-detail"), "AutomationDetailPage");
const AutomationEditRedirect = lazyProduct(() => import("./pages/automation-detail"), "AutomationEditRedirect");
const AutomationRunPage = lazyProduct(() => import("./pages/automation-run"), "AutomationRunPage");
const AutomationTestChatPage = lazyProduct(() => import("./pages/automation-run"), "AutomationTestChatPage");
const BillingPage = lazyProduct(() => import("./pages/billing"), "BillingPage");
const OAuthAuthorizePage = lazyNamed(() => import("./pages/oauth-authorize"), "OAuthAuthorizePage");
const ResetPasswordPage = lazyNamed(() => import("./pages/reset-password"), "ResetPasswordPage");
const SignInLinkPage = lazyNamed(() => import("./pages/sign-in-link"), "SignInLinkPage");
const OnboardingPage = lazyProduct(() => import("./pages/onboarding"), "OnboardingPage");
const AlertPage = lazyProduct(() => import("./pages/alert"), "AlertPage");
const AlertDetailPage = lazyProduct(() => import("./pages/alert-detail"), "AlertDetailPage");
const AlertActivationPage = lazyProduct(() => import("./pages/alert-detail"), "AlertActivationPage");
const AlertsPage = lazyProduct(() => import("./pages/alerts"), "AlertsPage");
const SyntheticCheckPage = lazyProduct(() => import("./pages/synthetic-check"), "SyntheticCheckPage");
const SyntheticCheckEditPage = lazyProduct(() => import("./pages/synthetic-check-edit"), "SyntheticCheckEditPage");
const SyntheticsPage = lazyProduct(() => import("./pages/synthetics"), "SyntheticsPage");
const ErrorIssuePage = lazyProduct(() => import("./pages/error-issue"), "ErrorIssuePage");
const ErrorsPage = lazyProduct(() => import("./pages/errors"), "ErrorsPage");
const DashboardPage = lazyProduct(() => import("./pages/dashboard"), "DashboardPage");
const AiModelsPage = lazyProduct(() => import("./pages/ai-models"), "AiModelsPage");
const DashboardsPage = lazyProduct(() => import("./pages/dashboards"), "DashboardsPage");
const DesignLibraryPage = lazyNamed(() => import("./pages/design-library"), "DesignLibraryPage");
const InvestigationDetailPage = lazyProduct(() => import("./pages/investigation-detail"), "InvestigationDetailPage");
const IssueDetailPage = lazyProduct(() => import("./pages/issue-detail"), "IssueDetailPage");
const IssuesPage = lazyProduct(() => import("./pages/issues"), "IssuesPage");
const LogsPage = lazyProduct(() => import("./pages/logs"), "LogsPage");
const MetricExplorerPage = lazyProduct(() => import("./pages/metric-explorer"), "MetricExplorerPage");
const PullRequestDetailPage = lazyProduct(() => import("./pages/pull-request-detail"), "PullRequestDetailPage");
const PullRequestsPage = lazyProduct(() => import("./pages/pull-requests"), "PullRequestsPage");
const ScanDetailPage = lazyProduct(() => import("./pages/scan-detail"), "ScanDetailPage");
const ScansPage = lazyProduct(() => import("./pages/scans"), "ScansPage");
const SharedAutomationTemplatePage = lazyNamed(() => import("./pages/shared-automation-template"), "SharedAutomationTemplatePage");
const TraceDetailPage = lazyProduct(() => import("./pages/trace-detail"), "TraceDetailPage");
const TelemetryOverviewPage = lazyProduct(() => import("./pages/telemetry-overview"), "TelemetryOverviewPage");
const TelemetrySetupPage = lazyProduct(() => import("./pages/telemetry-setup"), "TelemetrySetupPage");
const TelemetryTrialPage = lazyProduct(() => import("./pages/telemetry-trial"), "TelemetryTrialPage");
// The telemetry sign-up shows the form's outline while it loads. The build
// prerenders this fallback into /telemetry/start's document.
const LazyTelemetryStartPage = lazy(async () => ({
  default: (await import("./pages/telemetry-start")).TelemetryStartPage,
}));
function TelemetryStartPage() {
  return (
    <Suspense fallback={<SignUpSkeleton />}>
      <LazyTelemetryStartPage />
    </Suspense>
  );
}
const TelemetrySourcePage = lazyProduct(() => import("./pages/telemetry-source"), "TelemetrySourcePage");
const TracesPage = lazyProduct(() => import("./pages/traces"), "TracesPage");
const TracesOverviewPage = lazyProduct(() => import("./pages/traces-overview"), "TracesOverviewPage");
const SettingsPage = lazyProduct(() => import("./pages/settings"), "SettingsPage");
const SkillEditorPage = lazyProduct(() => import("./pages/skill-editor"), "SkillEditorPage");
const SkillsPage = lazyProduct(() => import("./pages/skills"), "SkillsPage");
const MemoriesPage = lazyProduct(() => import("./pages/memories"), "MemoriesPage");
const MemoryEditorPage = lazyProduct(() => import("./pages/memory-editor"), "MemoryEditorPage");
const SuggestionsPage = lazyProduct(() => import("./pages/suggestions"), "SuggestionsPage");
const SuperuserUsersPage = lazyProduct(() => import("./pages/superuser-users"), "SuperuserUsersPage");
const WorkspaceSettingsPage = lazyProduct(() => import("./pages/workspace-settings"), "WorkspaceSettingsPage");
const ModelAccessSettingsPage = lazyProduct(() => import("./pages/model-access-settings"), "ModelAccessSettingsPage");
const ApiKeySettingsPage = lazyProduct(() => import("./pages/api-key-settings"), "ApiKeySettingsPage");
const IngestKeySettingsPage = lazyProduct(() => import("./pages/ingest-key-settings"), "IngestKeySettingsPage");
const LogMaskingSettingsPage = lazyProduct(() => import("./pages/log-masking-settings"), "LogMaskingSettingsPage");
const TelemetryArchiveSettingsPage = lazyProduct(() => import("./pages/telemetry-archive-settings"), "TelemetryArchiveSettingsPage");
const McpSettingsPage = lazyProduct(() => import("./pages/mcp-settings"), "McpSettingsPage");
const TagModeSettingsPage = lazyProduct(() => import("./pages/tag-mode-settings"), "TagModeSettingsPage");
const SignalHome = lazyProduct(() => import("./signal/layout"), "SignalHome");
const SignalLayout = lazyProduct(() => import("./signal/layout"), "SignalLayout");
const SignalSetup = lazyProduct(() => import("./signal/setup"), "SignalSetup");
const SignalFindings = lazyProduct(() => import("./signal/findings"), "SignalFindings");
const SignalFindingDetail = lazyProduct(() => import("./signal/findings"), "SignalFindingDetail");
const FirewallLayout = lazyProduct(() => import("./signal/firewall"), "FirewallLayout");
const FirewallFeed = lazyProduct(() => import("./signal/firewall"), "FirewallFeed");
const FirewallAddress = lazyProduct(() => import("./signal/firewall-address"), "FirewallAddress");
const FirewallSettings = lazyProduct(() => import("./signal/firewall-settings"), "FirewallSettings");
const FirewallSetup = lazyProduct(() => import("./signal/firewall-setup"), "FirewallSetup");
const SignalUsage = lazyProduct(() => import("./signal/usage"), "SignalUsage");
const ShieldHome = lazyProduct(() => import("./shield/layout"), "ShieldHome");
const ShieldLayout = lazyProduct(() => import("./shield/layout"), "ShieldLayout");
const ShieldOverview = lazyProduct(() => import("./shield/overview"), "ShieldOverview");
const ShieldUsers = lazyProduct(() => import("./shield/users"), "ShieldUsers");
const ShieldUserDetail = lazyProduct(() => import("./shield/users"), "ShieldUserDetail");
const ShieldBlocklist = lazyProduct(() => import("./shield/blocklist"), "ShieldBlocklist");
const ShieldSetup = lazyProduct(() => import("./shield/setup"), "ShieldSetup");
const WorkspaceHomePage = lazyProduct(() => import("./pages/workspace-home"), "WorkspaceHomePage");
const ProductChoicePage = lazyProduct(() => import("./pages/product-choice"), "ProductChoicePage");
const TelemetryOnboardingPage = lazyProduct(() => import("./pages/telemetry-onboarding"), "TelemetryOnboardingPage");
const SignalSettingsPage = lazyProduct(() => import("./signal/settings"), "SignalSettingsPage");

function ProtectedApp() {
  return (
    <AuthGate>
      <Outlet />
    </AuthGate>
  );
}

// /app is Home for a workspace with telemetry, and sends others to their
// landing page.
function HomeRedirect() {
  const capabilities = useOrganizationCapabilities();
  const target = homePath(capabilities);
  return target === "/app" ? <WorkspaceHomePage /> : <Navigate replace to={target} />;
}

// Freebuff ad visitors land on /app and get the telemetry sign-up in place,
// before the sign-in gate would start them on Signal. The choice is made once,
// because the sign-up rewrites the query as it moves through its steps.
function AppEntry() {
  const { search } = useLocation();
  const [freebuffLanding] = useState(() => isFreebuffLanding(search));
  if (freebuffLanding) return <TelemetryStartPage />;
  return (
    <AuthGate>
      <HomeRedirect />
    </AuthGate>
  );
}

function LegacyBillingRedirect() {
  const { search } = useLocation();
  return <Navigate replace to={{ pathname: "/settings/billing", search }} />;
}

function LegacyMetricExplorerRedirect() {
  const { search } = useLocation();
  return <Navigate replace to={{ pathname: "/metrics", search }} />;
}

export function App() {
  const { pathname } = useLocation();
  usePageMetadata(editionSeoMetadataForPath(pathname));

  return (
    // The outer boundary covers the moment the fallback's own code loads.
    <Suspense fallback={null}>
      <Suspense fallback={<AppFrameFallback />}>
        <SuperlogRoutes>
          <Route element={<HomePage />} path="/" />
          <Route element={<PricingPage />} path="/pricing" />
          <Route element={<EnterprisePage />} path="/enterprise" />
          <Route element={<BlogIndexPage />} path="/blog" />
          <Route element={<ChangelogPage />} path="/changelog" />
          <Route element={<IntegrationsPage />} path="/integrations" />
          <Route element={<IntegrationPage />} path="/integrations/:slug" />
          <Route element={<ComparisonIndexPage />} path="/compare" />
          <Route element={<ComparisonPage />} path="/compare/:slug" />
          <Route element={<OpenSourcePage />} path="/open-source" />
          <Route element={<ObservabilityPage />} path="/observability" />
          <Route element={<FirewallPage />} path="/firewall" />
          <Route element={<ResourcesIndexPage />} path="/resources" />
          <Route element={<ResourcePage />} path="/resources/:slug" />
          <Route element={<TeamPage />} path="/team" />
          <Route element={<PrivacyPage />} path="/privacy" />
          <Route element={<TermsPage />} path="/tos" />
          <Route element={<DpaPage />} path="/dpa" />
          <Route element={<SecurityPage />} path="/security" />
          <Route element={<SubprocessorsPage />} path="/subprocessors" />
          <Route element={<SupportPage />} path="/support" />
          <Route element={<SmsConsentPage />} path="/sms" />
          <Route element={<SharedAutomationTemplatePage />} path="/templates/:slug" />
          <Route element={<OAuthAuthorizePage />} path="/oauth/authorize" />
          <Route element={<TelemetryStartPage />} path="/telemetry/start" />
          <Route element={<ResetPasswordPage />} path="/reset-password" />
          <Route element={<SignInLinkPage />} path="/sign-in/link" />
          <Route
            element={<BlogArticlePage />}
            path={blogArticlePath}
          />
          <Route element={<ProductUpdateArticlePage />} path="/blog/quieter-incidents-slack-and-connectors" />
          <Route element={<BlogPostPage />} path="/blog/:slug" />
          {import.meta.env.DEV ? (
            <>
              <Route element={<DesignLibraryPage />} path="/_design" />
              <Route
                element={<AgentContextStoryboardPage />}
                path="/_storyboards/agent-context"
              />
              <Route element={<ScansPage />} path="/_storyboards/scans" />
              <Route
                element={<ScanDetailPage />}
                path="/_storyboards/scans/:scanId"
              />
              <Route
                element={<SuggestionsPage />}
                path="/_storyboards/suggestions/:suggestionId?"
              />
            </>
          ) : null}
          <Route element={<AppEntry />} path="/app" />
          <Route element={<ProtectedApp />}>
            <Route element={<SignalLayout />} path="/signal">
              <Route element={<SignalHome />} index />
              <Route element={<SignalSetup />} path="setup/:step?/:page?/:mode?" />
              <Route element={<SignalFindings />} path="findings" />
              <Route element={<SignalFindingDetail />} path="findings/:findingId" />
              <Route element={<FirewallLayout />} path="firewall">
                <Route element={<FirewallFeed />} index />
                <Route element={<FirewallSettings />} path="settings" />
                <Route element={<FirewallSetup />} path="setup/:step?" />
                <Route element={<FirewallAddress />} path="address/:addressId" />
                <Route element={<Navigate replace to="/signal/firewall" />} path="*" />
              </Route>
              <Route element={<SignalUsage />} path="usage" />
              <Route element={<Navigate replace to="/signal/setup" />} path="*" />
            </Route>
            <Route element={<ShieldLayout />} path="/shield">
              <Route element={<ShieldHome />} index />
              <Route element={<ShieldOverview />} path="overview" />
              <Route element={<ShieldUsers />} path="users" />
              <Route element={<ShieldUserDetail />} path="users/:userId" />
              <Route element={<ShieldBlocklist />} path="blocklist" />
              <Route element={<ShieldSetup />} path="setup/:step?" />
              <Route element={<Navigate replace to="/shield" />} path="*" />
            </Route>
            <Route
              element={<Navigate replace to="/" />}
              path="/invite/:invitationId"
            />
            <Route element={<ProductChoicePage />} path="/onboarding/product" />
            <Route element={<TelemetryOnboardingPage />} path="/onboarding/telemetry/:step?" />
            <Route element={<OnboardingPage />} path="/onboarding/:step?" />
            <Route element={<AgentsPage />} path="/agents" />
            <Route element={<AutomationsPage />} path="/automations" />
            <Route element={<AutomationCreatePage />} path="/automations/new" />
            <Route element={<AutomationConnectionCompletePage />} path="/automations/connection-complete" />
            {/* Detail pages show run history at their index, issues at /issues,
                usage at /usage, and the editor at /settings. One parent route
                keeps the editor mounted across tabs. */}
            <Route element={<AutomationDetailPage />} path="/automations/:automationId">
              <Route element={null} index />
              <Route element={null} path="issues" />
              <Route element={null} path="usage" />
              <Route element={null} path="settings" />
            </Route>
            <Route element={<AutomationEditRedirect />} path="/automations/:automationId/edit" />
            <Route element={<AutomationTestChatPage />} path="/automations/:automationId/test" />
            <Route element={<AutomationRunPage />} path="/automations/:automationId/runs/:runId" />
            <Route element={<PullRequestsPage />} path="/pull-requests" />
            <Route element={<PullRequestDetailPage />} path="/pull-requests/:pullRequestId">
              <Route element={null} index />
              <Route element={null} path="files" />
            </Route>
            <Route element={<SkillsPage />} path="/skills" />
            <Route element={<SkillEditorPage />} path="/skills/new" />
            <Route element={<SkillEditorPage />} path="/skills/:skillId" />
            <Route element={<MemoriesPage />} path="/memory" />
            <Route element={<MemoryEditorPage />} path="/memory/new" />
            <Route element={<MemoryEditorPage />} path="/memory/:memoryId" />
            <Route element={<IssuesPage />} path="/issues" />
            <Route element={<LogsPage />} path="/logs" />
            <Route element={<TracesOverviewPage />} path="/traces" />
            <Route element={<TracesPage />} path="/traces/search" />
            <Route element={<MetricExplorerPage />} path="/metrics" />
            <Route element={<LegacyMetricExplorerRedirect />} path="/metrics/explore" />
            <Route element={<AiModelsPage />} path="/ai-models" />
            <Route element={<TelemetryOverviewPage />} path="/telemetry" />
            <Route element={<TelemetrySetupPage />} path="/telemetry/setup" />
            <Route element={<TelemetryTrialPage />} path="/telemetry/trial" />
            <Route element={<TelemetrySourcePage />} path="/telemetry/setup/:source" />
            <Route element={<DashboardsPage />} path="/dashboards" />
            <Route element={<DashboardPage />} path="/dashboards/:dashboardId" />
            <Route element={<AlertsPage />} path="/alerts" />
            <Route element={<AlertPage />} path="/alerts/new" />
            <Route element={<AlertDetailPage />} path="/alerts/:alertId" />
            <Route element={<AlertPage />} path="/alerts/:alertId/edit" />
            <Route element={<AlertActivationPage />} path="/alerts/:alertId/activations/:activationId" />
            <Route element={<ErrorsPage />} path="/errors" />
            <Route element={<ErrorIssuePage />} path="/errors/:issueId" />
            <Route element={<SyntheticsPage />} path="/synthetics" />
            <Route element={<SyntheticCheckEditPage />} path="/synthetics/new" />
            <Route element={<SyntheticCheckPage />} path="/synthetics/:checkId" />
            <Route element={<SyntheticCheckEditPage />} path="/synthetics/:checkId/edit" />
            <Route element={<TraceDetailPage />} path="/traces/:traceId" />
            <Route element={<ScansPage />} path="/scans" />
            <Route element={<ScanDetailPage />} path="/scans/:scanId" />
            <Route element={<IssueDetailPage />} path="/issues/:issueId" />
            <Route element={<SuggestionsPage />} path="/suggestions/:suggestionId?" />
            <Route element={<AgentCreatePage />} path="/agents/new" />
            <Route element={<AgentDetailPage />} path="/agents/:agentId">
              <Route element={null} index />
              <Route element={null} path="settings" />
            </Route>
            <Route element={<AgentEditRedirect />} path="/agents/:agentId/edit" />
            <Route element={<LegacyBillingRedirect />} path="/billing" />
            <Route
              element={<InvestigationDetailPage />}
              path="/agents/:agentId/investigations/:investigationId"
            />
            <Route element={<SettingsPage />} path="/settings" />
            <Route element={<BillingPage />} path="/settings/billing" />
            <Route element={<LegacyBillingRedirect />} path="/settings/usage" />
            <Route element={<SignalSettingsPage />} path="/settings/signal/:section?/:provider?/:mode?" />
            <Route element={<WorkspaceSettingsPage />} path="/settings/workspace" />
            <Route element={<TagModeSettingsPage />} path="/settings/tag-mode" />
            <Route element={<ModelAccessSettingsPage />} path="/settings/models" />
            <Route element={<McpSettingsPage />} path="/settings/mcp" />
            <Route element={<ApiKeySettingsPage />} path="/settings/api-keys" />
            <Route element={<IngestKeySettingsPage />} path="/settings/ingest-keys" />
            <Route element={<LogMaskingSettingsPage />} path="/settings/log-masking" />
            <Route element={<TelemetryArchiveSettingsPage />} path="/settings/archive" />
            <Route element={<SuperuserUsersPage />} path="/superuser/users" />
          </Route>
          <Route element={<NotFoundPage />} path="*" />
        </SuperlogRoutes>
      </Suspense>
    </Suspense>
  );
}
