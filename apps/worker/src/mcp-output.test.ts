import { describe, expect, it } from "vitest";
import { sanitizeMcpOutput } from "./mcp-output.js";

describe("MCP output redaction", () => {
  it("redacts bearer tokens, JWTs, and URL credentials inside ordinary text", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl";
    expect(
      sanitizeMcpOutput(
        `failed: Authorization: Bearer abcdefghijklmnop1234 token ${jwt} at https://user:hunter2@example.com/x?api_key=abc123&ok=1`,
      ),
    ).toBe(
      "failed: Authorization: Bearer [redacted] token [redacted] at https://[redacted]@example.com/x?api_key=[redacted]&ok=1",
    );
  });

  it("redacts JWT fields", () => {
    expect(sanitizeMcpOutput({ jwt: "value", id_jwt: "value", name: "ok" })).toEqual({
      id_jwt: "[redacted]",
      jwt: "[redacted]",
      name: "ok",
    });
  });
});
