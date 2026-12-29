import { useEffect, useState } from "react";
import { Link, Navigate, Outlet } from "react-router-dom";
import { IconSearch } from "@tabler/icons-react";
import { authClient } from "../auth-client";
import { Button } from "../design-system";
import { useOrganizationCapabilities } from "../organization-capabilities";
import { useDocumentTitle } from "../use-document-title";
import { SignalComputerIllustration } from "./computer-illustration";
import { useFirewall, type FirewallContext } from "./firewall-context";
import {
  decideFirewallAddress,
  fetchFirewall,
  fetchFirewallAddresses,
  type Firewall,
  type FirewallAddressPage,
  type FirewallAddressSummary,
} from "./firewall-model";
import { FirewallHeader, FirewallStatus, PausedNotice } from "./firewall-parts";
import { agoLabel, decisionLabel, firewallReasonLabels, groupAddressesByDay, listNames, timeLabel } from "./firewall-presentation";
import type { SignalPeriod } from "./model";
import { PeriodSelect } from "./shared";
import { useDebounced } from "./use-debounced";

const pageSize = 25;

// Loads the workspace's Firewall once for all of its pages.
export function FirewallLayout() {
  const organizationId = authClient.useSession().data?.session.activeOrganizationId;
  const capabilities = useOrganizationCapabilities();
  const [firewall, setFirewall] = useState<Firewall | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const offered = capabilities.includes("firewall");
  useEffect(() => {
    if (!offered) return;
    let current = true;
    fetchFirewall()
      .then((loaded) => { if (current) { setFirewall(loaded); setError(""); } })
      .catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : "Could not load Firewall."); });
    return () => { current = false; };
  }, [offered, attempt]);

  if (!offered) return <Navigate replace to="/signal/findings" />;
  if (!firewall || !organizationId) {
    return error
      ? <section className="signalEmpty">
        <p className="signalError" role="alert">{error}</p>
        <Button onClick={() => { setError(""); setAttempt((value) => value + 1); }}>Try again</Button>
      </section>
      : <p className="signalLoading" role="status">Loading…</p>;
  }
  return <Outlet context={{ firewall, organizationId, setFirewall } satisfies FirewallContext} />;
}

// Every caught address: those waiting for a decision first, then the rest by
// day.
export function FirewallFeed() {
  const { firewall } = useFirewall();
  return firewall.setupComplete ? <Feed firewall={firewall} /> : <Navigate replace to="/signal/firewall/setup" />;
}

function Feed({ firewall }: { firewall: Firewall }) {
  useDocumentTitle("Signal · Firewall");
  const [search, setSearch] = useState("");
  const [days, setDays] = useState<SignalPeriod>(14);
  const query = useDebounced(search, 250);
  const filters = `${days}|${query}`;
  // How many addresses to load. A new filter starts again from the first
  // ones; `attempt` loads the same ones again.
  const [requested, setRequested] = useState({ filters, limit: pageSize, attempt: 0 });
  if (requested.filters !== filters) setRequested({ filters, limit: pageSize, attempt: 0 });
  const [page, setPage] = useState<{ request: typeof requested | null; loaded: FirewallAddressPage | null; error: string }>({
    request: null, loaded: null, error: "",
  });
  useEffect(() => {
    let current = true;
    fetchFirewallAddresses({ days, search: query, limit: requested.limit })
      .then((loaded) => { if (current) setPage({ request: requested, loaded, error: "" }); })
      .catch((failure: unknown) => {
        if (!current) return;
        // Rows already shown for these filters stay; rows from other filters go.
        setPage((previous) => ({
          request: requested,
          loaded: previous.request?.filters === requested.filters ? previous.loaded : null,
          error: failure instanceof Error ? failure.message : "Could not load addresses.",
        }));
      });
    return () => { current = false; };
  }, [days, query, requested]);
  const [blocking, setBlocking] = useState<string | null>(null);
  const [blockError, setBlockError] = useState("");

  const loading = page.request !== requested;
  const loaded = page.request?.filters === filters ? page.loaded : null;
  const error = loading ? "" : page.error;
  const undecided = loaded?.undecided ?? [];
  const addresses = loaded?.addresses ?? [];
  const shown = undecided.length + addresses.length;
  const total = undecided.length + (loaded?.total ?? 0);
  const now = new Date();
  const reload = (limit = requested.limit) => setRequested((previous) => ({ ...previous, limit, attempt: previous.attempt + 1 }));

  async function block(address: FirewallAddressSummary) {
    setBlocking(address.id);
    setBlockError("");
    try {
      await decideFirewallAddress(address.id, "block");
    } catch (failure) {
      setBlockError(`Could not block ${address.address}. ${failure instanceof Error ? failure.message : "Try again."}`);
    } finally {
      setBlocking(null);
      // Also after a failure: someone else may have decided meanwhile.
      reload();
    }
  }

  return <section className="signalFirewall">
    <FirewallHeader />
    <div className="signalFilters">
      <label className="signalSearch"><IconSearch size={14} /><input aria-label="Search addresses" placeholder="Search addresses…" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      <PeriodSelect days={days} onChange={setDays} />
    </div>
    <PausedNotice firewall={firewall} />
    {(blockError || error) && <p className="signalError" role="alert">{blockError || error}</p>}
    {undecided.length > 0 && <section className="signalFindingGroup" aria-label="Need a decision">
      <h2>Need a decision</h2>
      <div className="signalTableSurface signalFirewallTable signalFirewallTable--undecided"><table>
        <colgroup><col /><col /><col /><col /><col /></colgroup>
        <thead><tr><th scope="col">Address</th><th scope="col">Reason</th><th scope="col">Decision</th><th scope="col">Caught</th><th scope="col"><span className="srOnly">Action</span></th></tr></thead>
        <tbody>{undecided.map((address) => <tr key={address.id}>
          <AddressCells address={address} now={now} />
          <td>{agoLabel(new Date(address.caughtAt), now)}</td>
          <td><Button aria-label={`Block ${address.address}`} disabled={blocking !== null} loading={blocking === address.id} onClick={() => void block(address)}>Block</Button></td>
        </tr>)}</tbody>
      </table></div>
    </section>}
    {groupAddressesByDay(addresses, now).map((group) => <section className="signalFindingGroup" aria-label={group.label} key={group.key}>
      <h2>{group.label}</h2>
      <div className="signalTableSurface signalFirewallTable"><table>
        <colgroup><col /><col /><col /><col /></colgroup>
        <thead><tr><th scope="col">Address</th><th scope="col">Reason</th><th scope="col">Decision</th><th scope="col">Time</th></tr></thead>
        <tbody>{group.addresses.map((address) => <tr key={address.id}>
          <AddressCells address={address} now={now} />
          <td>{timeLabel(new Date(address.caughtAt))}</td>
        </tr>)}</tbody>
      </table></div>
    </section>)}
    {!loading && !error && shown === 0 && (query.trim() || days !== 14
      ? <div className="signalEmpty">
        <h2>No matching addresses</h2><p>Try another search or date range.</p><Button onClick={() => { setSearch(""); setDays(14); }}>Clear filters</Button>
      </div>
      : <NothingCaught firewall={firewall} />)}
    {(loading || error || shown > 0) && <footer className="signalListFooter">
      <span role="status">{shown > 0 ? `Showing ${shown} of ${total} ${total === 1 ? "address" : "addresses"}` : loading ? "Loading…" : ""}</span>
      {!loading && error
        ? <Button onClick={() => reload()}>Try again</Button>
        : addresses.length < (loaded?.total ?? 0) && <Button loading={loading} onClick={() => reload(requested.limit + pageSize)}>Load more</Button>}
    </footer>}
  </section>;
}

// The cells both tables start with: the address, why it was caught, and what
// was decided.
function AddressCells({ address, now }: { address: FirewallAddressSummary; now: Date }) {
  const decision = decisionLabel(address, now);
  return <>
    <td><Link className="signalFirewallAddress" to={`/signal/firewall/address/${address.id}`}>{address.address}</Link></td>
    <td><span className="signalFirewallCell">{firewallReasonLabels[address.reason]}<small>{address.detail}</small></span></td>
    <td><span className="signalFirewallCell">
      <FirewallStatus tone={decision.tone}>{decision.text}</FirewallStatus>
      {decision.detail && <small>{decision.detail}</small>}
    </span></td>
  </>;
}

function NothingCaught({ firewall }: { firewall: Firewall }) {
  return <div className="signalEmpty signalEmpty--waiting">
    <SignalComputerIllustration />
    <h2>{firewall.enabled ? "Nothing caught yet" : "Firewall is off"}</h2>
    {firewall.enabled
      ? <p>Superlog is watching the access logs of {listNames(firewall.accountNames)}. Every address it catches will show up here.</p>
      : <p>Superlog is not watching for bad addresses. Turn it on in <Link to="/signal/firewall/settings">Settings</Link>.</p>}
  </div>;
}
