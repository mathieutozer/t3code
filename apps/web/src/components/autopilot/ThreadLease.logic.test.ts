import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { autopilotRunsOn, selectDefaultBranch } from "./ThreadLease.logic";

const studio = EnvironmentId.make("studio");
const laptop = EnvironmentId.make("laptop");

describe("autopilotRunsOn", () => {
  it("is true only for a thread on the autopilot's environment while it is available", () => {
    const snapshot = makeAutopilotFixture();
    expect(autopilotRunsOn({ environmentId: studio, snapshot }, studio)).toBe(true);
    expect(autopilotRunsOn({ environmentId: studio, snapshot }, laptop)).toBe(false);
    expect(autopilotRunsOn({ environmentId: null, snapshot: null }, studio)).toBe(false);
    expect(
      autopilotRunsOn(
        { environmentId: studio, snapshot: { ...snapshot, availability: "unavailable" } },
        studio,
      ),
    ).toBe(false);
  });
});

describe("selectDefaultBranch", () => {
  const status = (isDefaultRef: boolean, refName: string | null) =>
    AsyncResult.success({ isDefaultRef, refName });

  it("names the branch only when the checkout is on the default", () => {
    expect(selectDefaultBranch(status(true, "develop"))).toBe("develop");
    expect(selectDefaultBranch(status(false, "sf-fb1700"))).toBeNull();
  });

  it("is undefined until the status loads, or when it failed", () => {
    expect(selectDefaultBranch(AsyncResult.initial())).toBeUndefined();
    expect(selectDefaultBranch(AsyncResult.failure(Cause.fail("offline")))).toBeUndefined();
  });
});
