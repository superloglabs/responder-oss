import { monitoring } from "./monitoring";

// The consent manager loads after the page's first render, in a React root of
// its own. The "Cookie settings" button opens its dialog through this module;
// a click before it has loaded loads it and opens the dialog once it mounts.
export function createConsentPreferences(
  mount: () => Promise<void>,
  onError: (error: unknown) => void = () => undefined,
) {
  let opener: (() => void) | null = null;
  let openWhenRegistered = false;
  let loading: Promise<void> | undefined;

  function load(): Promise<void> {
    loading ??= mount().catch((error: unknown) => {
      // A failed load can be tried again, for example by the next click. The
      // click that waited for this one is dropped, so a later load does not
      // open the dialog by itself.
      loading = undefined;
      openWhenRegistered = false;
      onError(error);
    });
    return loading;
  }

  return {
    load,
    open() {
      if (opener) {
        opener();
        return;
      }
      openWhenRegistered = true;
      void load();
    },
    register(open: () => void): () => void {
      opener = open;
      if (openWhenRegistered) {
        openWhenRegistered = false;
        open();
      }
      return () => {
        if (opener === open) opener = null;
      };
    },
  };
}

let landingSearch = "";

// The query the page loaded with, which may carry ad click ids. The consent
// manager stores them once the visitor allows marketing.
export function setConsentLandingSearch(search: string): void {
  landingSearch = search;
}

export const consentPreferences = createConsentPreferences(
  () =>
    import("./components/consent-root").then(({ mountConsentManager }) =>
      mountConsentManager(landingSearch),
    ),
  (error) => monitoring.captureGlobalError(error, "onunhandledrejection"),
);
