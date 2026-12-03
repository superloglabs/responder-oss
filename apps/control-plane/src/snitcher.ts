// Snitcher visitor tracker, which identifies the companies visiting the public
// pages. It is disabled unless a deployment provides its public profile id at
// build time. c15t runs the loader only after the visitor grants marketing
// consent, and the loader starts the tracker only on a public page.

import type { redditPixel } from "@c15t/scripts/reddit-pixel";
import {
  normalizedDocumentPathname,
  publicDocumentPathnames,
} from "./public-routes";

// c15t's script type, which @c15t/scripts re-exports through its helpers.
type Script = ReturnType<typeof redditPixel>;

const namespace = "Snitcher";
// The tracker reads its settings from the script element with this id.
const loaderElementId = "__radar__";
const trackerSource = "https://cdn.snitcher.com/releases/latest/radar.min.js";

// The calls the vendor snippet queues until the tracker has loaded.
const queuedMethods = [
  "track",
  "page",
  "identify",
  "company",
  "group",
  "alias",
  "ready",
  "debug",
  "on",
  "off",
  "once",
  "trackClick",
  "trackSubmit",
  "trackLink",
  "trackForm",
  "pageview",
  "screen",
  "reset",
  "register",
  "setAnonymousId",
  "addSourceMiddleware",
  "addIntegrationMiddleware",
  "addDestinationMiddleware",
  "giveCookieConsent",
  "denyCookieConsent",
] as const;

type SnitcherMethod = (typeof queuedMethods)[number];

type SnitcherQueue = unknown[][] & {
  initialized?: boolean;
  _loaded?: boolean;
} & Partial<Record<SnitcherMethod, (...args: unknown[]) => unknown>>;

declare global {
  interface Window {
    Snitcher?: SnitcherQueue;
  }
}

export function snitcherProfileId(
  environment: ImportMetaEnv = import.meta.env,
): string | null {
  const profileId = environment.VITE_SNITCHER_PROFILE_ID?.trim();
  return profileId && /^[A-Za-z0-9_]+$/.test(profileId) ? profileId : null;
}

function isPublicPage(pathname: string) {
  return publicDocumentPathnames.includes(normalizedDocumentPathname(pathname));
}

/**
 * Runs the vendor's loader: a queue that holds calls until the tracker loads,
 * then the tracker script itself. The visitor has already consented, so the
 * tracker may keep their identity across sessions.
 */
export function startSnitcher(profileId: string) {
  if (window.Snitcher || document.getElementById(loaderElementId)) return;

  const queue: SnitcherQueue = [];
  for (const method of queuedMethods) {
    queue[method] = (...args: unknown[]) => {
      const current = window.Snitcher;
      if (!current) return undefined;
      if (current.initialized) return current[method]?.(...args);
      current.push([method, ...args]);
      return current;
    };
  }
  queue._loaded = true;
  window.Snitcher = queue;

  const script = document.createElement("script");
  script.async = true;
  script.id = loaderElementId;
  script.src = trackerSource;
  script.setAttribute(
    "data-settings",
    JSON.stringify({
      apiEndpoint: "https://radar.snitcher.com",
      cdn: "cdn.snitcher.com",
      // These settings override the ones saved in the Snitcher dashboard. The
      // tracker keeps running after the visitor navigates into the
      // application, so it must not record forms, clicks, or downloads there.
      features: {
        clickTracking: false,
        downloadTracking: false,
        formTracking: false,
      },
      namespace,
      profileId,
    }),
  );
  document.head.appendChild(script);

  queue.giveCookieConsent?.();
}

export function snitcherScripts(
  environment: ImportMetaEnv = import.meta.env,
): Script[] {
  const profileId = snitcherProfileId(environment);
  if (!profileId) return [];
  return [
    {
      id: "snitcher",
      category: "marketing",
      callbackOnly: true,
      onLoad() {
        if (isPublicPage(window.location.pathname)) startSnitcher(profileId);
      },
    },
  ];
}

// The tracker stores its visitor identity under this prefix, in cookies on the
// site's registrable domain and in localStorage.
const storagePrefix = `${namespace.toLowerCase()}_`;

function domainsOf(hostname: string): string[] {
  const labels = hostname.split(".");
  const domains: string[] = [];
  for (let index = 0; index < labels.length - 1; index += 1) {
    domains.push(labels.slice(index).join("."));
  }
  return domains;
}

/**
 * Clears the visitor identity the tracker stored, when consent is revoked.
 * The tracker only runs on public pages, so revoking consent elsewhere has no
 * tracker to ask; remove its cookies and localStorage entries directly too.
 */
export function forgetSnitcherVisitor() {
  if (typeof window === "undefined") return;
  window.Snitcher?.denyCookieConsent?.();

  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(storagePrefix)) window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable, for example when the browser blocks it.
  }

  const cookieNames = document.cookie
    .split(";")
    .map((cookie) => cookie.split("=")[0]?.trim() ?? "")
    .filter((name) => name.startsWith(storagePrefix));
  const expired = "expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  for (const name of cookieNames) {
    document.cookie = `${name}=; ${expired}`;
    for (const domain of domainsOf(window.location.hostname)) {
      document.cookie = `${name}=; ${expired}; domain=${domain}`;
    }
  }
}
