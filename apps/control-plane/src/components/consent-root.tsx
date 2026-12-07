import { createRoot } from "react-dom/client";
import { ConsentManager } from "./consent-manager";

// The consent manager renders in a React root of its own, so the page does
// not wait for it and the prerendered pages do not include it.
export function mountConsentManager(landingSearch: string): void {
  const container = document.createElement("div");
  container.id = "consent-root";
  document.body.append(container);
  createRoot(container).render(<ConsentManager landingSearch={landingSearch} />);
}
