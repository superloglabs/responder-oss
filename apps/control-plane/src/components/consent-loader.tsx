import { useEffect } from "react";
import { consentPreferences } from "../consent-preferences";

// Loads the cookie consent manager once the application has committed its
// first render, when the browser is next idle.
export function ConsentLoader() {
  useEffect(() => {
    const load = () => void consentPreferences.load();
    if ("requestIdleCallback" in window) {
      const handle = window.requestIdleCallback(load, { timeout: 2000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = setTimeout(load, 0);
    return () => clearTimeout(timer);
  }, []);
  return null;
}
