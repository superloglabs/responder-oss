import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { IconBan } from "@tabler/icons-react";
import { Button } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import { ModePill } from "./overview";
import {
  blockShieldUser,
  createManualShieldBan,
  fetchShieldBlocklist,
  markShieldUserSafe,
  revokeShieldBan,
  updateShieldSettings,
  type ShieldBlocklistResponse,
} from "./shield-api";

function isValidIpv4Literal(value: string): boolean {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/u.test(value)) return false;
  return value.split(".").every((octet) => Number(octet) <= 255);
}

function isValidIpLiteral(value: string): boolean {
  if (isValidIpv4Literal(value)) return true;
  if (!value.includes(":") || value.includes("/") || !/^[0-9a-fA-F:.]+$/u.test(value)) {
    return false;
  }
  if (/^:[^:]|[^:]:$/u.test(value)) return false;
  const doubleColonParts = value.split("::");
  if (doubleColonParts.length > 2) return false;

  const parseSide = (side: string): number | null => {
    if (side === "") return 0;
    const parts = side.split(":");
    let hextetCount = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (!part) return null;
      if (part.includes(".")) {
        if (i !== parts.length - 1 || !isValidIpv4Literal(part)) return null;
        hextetCount += 2;
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/u.test(part)) return null;
        hextetCount += 1;
      }
    }
    return hextetCount;
  };

  if (doubleColonParts.length === 1) {
    return parseSide(doubleColonParts[0]!) === 8;
  }
  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (left === null || right === null) return false;
  return left + right < 8;
}

function formatRemainingExpiry(iso: string): string {
  const diffMinutes = Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60_000));
  if (diffMinutes < 1) return "<1m left";
  if (diffMinutes < 60) return `${diffMinutes}m left`;
  const hours = diffMinutes / 60;
  if (hours < 24) return `${hours.toFixed(1).replace(/\.0$/u, "")}h left`;
  return `${Math.round(hours / 24)}d left`;
}

export function ShieldBlocklist() {
  useDocumentTitle("Shield · Blocklist");
  const [data, setData] = useState<ShieldBlocklistResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [targetInput, setTargetInput] = useState("");
  const [reasonInput, setReasonInput] = useState("Manual block");
  const [addingBlock, setAddingBlock] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [addingRule, setAddingRule] = useState(false);
  const [newRule, setNewRule] = useState("");
  const [savingRules, setSavingRules] = useState(false);

  async function reload() {
    const loaded = await fetchShieldBlocklist();
    setData(loaded);
  }

  useEffect(() => {
    let active = true;
    fetchShieldBlocklist()
      .then((loaded) => {
        if (active) setData(loaded);
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : "Could not load Shield blocklist.");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleAddManualBlock(event: React.FormEvent) {
    event.preventDefault();
    const target = targetInput.trim();
    if (!target) return;
    if (target.includes("/")) {
      setError("Enter a single IP address, email, or user ID (CIDR ranges are supported only under Never block).");
      return;
    }
    if (/^\d+(?:\.\d+)+$/u.test(target) && !isValidIpLiteral(target)) {
      setError("Enter a valid IPv4 address (four octets, each 0–255).");
      return;
    }
    setAddingBlock(true);
    setError(null);
    try {
      const reason = reasonInput.trim() || "Manual block";
      if (isValidIpLiteral(target)) {
        await createManualShieldBan({ ip: target, reason });
      } else {
        await blockShieldUser(target, { reason });
      }
      setTargetInput("");
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add block.");
    } finally {
      setAddingBlock(false);
    }
  }

  async function handleUnblockBan(banId: string) {
    setBusyId(banId);
    setError(null);
    try {
      await revokeShieldBan(banId);
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not unblock entry.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemoveSafeUser(actorId: string) {
    setBusyId(actorId);
    setError(null);
    try {
      await markShieldUserSafe(actorId, false);
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update safe status.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateRules(nextRules: string[]) {
    if (!data || savingRules) return;
    const previousRules = data.neverBlockRules;
    setSavingRules(true);
    setData({ ...data, neverBlockRules: nextRules });
    setError(null);
    try {
      await updateShieldSettings({ neverBlockRules: nextRules });
    } catch (cause) {
      setData((curr) => (curr ? { ...curr, neverBlockRules: previousRules } : curr));
      setError(cause instanceof Error ? cause.message : "Could not update rules.");
    } finally {
      setSavingRules(false);
    }
  }

  function commitPendingRule() {
    if (!data || savingRules) return;
    const clean = newRule.trim();
    if (clean && !data.neverBlockRules.includes(clean)) {
      void handleUpdateRules([...data.neverBlockRules, clean]);
    }
    setNewRule("");
    setAddingRule(false);
  }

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

  return (
    <section className="shieldContainer">
      <header className="shieldTopBar">
        <div className="shieldTopBar__left">
          <h1 className="shieldPageTitle">
            <IconBan size={16} stroke={2} />
            Blocklist
          </h1>
          <ModePill mode={data.uiMode} serviceHost={data.serviceHost} />
        </div>
      </header>

      {error ? (
        <p className="shieldErrorText" role="alert">
          {error}
        </p>
      ) : null}

      <form
        className="shieldSurface shieldSurface--tinted"
        onSubmit={(event) => void handleAddManualBlock(event)}
        style={{
          alignItems: "center",
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          padding: "14px 16px",
        }}
      >
        <label className="shieldSearchBox" style={{ flex: "1 1 220px", width: "auto" }}>
          <input
            aria-label="IP address, email, or user ID to block"
            onChange={(event) => setTargetInput(event.target.value)}
            placeholder="Block IP address, email, or user ID…"
            value={targetInput}
          />
        </label>
        <label className="shieldSearchBox" style={{ flex: "1 1 200px", width: "auto" }}>
          <input
            aria-label="Block reason"
            onChange={(event) => setReasonInput(event.target.value)}
            placeholder="Reason"
            value={reasonInput}
          />
        </label>
        <Button disabled={!targetInput.trim() || addingBlock} type="submit" variant="primary">
          {addingBlock ? "Blocking…" : "Block"}
        </Button>
      </form>

      <div className="shieldSurface">
        <div className="shieldTableHeaderBar">
          <div>
            <h2>Active blocks</h2>
          </div>
          <span style={{ color: "#666", fontSize: 12 }}>
            {data.activeBans.length} synced to SDK instances
          </span>
        </div>

        {data.activeBans.length === 0 ? (
          <div className="shieldCenteredState" style={{ padding: "36px 24px" }}>
            <p style={{ color: "#666" }}>No active IP or session blocks right now.</p>
          </div>
        ) : (
          <div className="shieldTableWrap">
            <table className="shieldTable">
              <thead>
                <tr>
                  <th scope="col">Target</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Added by</th>
                  <th scope="col">Expires</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {data.activeBans.map((ban) => {
                  const target =
                    [ban.ip, ban.authHash ? `session ${ban.authHash.slice(0, 8)}…` : null]
                      .filter(Boolean)
                      .join(" · ") || "Session";
                  return (
                    <tr key={ban.id}>
                      <td className="shieldMono">
                        <strong>{target}</strong>
                      </td>
                      <td>{ban.reason}</td>
                      <td style={{ color: "#666" }}>
                        {ban.source === "manual" ? "Your team" : "Shield"}
                      </td>
                      <td style={{ color: "#666", whiteSpace: "nowrap" }}>
                        {formatRemainingExpiry(ban.expiresAt)}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <Button
                          disabled={busyId === ban.id}
                          onClick={() => void handleUnblockBan(ban.id)}
                        >
                          Unblock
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

      <section className="shieldSettingsSection">
        <div className="shieldSettingsSection__head">
          <h2>Never block</h2>
          <p>Trusted CIDR ranges, webhook routes, and accounts marked safe by your team.</p>
        </div>

        <div className="shieldSettingsRows">
          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>IP ranges and machine routes</strong>
              <span>Requests matching these CIDRs or route globs are never blocked.</span>
            </div>
            <div className="shieldRuleChips">
              {data.neverBlockRules.map((rule) => (
                <span className="shieldRuleChip" key={rule}>
                  <code>{rule}</code>
                  <button
                    aria-label={`Remove ${rule}`}
                    disabled={savingRules}
                    onClick={() =>
                      void handleUpdateRules(data.neverBlockRules.filter((r) => r !== rule))
                    }
                    type="button"
                  >
                    ×
                  </button>
                </span>
              ))}
              {addingRule ? (
                <form
                  className="shieldAddRuleInline"
                  onSubmit={(event) => {
                    event.preventDefault();
                    commitPendingRule();
                  }}
                >
                  <input
                    aria-label="Add CIDR or route rule"
                    autoFocus
                    disabled={savingRules}
                    onBlur={commitPendingRule}
                    onChange={(event) => setNewRule(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        setNewRule("");
                        setAddingRule(false);
                      }
                    }}
                    placeholder="203.0.113.0/24"
                    value={newRule}
                  />
                </form>
              ) : (
                <button
                  className="shieldSubtleLink"
                  disabled={savingRules}
                  onClick={() => setAddingRule(true)}
                  style={{ fontWeight: 500 }}
                  type="button"
                >
                  + Add rule
                </button>
              )}
            </div>
          </div>

          <div className="shieldSettingRow">
            <div className="shieldSettingRow__copy">
              <strong>Users marked safe</strong>
              <span>
                {data.safeUsers.length === 0
                  ? "No users marked safe yet."
                  : `${data.safeUsers.length} ${data.safeUsers.length === 1 ? "user" : "users"} bypassed from blocking.`}
              </span>
            </div>
            <div className="shieldRuleChips">
              {data.safeUsers.map((u) => (
                <span className="shieldRuleChip" key={u.actorId}>
                  <Link
                    style={{ textDecoration: "none" }}
                    to={`/shield/users/${encodeURIComponent(u.actorId)}`}
                  >
                    {u.displayName}
                  </Link>
                  <button
                    aria-label={`Remove safe status for ${u.displayName}`}
                    disabled={busyId === u.actorId}
                    onClick={() => void handleRemoveSafeUser(u.actorId)}
                    type="button"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>
    </section>
  );
}
