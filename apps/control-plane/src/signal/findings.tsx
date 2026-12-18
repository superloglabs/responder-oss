import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { IconArrowUpRight, IconCopy, IconFlag, IconLock, IconSearch } from "@tabler/icons-react";
import { Button } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import {
  fetchFinding,
  fetchFindings,
  fileFindingInJira,
  fileFindingInLinear,
  findingStatusLabel,
  foundLabel,
  groupFindingsByDay,
  recordPromptCopied,
  setFindingStatus,
  SignalFindingLockedError,
  type SignalFindingDetail,
  type SignalLockedFinding,
  type SignalFindingSummary,
  type SignalPeriod,
} from "./model";
import { SignalComputerIllustration } from "./computer-illustration";
import { EvidenceItem } from "./evidence";
import { LockedFindingPlans } from "./plan";
import { PeriodSelect, Severity } from "./shared";

function useDebounced<T>(value: T, delayMs: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function SignalFindings() {
  useDocumentTitle("Signal · Findings");
  const [search, setSearch] = useState("");
  const [days, setDays] = useState<SignalPeriod>(14);
  const query = useDebounced(search, 250);
  // Results keep the filters and offset they were loaded for, so changing a
  // filter starts again from the first page and shows loading until it lands.
  const filters = `${days}|${query}`;
  // A request is the filters, the offset to load from, and an attempt
  // counter that "Try again" bumps to repeat a failed load.
  const [requested, setRequested] = useState({ filters, offset: 0, attempt: 0 });
  // New filters always start from the first page, also when they match
  // filters used before.
  if (requested.filters !== filters) setRequested({ filters, offset: 0, attempt: 0 });
  const offset = requested.filters === filters ? requested.offset : 0;
  const attempt = requested.filters === filters ? requested.attempt : 0;
  const [page, setPage] = useState<{
    filters: string; offset: number; attempt: number; findings: SignalFindingSummary[]; total: number; error?: string;
  }>({ filters: "", offset: -1, attempt: 0, findings: [], total: 0 });
  useEffect(() => {
    let current = true;
    fetchFindings({ days, search: query, offset })
      .then((loaded) => {
        if (!current) return;
        setPage((previous) => ({
          filters,
          offset,
          attempt,
          total: loaded.total,
          findings: offset > 0 && previous.filters === filters ? [...previous.findings, ...loaded.findings] : loaded.findings,
        }));
      })
      .catch((failure: unknown) => {
        if (!current) return;
        // Rows already shown for these filters stay; rows from other filters go.
        setPage((previous) => ({
          filters,
          offset,
          attempt,
          findings: previous.filters === filters ? previous.findings : [],
          total: previous.filters === filters ? previous.total : 0,
          error: failure instanceof Error ? failure.message : "Could not load findings.",
        }));
      });
    return () => { current = false; };
  }, [days, query, filters, offset, attempt]);

  const loading = page.filters !== filters || page.offset !== offset || page.attempt !== attempt;
  const findings = page.filters === filters ? page.findings : [];
  const total = page.filters === filters ? page.total : 0;
  const error = loading ? "" : page.error ?? "";
  const now = new Date();
  const groups = groupFindingsByDay(findings, now);
  const filtered = Boolean(query.trim()) || days !== 14;
  return <section className="signalFindings">
    <h1 className="signalListHeading"><IconFlag size={16} stroke={2} />Findings</h1>
    <div className="signalFilters">
      <label className="signalSearch"><IconSearch size={14} /><input aria-label="Search findings" placeholder="Search findings…" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      <PeriodSelect days={days} onChange={setDays} />
    </div>
    {error && <p className="signalError" role="alert">{error}</p>}
    {findings.some((finding) => finding.locked) && <p className="signalLockedBanner" role="status">
      <IconLock size={14} aria-hidden="true" />Your free findings are used. Choose a plan to read locked findings and keep getting new ones.
      <Link to="/signal/setup/plan">Choose a plan</Link>
    </p>}
    {groups.map((group) => <section className="signalFindingGroup" key={group.key}>
      <h2>{group.label}</h2>
      <div className="signalTableSurface"><table><colgroup><col className="signalFindingTitleColumn" /><col /><col /></colgroup>
        <thead><tr><th scope="col">Finding</th><th scope="col">Severity</th><th scope="col">Found</th></tr></thead>
        <tbody>{group.findings.map((finding) => <tr key={finding.id}>
          <td><Link className="signalFindingLink" to={`/signal/findings/${finding.id}`}>
            <span>{finding.title}</span>
            {finding.locked && <span className="signalLockedTag"><IconLock size={12} aria-hidden="true" />Choose a plan to read</span>}
          </Link></td>
          <td><Severity level={finding.severity} /></td>
          <td>{foundLabel(new Date(finding.postedAt), now)}</td>
        </tr>)}</tbody>
      </table></div>
    </section>)}
    {!loading && !error && findings.length === 0 && (filtered
      ? <div className="signalEmpty">
        <h2>No matching findings</h2><p>Try another search or date range.</p><Button onClick={() => { setSearch(""); setDays(14); }}>Clear filters</Button>
      </div>
      : <div className="signalEmpty signalEmpty--waiting">
        <SignalComputerIllustration />
        <h2>No findings yet</h2>
        <p>We’re now looking through billions of logs. As soon as we see an issue, we’ll report it.</p>
      </div>)}
    <footer className="signalListFooter">
      <span role="status">{loading ? "Loading…" : findings.length > 0 ? `Showing ${findings.length} of ${total} findings` : ""}</span>
      {!loading && error
        ? <Button onClick={() => setRequested({ filters, offset, attempt: attempt + 1 })}>Try again</Button>
        : !loading && findings.length < total && <Button onClick={() => setRequested({ filters, offset: findings.length, attempt: 0 })}>Load more</Button>}
    </footer>
  </section>;
}

export function SignalFindingDetail() {
  const { findingId = "" } = useParams();
  // The loaded finding keeps its ID, so opening another one shows loading.
  const [loaded, setLoaded] = useState<{
    id: string; finding?: SignalFindingDetail; locked?: SignalLockedFinding; state: "ready" | "locked" | "missing" | "error";
  } | null>(null);
  // Bumped to load the finding again once a plan unlocks it.
  const [attempt, setAttempt] = useState(0);
  const [copyStatus, setCopyStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [filing, setFiling] = useState(false);
  const [filingLinear, setFilingLinear] = useState(false);
  const finding = loaded?.id === findingId ? loaded.finding ?? null : null;
  const state = loaded?.id === findingId ? loaded.state : "loading";
  const setFinding = (next: SignalFindingDetail) => setLoaded({ id: findingId, finding: next, state: "ready" });
  useDocumentTitle(finding ? `Signal · ${finding.id}` : "Signal · Finding");

  useEffect(() => {
    let current = true;
    fetchFinding(findingId)
      .then((result) => { if (current) setLoaded({ id: findingId, finding: result, state: "ready" }); })
      .catch((failure: unknown) => {
        if (!current) return;
        if (failure instanceof SignalFindingLockedError) {
          setLoaded({ id: findingId, locked: failure.finding, state: "locked" });
          return;
        }
        setLoaded({ id: findingId, state: failure instanceof Error && failure.message === "Finding not found." ? "missing" : "error" });
      });
    return () => { current = false; };
  }, [findingId, attempt]);

  if (state === "loading") return <p className="signalLoading" role="status">Loading…</p>;
  if (state === "locked" && loaded?.locked) {
    return <LockedFinding finding={loaded.locked} onChosen={() => setAttempt((value) => value + 1)} />;
  }
  if (state !== "ready" || !finding) {
    return <section className="signalEmpty">
      <h1>{state === "missing" ? "Finding not found" : "Could not load this finding"}</h1>
      <Link to="/signal/findings">Back to findings</Link>
    </section>;
  }
  const irrelevant = finding.status === "irrelevant";
  const jiraIssue = finding.jira?.issue ?? null;
  const linearIssue = finding.linear?.issue ?? null;

  async function toggleIrrelevant() {
    if (!finding) return;
    setSaving(true);
    try {
      const { status } = await setFindingStatus(finding.id, irrelevant ? "new" : "irrelevant");
      setFinding({ ...finding, status });
    } catch (failure) {
      setCopyStatus(failure instanceof Error ? `Could not change the status: ${failure.message}` : "Could not change the status.");
    } finally {
      setSaving(false);
    }
  }
  async function fileInJira() {
    if (!finding?.jira) return;
    setFiling(true);
    setCopyStatus("");
    try {
      const filedId = finding.id;
      const { issue } = await fileFindingInJira(filedId);
      // Merged into the finding shown now, which may have changed while Jira
      // answered; another finding opened meanwhile is left alone. Filing
      // accepts a new finding.
      setLoaded((current) => {
        const latest = current?.finding;
        if (!current || !latest || latest.id !== filedId) return current;
        return {
          ...current,
          finding: {
            ...latest,
            status: latest.status === "new" ? "accepted" : latest.status,
            jira: latest.jira ? { ...latest.jira, issue, error: null } : latest.jira,
          },
        };
      });
      setCopyStatus(`Filed as ${issue.key}`);
    } catch (failure) {
      setCopyStatus(failure instanceof Error ? `Could not create the Jira issue. ${failure.message}` : "Could not create the Jira issue.");
    } finally {
      setFiling(false);
    }
  }
  async function fileInLinear() {
    if (!finding?.linear) return;
    setFilingLinear(true);
    setCopyStatus("");
    try {
      const filedId = finding.id;
      const { issue } = await fileFindingInLinear(filedId);
      // Merged like a Jira filing, into the finding shown now.
      setLoaded((current) => {
        const latest = current?.finding;
        if (!current || !latest || latest.id !== filedId) return current;
        return {
          ...current,
          finding: {
            ...latest,
            status: latest.status === "new" ? "accepted" : latest.status,
            linear: latest.linear ? { ...latest.linear, issue, error: null } : latest.linear,
          },
        };
      });
      setCopyStatus(`Filed as ${issue.identifier}`);
    } catch (failure) {
      setCopyStatus(failure instanceof Error ? `Could not create the Linear issue. ${failure.message}` : "Could not create the Linear issue.");
    } finally {
      setFilingLinear(false);
    }
  }
  async function copyPrompt() {
    if (!finding) return;
    try {
      await navigator.clipboard.writeText(finding.prompt);
      setCopyStatus("Prompt copied");
    } catch {
      setCopyStatus("Could not copy. Select and copy the prompt under Evidence instead.");
      return;
    }
    const { status } = await recordPromptCopied(finding.id).catch(() => ({ status: finding.status }));
    setFinding({ ...finding, status });
  }

  return <article className="signalDetail">
    <header>
      <nav className="workspaceBreadcrumb" aria-label="Breadcrumb"><Link to="/signal/findings">Findings</Link><span aria-hidden="true">›</span><span>{finding.id}</span></nav>
      <div className="signalDetailHeader"><div><h1>{finding.title}</h1><p>{finding.subtitle}</p></div>
        <div className="signalDetailActions">
          {finding.status !== "resolved" && <Button disabled={saving} onClick={() => void toggleIrrelevant()}>{irrelevant ? "Restore finding" : "Mark as irrelevant"}</Button>}
          {jiraIssue
            ? <a className="dsButton dsButton--secondary dsButton--medium" href={jiraIssue.url} target="_blank" rel="noreferrer">Open {jiraIssue.key}<IconArrowUpRight aria-hidden="true" size={14} /></a>
            : finding.jira?.enabled && <Button loading={filing} onClick={() => void fileInJira()}>Create Jira issue</Button>}
          {linearIssue
            ? <a className="dsButton dsButton--secondary dsButton--medium" href={linearIssue.url} target="_blank" rel="noreferrer">Open {linearIssue.identifier}<IconArrowUpRight aria-hidden="true" size={14} /></a>
            : finding.linear?.enabled && <Button loading={filingLinear} onClick={() => void fileInLinear()}>Create Linear issue</Button>}
          <Button variant="primary" onClick={() => void copyPrompt()}><IconCopy size={14} />Copy prompt</Button>
        </div>
      </div><span className="signalCopyStatus" role="status">{copyStatus}</span>
    </header>
    <div className="signalDetailColumns">
      <div className="signalDetailMain">
        <section><h2>Impact</h2><p>{finding.impact}</p></section>
        <section><h2>Root cause</h2><p>{finding.rootCause}</p></section>
        {finding.suggestedFix && <section><h2>Suggested fix</h2><p>{finding.suggestedFix}</p></section>}
        <section className="signalEvidence"><h2>Evidence</h2>
          {finding.evidence.map((item, index) => <EvidenceItem item={item} key={`${item.kind}-${index}`} />)}
        </section>
        <details className="signalPrompt">
          <summary>Prompt</summary>
          <pre><code>{finding.prompt}</code></pre>
        </details>
      </div>
      <aside className="signalProperties"><h2>Properties</h2><dl>
        <dt>Severity</dt><dd><Severity level={finding.severity} /></dd>
        <dt>Status</dt><dd>{findingStatusLabel(finding.status)}</dd>
        {finding.status === "resolved" && finding.resolvedAt && <><dt>Resolved</dt><dd>{foundLabel(new Date(finding.resolvedAt), new Date())}</dd></>}
        {finding.service && <><dt>Service</dt><dd>{finding.service}</dd></>}
        {finding.affectedUsers !== null && <><dt>Users</dt><dd>{finding.affectedUsers}</dd></>}
        {finding.affectedRequests !== null && <><dt>Requests</dt><dd>{finding.affectedRequests}</dd></>}
        <dt>Found</dt><dd>{foundLabel(new Date(finding.postedAt), new Date())}</dd>
        {jiraIssue
          ? <><dt>Jira</dt><dd><a href={jiraIssue.url} target="_blank" rel="noreferrer">{jiraIssue.key}</a></dd></>
          : finding.jira?.error && <><dt>Jira</dt><dd>Not filed: {finding.jira.error}</dd></>}
        {linearIssue
          ? <><dt>Linear</dt><dd><a href={linearIssue.url} target="_blank" rel="noreferrer">{linearIssue.identifier}</a></dd></>
          : finding.linear?.error && <><dt>Linear</dt><dd>Not filed: {finding.linear.error}</dd></>}
      </dl></aside>
    </div>
  </article>;
}


// A finding posted after the workspace's free findings ran out, before it
// chose a plan: what was found, not why, and the plans that open it.
function LockedFinding({ finding, onChosen }: { finding: SignalLockedFinding; onChosen: () => void }) {
  useDocumentTitle(`Signal · ${finding.id}`);
  return <article className="signalDetail">
    <header>
      <nav className="workspaceBreadcrumb" aria-label="Breadcrumb"><Link to="/signal/findings">Findings</Link><span aria-hidden="true">›</span><span>{finding.id}</span></nav>
      <div className="signalDetailHeader"><div>
        <h1>{finding.title}</h1>
        <p>Signal finished investigating this issue. Choose a plan to read what it found.</p>
      </div></div>
    </header>
    <div className="signalDetailColumns">
      <div className="signalDetailMain">
        <section className="signalSettingsCard signalLockedCard">
          <h2><IconLock size={14} aria-hidden="true" />This finding is locked</h2>
          <p>Your free findings are used. Choose a plan to unlock this one and keep getting full findings.</p>
          <ul>
            <li>Impact and root cause</li>
            <li>The evidence behind it</li>
            <li>A prompt to fix it with your coding agent</li>
          </ul>
          <LockedFindingPlans findingId={finding.id} onChosen={onChosen} />
          <p className="signalNote">The finding opens as soon as the payment goes through.</p>
        </section>
      </div>
      <aside className="signalProperties"><h2>Properties</h2><dl>
        <dt>Severity</dt><dd><Severity level={finding.severity} /></dd>
        <dt>Status</dt><dd>Locked</dd>
        {finding.service && <><dt>Service</dt><dd>{finding.service}</dd></>}
        <dt>Found</dt><dd>{foundLabel(new Date(finding.postedAt), new Date())}</dd>
      </dl></aside>
    </div>
  </article>;
}
