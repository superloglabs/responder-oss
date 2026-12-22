import { describe, expect, it } from "vitest";
import {
  AXIOM_MCP_URL,
  axiomReadOnlyArguments,
  axiomToolWithoutSaveResults,
  axiomWebhookSecret,
  parseAxiomCredentials,
} from "./axiom.js";

describe("Axiom query tools for read-only runs", () => {
  it("lists a query tool without saveResults", () => {
    const tool = {
      inputSchema: {
        properties: { apl: { type: "string" }, saveResults: { type: "boolean" } },
        required: ["apl", "saveResults"],
        type: "object",
      },
      name: "queryDataset",
    };

    expect(axiomToolWithoutSaveResults(tool)).toEqual({
      inputSchema: { properties: { apl: { type: "string" } }, required: ["apl"], type: "object" },
      name: "queryDataset",
    });
  });

  it("leaves other tools and query tools without saveResults as they are", () => {
    const other = { inputSchema: { properties: { saveResults: { type: "boolean" } }, type: "object" }, name: "listDatasets" };
    const query = { inputSchema: { properties: { apl: { type: "string" } }, type: "object" }, name: "queryMetrics" };

    expect(axiomToolWithoutSaveResults(other)).toBe(other);
    expect(axiomToolWithoutSaveResults(query)).toBe(query);
  });

  it("calls a query tool with saveResults false", () => {
    expect(axiomReadOnlyArguments("queryDataset", { apl: "['logs']", saveResults: true }))
      .toEqual({ apl: "['logs']", saveResults: false });
    expect(axiomReadOnlyArguments("queryMetrics", null)).toEqual({ saveResults: false });
  });

  it("leaves other tools' arguments as they are", () => {
    const args = { saveResults: true };
    expect(axiomReadOnlyArguments("listDatasets", args)).toBe(args);
    expect(axiomReadOnlyArguments("listDatasets", null)).toBeNull();
  });
});

describe("Axiom credentials", () => {
  it("accepts an MCP OAuth session", () => {
    expect(
      parseAxiomCredentials({
        authType: "oauth",
        mcpUrl: AXIOM_MCP_URL,
        oauth: {
          tokens: {
            access_token: "access-token",
            refresh_token: "refresh-token",
            token_type: "bearer",
          },
        },
      }),
    ).toMatchObject({
      authType: "oauth",
      mcpUrl: AXIOM_MCP_URL,
      oauth: { tokens: { access_token: "access-token" } },
    });
  });

  it("rejects the legacy personal-token credential shape", () => {
    expect(() =>
      parseAxiomCredentials({
        mcpUrl: AXIOM_MCP_URL,
        organizationId: "axiom-example",
        personalAccessToken: "xapt-secret",
      }),
    ).toThrow();
  });
});

describe("axiomWebhookSecret", () => {
  const key = Buffer.alloc(32, 1).toString("base64");
  const accountId = "10000000-0000-4000-8000-000000000000";

  it("is stable for a connection and differs between connections and keys", () => {
    const secret = axiomWebhookSecret(accountId, key);

    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(axiomWebhookSecret(accountId, key)).toBe(secret);
    expect(axiomWebhookSecret("20000000-0000-4000-8000-000000000000", key)).not.toBe(secret);
    expect(axiomWebhookSecret(accountId, Buffer.alloc(32, 2).toString("base64"))).not.toBe(secret);
  });

  it("requires a 32-byte credential key", () => {
    expect(() => axiomWebhookSecret(accountId, "")).toThrow("CREDENTIAL_ENCRYPTION_KEY is required");
    expect(() => axiomWebhookSecret(accountId, Buffer.alloc(16, 1).toString("base64")))
      .toThrow("CREDENTIAL_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  });
});
