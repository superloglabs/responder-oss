import { describe, expect, it } from "vitest";
import { startStepFromUrl, startStepSearch } from "./telemetry-start-state";

const workspace = "51515151-5151-4515-8515-515151515151";
const other = "61616161-6161-4616-8616-616161616161";

describe("startStepFromUrl", () => {
  it("starts by naming a workspace", () => {
    expect(startStepFromUrl("", workspace)).toEqual({ billingEnabled: true, organizationId: null, step: "name" });
  });

  it("resumes the trial step after a reload", () => {
    expect(startStepFromUrl(`?step=trial&workspace=${workspace}`, workspace))
      .toEqual({ billingEnabled: true, organizationId: workspace, step: "trial" });
  });

  it("resumes the prompt after checkout and after a reload, remembering when billing is off", () => {
    expect(startStepFromUrl(`?trial=started&workspace=${workspace}`, workspace))
      .toEqual({ billingEnabled: true, organizationId: workspace, step: "prompt" });
    expect(startStepFromUrl(`?step=prompt&workspace=${workspace}`, workspace)).toMatchObject({ billingEnabled: true, step: "prompt" });
    expect(startStepFromUrl(`?step=prompt&billing=off&workspace=${workspace}`, workspace))
      .toMatchObject({ billingEnabled: false, step: "prompt" });
  });

  it("starts over without an active workspace", () => {
    expect(startStepFromUrl(`?step=trial&workspace=${workspace}`, null)).toMatchObject({ step: "name" });
  });

  it("starts over when the active workspace isn't the one the step belongs to", () => {
    expect(startStepFromUrl(`?step=trial&workspace=${workspace}`, other)).toMatchObject({ organizationId: null, step: "name" });
    expect(startStepFromUrl(`?trial=started&workspace=${workspace}`, other)).toMatchObject({ step: "name" });
    expect(startStepFromUrl("?step=trial", other)).toMatchObject({ step: "name" });
  });
});

describe("startStepSearch", () => {
  it("marks the step and its workspace, and billing being off on the prompt", () => {
    expect(startStepSearch("trial", true, workspace)).toBe(`?step=trial&workspace=${workspace}`);
    expect(startStepSearch("prompt", true, workspace)).toBe(`?step=prompt&workspace=${workspace}`);
    expect(startStepSearch("prompt", false, workspace)).toBe(`?step=prompt&billing=off&workspace=${workspace}`);
    expect(startStepSearch("name", true, workspace)).toBe("");
  });

  it("keeps the ad source, so a reload of /app resumes the sign-up", () => {
    expect(startStepSearch("trial", true, workspace, "?utm_source=freebuff&bfcid=bfc_1.abc&signup="))
      .toBe(`?step=trial&workspace=${workspace}&utm_source=freebuff`);
    expect(startStepSearch("prompt", true, workspace, "?signup=")).toBe(`?step=prompt&workspace=${workspace}`);
  });
});
