import { describe, expect, it } from "vitest";
import { isValidIpLiteral } from "./ip-literal";

describe("isValidIpLiteral", () => {
  it.each([
    "203.0.113.7",
    "2001:db8::1",
    "::1",
    "::",
    "fe80::1:2",
    "::ffff:192.0.2.1",
    "64:ff9b::192.0.2.1",
    "2001:db8:0:0:0:0:2:1",
    "0:0:0:0:0:ffff:192.0.2.1",
  ])("accepts %s", (value) => {
    expect(isValidIpLiteral(value)).toBe(true);
  });

  it.each([
    "192.0.2.1::",
    "192.0.2.1::1",
    "::192.0.2.1:1",
    "256.0.0.1",
    "2001:db8::1::2",
    "2001:db8:",
    ":2001:db8::1",
    "2001:db8::/32",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3:4:5:6:7::8",
    "1:2:3:4:5:192.0.2.1:8",
  ])("rejects %s", (value) => {
    expect(isValidIpLiteral(value)).toBe(false);
  });
});
