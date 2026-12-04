import { describe, expect, it } from "vitest";
import { startStepFromUrl, startStepSearch } from "./telemetry-start-state";

const workspace = "51515151-5151-4515-8515-515151515151";

describe("startStepFromUrl", () => {
  it("starts by naming a workspace", () => {
    expect(startStepFromUrl("", workspace)).toEqual({ billingEnabled: true, organizationId: null, step: "name" });
  });

  it("resumes the trial step after a reload", () => {
    expect(startStepFromUrl("?step=trial", workspace)).toEqual({ billingEnabled: true, organizationId: workspace, step: "trial" });
  });

  it("resumes the prompt after checkout and after a reload, remembering when billing is off", () => {
    expect(startStepFromUrl("?trial=started", workspace)).toEqual({ billingEnabled: true, organizationId: workspace, step: "prompt" });
    expect(startStepFromUrl("?step=prompt", workspace)).toMatchObject({ billingEnabled: true, step: "prompt" });
    expect(startStepFromUrl("?step=prompt&billing=off", workspace)).toMatchObject({ billingEnabled: false, step: "prompt" });
  });

  it("starts over without an active workspace", () => {
    expect(startStepFromUrl("?step=trial", null)).toMatchObject({ step: "name" });
  });
});

describe("startStepSearch", () => {
  it("marks the step, and billing being off on the prompt", () => {
    expect(startStepSearch("trial", true)).toBe("?step=trial");
    expect(startStepSearch("prompt", true)).toBe("?step=prompt");
    expect(startStepSearch("prompt", false)).toBe("?step=prompt&billing=off");
    expect(startStepSearch("name", true)).toBe("");
  });
});
