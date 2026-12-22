import {
  adClickIdCookie,
  forgetAdClickId,
  rememberAdClickId,
} from "./ad-click-id";

const freebuffClickIdOptions = {
  cookieName: "responder_bfcid",
  queryParameter: "bfcid",
  // Freebuff click ids are opaque signed tokens of up to 600 characters, such
  // as bfc_1.<payload>. They are stored exactly as received.
  valuePattern: /^[A-Za-z0-9._~=-]{1,600}$/,
};

export function freebuffClickIdCookie(
  search: string,
  secure: boolean,
): string | null {
  return adClickIdCookie(search, secure, freebuffClickIdOptions);
}

/**
 * Persists the Freebuff ads click id from the landing URL in a first-party
 * cookie so the signup request carries it to the server, which reports the
 * conversion to Freebuff.
 */
export function rememberFreebuffClickId(
  landingSearch: string,
  document: Document = window.document,
) {
  rememberAdClickId(landingSearch, document, freebuffClickIdOptions);
}

export function forgetFreebuffClickId(document: Document = window.document) {
  forgetAdClickId(document, freebuffClickIdOptions);
}
