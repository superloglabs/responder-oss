import { useEffect, useId, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "../design-system";
import { useDocumentTitle } from "../use-document-title";
import { decideFirewallAddress, fetchFirewallAddress, type FirewallAddressDetail, type FirewallChart } from "./firewall-model";
import { FirewallStatus } from "./firewall-parts";
import { dateTimeLabel, decisionLabel, firewallChartPaths, firewallShortReasonLabels, statusLabel, timeLabel } from "./firewall-presentation";

type Action = Parameters<typeof decideFirewallAddress>[1];

const failures: Record<Action, string> = {
  block: "Could not block this address.",
  unblock: "Could not unblock this address.",
  "never-block": "Could not add this address to the never-block list.",
};

export function FirewallAddress() {
  const { addressId = "" } = useParams();
  // The loaded address keeps its ID, so opening another one shows loading.
  const [loaded, setLoaded] = useState<{ id: string; address?: FirewallAddressDetail; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [acting, setActing] = useState<Action | null>(null);
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);
  const address = loaded?.id === addressId ? loaded.address : undefined;
  useDocumentTitle(address ? `Firewall · ${address.address}` : "Signal · Firewall");
  useEffect(() => {
    let current = true;
    fetchFirewallAddress(addressId)
      .then((result) => { if (current) setLoaded({ id: addressId, address: result }); })
      .catch((failure: unknown) => {
        if (current) setLoaded({ id: addressId, error: failure instanceof Error ? failure.message : "Could not load this address." });
      });
    return () => { current = false; };
  }, [addressId, attempt]);

  if (loaded?.id !== addressId) return <p className="signalLoading" role="status">Loading…</p>;
  if (!address) {
    return <section className="signalEmpty">
      <h1>Could not load this address</h1>
      <p role="alert">{loaded.error}</p>
      <Button onClick={() => { setLoaded(null); setAttempt((value) => value + 1); }}>Try again</Button>
      <Link to="/signal/firewall">Back to Firewall</Link>
    </section>;
  }

  async function decide(action: Action) {
    setActing(action);
    setActionError(null);
    try {
      const next = await decideFirewallAddress(addressId, action);
      // Another address opened meanwhile is left alone.
      setLoaded((previous) => previous?.id === addressId ? { id: addressId, address: next } : previous);
    } catch (failure) {
      setActionError({ id: addressId, message: `${failures[action]} ${failure instanceof Error ? failure.message : "Try again."}` });
    } finally {
      setActing(null);
    }
  }

  const now = new Date();
  const blocked = address.status === "blocked";
  const mainAction = blocked ? "unblock" : "block";
  return <article className="signalFirewallDetail">
    <header>
      <nav className="workspaceBreadcrumb" aria-label="Breadcrumb"><Link to="/signal/firewall">Firewall</Link><span aria-hidden="true">›</span><span>{address.address}</span></nav>
      <div className="signalFirewallDetail__title">
        <h1>{address.address}</h1>
        <div className="signalDetailActions">
          {address.status !== "never_block" && <Button disabled={acting !== null} loading={acting === "never-block"} onClick={() => void decide("never-block")}>Never block this address</Button>}
          <Button disabled={acting !== null} loading={acting === mainAction} onClick={() => void decide(mainAction)}>{blocked ? "Unblock" : "Block"}</Button>
        </div>
      </div>
      <p>{address.summary}</p>
      {actionError?.id === addressId && <p className="signalError" role="alert">{actionError.message}</p>}
    </header>
    <div className="signalFirewallDetail__columns">
      <div className="signalFirewallDetail__main">
        <section>
          <h2>Why it was caught</h2>
          <p>{address.explanation}</p>
          {address.problem && <p className="signalFirewallNotice">Superlog could not block it. {address.problem}</p>}
          <RequestsChart chart={address.chart} />
        </section>
        <section>
          <h2>Decisions</h2>
          <div className="signalTableSurface signalFirewallTable signalFirewallTable--decisions"><table>
            <colgroup><col /><col /><col /></colgroup>
            <thead><tr><th scope="col">Decision</th><th scope="col">Details</th><th scope="col">When</th></tr></thead>
            <tbody>{address.decisions.map((decision) => <tr key={decision.id}>
              <td><FirewallStatus tone={decision.tone}>{decision.decision}</FirewallStatus></td>
              <td>{decision.details}</td>
              <td>{dateTimeLabel(new Date(decision.at), now)}</td>
            </tr>)}</tbody>
          </table></div>
        </section>
        {address.requests.length > 0 && <section>
          <h2>Requests</h2>
          <div className="signalTableSurface signalFirewallTable signalFirewallTable--requests"><table>
            <colgroup><col /><col /><col /></colgroup>
            <thead><tr><th scope="col">Path</th><th scope="col">Requests</th><th scope="col">Answer</th></tr></thead>
            <tbody>{address.requests.map((request, index) => <tr key={index}>
              <td><code>{request.method} {request.path}</code></td>
              <td>{request.count.toLocaleString("en-US")}</td>
              <td>{request.status}</td>
            </tr>)}</tbody>
          </table></div>
        </section>}
      </div>
      <aside className="signalFirewallDetail__properties">
        <h2>Properties</h2>
        <dl>
          <dt>Status</dt><dd><FirewallStatus tone={decisionLabel(address, now).tone}>{statusLabel(address)}</FirewallStatus></dd>
          <dt>Reason</dt><dd>{firewallShortReasonLabels[address.reason]}</dd>
          <dt>{address.provider === "vercel" ? "Team" : "Account"}</dt><dd>{address.accountName}</dd>
          <dt>Site</dt><dd>{address.site}</dd>
          <dt>Caught</dt><dd>{dateTimeLabel(new Date(address.caughtAt), now)}</dd>
          {blocked && address.blockedUntil && <><dt>Ends</dt><dd>{dateTimeLabel(new Date(address.blockedUntil), now)}</dd></>}
        </dl>
      </aside>
    </div>
  </article>;
}

const plot = { width: 589, height: 132, top: 17, bottom: 118.5 };

function RequestsChart({ chart }: { chart: FirewallChart }) {
  const gradient = useId();
  const paths = firewallChartPaths(chart, plot);
  const first = chart.points[0];
  const last = chart.points.at(-1);
  return <figure className="signalFirewallChart">
    <figcaption><strong>{chart.title}</strong><span>{chart.total}</span></figcaption>
    <svg viewBox={`0 0 ${plot.width} ${plot.height}`} preserveAspectRatio="none" role="img" aria-label={`${chart.title}: ${chart.total}. ${chart.baselineLabel}.`}>
      <defs><linearGradient id={gradient} x1="0" y1={plot.top} x2="0" y2={plot.bottom} gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="#e0483a" stopOpacity=".2" /><stop offset="1" stopColor="#e0483a" stopOpacity=".02" />
      </linearGradient></defs>
      <path d={`M0 ${paths.baselineY}H${plot.width}`} stroke="#cfcbc4" strokeDasharray="3 3" />
      {paths.area && <path d={paths.area} fill={`url(#${gradient})`} stroke="none" />}
      {paths.quiet && <path d={paths.quiet} stroke="#b0afae" strokeWidth="1.75" />}
      {paths.spike && <path d={paths.spike} stroke="#e0483a" strokeWidth="2" />}
    </svg>
    {first && last && <div className="signalFirewallChart__footer">
      <span>{timeLabel(new Date(first.at))}</span>
      <span><i aria-hidden="true" />{chart.baselineLabel}</span>
      <span>{timeLabel(new Date(last.at))}</span>
    </div>}
  </figure>;
}
