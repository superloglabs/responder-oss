import { describe, expect, it } from "vitest";
import { settingsPathForStep } from "./setup-redirects";

describe("settingsPathForStep", () => {
  it.each([
    [[undefined], "/settings/signal/investigations"],
    [["general"], "/settings/signal/investigations"],
    [["telemetry"], "/settings/signal/sources"],
    [["telemetry", "render"], "/settings/signal/sources/render"],
    [["sources", "datadog", "connect"], "/settings/signal/sources/datadog/connect"],
    [["context", "jira"], "/settings/signal/sources/jira"],
    [["code"], "/settings/signal/sources"],
    [["repositories"], "/settings/signal/sources"],
    [["slack"], "/settings/signal/notifications"],
    [["notifications"], "/settings/signal/notifications"],
    [["plan"], "/settings/billing"],
  ])("opens %j at %s", (step, path) => {
    expect(settingsPathForStep(...(step as [string?, string?, string?]))).toBe(path);
  });
});
