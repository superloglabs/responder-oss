import { useOutletContext } from "react-router-dom";
import type { Firewall } from "./firewall-model";

export interface FirewallContext {
  firewall: Firewall;
  organizationId: string;
  setFirewall: (firewall: Firewall) => void;
}

// The workspace's Firewall, loaded by the layout of its pages.
export function useFirewall() {
  return useOutletContext<FirewallContext>();
}
