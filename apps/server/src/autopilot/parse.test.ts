// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  parseAutopilotStatus,
  parseBuildManifest,
  parseDfFreeGiB,
  parseDiskWatchLog,
  parseFlowResult,
  parsePoolStatus,
  parseSwapUsage,
} from "./parse.ts";

const fixturesDir = NodePath.join(import.meta.dirname, "fixtures");
const readText = (name: string) => NodeFS.readFileSync(NodePath.join(fixturesDir, name), "utf8");
const readJson = (name: string) => JSON.parse(readText(name)) as unknown;
const iso = (value: DateTime.DateTime | null) =>
  value === null ? null : DateTime.formatIso(value);

describe("parseAutopilotStatus", () => {
  it("parses real status fixture", () => {
    const status = parseAutopilotStatus(readJson("status.json"));
    expect(status.paused).toBe(false);
    expect(status.stepsToday).toBe(13);
    expect(status.stepsTotal).toBe(3442);
    expect(iso(status.lastTickAt)).toBe("2026-12-09T21:26:48.419Z");
    expect(status.lanes.map((lane) => lane.worker)).toEqual([
      "w1",
      "w2",
      "w3",
      "w4",
      "w5",
      "w6",
      "w7",
      "triage",
    ]);
    const w1 = status.lanes[0]!;
    expect(w1).toMatchObject({
      branch: "sf-fb1529-border-corner-overshoot",
      busy: true,
      dirty: false,
      ticketFb: 1529,
    });
    expect(w1.sessions[0]).toEqual({
      id: "00000001",
      name: "Session 00000001",
      state: "working",
      active: true,
    });
    const ticket = status.tickets.find((t) => t.fb === 1529)!;
    expect(ticket).toMatchObject({
      phase: "in-review",
      worker: 1,
      prNumber: 2410,
      prUrl: "https://github.com/example/app/pull/2410",
      reviewVerdict: "approve-with-comments",
      reviewAfterPush: true,
      needsYou: null,
      notionUrl: "https://example.invalid/notion-page",
    });
    expect(iso(ticket.lastStepAt)).toBe("2026-12-09T21:18:34.000Z");
  });

  it("holds a ticket in the held phase with its PR", () => {
    const raw = readJson("status.json") as { tickets: Array<Record<string, unknown>> };
    const held = {
      ...raw,
      tickets: raw.tickets.map((t) => (t.fb === 1529 ? { ...t, phase: "held" } : t)),
    };
    const ticket = parseAutopilotStatus(held).tickets.find((t) => t.fb === 1529)!;
    expect(ticket).toMatchObject({ phase: "held", prNumber: 2410 });
  });

  it("unknown phase passes through", () => {
    const raw = readJson("status.json") as { tickets: Array<Record<string, unknown>> };
    const drifted = {
      ...raw,
      schema: 2,
      extra: true,
      tickets: raw.tickets.map((t) => (t.fb === 1529 ? { ...t, phase: "frobnicated" } : t)),
    };
    const status = parseAutopilotStatus(drifted);
    expect(status.tickets).toHaveLength(raw.tickets.length);
    expect(status.tickets.find((t) => t.fb === 1529)!.phase).toBe("frobnicated");
  });

  it("returns an empty status for bad input", () => {
    for (const bad of [null, undefined, 42, "x", [], { lanes: "no", tickets: 3 }]) {
      const status = parseAutopilotStatus(bad);
      expect(status.lanes).toEqual([]);
      expect(status.tickets).toEqual([]);
      expect(status.paused).toBe(false);
      expect(status.lastTickAt).toBeNull();
    }
  });
});

describe("parsePoolStatus", () => {
  it("parses pool fixture", () => {
    const pool = parsePoolStatus(readJson("pool.json"));
    expect(pool.resources).toHaveLength(12);
    expect(pool.queueLength).toBe(1);
    const byId = new Map(pool.resources.map((r) => [r.id, r]));
    expect(byId.get("studio-linux")).toMatchObject({ healthy: false, state: "drained" });
    expect(byId.get("air-macos")).toMatchObject({ online: false, node: "air" });
    expect(byId.get("studio-macos")!.detail).toBe("94 GiB free; native ready");
  });

  it("lease fields map", () => {
    const lease = {
      id: "abc",
      owner: "studio-client",
      purpose: "autopilot test",
      remaining_seconds: 42.5,
      created: 1796851297,
    };
    const pool = parsePoolStatus({
      resources: [
        { resource: { id: "r1", node: "n" }, state: "active", online: true, healthy: true, lease },
      ],
    });
    expect(pool.resources[0]!.lease).toMatchObject({
      id: "abc",
      owner: "studio-client",
      purpose: "autopilot test",
      remainingSeconds: 42.5,
    });
    expect(iso(pool.resources[0]!.lease!.createdAt)).toBe("2026-12-09T21:21:37.000Z");
  });

  it("derives remaining seconds from expires when the pool omits them", () => {
    const pool = parsePoolStatus(readJson("pool.json"));
    const lease = pool.resources.find((r) => r.id === "studio-macos")!.lease!;
    expect(lease.remainingSeconds).toBeCloseTo(1796851780.194496 - 1796851672.7345989, 3);
  });

  it("keeps an unknown resource state verbatim", () => {
    const pool = parsePoolStatus({
      resources: [
        { resource: { id: "r", node: "n" }, state: "weird", online: true, healthy: true },
      ],
    });
    expect(pool.resources[0]).toMatchObject({ state: "weird", lease: null, detail: "" });
    expect(parsePoolStatus("junk")).toEqual({ resources: [], queueLength: 0 });
  });
});

describe("parseBuildManifest", () => {
  it("parses a mac manifest", () => {
    const build = parseBuildManifest(readJson("manifest-mac.json"), "fallback-dir")!;
    expect(build).toMatchObject({
      id: "sf-fb1529-border-corner-overshoot--20261209T121238",
      branch: "sf-fb1529-border-corner-overshoot",
      kind: "mac",
      app: "Merrimo",
      host: "Studio",
      fb: 1529,
      webUrl: null,
      running: false,
    });
    expect(iso(build.createdAt)).toBe("2026-12-09T12:12:38.000Z");
  });

  it("parses a web manifest", () => {
    const build = parseBuildManifest(readJson("manifest-web.json"), "fallback-dir")!;
    expect(build).toMatchObject({ kind: "web", webUrl: "http://127.0.0.1:8091", fb: 1529 });
  });

  it("manifest without host decodes", () => {
    const { host: _host, ...rest } = readJson("manifest-mac.json") as Record<string, unknown>;
    const build = parseBuildManifest({ ...rest, schema: 1, id: undefined }, "dir-name")!;
    expect(build.host).toBeNull();
    expect(build.id).toBe("dir-name");
  });

  it("returns null for bad input", () => {
    expect(parseBuildManifest("nope", "d")).toBeNull();
    expect(parseBuildManifest({ branch: "x" }, "d")).toBeNull();
  });
});

describe("parseFlowResult", () => {
  it("parses a failed flow result", () => {
    const check = parseFlowResult(readJson("flow-result.json"), "ignored-id")!;
    expect(check).toMatchObject({
      id: "FB-1110--20261106T035909Z",
      fb: 1110,
      ok: false,
      platform: "iPhone",
    });
    expect(iso(check.finishedAt)).toBe("2026-11-06T03:59:09.000Z");
    expect(check.failedStep).toEqual(expect.any(String));
  });

  it("passes with no ticket and rejects bad input", () => {
    const check = parseFlowResult({ schema: 1, status: "passed", ticket: "", runs: [] }, "x")!;
    expect(check).toMatchObject({ id: "x", fb: null, ok: true, failedStep: null });
    expect(parseFlowResult(7, "x")).toBeNull();
  });
});

// @effect-diagnostics-next-line globalDate:off
const localDate = (...args: [number, number, number, number, number, number]) => new Date(...args);

describe("parseDiskWatchLog", () => {
  // The log is written in local time, so build `now` the same way.
  // @effect-diagnostics-next-line globalDate:off
  const now = new Date(2026, 11, 9, 17, 0, 0);

  it("partial and malformed log lines are skipped", () => {
    const points = parseDiskWatchLog(readText("disk-watch-log.txt"), now);
    const alert = points.find((p) => p.freeGiB === 17 && p.alert);
    expect(alert).toBeDefined();
    expect(iso(alert!.at)).toBe(
      DateTime.formatIso(DateTime.makeUnsafe(localDate(2026, 11, 9, 5, 36, 41))),
    );
    // Truncated "2026-12-09 16:28:3" and "garbage" lines are ignored; the 12-08 04:11 line is older than 24 h.
    expect(points.every((p) => Number.isFinite(p.freeGiB))).toBe(true);
    expect(points.some((p) => p.freeGiB === 46)).toBe(false);
    const readings = readText("disk-watch-log.txt")
      .split("\n")
      .filter((line) => /^2026-12-09 \d\d:\d\d:\d\d \d+ GiB free/.test(line));
    expect(points).toHaveLength(readings.length);
    expect(points.find((p) => p.freeGiB === 102 && !p.alert)).toBeDefined();
  });

  it("returns nothing for an empty log", () => {
    expect(parseDiskWatchLog("", now)).toEqual([]);
  });
});

describe("host readings", () => {
  it("parses swapusage", () => {
    expect(parseSwapUsage(readText("swapusage.txt"))).toEqual({
      usedMiB: 12500.94,
      totalMiB: 13312,
    });
    expect(parseSwapUsage("nothing")).toBeNull();
  });

  it("parses df free GiB", () => {
    const df =
      "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 971350180 500000000 104857600 83% /System/Volumes/Data\n";
    expect(parseDfFreeGiB(df)).toBe(100);
    expect(parseDfFreeGiB("")).toBeNull();
    expect(parseDfFreeGiB("Filesystem\nbroken")).toBeNull();
  });
});
