import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase } from "../../../packages/core/src/db/client.js";

vi.mock("@responder/core/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@responder/core/email")>()),
  sendEmail: vi.fn(async () => true),
}));
vi.mock("@responder/core/analytics", () => ({ captureAnalyticsEvent: vi.fn() }));
vi.mock("@responder/core/loops-contacts", () => ({ syncLoopsSignupContact: vi.fn() }));
vi.mock("@responder/core/reddit-conversions", () => ({ captureRedditSignupConversion: vi.fn() }));
vi.mock("@responder/core/x-conversions", () => ({ captureXSignupConversion: vi.fn() }));
vi.mock("@responder/core/freebuff-conversions", () => ({
  captureFreebuffSignupConversion: vi.fn(),
}));

const baseURL = "http://localhost:3000";

async function query<Row extends Record<string, unknown>>(
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const { $client } = getDatabase() as unknown as {
    $client: { query(text: string, values: unknown[]): Promise<{ rows: unknown[] }> };
  };
  const result = await $client.query(text, values);
  return result.rows as Row[];
}

// Run against a disposable, migrated PostgreSQL database only.
const testUrl = process.env.TEST_SIGNUP_SOURCES_DATABASE_URL;
describe.skipIf(!testUrl)("sign-up sources (PostgreSQL)", () => {
  let auth: ReturnType<typeof import("./auth.js").createResponderAuth>;
  const createdUsers: string[] = [];

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("DATABASE_POOL_SIZE", "2");
    vi.stubEnv("BETTER_AUTH_URL", baseURL);
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-test-secret-test-secret");
    const { createResponderAuth } = await import("./auth.js");
    auth = createResponderAuth();
  });

  afterAll(async () => {
    await query(`delete from "user" where id = any($1::uuid[])`, [createdUsers]);
    await closeDatabase();
    vi.unstubAllEnvs();
  });

  async function signUp(referer?: string): Promise<string> {
    const headers = new Headers({ "content-type": "application/json", origin: baseURL });
    if (referer) headers.set("referer", referer);
    const response = await auth.handler(
      new Request(new URL("/api/auth/sign-up/email", baseURL), {
        body: JSON.stringify({
          email: `signup-${randomUUID()}@example.com`,
          name: "Test Person",
          password: "first-password-1",
        }),
        headers,
        method: "POST",
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { id: string } };
    createdUsers.push(body.user.id);
    return body.user.id;
  }

  async function source(userId: string) {
    const [row] = await query(
      `select entry, entry_path, utm_source, utm_medium, utm_campaign
         from user_signup_sources where user_id = $1`,
      [userId],
    );
    return row;
  }

  it("records the page and campaign of an email sign-up", async () => {
    const userId = await signUp(`${baseURL}/app?utm_source=adnetwork&utm_campaign=launch`);
    expect(await source(userId)).toEqual({
      entry: "web",
      entry_path: "/app",
      utm_campaign: "launch",
      utm_medium: null,
      utm_source: "adnetwork",
    });
  });

  it("records an MCP client's sign-in page", async () => {
    const userId = await signUp(`${baseURL}/oauth/authorize?client_id=c&sig=s`);
    expect(await source(userId)).toMatchObject({ entry: "mcp", utm_source: null });
  });

  it("records unknown when the request names no page", async () => {
    const userId = await signUp();
    expect(await source(userId)).toMatchObject({ entry: "unknown", entry_path: null });
  });
});
