import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  IconChevronDown,
  IconChevronUp,
  IconSearch,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import { Button } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import { ModePill, OutcomeBadge } from "./overview";
import {
  blockShieldUser,
  fetchShieldUserDetail,
  fetchShieldUsers,
  formatCompactNumber,
  markShieldUserSafe,
  unblockShieldUser,
  type ShieldLoggedRequest,
  type ShieldUserDetail as ShieldUserDetailData,
  type ShieldUsersFilter,
  type ShieldUsersPeriod,
  type ShieldUsersResponse,
  type ShieldUserSummary,
} from "./shield-api";

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function formatUtcClock(iso: string): string {
  const d = new Date(iso);
  return d.toISOString().slice(11, 19);
}

function formatShortDayTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const hm = d.toISOString().slice(11, 16);
  if (sameDay) return `Today, ${hm}`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}, ${hm}`;
}

function formatUtcDayTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const hm = d.toISOString().slice(11, 16);
  if (sameDay) return `Today, ${hm} UTC`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}, ${hm} UTC`;
}

function formatUtcTimestampWithDay(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const hms = d.toISOString().slice(11, 19);
  if (sameDay) return `Today ${hms} UTC`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}, ${hms} UTC`;
}

function httpReasonPhrase(status: number): string {
  if (status === 200) return "200 OK";
  if (status === 201) return "201 Created";
  if (status === 401) return "401 Unauthorized";
  if (status === 403) return "403 Forbidden";
  if (status === 404) return "404 Not Found";
  if (status === 429) return "429 Too Many Requests";
  return `${status}`;
}

function shellSingleQuote(value: string): string {
  const sanitized = value.replace(/[\r\n\0]+/gu, " ");
  return `'${sanitized.replace(/'/gu, "'\\''")}'`;
}

function buildCurlCommand(req: ShieldLoggedRequest): string {
  const protocol = req.host.startsWith("localhost") ? "http" : "https";
  const safeMethod = req.method.replace(/[^A-Za-z]/gu, "") || "GET";
  const lines = [`curl -i -X ${safeMethod} ${shellSingleQuote(`${protocol}://${req.host}${req.uri}`)}`];
  for (const [k, v] of Object.entries(req.headers)) {
    if (k === "host") continue;
    const safeName = k.replace(/[^A-Za-z0-9_-]/gu, "");
    if (!safeName) continue;
    lines.push(`  -H ${shellSingleQuote(`${safeName}: ${v}`)}`);
  }
  return lines.join(" \\\n");
}

function userSubtitle(u: ShieldUserSummary): string {
  if (u.isSignedIn) {
    const parts = [u.userId ?? u.planLabel ?? "Signed in"];
    parts.push(`${u.ipsSeen.length} ${u.ipsSeen.length === 1 ? "IP" : "IPs"}`);
    return parts.join(" · ");
  }
  return `Signed out · ${u.originNetwork}`;
}

export function ShieldUsers() {
  useDocumentTitle("Shield · Users");
  const navigate = useNavigate();
  const [period, setPeriod] = useState<ShieldUsersPeriod>("14d");
  const [filter, setFilter] = useState<ShieldUsersFilter>("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 200);
  const [busyActorId, setBusyActorId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const mutationEpochRef = useRef(0);

  const filterKey = `${period}|${filter}|${debouncedSearch}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    data?: ShieldUsersResponse;
    error?: string;
  } | null>(null);

  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    const poll = (isBackground: boolean) => {
      const epochAtStart = mutationEpochRef.current;
      fetchShieldUsers({ period, filter, search: debouncedSearch })
        .then((data) => {
          if (current && mutationEpochRef.current === epochAtStart) {
            setLoaded({ key: filterKey, data });
          }
        })
        .catch((cause: unknown) => {
          if (current && !isBackground && mutationEpochRef.current === epochAtStart) {
            setLoaded({
              key: filterKey,
              error: cause instanceof Error ? cause.message : "Could not load Shield users.",
            });
          }
        })
        .finally(() => {
          if (current) {
            timer = window.setTimeout(() => poll(true), 5000);
          }
        });
    };
    poll(false);
    return () => {
      current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [period, filter, debouncedSearch, filterKey, reloadTick]);

  async function handleToggleBlock(
    event: React.MouseEvent,
    user: ShieldUserSummary,
  ) {
    event.stopPropagation();
    mutationEpochRef.current += 1;
    setBusyActorId(user.actorId);
    setActionError(null);
    try {
      if (user.status === "blocked") {
        await unblockShieldUser(user.actorId);
      } else {
        await blockShieldUser(user.actorId);
      }
      setReloadTick((n) => n + 1);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not update user status.");
    } finally {
      setBusyActorId(null);
    }
  }

  const data = loaded?.data;
  const error = loaded?.key === filterKey ? loaded.error : undefined;

  if (!data) {
    return error ? (
      <div className="shieldCenteredState">
        <p className="shieldErrorText" role="alert">
          {error}
        </p>
      </div>
    ) : (
      <p className="shieldLoading" role="status">
        Loading…
      </p>
    );
  }

  const { summary, counts, flaggedActivity, users } = data;
  const maxBar = Math.max(
    1,
    ...flaggedActivity.map((d) => d.blocked + d.watching),
  );
  const flaggedPct =
    summary.totalRequests > 0
      ? ((summary.flaggedRequests / summary.totalRequests) * 100).toFixed(1)
      : "0.0";
  const periodDaysLabel = period === "7d" ? "7 days" : period === "30d" ? "30 days" : "14 days";

  return (
    <section className="shieldContainer">
      <header className="shieldTopBar">
        <h1 className="shieldPageTitle">
          <IconUsers size={16} stroke={2} />
          Users
        </h1>
      </header>

      {error || actionError ? (
        <p className="shieldErrorText" role="alert">
          {error ?? actionError}
        </p>
      ) : null}

      <div className="shieldSurface shieldSurface--tinted shieldSummaryBar">
        <div className="shieldSummaryBar__stats">
          <div className="shieldSummaryStat">
            <strong>{summary.usersSeen.toLocaleString()}</strong>
            <span>Users seen, {periodDaysLabel}</span>
          </div>
          <div className="shieldSummaryStat">
            <strong>{summary.blocked.toLocaleString()}</strong>
            <span>Blocked</span>
          </div>
          <div className="shieldSummaryStat">
            <strong>{summary.watching.toLocaleString()}</strong>
            <span>Watching</span>
          </div>
        </div>

        <ModePill mode={summary.uiMode} serviceHost={summary.serviceHost} />
      </div>

      <div className="shieldSurface shieldCardPad">
        <div className="shieldCardHeader">
          <h2>Requests from flagged users</h2>
          <span style={{ color: "#666", fontSize: 12 }}>
            {summary.flaggedRequests.toLocaleString()} of{" "}
            {summary.totalRequests.toLocaleString()} requests · {flaggedPct}%
          </span>
        </div>

        <div className="shieldBarChart" style={{ height: 126 }}>
          <div aria-hidden="true" className="shieldBarChart__axis">
            <span>{formatCompactNumber(maxBar)}</span>
            <span>{formatCompactNumber(Math.round(maxBar / 2))}</span>
            <span>0</span>
          </div>
          <div className="shieldBarChart__plot">
            <div className="shieldBarChart__bars">
              {flaggedActivity.map((bar, idx) => {
                const blockedH = (bar.blocked / maxBar) * 100;
                const watchingH = (bar.watching / maxBar) * 100;
                return (
                  <div
                    className="shieldBarCol"
                    key={idx}
                    title={`${bar.label}: ${bar.blocked} blocked, ${bar.watching} watching`}
                  >
                    {watchingH > 0 ? (
                      <span
                        className="shieldBarSeg--watching"
                        style={{
                          borderRadius: "2px 2px 0 0",
                          height: `${Math.max(3, watchingH)}%`,
                        }}
                      />
                    ) : null}
                    {blockedH > 0 ? (
                      <span
                        className="shieldBarSeg--blocked"
                        style={{
                          borderRadius: watchingH > 0 ? 0 : "2px 2px 0 0",
                          height: `${Math.max(3, blockedH)}%`,
                        }}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
            <div className="shieldBarChart__labels">
              {flaggedActivity
                .filter((_, idx) => idx % 3 === 0 || idx === flaggedActivity.length - 1)
                .map((b, i) => (
                  <span key={i}>{b.label}</span>
                ))}
            </div>
          </div>
        </div>

        <div
          className="shieldLegendInline"
          style={{ borderTop: "0.5px solid #00000012", paddingTop: 10 }}
        >
          <span>
            <i
              aria-hidden="true"
              className="shieldSwatch"
              style={{ background: "var(--shield-red-bar)" }}
            />
            Blocked <strong>{summary.blockedRequests.toLocaleString()}</strong>
          </span>
          <span>
            <i
              aria-hidden="true"
              className="shieldSwatch"
              style={{ background: "var(--shield-amber-bar)" }}
            />
            From users Shield is watching{" "}
            <strong>{summary.watchingRequests.toLocaleString()}</strong>
          </span>
        </div>
      </div>

      <div className="shieldFilterToolbar">
        <div className="shieldFilterToolbar__left">
          <label className="shieldSearchBox">
            <IconSearch size={14} />
            <input
              aria-label="Search email, user ID, or IP"
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search email, user ID, or IP…"
              value={search}
            />
          </label>

          <div aria-label="Filter users by status" className="shieldSegGroup" role="group">
            {(
              [
                { label: "All", value: "all", count: null },
                { label: "Blocked", value: "blocked", count: counts.blocked },
                { label: "Watching", value: "watching", count: counts.watching },
                { label: "Allowed", value: "allowed", count: null },
              ] as const
            ).map((opt) => (
              <button
                aria-pressed={filter === opt.value}
                key={opt.value}
                onClick={() => setFilter(opt.value)}
                type="button"
              >
                {opt.label}
                {opt.count !== null ? (
                  <span className="shieldSegGroup__count">{opt.count}</span>
                ) : null}
              </button>
            ))}
          </div>
        </div>

        <select
          aria-label="Date range"
          className="shieldSelect"
          onChange={(event) => setPeriod(event.target.value as ShieldUsersPeriod)}
          style={{ minWidth: 132 }}
          value={period}
        >
          <option value="7d">Last 7 days</option>
          <option value="14d">Last 14 days</option>
          <option value="30d">Last 30 days</option>
        </select>
      </div>

      <div className="shieldSurface">
        {users.length === 0 ? (
          <div className="shieldCenteredState">
            <h3>No matching users</h3>
            <p style={{ color: "#666" }}>
              Adjust your search filter or send traffic through your Shield middleware.
            </p>
          </div>
        ) : (
          <div className="shieldTableWrap">
            <table className="shieldTable shieldTable--clickable">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col" style={{ textAlign: "right" }}>
                    Requests
                  </th>
                  <th scope="col">What Shield thinks</th>
                  <th scope="col">Score</th>
                  <th scope="col">Status</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const scoreColor =
                    user.status === "blocked"
                      ? "var(--shield-red)"
                      : user.status === "watching"
                        ? "var(--shield-amber)"
                        : "#666";
                  return (
                    <tr
                      key={user.actorId}
                      onClick={() =>
                        navigate(`/shield/users/${encodeURIComponent(user.actorId)}`)
                      }
                    >
                      <td>
                        <div className="shieldCellStack">
                          <strong>
                            <Link
                              className="shieldRowPrimaryLink"
                              onClick={(event) => event.stopPropagation()}
                              to={`/shield/users/${encodeURIComponent(user.actorId)}`}
                            >
                              {user.displayName}
                            </Link>
                          </strong>
                          <span>{userSubtitle(user)}</span>
                        </div>
                      </td>
                      <td
                        className="shieldMono"
                        style={{ color: "#333", textAlign: "right" }}
                      >
                        {user.requestCount.toLocaleString()}
                      </td>
                      <td style={{ color: "#333" }}>{user.explanation}</td>
                      <td className="shieldMono" style={{ color: scoreColor }}>
                        {user.status === "safe" ? "—" : user.score.toFixed(2)}
                      </td>
                      <td>
                        <OutcomeBadge decision={user.status} />
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <Button
                          disabled={busyActorId === user.actorId}
                          onClick={(event) => void handleToggleBlock(event, user)}
                        >
                          {user.status === "blocked" ? "Unblock" : "Block"}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <footer className="shieldListFooter">
        <span>
          Showing {users.length} of {summary.usersSeen.toLocaleString()} users · flagged first
        </span>
      </footer>
    </section>
  );
}

type LogFilter = "all" | "blocked" | "watching" | "allowed";

export function ShieldUserDetail() {
  const { userId: actorId = "" } = useParams();
  useDocumentTitle(actorId ? `Shield · ${actorId}` : "Shield · User");

  const [loaded, setLoaded] = useState<{
    actorId: string;
    user?: ShieldUserDetailData;
    blockLine: number;
    error?: string;
  } | null>(null);
  const [pathFilter, setPathFilter] = useState("");
  const [decisionFilter, setDecisionFilter] = useState<LogFilter>("all");
  const [ipFilter, setIpFilter] = useState("all");
  const [selectedReqId, setSelectedReqId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"block" | "safe" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const detailMutationEpochRef = useRef(0);

  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    const poll = (isBackground: boolean) => {
      const epochAtStart = detailMutationEpochRef.current;
      fetchShieldUserDetail(actorId)
        .then((res) => {
          if (!current || detailMutationEpochRef.current !== epochAtStart) return;
          setLoaded({ actorId, user: res.user, blockLine: res.blockLine });
        })
        .catch((cause: unknown) => {
          if (!current || isBackground || detailMutationEpochRef.current !== epochAtStart) return;
          setLoaded({
            actorId,
            blockLine: 0.95,
            error: cause instanceof Error ? cause.message : "Could not load user activity.",
          });
        })
        .finally(() => {
          if (current) {
            timer = window.setTimeout(() => poll(true), 5000);
          }
        });
    };
    poll(false);
    return () => {
      current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [actorId]);

  const user = loaded?.actorId === actorId ? loaded.user : undefined;
  const blockLine = loaded?.actorId === actorId ? loaded.blockLine : 0.95;
  const error = loaded?.actorId === actorId ? loaded.error : undefined;

  const allRequests = user?.recentRequests ?? [];
  const matchesRequestFilters = (
    req: ShieldLoggedRequest,
    nextDecision: LogFilter,
    nextIp: string,
    nextPath: string,
  ) => {
    if (nextDecision !== "all" && req.decision !== nextDecision) return false;
    if (nextIp !== "all" && req.ip !== nextIp) return false;
    if (nextPath.trim() && !req.uri.toLowerCase().includes(nextPath.trim().toLowerCase())) {
      return false;
    }
    return true;
  };
  const filteredRequests = allRequests.filter((req) =>
    matchesRequestFilters(req, decisionFilter, ipFilter, pathFilter),
  );

  const selectedIndex = selectedReqId
    ? filteredRequests.findIndex((r) => r.id === selectedReqId)
    : -1;
  const selectedRequest = selectedIndex >= 0 ? filteredRequests[selectedIndex]! : null;

  useEffect(() => {
    if (!selectedRequest) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.target instanceof HTMLElement &&
        (event.target.matches("input, textarea, select") || event.target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "Escape") {
        setSelectedReqId(null);
      } else if (event.key === "ArrowDown" && selectedIndex < filteredRequests.length - 1) {
        event.preventDefault();
        setSelectedReqId(filteredRequests[selectedIndex + 1]!.id);
      } else if (event.key === "ArrowUp" && selectedIndex > 0) {
        event.preventDefault();
        setSelectedReqId(filteredRequests[selectedIndex - 1]!.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedRequest, selectedIndex, filteredRequests]);

  if (!user) {
    return error ? (
      <div className="shieldCenteredState">
        <p className="shieldErrorText" role="alert">
          {error}
        </p>
        <Link className="shieldNavButton" to="/shield/users">
          Back to Users
        </Link>
      </div>
    ) : (
      <p className="shieldLoading" role="status">
        Loading…
      </p>
    );
  }

  async function handleToggleBlock() {
    if (!user) return;
    detailMutationEpochRef.current += 1;
    const targetActorId = user.actorId;
    setBusyAction("block");
    setActionError(null);
    try {
      const updated =
        user.status === "blocked"
          ? await unblockShieldUser(targetActorId)
          : await blockShieldUser(targetActorId);
      setLoaded((prev) =>
        prev && prev.actorId === targetActorId && prev.user
          ? { ...prev, user: { ...prev.user, ...updated.user, recentRequests: prev.user.recentRequests } }
          : prev,
      );
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not update user block.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleSafe() {
    if (!user) return;
    detailMutationEpochRef.current += 1;
    const targetActorId = user.actorId;
    setBusyAction("safe");
    setActionError(null);
    try {
      const nextSafe = user.status !== "safe";
      const updated = await markShieldUserSafe(targetActorId, nextSafe);
      setLoaded((prev) =>
        prev && prev.actorId === targetActorId && prev.user
          ? { ...prev, user: { ...prev.user, ...updated.user, recentRequests: prev.user.recentRequests } }
          : prev,
      );
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not update safe status.");
    } finally {
      setBusyAction(null);
    }
  }

  function handleExportJson() {
    if (!user) return;
    const blob = new Blob([JSON.stringify(user, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `shield-${user.actorId.replace(/[^A-Za-z0-9._-]+/gu, "_")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCopyCurl(req: ShieldLoggedRequest) {
    setActionError(null);
    try {
      await navigator.clipboard.writeText(buildCurlCommand(req));
      setCopiedCurl(true);
      window.setTimeout(() => setCopiedCurl(false), 1600);
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "Could not copy cURL command to clipboard.",
      );
    }
  }

  const logCounts = {
    all: allRequests.length,
    blocked: allRequests.filter((r) => r.decision === "blocked").length,
    watching: allRequests.filter((r) => r.decision === "watching").length,
    allowed: allRequests.filter((r) => r.decision === "allowed").length,
  };

  return (
    <div className="shieldDetailSplit">
      <section className="shieldDetailMain">
        <nav aria-label="Breadcrumb" className="shieldBreadcrumb">
          <Link to="/shield/users">Users</Link>
          <span aria-hidden="true">›</span>
          <span>{user.displayName}</span>
        </nav>

        <header className="shieldTopBar">
          <h1>{user.displayName}</h1>
          <div className="shieldTopBar__right">
            <Button
              disabled={busyAction !== null}
              onClick={() => void handleToggleSafe()}
            >
              {user.status === "safe" ? "Unmark safe" : "Mark as safe"}
            </Button>
            <Button
              disabled={busyAction !== null}
              onClick={() => void handleToggleBlock()}
              variant="primary"
            >
              {user.status === "blocked" ? "Unblock" : "Block"}
            </Button>
          </div>
        </header>

        {actionError ? (
          <p className="shieldErrorText" role="alert">
            {actionError}
          </p>
        ) : null}

        <div className="shieldPropsBar">
          <div className="shieldPropItem">
            <span>Status</span>
            <div>
              <OutcomeBadge decision={user.status} />
            </div>
          </div>
          <div className="shieldPropItem">
            <span>Score</span>
            <strong className="shieldMono">{user.score.toFixed(2)}</strong>
          </div>
          <div className="shieldPropItem">
            <span>Abuse</span>
            <strong>{user.pattern ?? "None"}</strong>
          </div>
          <div className="shieldPropItem">
            <span>First seen</span>
            <strong>{formatShortDayTime(user.firstSeenAt)}</strong>
          </div>
          <div className="shieldPropItem">
            <span>Last seen</span>
            <strong>{formatShortDayTime(user.lastSeenAt)}</strong>
          </div>
          <div className="shieldPropItem">
            <span>Blocked until</span>
            <strong>{formatUtcDayTime(user.blockedUntil)}</strong>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="shieldCardHeader">
            <h2>Activity log</h2>
            <span className="shieldLiveTag">
              <i aria-hidden="true" className="shieldDot shieldDot--green" />
              Live
            </span>
          </div>

          <div className="shieldFilterToolbar">
            <div className="shieldFilterToolbar__left">
              <label className="shieldSearchBox" style={{ width: 190 }}>
                <IconSearch size={14} />
                <input
                  aria-label="Filter by path"
                  onChange={(event) => {
                    const nextPath = event.target.value;
                    setPathFilter(nextPath);
                    if (
                      selectedReqId &&
                      !allRequests.some(
                        (r) =>
                          r.id === selectedReqId &&
                          matchesRequestFilters(r, decisionFilter, ipFilter, nextPath),
                      )
                    ) {
                      setSelectedReqId(null);
                    }
                  }}
                  placeholder="Filter by path"
                  value={pathFilter}
                />
              </label>

              <div aria-label="Filter activity log" className="shieldSegGroup" role="group">
                {(
                  [
                    { label: "All", value: "all", count: logCounts.all },
                    { label: "Blocked", value: "blocked", count: logCounts.blocked },
                    { label: "Watching", value: "watching", count: logCounts.watching },
                    { label: "Allowed", value: "allowed", count: logCounts.allowed },
                  ] as const
                ).map((opt) => (
                  <button
                    aria-pressed={decisionFilter === opt.value}
                    key={opt.value}
                    onClick={() => {
                      const nextDecision = opt.value;
                      setDecisionFilter(nextDecision);
                      if (
                        selectedReqId &&
                        !allRequests.some(
                          (r) =>
                            r.id === selectedReqId &&
                            matchesRequestFilters(r, nextDecision, ipFilter, pathFilter),
                        )
                      ) {
                        setSelectedReqId(null);
                      }
                    }}
                    type="button"
                  >
                    {opt.label}
                    <span className="shieldSegGroup__count">{opt.count}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
              <select
                aria-label="Filter by IP"
                className="shieldSelect"
                onChange={(event) => {
                  const nextIp = event.target.value;
                  setIpFilter(nextIp);
                  if (
                    selectedReqId &&
                    !allRequests.some(
                      (r) =>
                        r.id === selectedReqId &&
                        matchesRequestFilters(r, decisionFilter, nextIp, pathFilter),
                    )
                  ) {
                    setSelectedReqId(null);
                  }
                }}
                style={{ minWidth: 112 }}
                value={ipFilter}
              >
                <option value="all">All IPs ({user.ipsSeen.length})</option>
                {user.ipsSeen.map((ip) => (
                  <option key={ip} value={ip}>
                    {ip}
                  </option>
                ))}
              </select>

              <Button onClick={handleExportJson}>Export</Button>
            </div>
          </div>

          <div className="shieldSurface">
            <div className="shieldTableWrap">
              <table className="shieldTable shieldTable--clickable">
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">IP</th>
                    <th scope="col">Request</th>
                    {!selectedRequest ? (
                      <>
                        <th scope="col">HTTP</th>
                        <th scope="col">Score</th>
                        <th scope="col">Shield</th>
                      </>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {filteredRequests.map((req) => {
                    const isSelected = req.id === selectedRequest?.id;
                    const barColor =
                      req.decision === "blocked"
                        ? "var(--shield-red-bar)"
                        : req.decision === "watching"
                          ? "var(--shield-amber-bar)"
                          : "var(--shield-green)";
                    const httpMod =
                      req.status >= 500
                        ? " shieldHttpStatus--err"
                        : req.status >= 400
                          ? " shieldHttpStatus--warn"
                          : "";

                    return (
                      <Fragment key={req.id}>
                        {req.triggeredBlock ? (
                          <tr className="shieldMilestoneRow">
                            <td colSpan={selectedRequest ? 3 : 6}>
                              <span
                                style={{
                                  alignItems: "center",
                                  display: "inline-flex",
                                  gap: 8,
                                }}
                              >
                                <i
                                  aria-hidden="true"
                                  className="shieldDot shieldDot--red"
                                />
                                <strong>Blocked</strong> Score passed the block line (
                                {blockLine.toFixed(2)}). Session and all {user.ipsSeen.length}{" "}
                                {user.ipsSeen.length === 1 ? "IP" : "IPs"} blocked
                                {user.blockedUntil
                                  ? ` until ${formatUtcDayTime(user.blockedUntil)}.`
                                  : "."}
                              </span>
                            </td>
                          </tr>
                        ) : null}

                        <tr
                          className={isSelected ? "isSelected" : undefined}
                          onClick={() =>
                            setSelectedReqId((curr) => (curr === req.id ? null : req.id))
                          }
                        >
                          <td className="shieldMono" style={{ color: "#666", whiteSpace: "nowrap" }}>
                            {formatUtcClock(req.ts)}
                          </td>
                          <td className="shieldMono" style={{ color: "#555", whiteSpace: "nowrap" }}>
                            {req.ip}
                          </td>
                          <td className="shieldMono">
                            <button
                              aria-expanded={isSelected}
                              className="shieldRowActionBtn"
                              onClick={(event) => {
                                event.stopPropagation();
                                setSelectedReqId((curr) => (curr === req.id ? null : req.id));
                              }}
                              type="button"
                            >
                              <span style={{ color: "#777", marginRight: 8 }}>{req.method}</span>
                              <span style={{ color: "#161616" }}>{req.path}</span>
                            </button>
                          </td>
                          {!selectedRequest ? (
                            <>
                              <td>
                                <span className={`shieldHttpStatus${httpMod}`}>{req.status}</span>
                              </td>
                              <td>
                                <span className="shieldScoreMini">
                                  <span className="shieldScoreMini__track">
                                    <span
                                      style={{
                                        background: barColor,
                                        width: `${Math.max(5, Math.round(req.score * 100))}%`,
                                      }}
                                    />
                                  </span>
                                  <span className="shieldMono">{req.score.toFixed(2)}</span>
                                </span>
                              </td>
                              <td>
                                <OutcomeBadge decision={req.decision} />
                              </td>
                            </>
                          ) : null}
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <footer className="shieldListFooter">
            <span>
              Showing {filteredRequests.length} of {allRequests.length} requests
            </span>
          </footer>
        </div>
      </section>

      {selectedRequest ? (
        <aside aria-label="Request inspector" className="shieldDrawer">
          <header className="shieldDrawer__head">
            <div className="shieldDrawer__titleRow">
              <div className="shieldDrawer__reqTitle" title={`${selectedRequest.method} ${selectedRequest.path}`}>
                <span>{selectedRequest.method}</span>
                {selectedRequest.path}
              </div>
              <div className="shieldDrawer__nav">
                <button
                  aria-label="Previous request"
                  className="shieldIconBtn"
                  disabled={selectedIndex <= 0}
                  onClick={() => setSelectedReqId(filteredRequests[selectedIndex - 1]!.id)}
                  type="button"
                >
                  <IconChevronUp size={14} />
                </button>
                <button
                  aria-label="Next request"
                  className="shieldIconBtn"
                  disabled={selectedIndex >= filteredRequests.length - 1}
                  onClick={() => setSelectedReqId(filteredRequests[selectedIndex + 1]!.id)}
                  type="button"
                >
                  <IconChevronDown size={14} />
                </button>
                <button
                  aria-label="Close inspector"
                  className="shieldIconBtn"
                  onClick={() => setSelectedReqId(null)}
                  type="button"
                >
                  <IconX size={14} />
                </button>
              </div>
            </div>
            <div className="shieldDrawer__sub">
              {formatUtcTimestampWithDay(selectedRequest.ts)} · {selectedRequest.ip}
            </div>
          </header>

          <div className="shieldDrawer__body">
            <section className="shieldDrawerSection">
              <h3>Shield</h3>
              <dl className="shieldDrawerKv">
                <dt>Decision</dt>
                <dd>
                  <OutcomeBadge decision={selectedRequest.decision} />
                </dd>
                <dt>Score</dt>
                <dd>
                  <strong className="shieldMono">{selectedRequest.score.toFixed(2)}</strong>{" "}
                  {selectedRequest.scoreDelta !== 0 ? (
                    <span style={{ color: "#666", fontSize: 12 }}>
                      {selectedRequest.scoreDelta > 0 ? "up" : "down"}{" "}
                      {Math.abs(selectedRequest.scoreDelta).toFixed(2)} from the last request
                    </span>
                  ) : null}
                </dd>
                <dt>Block line</dt>
                <dd className="shieldMono">{blockLine.toFixed(2)}</dd>
                <dt>Time added</dt>
                <dd className="shieldMono">{selectedRequest.addedMs} ms</dd>
              </dl>
            </section>

            {Object.keys(selectedRequest.query).length > 0 ? (
              <section className="shieldDrawerSection">
                <h3>Query</h3>
                <div className="shieldCodeSurface">
                  {Object.entries(selectedRequest.query).map(([k, v]) => (
                    <div className="shieldCodeSurface__pair" key={k}>
                      <span>{k}</span>
                      <span>{v}</span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="shieldDrawerSection">
              <h3>Request headers</h3>
              <div className="shieldCodeSurface">
                {Object.entries(selectedRequest.headers).map(([k, v]) => (
                  <div className="shieldCodeSurface__pair" key={k}>
                    <span>{k}</span>
                    <span>{v}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="shieldDrawerSection">
              <div className="shieldDrawerSection__head">
                <h3>Response</h3>
                <span className="shieldMono" style={{ color: "#666", fontSize: 12 }}>
                  <span
                    style={{
                      color:
                        selectedRequest.status >= 400 ? "#b4690e" : "var(--shield-green)",
                    }}
                  >
                    {httpReasonPhrase(selectedRequest.status)}
                  </span>{" "}
                  · {selectedRequest.latencyMs} ms · {selectedRequest.bytes} B
                </span>
              </div>
              <div className="shieldCodeSurface">
                <span>{selectedRequest.responseBodyPreview}</span>
              </div>
            </section>
          </div>

          <footer className="shieldDrawer__foot">
            <span>
              Request {selectedRequest.index} of {allRequests.length}
            </span>
            <Button onClick={() => void handleCopyCurl(selectedRequest)}>
              {copiedCurl ? "Copied" : "Copy as cURL"}
            </Button>
          </footer>
        </aside>
      ) : null}
    </div>
  );
}
