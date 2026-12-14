import { type FormEvent, useEffect, useRef, useState } from "react";
import { awsRegions } from "@responder/core/integrations/aws-regions";
import { AppShell } from "../components/app-shell";
import { MemberListSkeleton } from "../components/screen-skeletons";
import { SettingsHeading } from "../components/settings-heading";
import { Checkbox, SelectField, TextField, type SelectOption } from "../design-system";
import {
  checkTelemetryArchive,
  fetchTelemetryArchive,
  removeTelemetryArchive,
  saveTelemetryArchiveDestination,
  telemetryArchiveLocation,
  telemetryArchiveStatusText,
  type TelemetryArchiveState,
  type TelemetryArchiveView,
} from "../telemetry-archive-api";
import { useDocumentTitle } from "../use-document-title";

const regionOptions: Array<SelectOption<string>> = awsRegions.map((region) => ({ label: region, value: region }));

// Archive partitions are in UTC, so times here are too.
function formatUtc(iso: string): string {
  return `${new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(iso))} UTC`;
}

export function TelemetryArchiveSettingsPage() {
  useDocumentTitle("Archive");
  // Undefined while loading; null when this workspace cannot archive here.
  const [state, setState] = useState<TelemetryArchiveState | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadGeneration = useRef(0);

  async function reload() {
    const generation = ++loadGeneration.current;
    const loaded = await fetchTelemetryArchive();
    if (generation === loadGeneration.current) setState(loaded);
  }

  function showLoadError(cause: unknown) {
    setLoadError(cause instanceof Error ? cause.message : "Unable to load the archive");
  }

  useEffect(() => {
    reload().catch(showLoadError);
  }, []);

  function retryLoad() {
    setLoadError(null);
    reload().catch(showLoadError);
  }

  // The worker checks access within a minute or so.
  const checking = state?.archive?.status === "checking";
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(() => void reload().catch(() => undefined), 5_000);
    return () => clearInterval(timer);
  }, [checking]);

  function update(archive: TelemetryArchiveView | null) {
    loadGeneration.current += 1;
    setState((current) => (current ? { ...current, archive } : current));
  }

  const archive = state?.archive ?? null;
  const canManage = state?.canManage ?? false;

  return (
    <AppShell active="settings" density="settings" redesigned>
      <SettingsHeading active="archive" />

      <section className="workspaceSettings">
        <p className="memberAccessNote">
          Superlog keeps telemetry for 30 days. An archive writes every finished hour of this workspace's logs,
          traces, and metrics to an S3 bucket in your AWS account as Parquet files, which you can query with
          Athena, DuckDB, or Spark and keep as long as you need. Superlog gets a role that can only add files
          under the prefix you choose.
        </p>

        {error ? <p className="settingsNotice settingsNotice--error">{error}</p> : null}

        {loadError ? (
          <>
            <p className="settingsNotice settingsNotice--error">{loadError}</p>
            <button className="button button--secondary" onClick={retryLoad} type="button">
              Try again
            </button>
          </>
        ) : state === undefined ? <MemberListSkeleton /> : state === null ? (
          <p className="settingsEmpty">Archives are not available for this workspace in this region.</p>
        ) : !archive || editing ? (
          canManage ? (
            <DestinationForm
              archive={archive}
              onCancel={archive ? () => setEditing(false) : undefined}
              onSaved={(saved) => {
                setEditing(false);
                setError(null);
                update(saved);
              }}
            />
          ) : (
            <p className="settingsEmpty">No archive is set up. Workspace owners and admins can set one up.</p>
          )
        ) : (
          <ArchiveDetails
            archive={archive}
            canManage={canManage}
            onChanged={update}
            onEdit={() => setEditing(true)}
            onError={setError}
          />
        )}
      </section>
    </AppShell>
  );
}

function DestinationForm({
  archive,
  onCancel,
  onSaved,
}: {
  archive: TelemetryArchiveView | null;
  onCancel?: () => void;
  onSaved: (archive: TelemetryArchiveView) => void;
}) {
  const [region, setRegion] = useState(archive?.region ?? "us-east-1");
  const [bucket, setBucket] = useState(archive?.bucket ?? "");
  const [prefix, setPrefix] = useState(archive?.prefix ?? "superlog/");
  const [createBucket, setCreateBucket] = useState(archive?.createBucket ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      onSaved(await saveTelemetryArchiveDestination({ bucket, createBucket, prefix, region }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the archive");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="memberSection" onSubmit={(event) => void save(event)}>
      <div className="memberSection__heading">
        <h3>Where to archive</h3>
      </div>
      {error ? <p className="settingsNotice settingsNotice--error">{error}</p> : null}
      <SelectField
        disabled={saving}
        hint="The region of the bucket."
        label="AWS region"
        name="region"
        onChange={setRegion}
        options={regionOptions}
        searchable
        value={region}
      />
      <TextField
        autoComplete="off"
        disabled={saving}
        label="Bucket"
        onChange={(event) => setBucket(event.target.value)}
        placeholder="acme-telemetry-archive"
        required
        spellCheck={false}
        value={bucket}
      />
      <TextField
        autoComplete="off"
        disabled={saving}
        hint="Files go under this prefix. Leave it empty to write at the bucket root."
        label="Prefix"
        onChange={(event) => setPrefix(event.target.value)}
        placeholder="superlog/"
        spellCheck={false}
        value={prefix}
      />
      <Checkbox
        checked={createBucket}
        description="The stack creates a private, encrypted bucket with this name. Clear this to use a bucket you already have."
        disabled={saving}
        label="Create the bucket"
        onChange={(event) => setCreateBucket(event.target.checked)}
      />
      <div className="sandboxSettings__actions">
        <button className="button button--primary" disabled={saving || !bucket.trim()} type="submit">
          {saving ? "Saving…" : archive ? "Save" : "Continue"}
        </button>
        {onCancel ? (
          <button className="button button--secondary" disabled={saving} onClick={onCancel} type="button">
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

function ArchiveDetails({
  archive,
  canManage,
  onChanged,
  onEdit,
  onError,
}: {
  archive: TelemetryArchiveView;
  canManage: boolean;
  onChanged: (archive: TelemetryArchiveView | null) => void;
  onEdit: () => void;
  onError: (message: string | null) => void;
}) {
  const [accountId, setAccountId] = useState(archive.accountId ?? "");
  const [busy, setBusy] = useState(false);
  const needsStack = archive.status === "awaiting_stack" || archive.status === "failed";

  async function run(action: () => Promise<TelemetryArchiveView | null>) {
    setBusy(true);
    onError(null);
    try {
      onChanged(await action());
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function remove() {
    if (
      !window.confirm(
        "Stop archiving? Files already in the bucket stay there. Delete the CloudFormation stack to remove Superlog's role.",
      )
    ) {
      return;
    }
    void run(async () => {
      await removeTelemetryArchive();
      return null;
    });
  }

  const statusTone = archive.status === "failed" ? " settingsNotice--error" : archive.status === "active" ? " settingsNotice--success" : "";

  return (
    <>
      <div className="memberSection">
        <div className="memberSection__heading">
          <h3>Archive</h3>
        </div>
        <p className={`settingsNotice${statusTone}`}>{telemetryArchiveStatusText(archive, formatUtc)}</p>
        {archive.lastError ? (
          <p className="settingsNotice settingsNotice--error">
            {archive.lastError}
            {archive.lastErrorAt ? ` (${formatUtc(archive.lastErrorAt)})` : null}
          </p>
        ) : null}
        {archive.lastGap ? (
          <p className="settingsNotice">
            {archive.lastGap}
            {archive.lastGapAt ? ` (${formatUtc(archive.lastGapAt)})` : null}
          </p>
        ) : null}
        <div className="memberList">
          <div className="memberRow">
            <div className="memberIdentity">
              <strong><code>{telemetryArchiveLocation(archive)}</code></strong>
              <span>
                {archive.region}
                {archive.accountId ? ` · AWS account ${archive.accountId}` : null}
                {archive.lastExportedAt ? ` · Last written ${formatUtc(archive.lastExportedAt)}` : null}
              </span>
            </div>
            {canManage ? (
              <div className="invitationActions">
                <button className="memberAction" disabled={busy} onClick={onEdit} type="button">
                  Change
                </button>
                <button className="memberAction memberAction--danger" disabled={busy} onClick={remove} type="button">
                  Remove
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {canManage && needsStack ? (
        <div className="memberSection">
          <div className="memberSection__heading">
            <h3>1. Deploy the stack</h3>
          </div>
          <p className="memberAccessNote">
            In the AWS account that owns the bucket, deploy the <code>{archive.stackName}</code> stack. It
            {archive.createBucket ? " creates the bucket and" : null} creates a role that Superlog can use only to
            add files under <code>{telemetryArchiveLocation(archive)}</code>. If you changed the destination,
            update the stack you deployed before.
          </p>
          <div className="sandboxSettings__actions">
            {archive.launchUrl ? (
              <a className="button button--primary" href={archive.launchUrl} rel="noreferrer" target="_blank">
                Open in AWS CloudFormation
              </a>
            ) : null}
            <a className="button button--secondary" download href={archive.templatePath}>
              Download template
            </a>
          </div>
          <details className="sandboxSettings__log">
            <summary>Deploy with the AWS CLI</summary>
            <pre>{archive.deployCommand}</pre>
          </details>
          <p className="memberAccessNote">
            For an existing bucket encrypted with your own KMS key, set the stack's KmsKeyArn parameter to that
            key.
          </p>
        </div>
      ) : null}

      {canManage && needsStack ? (
        <form
          className="memberSection"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => checkTelemetryArchive(accountId.trim()));
          }}
        >
          <div className="memberSection__heading">
            <h3>2. Check access</h3>
          </div>
          <p className="memberAccessNote">
            When the stack is created, enter the account it is in. Superlog writes a small test file to{" "}
            <code>{telemetryArchiveLocation(archive)}_superlog/</code> and starts archiving with the current
            hour.
          </p>
          <TextField
            autoComplete="off"
            disabled={busy}
            inputMode="numeric"
            label="AWS account ID"
            onChange={(event) => setAccountId(event.target.value)}
            placeholder="123456789012"
            required
            value={accountId}
          />
          <div className="sandboxSettings__actions">
            <button className="button button--primary" disabled={busy || !/^\d{12}$/u.test(accountId.trim())} type="submit">
              {busy ? "Checking…" : archive.status === "failed" ? "Check again" : "Check access"}
            </button>
          </div>
        </form>
      ) : null}

      <div className="memberSection">
        <div className="memberSection__heading">
          <h3>Files</h3>
        </div>
        <p className="memberAccessNote">
          Each hour is written about 15 minutes after it ends, one folder per signal, partitioned by UTC date and
          hour. Telemetry that arrives later than that is not archived. When an hour is complete, a manifest
          lists its files.
        </p>
        <div className="sandboxSettings__log">
          <pre>
          {[
            `${telemetryArchiveLocation(archive)}logs/date=2026-01-31/hour=14/part-000.parquet`,
            `${telemetryArchiveLocation(archive)}traces/date=2026-01-31/hour=14/part-000.parquet`,
            `${telemetryArchiveLocation(archive)}metrics_sum/date=2026-01-31/hour=14/part-000.parquet`,
            `${telemetryArchiveLocation(archive)}_manifests/date=2026-01-31/hour=14.json`,
          ].join("\n")}
          </pre>
        </div>
      </div>
    </>
  );
}
