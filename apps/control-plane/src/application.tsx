import { App } from "./app";
import { BrowserAnalyticsIdentity } from "./components/browser-analytics-identity";
import { BrowserAnalyticsPageviews } from "./components/browser-analytics-pageviews";
import { BrowserMonitoringIdentity } from "./components/browser-monitoring-identity";
import { ConsentLoader } from "./components/consent-loader";

// The application inside its router. The browser and the prerender of public
// pages render this same tree, so the browser hydrates the prerendered HTML
// instead of discarding it. The consent manager mounts in a root of its own
// after the first render (ConsentLoader).
export function Application() {
  return (
    <>
      <BrowserAnalyticsIdentity />
      <BrowserAnalyticsPageviews />
      <BrowserMonitoringIdentity />
      <ConsentLoader />
      <App />
    </>
  );
}
