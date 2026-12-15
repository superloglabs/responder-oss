import { getDatabase } from "./client.js";
import { userSignupSources } from "./schema.js";

export type SignupEntry = "freebuff" | "invitation" | "mcp" | "unknown" | "web";

export interface SignupSource {
  entry: SignupEntry;
  entryPath: string | null;
  utmCampaign: string | null;
  utmMedium: string | null;
  utmSource: string | null;
}

// MCP clients send people to this page to sign in or sign up.
const mcpSignInPath = "/oauth/authorize";
// Campaign tags are short labels. Anything else is dropped rather than stored.
const utmValuePattern = /^[a-z0-9._-]{1,64}$/u;
const maximumPathLength = 200;

function utmValue(parameters: URLSearchParams, name: string): string | null {
  const value = parameters.get(name)?.trim().toLowerCase();
  return value && utmValuePattern.test(value) ? value : null;
}

/**
 * Reads where a sign-up started from the address of the page it started on.
 * Only addresses on one of `origins` count, so a referrer from another site
 * is ignored. A relative address resolves against the first origin.
 */
export function signupSourceFromPageUrl(
  pageUrl: string | null | undefined,
  origins: readonly string[],
): SignupSource {
  const allowed = new Set<string>();
  for (const origin of origins) {
    try {
      allowed.add(new URL(origin).origin);
    } catch {
      // An origin that does not parse cannot match.
    }
  }
  let url: URL | null = null;
  try {
    url = pageUrl && origins[0] ? new URL(pageUrl, origins[0]) : null;
  } catch {
    url = null;
  }
  if (!url || !allowed.has(url.origin)) {
    return { entry: "unknown", entryPath: null, utmCampaign: null, utmMedium: null, utmSource: null };
  }
  const path = url.pathname.slice(0, maximumPathLength);
  const entry: SignupEntry = path === mcpSignInPath
    ? "mcp"
    : path.startsWith("/invite/")
      ? "invitation"
      : "web";
  return {
    entry,
    // An invitation's path holds its id, which is not needed here.
    entryPath: entry === "invitation" ? "/invite" : path,
    utmCampaign: utmValue(url.searchParams, "utm_campaign"),
    utmMedium: utmValue(url.searchParams, "utm_medium"),
    utmSource: utmValue(url.searchParams, "utm_source"),
  };
}

/** Stores where the account was created. The first record for a user wins. */
export async function recordSignupSource(userId: string, source: SignupSource): Promise<void> {
  await getDatabase()
    .insert(userSignupSources)
    .values({ userId, ...source })
    .onConflictDoNothing({ target: userSignupSources.userId });
}
