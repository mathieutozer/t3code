import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import * as DateTime from "effect/DateTime";

import {
  autopilotDailyState,
  autopilotPullRequestState,
  type AutopilotDaily,
  type AutopilotPullRequest,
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
    // A server from before the operations sections sends none of them.
    expect(snapshot.daily).toBeNull();
    expect(snapshot.deploys).toEqual({ apps: [], web: null });
    expect(snapshot.prs.pulls).toEqual([]);
    expect(snapshot.memory.top).toEqual([]);
    expect(snapshot.sections.doctor).toEqual(emptySection);
  });

  it("says where a pull request stands with the reviewer", () => {
    const at = (iso: string) => DateTime.makeUnsafe(iso);
    const pull = (overrides: Partial<AutopilotPullRequest>): AutopilotPullRequest => ({
      number: 1,
      title: "",
      branch: "",
      url: "",
      draft: false,
      verdict: null,
      reviewedAt: null,
      pushedAt: at("2026-12-15T10:00:00Z"),
      ...overrides,
    });
    expect(autopilotPullRequestState(pull({}))).toBe("waiting");
    const reviewed = { reviewedAt: at("2026-12-15T11:00:00Z") };
    expect(autopilotPullRequestState(pull({ ...reviewed, verdict: "green" }))).toBe("ready");
    expect(autopilotPullRequestState(pull({ ...reviewed, verdict: "yellow" }))).toBe("ready");
    expect(autopilotPullRequestState(pull({ ...reviewed, verdict: "red" }))).toBe("needs-fixes");
    // A push after the review waits for the next one, whatever the last verdict.
    const pushedSince = { pushedAt: at("2026-12-15T12:00:00Z") };
    expect(autopilotPullRequestState(pull({ ...reviewed, ...pushedSince, verdict: "red" }))).toBe(
      "waiting",
    );
  });

  it("says whether today's daily ran", () => {
    const at = (iso: string) => DateTime.makeUnsafe(iso);
    const scheduledAt = at("2026-12-15T10:30:00Z");
    const daily = (overrides: Partial<AutopilotDaily>): AutopilotDaily => ({
      at: at("2026-12-14T15:00:00Z"),
      version: null,
      head: null,
      steps: [],
      scheduledAt,
      logModifiedAt: null,
      ...overrides,
    });
    expect(autopilotDailyState(null, scheduledAt)).toBe("unknown");
    expect(autopilotDailyState(daily({}), at("2026-12-15T12:00:00Z"))).toBe("due");
    expect(autopilotDailyState(daily({}), at("2026-12-15T13:31:00Z"))).toBe("missed");
    expect(
      autopilotDailyState(
        daily({ logModifiedAt: at("2026-12-15T13:25:00Z") }),
        at("2026-12-15T13:31:00Z"),
      ),
    ).toBe("running");
    expect(
      autopilotDailyState(daily({ at: at("2026-12-15T15:09:00Z") }), at("2026-12-15T16:00:00Z")),
    ).toBe("ran");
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
