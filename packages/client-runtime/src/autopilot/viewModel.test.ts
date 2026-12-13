import * as DateTime from "effect/DateTime";
import type { AutopilotSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeAutopilotFixture } from "./__fixtures__.ts";
import {
  autopilotFailureDetail,
  badgeCounts,
  BUCK_FLOOR_GIB,
  autopilotTimeAge,
  buildsNewestFirst,
  diskBars,
  diskChartMax,
  isReleasableLease,
  latestChecks,
  latestMacBuild,
  leaseHeldFor,
  leasesForThread,
  type LeaseThread,
  leaseTimeLeft,
  RELEASABLE_LEASE_OWNER,
  laneRows,
  needsYou,
  resourceDetail,
  resourceRows,
  resourceTiles,
  upNext,
} from "./viewModel.ts";

describe("autopilot view model", () => {
  it("needsYou lists FB-1529 held then FB-1531 blocked", () => {
    const items = needsYou(makeAutopilotFixture());
    expect(items.slice(0, 2).map((i) => [i.fb, i.kind, i.worker])).toEqual([
      [1529, "held", "w1"],
      [1531, "blocked", "w3"],
    ]);
    expect(items[0]?.prNumber).toBe(2410);
    expect(items[0]?.buildId).toBe("build-1529-b");
    expect(items).toHaveLength(2);
  });

  it("needsYou offers the newest Mac build even when a web build is newer", () => {
    const base = makeAutopilotFixture();
    const mac = base.builds.find((build) => build.id === "build-1529-b")!;
    const web = {
      ...mac,
      id: "build-1529-web",
      kind: "web",
      createdAt: DateTime.makeUnsafe("2026-12-09T22:00:00.000Z"),
    } as const;
    expect(needsYou({ ...base, builds: [...base.builds, web] })[0]?.buildId).toBe("build-1529-b");
    // A held ticket with only a web build has nothing to launch.
    const webOnly = needsYou({ ...base, builds: [web] });
    expect(webOnly[0]?.kind).toBe("held");
    expect(webOnly[0]?.buildId).toBeNull();
  });

  it("needsYou reports needs-input tickets after held and blocked", () => {
    const base = makeAutopilotFixture();
    const items = needsYou({
      ...base,
      tickets: [
        ...base.tickets,
        {
          ...base.tickets[0]!,
          fb: 1540,
          phase: "working",
          needsYou: "decision",
          prNumber: null,
          lastStepAt: null,
        },
      ],
    });
    expect(items.map((i) => [i.fb, i.kind])).toEqual([
      [1529, "held"],
      [1531, "blocked"],
      [1540, "needs-input"],
    ]);
    expect(items[2]?.buildId).toBeNull();
  });

  it("laneRows marks w2 free", () => {
    const rows = laneRows(makeAutopilotFixture());
    expect(rows.map((r) => r.worker)).toEqual([
      "w1",
      "w2",
      "w3",
      "w4",
      "w5",
      "w6",
      "w7",
      "triage",
      "nightly",
    ]);
    expect(rows[1]).toMatchObject({ worker: "w2", status: "free", fb: null });
    expect(rows[0]).toMatchObject({ status: "held", fb: 1529, prNumber: 2410 });
    expect(rows[2]).toMatchObject({ status: "working", sessionState: "blocked" });
  });

  it("stale autopilot section makes lanes unknown", () => {
    const rows = laneRows(makeAutopilotFixture({ autopilotStale: true }));
    expect(rows.every((r) => r.status === "unknown")).toBe(true);
  });

  it("upNext lists new tickets oldest first", () => {
    expect(upNext(makeAutopilotFixture()).map((t) => t.fb)).toEqual([1480, 1476]);
  });

  it("badge counts 2 and dot for studio-linux unhealthy", () => {
    expect(badgeCounts(makeAutopilotFixture())).toEqual({ needsYou: 2, resourcesAlert: "dot" });
    expect(badgeCounts(makeAutopilotFixture({ poolStale: true })).resourcesAlert).toBe("stale");
  });

  it("offline resources alone do not raise the dot", () => {
    const base = makeAutopilotFixture();
    const resources = base.resources.filter((r) => r.healthy);
    expect(badgeCounts({ ...base, resources }).resourcesAlert).toBe("none");
  });

  it("diskBars flags 05:36 as alert", () => {
    const bars = diskBars(makeAutopilotFixture());
    // The fixture's readings are in local time, as the disk-watch log is.
    const local = (bar: (typeof bars)[number]) => {
      // @effect-diagnostics-next-line globalDate:off
      const date = new Date(DateTime.toEpochMillis(bar.at));
      return `${date.getHours()}:${date.getMinutes()}`;
    };
    const alert = bars.find((b) => local(b) === "5:36");
    expect(alert).toMatchObject({ freeGiB: 17, level: "alert" });
    expect(bars.map((b) => b.level)).toEqual([
      "ok",
      "ok",
      "low",
      "alert",
      "alert",
      "ok",
      "ok",
      "ok",
    ]);
  });

  it("resourceTiles summarises the pool, leases, disk and swap", () => {
    const tiles = resourceTiles(makeAutopilotFixture());
    expect(tiles.map((t) => t.id)).toEqual(["available", "in-use", "disk", "swap"]);
    const byId = Object.fromEntries(tiles.map((t) => [t.id, t]));
    expect(byId["available"]).toMatchObject({ value: 9, total: 12, level: "ok" });
    expect(byId["in-use"]).toMatchObject({ value: 2, queued: 1, level: "ok" });
    expect(byId["disk"]).toMatchObject({ value: 105, level: "ok" });
    expect(byId["swap"]).toMatchObject({ value: 12500.94, total: 13312, level: "warning" });
  });

  it("resourceTiles warns on low disk and alerts below 20 GiB", () => {
    const base = makeAutopilotFixture();
    const disk = (diskFreeGiB: number) =>
      resourceTiles({ ...base, host: { ...base.host, diskFreeGiB } }).find((t) => t.id === "disk");
    expect(disk(39)?.level).toBe("warning");
    expect(disk(17)?.level).toBe("alert");
    const swap = resourceTiles({
      ...base,
      host: { ...base.host, swapUsedMiB: 1000, swapTotalMiB: 13312 },
    }).find((t) => t.id === "swap");
    expect(swap?.level).toBe("ok");
  });

  it("resourceDetail drops the pool's JSON", () => {
    expect(resourceDetail('185 GiB free; docker ready; {"ready": true}')).toBe(
      "185 GiB free; docker ready",
    );
    expect(resourceDetail("CalledProcessError: health probe failed")).toBe(
      "CalledProcessError: health probe failed",
    );
  });

  it("resourceRows puts leases first and keeps an unknown state", () => {
    const base = makeAutopilotFixture();
    const rows = resourceRows(base);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ["studio-buck-linux-2", "in-use"],
      ["studio-macos", "in-use"],
      ["cirrus-buck-linux", "available"],
      ["imac-linux", "available"],
      ["studio-apple-tools", "available"],
      ["studio-buck-linux", "available"],
      ["studio-buck-linux-3", "available"],
      ["studio-linux", "unhealthy"],
      ["studio-linux-2", "unhealthy"],
      ["cirrus-linux", "drained"],
      ["air-apple-tools", "offline"],
      ["air-macos", "offline"],
    ]);
    expect(rows.find((r) => r.id === "cirrus-buck-linux")?.detail).toBe(
      "185 GiB free; docker ready",
    );
    const resources = base.resources.map((r) =>
      r.id === "imac-linux" ? { ...r, state: "rebooting" } : r,
    );
    expect(resourceRows({ ...base, resources }).at(-1)).toMatchObject({
      id: "imac-linux",
      status: "other",
      state: "rebooting",
    });
  });
});

describe("autopilot view model helpers shared by web and mobile", () => {
  it("latestChecks keeps the newest check per ticket, newest first", () => {
    const checks = latestChecks(makeAutopilotFixture().checks);
    expect(checks.map((check) => check.id)).toEqual(["check-1529-b", "check-1531-a"]);
  });

  it("latestChecks sorts newest first across days, regardless of input order", () => {
    const [base] = makeAutopilotFixture().checks;
    const at = (iso: string) => DateTime.makeUnsafe(iso);
    const checks = latestChecks([
      { ...base!, id: "mon", fb: 1, finishedAt: at("2026-12-07T00:45:00Z") },
      { ...base!, id: "wed", fb: 2, finishedAt: at("2026-12-09T07:10:00Z") },
      { ...base!, id: "tue", fb: 3, finishedAt: at("2026-12-08T23:00:00Z") },
    ]);
    expect(checks.map((check) => check.id)).toEqual(["wed", "tue", "mon"]);
  });

  it("autopilotTimeAge buckets by calendar day in the given zone", () => {
    const zone = DateTime.zoneMakeNamedUnsafe("Pacific/Auckland");
    // Auckland is UTC+13 in December, so these are local Dec 9 at 09:30 and the days around it.
    const local = (day: number, hour: number) =>
      DateTime.makeUnsafe(Date.UTC(2026, 11, day, hour - 13, 30));
    const now = local(9, 9);
    const age = (at: DateTime.Utc) => autopilotTimeAge(at, now, zone);
    expect(age(local(9, 0))).toBe("today");
    expect(age(local(9, 23))).toBe("today");
    expect(age(local(8, 23))).toBe("this-week");
    expect(age(local(3, 0))).toBe("this-week");
    expect(age(local(2, 23))).toBe("earlier");
  });

  it("latestChecks keeps checks without a ticket, and sorts undated ones last", () => {
    const [dated] = makeAutopilotFixture().checks;
    const checks = latestChecks([
      { ...dated!, id: "loose-a", fb: null, finishedAt: null },
      { ...dated!, id: "loose-b", fb: null },
    ]);
    expect(checks.map((check) => check.id)).toEqual(["loose-b", "loose-a"]);
  });

  it("buildsNewestFirst orders builds by creation time, newest first", () => {
    expect(buildsNewestFirst(makeAutopilotFixture().builds).map((build) => build.id)).toEqual([
      "build-1529-b",
      "build-1529-a",
      "build-1531-web",
    ]);
  });

  it("latestMacBuild is the ticket's newest Mac build, or null", () => {
    const snapshot = makeAutopilotFixture();
    expect(latestMacBuild(snapshot, 1529)?.id).toBe("build-1529-b");
    expect(latestMacBuild(snapshot, 1531)).toBeNull();
  });

  it("isReleasableLease allows only leases the Studio's own client took", () => {
    const leases = makeAutopilotFixture().resources.flatMap((r) => (r.lease ? [r.lease] : []));
    expect(leases.map((lease) => [lease.owner, isReleasableLease(lease)])).toEqual([
      ["air-client", false],
      [RELEASABLE_LEASE_OWNER, true],
    ]);
  });

  it("diskChartMax leaves headroom above the highest reading and the Buck floor", () => {
    expect(diskChartMax([])).toBe(Math.ceil((BUCK_FLOOR_GIB * 1.1) / 10) * 10);
    expect(diskChartMax(diskBars(makeAutopilotFixture()))).toBe(120);
  });

  it("leaseTimeLeft rounds up to whole minutes and splits hours", () => {
    const lease = (remainingSeconds: number) => ({
      ...makeAutopilotFixture().resources.find((r) => r.lease)!.lease!,
      remainingSeconds,
    });
    expect(leaseTimeLeft(lease(107))).toEqual({ hours: 0, minutes: 2 });
    expect(leaseTimeLeft(lease(3_660))).toEqual({ hours: 1, minutes: 1 });
    expect(leaseTimeLeft(lease(-5))).toEqual({ hours: 0, minutes: 0 });
  });

  it("autopilotFailureDetail prefers the server's detail, then an error message", () => {
    expect(
      autopilotFailureDetail({ _tag: "AutopilotActionError", detail: "lease is not yours" }),
    ).toBe("lease is not yours");
    expect(autopilotFailureDetail(new Error("socket closed"))).toBe("socket closed");
    expect(autopilotFailureDetail("nope")).toBeNull();
  });
});

describe("leasesForThread", () => {
  const base = makeAutopilotFixture();
  const leaseOn = (resourceId: string, purpose: string, owner = RELEASABLE_LEASE_OWNER) => ({
    ...base.resources.find((resource) => resource.lease === null)!,
    id: resourceId,
    state: "active",
    lease: {
      id: `lease-${resourceId}`,
      owner,
      purpose,
      remainingSeconds: 600,
      createdAt: DateTime.makeUnsafe("2026-12-09T21:21:00Z"),
    },
  });
  const withLeases = (...resources: ReturnType<typeof leaseOn>[]): AutopilotSnapshot => ({
    ...base,
    resources: [...base.resources.filter((resource) => resource.lease === null), ...resources],
  });
  const thread = (overrides: Partial<LeaseThread> = {}): LeaseThread => ({
    branch: null,
    defaultBranch: null,
    worktreePath: null,
    projectRoot: "/Users/me/code/Trippy",
    ...overrides,
  });
  const matched = (snapshot: AutopilotSnapshot, input: LeaseThread) =>
    leasesForThread(snapshot, input).map((match) => match.resourceId);

  it("matches the thread's branch in a purpose segment after the first", () => {
    // The fixture's own studio-client lease, as the autopilot's build tools write it.
    expect(
      leasesForThread(
        base,
        thread({
          branch: "sf-fb1529-border-corner-overshoot",
          worktreePath: "/Users/me/code/trippy-worktrees/autopilot-w1",
        }),
      ).map((match) => [match.resourceId, match.lease.id]),
    ).toEqual([["studio-macos", "4f5d675e449045e595067ba4c34e59d9"]]);
  });

  it("matches the basename of the thread's own worktree", () => {
    const snapshot = withLeases(leaseOn("studio-macos", "StoryForge test · autopilot-w5"));
    expect(
      matched(
        snapshot,
        thread({
          branch: "sf-fb1600",
          worktreePath: "/Users/me/code/trippy-worktrees/autopilot-w5/",
        }),
      ),
    ).toEqual(["studio-macos"]);
  });

  it("never matches the first segment, nor part of a segment", () => {
    const snapshot = withLeases(
      leaseOn("studio-macos", "sf-fb1529 · build"),
      leaseOn("studio-linux", "autopilot test · sf-fb1529-border · build"),
    );
    expect(matched(snapshot, thread({ branch: "sf-fb1529" }))).toEqual([]);
  });

  it("ignores the default branch, main and master", () => {
    const snapshot = withLeases(
      leaseOn("studio-macos", "cloud test · main · 1a2b3c4d"),
      leaseOn("studio-linux", "cloud test · master · 1a2b3c4d"),
      leaseOn("imac-linux", "cloud test · develop · 1a2b3c4d"),
    );
    expect(matched(snapshot, thread({ branch: "main" }))).toEqual([]);
    expect(matched(snapshot, thread({ branch: "master" }))).toEqual([]);
    expect(matched(snapshot, thread({ branch: "develop", defaultBranch: "develop" }))).toEqual([]);
    expect(matched(snapshot, thread({ branch: "develop", defaultBranch: "main" }))).toEqual([
      "imac-linux",
    ]);
  });

  it("matches no branch until git status says whether it is the default", () => {
    const snapshot = withLeases(
      leaseOn("imac-linux", "cloud test · develop · 1a2b3c4d"),
      leaseOn("studio-macos", "StoryForge test · autopilot-w5"),
    );
    // `develop` may be this repository's default; until status loads (or when it failed) it is unknown.
    expect(matched(snapshot, thread({ branch: "develop", defaultBranch: undefined }))).toEqual([]);
    // The worktree folder does not depend on git status.
    expect(
      matched(
        snapshot,
        thread({
          branch: "develop",
          defaultBranch: undefined,
          worktreePath: "/Users/me/code/trippy-worktrees/autopilot-w5",
        }),
      ),
    ).toEqual(["studio-macos"]);
  });

  it("uses the worktree only when the thread has its own, never the main checkout's name", () => {
    const snapshot = withLeases(leaseOn("studio-macos", "autopilot mac · Trippy"));
    // A thread in the main checkout shares its folder with every other such thread.
    expect(matched(snapshot, thread({ worktreePath: "/Users/me/code/Trippy" }))).toEqual([]);
    expect(matched(snapshot, thread({ worktreePath: "/Users/me/code/Trippy/" }))).toEqual([]);
    // A worktree folder named like the main checkout is still that name.
    expect(matched(snapshot, thread({ worktreePath: "/Users/me/worktrees/Trippy" }))).toEqual([]);
    expect(matched(snapshot, thread({ branch: "Trippy" }))).toEqual([]);
    // Until the project loads, a worktree path cannot be told apart from the main checkout.
    expect(
      matched(snapshot, thread({ worktreePath: "/Users/me/code/Trippy", projectRoot: null })),
    ).toEqual([]);
  });

  it("lists every matching lease by resource, and none without a branch or worktree", () => {
    const snapshot = withLeases(
      leaseOn("studio-macos", "autopilot mac · sf-fb1700"),
      leaseOn("studio-buck-linux-2", "autopilot build/test · autopilot-w2", "air-client"),
      leaseOn("imac-linux", "autopilot test · sf-fb1701 · build"),
    );
    expect(
      matched(
        snapshot,
        thread({
          branch: "sf-fb1700",
          worktreePath: "/Users/me/code/trippy-worktrees/autopilot-w2",
        }),
      ),
    ).toEqual(["studio-buck-linux-2", "studio-macos"]);
    expect(matched(snapshot, thread())).toEqual([]);
  });

  it("finds nothing when the autopilot is unavailable", () => {
    const snapshot = withLeases(leaseOn("studio-macos", "autopilot mac · sf-fb1700"));
    expect(
      matched({ ...snapshot, availability: "unavailable" }, thread({ branch: "sf-fb1700" })),
    ).toEqual([]);
  });

  it("leaseHeldFor counts whole minutes since the lease was taken", () => {
    const lease = leaseOn("studio-macos", "x · y").lease;
    const at = (iso: string) => DateTime.makeUnsafe(iso);
    expect(leaseHeldFor(lease, at("2026-12-09T21:25:59Z"))).toEqual({ hours: 0, minutes: 4 });
    expect(leaseHeldFor(lease, at("2026-12-09T22:26:00Z"))).toEqual({ hours: 1, minutes: 5 });
    // A clock behind the pool's reads as just taken.
    expect(leaseHeldFor(lease, at("2026-12-09T21:00:00Z"))).toEqual({ hours: 0, minutes: 0 });
  });
});
