import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { IconArrowRight, IconLayoutGrid } from "@tabler/icons-react";
import { Button } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import {
  fetchShieldOverview,
  formatCompactNumber,
  formatRelativeTime,
  shieldModePillLabel,
  simulateShieldProbe,
  type ShieldOverviewPeriod,
  type ShieldOverviewResponse,
  type ShieldRequestDecision,
  type ShieldUiMode,
} from "./shield-api";

const PERIOD_OPTIONS: Array<{ label: string; value: ShieldOverviewPeriod; caption: string }> = [
  { label: "24h", value: "24h", caption: "last 24 hours" },
  { label: "7d", value: "7d", caption: "last 7 days" },
  { label: "30d", value: "30d", caption: "last 30 days" },
  { label: "All", value: "all", caption: "all time" },
];

type RecentFilter = "all" | "blocked" | "watching";

export function ModePill({ mode, serviceHost }: { mode: ShieldUiMode; serviceHost: string | null }) {
  const modifier =
    mode === "block"
      ? " shieldModePill--live"
      : mode === "watch"
        ? " shieldModePill--watch"
        : "";
  return (
    <span className={`shieldModePill${modifier}`}>
      <i aria-hidden="true" />
      {shieldModePillLabel(mode, serviceHost)}
    </span>
  );
}

function avatarInitials(displayName: string, isSignedIn: boolean): string {
  if (!isSignedIn || /^\d+\.\d+\.\d+\.\d+$/.test(displayName)) return "—";
  const handle = displayName.split("@")[0] ?? displayName;
  const parts = handle.split(/[._-]+/u).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return handle.slice(0, 2).toUpperCase();
}

function RiskSignal({ score }: { score: number }) {
  const tier = score >= 0.85 ? "high" : score >= 0.45 ? "med" : "low";
  const label = tier === "high" ? "High" : tier === "med" ? "Medium" : "Low";
  const scoreColor =
    tier === "high" ? "var(--shield-red)" : tier === "med" ? "var(--shield-amber)" : "#666";

  return (
    <span className="shieldRiskCell">
      <span aria-hidden="true" className={`shieldSignalBars shieldSignalBars--${tier}`}>
        <i />
        <i />
        <i />
      </span>
      <span style={{ minWidth: 48 }}>{label}</span>
      <span className="shieldMono" style={{ color: scoreColor }}>
        {score.toFixed(2)}
      </span>
    </span>
  );
}

export function OutcomeBadge({ decision }: { decision: ShieldRequestDecision | "safe" }) {
  const label =
    decision === "blocked"
      ? "Blocked"
      : decision === "watching"
        ? "Watching"
        : decision === "safe"
          ? "Safe"
          : "Allowed";
  const dotMod =
    decision === "blocked" ? "red" : decision === "watching" ? "amber" : "green";
  return (
    <span className={`shieldOutcome shieldOutcome--${decision}`}>
      <i aria-hidden="true" className={`shieldDot shieldDot--${dotMod}`} />
      {label}
    </span>
  );
}

export function ShieldOverview() {
  useDocumentTitle("Shield · Overview");
  const navigate = useNavigate();
  const [period, setPeriod] = useState<ShieldOverviewPeriod>("7d");
  const [recentFilter, setRecentFilter] = useState<RecentFilter>("all");
  const [loaded, setLoaded] = useState<{
    period: ShieldOverviewPeriod;
    data?: ShieldOverviewResponse;
    error?: string;
  } | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const periodRef = useRef(period);

  useEffect(() => {
    periodRef.current = period;
    let current = true;
    let timer: number | undefined;
    const poll = (isBackground: boolean) => {
      fetchShieldOverview(period)
        .then((data) => {
          if (!current) return;
          setLoaded({ period, data });
          setLiveError(null);
        })
        .catch((cause: unknown) => {
          if (!current) return;
          const msg = cause instanceof Error ? cause.message : "Could not load Shield overview.";
          if (!isBackground) {
            setLoaded({ period, error: msg });
          } else {
            setLiveError(`Live refresh failed: ${msg}`);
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
  }, [period, reloadTick]);

  async function handleSendSampleTraffic() {
    setSimulating(true);
    setActionError(null);
    try {
      await simulateShieldProbe();
      const targetPeriod = periodRef.current;
      const refreshed = await fetchShieldOverview(targetPeriod);
      if (periodRef.current === targetPeriod) {
        setLoaded({ period: targetPeriod, data: refreshed });
      }
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not send sample traffic.");
    } finally {
      setSimulating(false);
    }
  }

  const data = loaded?.period === period ? loaded.data : undefined;
  const error = loaded?.period === period ? loaded.error : undefined;

  if (!data) {
    return error ? (
      <div className="shieldCenteredState">
        <p className="shieldErrorText" role="alert">
          {error}
        </p>
        <Button
          onClick={() => {
            setLoaded(null);
            setReloadTick((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </div>
    ) : (
      <p className="shieldLoading" role="status">
        Loading…
      </p>
    );
  }

  const { dashboard } = data;
  const { metrics, activity, origins, recentRequests } = dashboard;
  const periodCaption =
    PERIOD_OPTIONS.find((p) => p.value === period)?.caption ?? "last 7 days";

  const maxBucket = Math.max(
    1,
    ...activity.buckets.map((b) => b.allowed + b.watching + b.blocked),
  );
  const topOriginCount = Math.max(1, origins.rows[0]?.blockedRequests ?? 1);

  const visibleRequests = recentRequests.filter((row) => {
    if (recentFilter === "blocked") return row.decision === "blocked";
    if (recentFilter === "watching") return row.decision === "watching";
    return true;
  });

  const bucketCount = activity.buckets.length;
  const targetLabels = Math.min(7, bucketCount);
  const labelIndices = new Set<number>();
  for (let i = 0; i < targetLabels; i++) {
    labelIndices.add(
      targetLabels <= 1 ? 0 : Math.round((i * (bucketCount - 1)) / (targetLabels - 1)),
    );
  }

  return (
    <section className="shieldContainer">
      <header className="shieldTopBar">
        <div className="shieldTopBar__left">
          <h1 className="shieldPageTitle">
            <IconLayoutGrid size={16} stroke={2} />
            Overview
          </h1>
          <ModePill mode={dashboard.uiMode} serviceHost={dashboard.serviceHost} />
        </div>

        <div className="shieldTopBar__right">
          <div aria-label="Time range" className="shieldSegGroup" role="group">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                aria-pressed={period === opt.value}
                key={opt.value}
                onClick={() => setPeriod(opt.value)}
                type="button"
              >
                {opt.label}
              </button>
            ))}
          </div>

          <Link className="shieldNavButton" to="/shield/users">
            All users <IconArrowRight size={13} />
          </Link>
        </div>
      </header>

      {actionError ? (
        <p className="shieldErrorText" role="alert">
          {actionError}
        </p>
      ) : null}
      {liveError ? (
        <p className="shieldErrorText" role="status">
          {liveError}
        </p>
      ) : null}

      <div className="shieldMetricStrip">
        <div className="shieldMetricTile">
          <span className="shieldMetricTile__label">Requests checked</span>
          <strong className="shieldMetricTile__value">
            {metrics.requestsChecked.toLocaleString()}
          </strong>
          <span className="shieldMetricTile__sub">
            From {metrics.uniqueUsers.toLocaleString()}{" "}
            {metrics.uniqueUsers === 1 ? "user" : "users"}, {periodCaption}
          </span>
        </div>

        <div className="shieldMetricTile">
          <span className="shieldMetricTile__label">
            <i aria-hidden="true" className="shieldDot shieldDot--red" />
            Blocked requests
          </span>
          <strong className="shieldMetricTile__value">
            {metrics.blockedRequests.toLocaleString()}
          </strong>
          <span className="shieldMetricTile__sub">{metrics.blockedPercent}% of all requests</span>
        </div>

        <div className="shieldMetricTile">
          <span className="shieldMetricTile__label">Users blocked</span>
          <strong className="shieldMetricTile__value">
            {metrics.usersBlocked.toLocaleString()}
          </strong>
          <span className="shieldMetricTile__sub">
            {metrics.usersBlockedByShield} by Shield, {metrics.usersBlockedByTeam} by your team
          </span>
        </div>

        <div className="shieldMetricTile">
          <span className="shieldMetricTile__label">
            <i aria-hidden="true" className="shieldDot shieldDot--amber" />
            Watching, not blocked
          </span>
          <strong className="shieldMetricTile__value">
            {metrics.usersWatching.toLocaleString()}
          </strong>
          <span className="shieldMetricTile__sub">Users under the block line</span>
        </div>
      </div>

      <div className="shieldOverviewGrid">
        <div className="shieldSurface shieldCardPad">
          <div className="shieldCardHeader">
            <h2>Activity</h2>
            <div className="shieldLegendInline">
              <span>
                <i
                  aria-hidden="true"
                  className="shieldSwatch"
                  style={{ background: "var(--shield-neutral-bar)" }}
                />
                Allowed <strong>{formatCompactNumber(activity.totals.allowed)}</strong>
              </span>
              <span>
                <i
                  aria-hidden="true"
                  className="shieldSwatch"
                  style={{ background: "var(--shield-amber-bar)" }}
                />
                Watching <strong>{formatCompactNumber(activity.totals.watching)}</strong>
              </span>
              <span>
                <i
                  aria-hidden="true"
                  className="shieldSwatch"
                  style={{ background: "var(--shield-red-bar)" }}
                />
                Blocked <strong>{formatCompactNumber(activity.totals.blocked)}</strong>
              </span>
            </div>
          </div>

          <div className="shieldBarChart">
            <div aria-hidden="true" className="shieldBarChart__axis">
              <span>{formatCompactNumber(maxBucket)}</span>
              <span>{formatCompactNumber(Math.round(maxBucket / 2))}</span>
              <span>0</span>
            </div>
            <div className="shieldBarChart__plot">
              <div className="shieldBarChart__bars">
                {activity.buckets.map((bucket, idx) => {
                  const blockedH = (bucket.blocked / maxBucket) * 100;
                  const watchingH = (bucket.watching / maxBucket) * 100;
                  const allowedH = (bucket.allowed / maxBucket) * 100;
                  return (
                    <div
                      className="shieldBarCol"
                      key={idx}
                      title={`${bucket.label}: ${bucket.allowed} allowed, ${bucket.watching} watching, ${bucket.blocked} blocked`}
                    >
                      {blockedH > 0 ? (
                        <span
                          className="shieldBarSeg--blocked"
                          style={{ height: `${Math.max(2, blockedH)}%` }}
                        />
                      ) : null}
                      {watchingH > 0 ? (
                        <span
                          className="shieldBarSeg--watching"
                          style={{ height: `${Math.max(2, watchingH)}%` }}
                        />
                      ) : null}
                      {allowedH > 0 ? (
                        <span
                          className="shieldBarSeg--allowed"
                          style={{ height: `${Math.max(2, allowedH)}%` }}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="shieldBarChart__labels">
                {activity.buckets
                  .filter((_, idx) => labelIndices.has(idx))
                  .map((b, i) => (
                    <span key={i}>{b.label}</span>
                  ))}
              </div>
            </div>
          </div>

          <div className="shieldSpikeCallout">
            <div className="shieldSpikeCallout__left">
              <i
                aria-hidden="true"
                className={`shieldDot ${activity.biggestSpike ? "shieldDot--red" : "shieldDot--green"}`}
              />
              <span>
                {activity.biggestSpike ??
                  "No blocked spikes recorded in this window. Shield is monitoring incoming requests."}
              </span>
            </div>
            <Link to="/shield/users">See users →</Link>
          </div>
        </div>

        <div className="shieldSurface shieldCardPad">
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <h2>Where blocked requests come from</h2>
            <span style={{ color: "#777", fontSize: 12 }}>
              {origins.totalLocations}{" "}
              {origins.totalLocations === 1 ? "location" : "locations"}, {periodCaption}
            </span>
          </div>

          {origins.rows.length === 0 ? (
            <p style={{ color: "#777", fontSize: 12.5, paddingTop: 12 }}>
              No blocked requests yet in this period.
            </p>
          ) : (
            <div className="shieldOriginList">
              {origins.rows.map((orig) => (
                <div className="shieldOriginRow" key={`${orig.location}-${orig.network}`}>
                  <div className="shieldOriginRow__top">
                    <div>
                      <strong>{orig.location}</strong> <span>· {orig.network}</span>
                    </div>
                    <span className="shieldOriginRow__count">
                      {formatCompactNumber(orig.blockedRequests)}
                    </span>
                  </div>
                  <div className="shieldOriginTrack">
                    <span
                      style={{
                        width: `${Math.max(6, (orig.blockedRequests / topOriginCount) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="shieldSurface">
        <div className="shieldTableHeaderBar">
          <div style={{ alignItems: "center", display: "flex", gap: 10 }}>
            <h2>Recent requests</h2>
            <span className="shieldLiveTag">
              <i aria-hidden="true" className="shieldDot shieldDot--green" />
              Live
            </span>
          </div>

          <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
            <div aria-label="Filter recent requests" className="shieldSegGroup" role="group">
              {(
                [
                  { label: "All", value: "all" },
                  { label: "Blocked", value: "blocked" },
                  { label: "Watching", value: "watching" },
                ] as const
              ).map((opt) => (
                <button
                  aria-pressed={recentFilter === opt.value}
                  key={opt.value}
                  onClick={() => setRecentFilter(opt.value)}
                  type="button"
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <Link className="shieldNavButton" to="/shield/users">
              View all <IconArrowRight size={13} />
            </Link>
          </div>
        </div>

        {visibleRequests.length === 0 ? (
          <div className="shieldCenteredState">
            <h3>No requests matching this view yet</h3>
            <p style={{ color: "#666", maxWidth: 420 }}>
              Connect your API middleware in Setup, or send a simulated probing burst to inspect
              how Shield scores and quarantines attackers.
            </p>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                loading={simulating}
                onClick={() => void handleSendSampleTraffic()}
                variant="primary"
              >
                Send test traffic
              </Button>
              <Link className="shieldNavButton" to="/shield/setup">
                Open Setup
              </Link>
            </div>
          </div>
        ) : (
          <div className="shieldTableWrap">
            <table className="shieldTable shieldTable--clickable">
              <thead>
                <tr>
                  <th scope="col">Time ↓</th>
                  <th scope="col">User</th>
                  <th scope="col">Origin</th>
                  <th scope="col">Pattern</th>
                  <th scope="col">Risk</th>
                  <th scope="col">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {visibleRequests.slice(0, 12).map((row) => (
                  <tr
                    key={row.id}
                    onClick={() =>
                      navigate(`/shield/users/${encodeURIComponent(row.actorId)}`)
                    }
                  >
                    <td style={{ color: "#666", whiteSpace: "nowrap" }}>
                      {formatRelativeTime(row.ts)}
                    </td>
                    <td>
                      <div className="shieldUserCell">
                        <span aria-hidden="true" className="shieldAvatar">
                          {avatarInitials(row.displayName, row.isSignedIn)}
                        </span>
                        <div className="shieldCellStack">
                          <strong>
                            <Link
                              className="shieldRowPrimaryLink"
                              onClick={(event) => event.stopPropagation()}
                              to={`/shield/users/${encodeURIComponent(row.actorId)}`}
                            >
                              {row.displayName}
                            </Link>
                          </strong>
                          <span>{row.subtitle}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="shieldCellStack">
                        <span style={{ color: "#161616" }}>{row.originLocation}</span>
                        <span>{row.originNetwork}</span>
                      </div>
                    </td>
                    <td>
                      {row.pattern ? (
                        <span className="shieldPatternBadge">{row.pattern}</span>
                      ) : (
                        <span style={{ color: "#888" }}>None</span>
                      )}
                    </td>
                    <td>
                      <RiskSignal score={row.score} />
                    </td>
                    <td>
                      <OutcomeBadge decision={row.decision} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
