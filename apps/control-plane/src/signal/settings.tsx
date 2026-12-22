import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import { authClient } from "../auth-client";
import { SettingsShell } from "../components/settings-shell";
import { Button } from "../design-system";
import { useOrganizationCapabilities } from "../organization-capabilities";
import { signalSettingsPath } from "../settings-menu";
import { useDocumentTitle } from "../use-document-title";
import { saveSignalSettings, type SignalSettings } from "./model";
import { sourceName, useSetupData } from "./setup-data";
import type { SetupViewProps } from "./setup";
import { SettingsGeneral } from "./settings-general";
import { SettingsNotifications } from "./settings-notifications";
import { SettingsSources } from "./settings-sources";
import { useSignalSetupState } from "./setup-state";
import type { SaveStatus } from "./shared";
import "./signal.css";

const sections = ["investigations", "sources", "notifications"] as const;
type Section = (typeof sections)[number];
const titles: Record<Section, string> = { investigations: "Investigations", notifications: "Notifications", sources: "Sources" };

export type SaveSettings = (patch: Partial<SignalSettings>) => void;

export interface SettingsPageProps extends SetupViewProps {
  save: SaveSettings;
  // Records fields saved through their own endpoint.
  saved: (patch: Partial<SignalSettings>) => void;
  // Shows a failure that is not a save, such as loading the plan.
  fail: (message: string) => void;
  status: SaveStatus;
}

// Saves each change as it is made, one at a time and in order. A change
// shows at once. The settings shown are the last saved ones plus the changes
// still waiting, so a failed save undoes only its own change.
function useSettingsSaver(settings: SignalSettings, setSettings: SetupViewProps["setSettings"]) {
  const [status, setStatus] = useState<{ path: string; status: SaveStatus } | null>(null);
  const confirmed = useRef(settings);
  const pending = useRef<Array<Partial<SignalSettings>>>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const failed = useRef(false);
  // Settings loaded again while nothing is saving are the saved ones.
  useEffect(() => { if (pending.current.length === 0) confirmed.current = settings; }, [settings]);
  const shown = () => pending.current.reduce<SignalSettings>((next, patch) => ({ ...next, ...patch }), confirmed.current);

  function save(patch: Partial<SignalSettings>, path: string) {
    if (pending.current.length === 0) failed.current = false;
    pending.current.push(patch);
    setSettings(shown());
    setStatus({ path, status: { state: "saving" } });
    queue.current = queue.current.then(async () => {
      try {
        confirmed.current = await saveSignalSettings({ ...confirmed.current, ...patch });
      } catch (failure) {
        failed.current = true;
        setStatus({ path, status: { state: "error", message: failure instanceof Error ? failure.message : "Could not save." } });
      }
      // Saves run in order, so this one is first.
      pending.current.shift();
      const done = pending.current.length === 0;
      setSettings(shown(), done);
      if (done && !failed.current) setStatus({ path, status: { state: "saved" } });
    });
  }
  return {
    save,
    // Fields saved some other way, such as the Discord webhook, join the
    // saved settings, so changes still saving are kept and not undone.
    saved(patch: Partial<SignalSettings>) {
      confirmed.current = { ...confirmed.current, ...patch };
      setSettings(shown(), pending.current.length === 0);
    },
    status: (path: string) => status?.path === path ? status.status : null,
    fail: (message: string, path: string) => setStatus({ path, status: { state: "error", message } }),
  };
}

// The pages of Signal's group in the workspace settings.
export function SignalSettingsPage() {
  const { section, provider, mode } = useParams();
  const { search } = useLocation();
  const organizationId = authClient.useSession().data?.session.activeOrganizationId;
  const signal = useOrganizationCapabilities().includes("signal");
  const state = useSignalSetupState(organizationId, signal);
  const page = sections.find((candidate) => candidate === section);
  useDocumentTitle(`Signal · ${page ? titles[page] : "Settings"}`);

  if (!signal) return <Navigate replace to="/settings/workspace" />;
  // Until setup is complete, these are steps of its wizard.
  if (state === "incomplete") return <Navigate replace to="/signal/setup" />;
  if (!page || (page !== "sources" && provider)) {
    return <Navigate replace to={`${signalSettingsPath}/${page ?? "investigations"}${search}`} />;
  }
  return <SettingsShell active={`signal-${page}`}>
    <div className="signal">
      <SignalSettingsContent key={organizationId} organizationId={organizationId ?? undefined} page={page} provider={provider} mode={mode} />
    </div>
  </SettingsShell>;
}

function SignalSettingsContent({ organizationId, page, provider, mode }: {
  organizationId: string | undefined;
  page: Section;
  provider: string | undefined;
  mode: string | undefined;
}) {
  const setup = useSetupData(organizationId);
  if (!setup.data) {
    return setup.error
      ? <section className="signalEmpty"><p className="signalError" role="alert">{setup.error}</p><Button onClick={() => setup.reload()}>Try again</Button></section>
      : <p className="signalLoading" role="status">Loading…</p>;
  }
  return <LoadedSettings page={page} provider={provider} mode={mode} data={setup.data} organizationId={organizationId}
    reload={setup.reload} setSettings={setup.setSettings} setOptions={setup.setOptions} />;
}

function LoadedSettings({ page, provider, mode, ...props }: SetupViewProps & {
  page: Section; provider: string | undefined; mode: string | undefined;
}) {
  const { pathname } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const saver = useSettingsSaver(props.data.settings, props.setSettings);
  const pageProps: SettingsPageProps = {
    ...props,
    save: (patch) => saver.save(patch, pathname),
    saved: (patch) => saver.saved(patch),
    fail: (message) => saver.fail(message, pathname),
    status: saver.status(pathname),
  };
  // A provider's own site sends people back here with the outcome.
  const failedProvider = searchParams.get("status") === "error" ? searchParams.get("integration") : null;

  return <div className="signalSettingsContent">
    {failedProvider && <p className="signalError" role="alert">
      Could not connect {sourceName(failedProvider)}. Try again{searchParams.get("reason") ? ` (${searchParams.get("reason")})` : ""}.{" "}
      <button type="button" className="signalLinkButton" onClick={() => setSearchParams({}, { replace: true })}>Dismiss</button>
    </p>}
    {page === "investigations" ? <SettingsGeneral {...pageProps} />
      : page === "sources" ? <SettingsSources {...pageProps} provider={provider} mode={mode} />
      : <SettingsNotifications {...pageProps} />}
  </div>;
}
