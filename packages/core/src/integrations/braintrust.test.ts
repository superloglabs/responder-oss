import { describe, expect, it, vi } from "vitest";
import {
  BraintrustCredentialsError,
  braintrustMcpOffersRequiredTools,
  braintrustAuthorization,
  braintrustMcpUrl,
  braintrustOrganization,
  normalizeBraintrustApiUrl,
  parseBraintrustCredentials,
} from "./braintrust.js";

function loginFetch(body: unknown, status = 200) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
      status,
    }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("Braintrust integration credentials", () => {
  it("normalizes data plane URLs and derives the MCP endpoint", () => {
    expect(normalizeBraintrustApiUrl("https://api.braintrust.dev/")).toBe(
      "https://api.braintrust.dev",
    );
    expect(braintrustMcpUrl("https://api-eu.braintrust.dev")).toBe(
      "https://api-eu.braintrust.dev/mcp",
    );
    expect(braintrustMcpUrl("https://braintrust.example.com/data-plane/")).toBe(
      "https://braintrust.example.com/data-plane/mcp",
    );
  });

  it("rejects data plane URLs that are not plain HTTPS", () => {
    expect(() => normalizeBraintrustApiUrl("http://api.braintrust.dev")).toThrow("HTTPS");
    expect(() =>
      normalizeBraintrustApiUrl("https://user:password@api.braintrust.dev"),
    ).toThrow("cannot contain credentials");
    expect(() => normalizeBraintrustApiUrl("https://api.braintrust.dev/?x=1")).toThrow(
      "query or fragment",
    );
  });

  it("parses stored credentials and uses the key as a bearer token", () => {
    expect(
      parseBraintrustCredentials({
        apiKey: "sk-example-key",
        apiUrl: "https://api.braintrust.dev/",
        authType: "api_key",
        orgId: "org-1",
        orgName: "Example",
      }),
    ).toMatchObject({ apiUrl: "https://api.braintrust.dev" });
    expect(braintrustAuthorization({ apiKey: "sk-example-key" })).toBe(
      "Bearer sk-example-key",
    );
  });
});

describe("Braintrust organization lookup", () => {
  const organizations = {
    org_info: [
      { api_url: "https://api.braintrust.dev", id: "org-1", name: "Example" },
      { api_url: "https://api-eu.braintrust.dev", id: "org-2", name: "Example EU" },
    ],
  };

  it("signs the key in at the control plane", async () => {
    const fetch = loginFetch({ org_info: [organizations.org_info[1]] });
    await expect(
      braintrustOrganization({ apiKey: "sk-example-key" }, { fetch }),
    ).resolves.toEqual({
      apiUrl: "https://api-eu.braintrust.dev",
      id: "org-2",
      name: "Example EU",
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://www.braintrust.dev/api/apikey/login",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer sk-example-key" }),
        method: "POST",
      }),
    );
  });

  it("asks for the organization name when the key reaches several", async () => {
    await expect(
      braintrustOrganization({ apiKey: "sk-example-key" }, { fetch: loginFetch(organizations) }),
    ).rejects.toThrow("Enter the organization name");
    await expect(
      braintrustOrganization(
        { apiKey: "sk-example-key", orgName: "example" },
        { fetch: loginFetch(organizations) },
      ),
    ).resolves.toMatchObject({ id: "org-1" });
    await expect(
      braintrustOrganization(
        { apiKey: "sk-example-key", orgName: "Other" },
        { fetch: loginFetch(organizations) },
      ),
    ).rejects.toThrow("named Other");
  });

  it("reports a rejected key", async () => {
    await expect(
      braintrustOrganization(
        { apiKey: "sk-example-key" },
        { fetch: loginFetch({ error: "unauthorized" }, 401) },
      ),
    ).rejects.toBeInstanceOf(BraintrustCredentialsError);
  });
});

describe("Braintrust MCP check", () => {
  it("reads every page of tools before deciding sql_query is missing", async () => {
    const pages = [
      { tools: [{ name: "search_docs" }], nextCursor: "page-2" },
      { tools: [{ name: "sql_query" }] },
    ];
    const listPage = vi.fn(async (cursor?: string) => pages[cursor ? 1 : 0]!);
    await expect(braintrustMcpOffersRequiredTools(listPage)).resolves.toBe(true);
    expect(listPage).toHaveBeenCalledWith("page-2");
    await expect(
      braintrustMcpOffersRequiredTools(async () => ({ tools: [{ name: "search_docs" }] })),
    ).resolves.toBe(false);
  });

  it("stops after ten pages of tools", async () => {
    const listPage = vi.fn(async () => ({ tools: [{ name: "search_docs" }], nextCursor: "again" }));
    await expect(braintrustMcpOffersRequiredTools(listPage)).rejects.toThrow("more than 10 pages");
    expect(listPage).toHaveBeenCalledTimes(10);
  });
});
