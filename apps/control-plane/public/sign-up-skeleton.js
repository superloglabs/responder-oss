// Shows the sign-up form's outline before the application script loads, on
// the pages where a new visitor signs up for telemetry: /telemetry/start, and
// /app from a Freebuff ad (src/freebuff-landing.ts). React replaces it on its
// first render. The markup matches src/components/sign-up-skeleton.tsx.
(() => {
  const { pathname, search } = globalThis.location;
  const source = new globalThis.URLSearchParams(search).get("utm_source")?.trim().toLowerCase();
  const signUp = pathname === "/telemetry/start" || (pathname === "/app" && source === "freebuff");
  const root = globalThis.document.getElementById("root");
  if (!signUp || !root || root.firstChild) return;

  const bar = (part) => `<span class="dsSkeleton signUpSkeleton__${part}"></span>`;
  const field = bar("label") + bar("input");
  root.innerHTML =
    '<main aria-busy="true" class="authPage" role="status">' +
    '<span class="srOnly">Loading Superlog…</span>' +
    '<section aria-hidden="true" class="authCard signUpSkeleton">' +
    '<div class="authBrand"><img alt="" draggable="false" src="/superlog-mark.svg"></div>' +
    bar("title") + bar("subtitle") + bar("button") + bar("button") +
    '<span class="signUpSkeleton__divider"></span>' +
    field + field + field + bar("submit") + bar("terms") + bar("terms") +
    "</section></main>";
})();
