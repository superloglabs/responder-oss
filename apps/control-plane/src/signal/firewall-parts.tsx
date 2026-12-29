import { NavLink } from "react-router-dom";
import { IconAlertTriangle } from "@tabler/icons-react";
import { FirewallIcon } from "../components/firewall-icon";
import type { Firewall } from "./firewall-model";
import { timeLabel, type FirewallTone } from "./firewall-presentation";

// The page's title, with its two views to switch between.
export function FirewallHeader() {
  return <header className="signalFirewallHeader">
    <h1 className="signalListHeading"><FirewallIcon size={16} stroke={2} />Firewall</h1>
    <nav className="signalFirewallViews" aria-label="Firewall views">
      <NavLink end to="/signal/firewall">Feed</NavLink>
      <NavLink to="/signal/firewall/settings">Settings</NavLink>
    </nav>
  </header>;
}

// A state or decision, with a dot in its color.
export function FirewallStatus({ tone, children }: { tone: FirewallTone; children: string }) {
  return <span className={`signalFirewallStatus signalFirewallStatus--${tone}`}><i aria-hidden="true" />{children}</span>;
}

// Shown while Superlog stopped blocking on its own.
export function PausedNotice({ firewall }: { firewall: Firewall }) {
  if (!firewall.pausedUntil) return null;
  return <p className="signalFirewallNotice" role="status">
    <IconAlertTriangle aria-hidden="true" size={14} />
    Automatic blocking is paused until {timeLabel(new Date(firewall.pausedUntil))}. Too many addresses qualified in an hour, so a recent release may be refusing real users.
  </p>;
}
