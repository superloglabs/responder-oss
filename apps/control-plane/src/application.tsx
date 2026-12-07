import { App } from "./app";
import { BrowserAnalyticsIdentity } from "./components/browser-analytics-identity";
import { BrowserAnalyticsPageviews } from "./components/browser-analytics-pageviews";
import { BrowserMonitoringIdentity } from "./components/browser-monitoring-identity";

// The application inside its router. The browser and the prerender of public
// pages render this same tree, so the browser hydrates the prerendered HTML
// instead of discarding it. The consent manager mounts separately, after the
// first render (main.tsx).
export function Application() {
  return (
    <>
      <BrowserAnalyticsIdentity />
      <BrowserAnalyticsPageviews />
      <BrowserMonitoringIdentity />
      <App />
    </>
  );
}
