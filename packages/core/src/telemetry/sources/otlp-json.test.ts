import { describe, expect, it } from "vitest";
import { otlpLogsBodies, type OtlpLogRecord, type OtlpLogsRequest } from "./otlp-json.js";

const record = (text: string): OtlpLogRecord => ({
  attributes: [],
  body: { stringValue: text },
  observedTimeUnixNano: "1",
  severityNumber: 0,
  severityText: "",
  timeUnixNano: "1",
});
const group = (name: string, texts: string[]): OtlpLogsRequest["resourceLogs"][number] => ({
  resource: { attributes: [{ key: "service.name", value: { stringValue: name } }] },
  scopeLogs: [{ logRecords: texts.map(record), scope: { name: "test" } }],
});

function texts(bodies: string[]): Array<[string, string]> {
  return bodies.flatMap((body) => (JSON.parse(body) as OtlpLogsRequest).resourceLogs.flatMap(({ resource, scopeLogs }) =>
    scopeLogs.flatMap(({ logRecords }) => logRecords.map((log): [string, string] => [
      (resource.attributes[0]!.value as { stringValue: string }).stringValue,
      (log.body as { stringValue: string }).stringValue,
    ]))));
}

describe("otlpLogsBodies", () => {
  it("keeps a request that fits in one body", () => {
    const request = { resourceLogs: [group("a", ["1", "2"]), group("b", ["3"])] };

    expect([...otlpLogsBodies(request)].map((body) => JSON.parse(body) as unknown)).toEqual([request]);
  });

  it("splits between records, within the limit in bytes, and keeps each one's resource and order", () => {
    const request = { resourceLogs: [group("a", Array.from({ length: 20 }, (_, index) => `${index} é€`)), group("b", ["x", "y"])] };

    const bodies = [...otlpLogsBodies(request, 700)];

    expect(bodies.length).toBeGreaterThan(2);
    for (const body of bodies) expect(Buffer.byteLength(body)).toBeLessThanOrEqual(700);
    expect(texts(bodies)).toEqual([...Array.from({ length: 20 }, (_, index) => ["a", `${index} é€`]), ["b", "x"], ["b", "y"]]);
  });

  it("sends a record larger than the limit on its own", () => {
    const bodies = [...otlpLogsBodies({ resourceLogs: [group("a", ["1", "x".repeat(1_000), "2"])] }, 500)];

    expect(bodies.map((body) => texts([body]).map(([, text]) => text.length))).toEqual([[1], [1_000], [1]]);
  });
});
