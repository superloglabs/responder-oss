const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

// Ad click ids are opaque URL-safe tokens. Rejecting anything else keeps a
// landing URL from smuggling cookie attributes and caps the stored value.
const DEFAULT_CLICK_ID_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;

export interface AdClickIdCookieOptions {
  cookieName: string;
  queryParameter: string;
  /** Accepted click ids; must exclude cookie delimiters and whitespace. */
  valuePattern?: RegExp;
}

export function adClickIdCookie(
  search: string,
  secure: boolean,
  options: AdClickIdCookieOptions,
): string | null {
  const clickId = new URLSearchParams(search)
    .get(options.queryParameter)
    ?.trim();
  const pattern = options.valuePattern ?? DEFAULT_CLICK_ID_PATTERN;
  if (!clickId || !pattern.test(clickId)) return null;
  return (
    `${options.cookieName}=${clickId}; Max-Age=${COOKIE_MAX_AGE_SECONDS};` +
    ` Path=/; SameSite=Lax${secure ? "; Secure" : ""}`
  );
}

/**
 * Stores the click id from the landing URL's query string. Callers pass the
 * query captured at page load because the visitor may navigate before granting
 * marketing consent.
 */
export function rememberAdClickId(
  landingSearch: string,
  document: Document,
  options: AdClickIdCookieOptions,
) {
  const cookie = adClickIdCookie(
    landingSearch,
    document.location.protocol === "https:",
    options,
  );
  if (cookie) document.cookie = cookie;
}

export function forgetAdClickId(
  document: Document,
  options: AdClickIdCookieOptions,
) {
  document.cookie = `${options.cookieName}=; Max-Age=0; Path=/`;
}
