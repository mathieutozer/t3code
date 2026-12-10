import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  AutopilotLaunchBuildInput,
  AutopilotPostCommentInput,
  AutopilotReleaseLaneInput,
  AutopilotReleaseLeaseInput,
  AutopilotSnapshot,
} from "./autopilot.ts";

const decodeSnapshot = Schema.decodeSync(AutopilotSnapshot);
const decodePostComment = Schema.decodeUnknownSync(AutopilotPostCommentInput);
const decodeReleaseLane = Schema.decodeUnknownSync(AutopilotReleaseLaneInput);
const decodeLaunchBuild = Schema.decodeUnknownSync(AutopilotLaunchBuildInput);
const decodeReleaseLease = Schema.decodeUnknownSync(AutopilotReleaseLeaseInput);

const emptySection = { updatedAt: null, stale: false, error: null };

describe("autopilot contracts", () => {
  it("decodes a minimal unavailable snapshot", () => {
    const snapshot = decodeSnapshot({
      availability: "unavailable",
      paused: false,
      lastTickAt: null,
      stepsToday: 0,
      stepsTotal: 0,
      lanes: [],
      tickets: [],
      builds: [],
      checks: [],
      resources: [],
      queueLength: 0,
      host: { diskFreeGiB: null, swapUsedMiB: null, swapTotalMiB: null, diskHistory: [] },
      sections: {
        autopilot: emptySection,
        pool: emptySection,
        builds: emptySection,
        checks: emptySection,
        host: emptySection,
      },
    });
    expect(snapshot.availability).toBe("unavailable");
    expect(snapshot.tickets).toEqual([]);
  });

  it("rejects postComment with fb <= 0 or body over 4000 chars", () => {
    expect(decodePostComment({ fb: 1529, body: "Works" })).toEqual({ fb: 1529, body: "Works" });
    expect(() => decodePostComment({ fb: 0, body: "x" })).toThrow();
    expect(() => decodePostComment({ fb: -3, body: "x" })).toThrow();
    expect(() => decodePostComment({ fb: 1.5, body: "x" })).toThrow();
    expect(() => decodePostComment({ fb: 1, body: "" })).toThrow();
    expect(() => decodePostComment({ fb: 1, body: "x".repeat(4001) })).toThrow();
    expect(decodePostComment({ fb: 1, body: "x".repeat(4000) }).body).toHaveLength(4000);
  });

  it("rejects releaseLane worker not matching ^(w[1-9][0-9]?|triage|nightly)$", () => {
    for (const worker of ["w1", "w7", "w12", "triage", "nightly"]) {
      expect(decodeReleaseLane({ worker }).worker).toBe(worker);
    }
    for (const worker of ["w0", "w100", "W1", "w1; rm", "../w1", "", "triage "]) {
      expect(() => decodeReleaseLane({ worker })).toThrow();
    }
  });

  it('rejects buildId containing "/" or ".."', () => {
    expect(decodeLaunchBuild({ buildId: "build-1.2_a" }).buildId).toBe("build-1.2_a");
    for (const buildId of ["a/b", "../x", "a..b", "", "a b"]) {
      expect(() => decodeLaunchBuild({ buildId })).toThrow();
    }
  });

  it("rejects leaseId outside [A-Za-z0-9-]", () => {
    expect(decodeReleaseLease({ leaseId: "ab-12" }).leaseId).toBe("ab-12");
    expect(() => decodeReleaseLease({ leaseId: "a/b" })).toThrow();
    expect(() => decodeReleaseLease({ leaseId: "" })).toThrow();
  });
});
