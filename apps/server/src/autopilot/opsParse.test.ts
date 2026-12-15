// oxlint-disable-next-line effecttsgo/node-builtin-import -- tests read their fixtures synchronously
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- tests read their fixtures synchronously
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  dailyScheduledAt,
  logTail,
  nameMemoryProcesses,
  nightlyFolders,
  parseDailyLastRun,
  parseDoctorLast,
  parseElapsed,
  parseFlyApps,
  parseLaunchctlPrint,
  parseMemoryPressureFree,
  parseMemSamplerLog,
  parseMemsize,
  parseNightlyReport,
  parsePs,
  parsePullRequests,
  parseTopMemory,
  parseVmStatCompressor,
  parseWebDeploy,
  redact,
  reviewVerdict,
  waitingOnUser,
} from "./opsParse.ts";

const fixturesDir = NodePath.join(import.meta.dirname, "fixtures");
const readText = (name: string) => NodeFS.readFileSync(NodePath.join(fixturesDir, name), "utf8");
const readJson = (name: string) => JSON.parse(readText(name)) as unknown;
const iso = (value: DateTime.DateTime | null) =>
  value === null ? null : DateTime.formatIso(value);
const GIB = 1024 ** 3;

describe("daily", () => {
  it("reads the steps of a real run, with a failure's message", () => {
    const scheduled = DateTime.makeUnsafe("2026-12-15T10:30:00.000Z");
    const daily = parseDailyLastRun(readJson("daily-last-run.json"), scheduled, null);
    expect(daily).not.toBeNull();
    expect(daily?.version).toBe("0.2.0");
    expect(daily?.head).toBe("68f72f03d");
    expect(iso(daily?.at ?? null)).toBe("2026-12-15T15:09:23.480Z");
    expect(daily?.steps.map((step) => [step.id, step.status, step.ok])).toEqual([
      ["result", "published", true],
      ["appStore", "published", true],
      ["testFlight", "failed", false],
      ["web", "failed", false],
    ]);
    // `notes: "llm"` is not a step.
    expect(daily?.steps.find((step) => step.id === "web")?.message).toMatch(
      /^browser smoke \(exit 1\); engine tests failed:/,
    );
    expect(daily?.steps.find((step) => step.id === "testFlight")?.message).toBeNull();
  });

  it("keeps an unknown step that reads like one and drops other keys", () => {
    const daily = parseDailyLastRun(
      { result: "published", android: "skipped: no device", branch: "main", count: 3 },
      null,
      null,
    );
    expect(daily?.steps.map((step) => [step.id, step.status, step.ok, step.message])).toEqual([
      ["result", "published", true, null],
      ["android", "skipped", null, "no device"],
    ]);
  });

  it("is null for something that is not an object", () => {
    expect(parseDailyLastRun([], null, null)).toBeNull();
    expect(parseDailyLastRun("published", null, null)).toBeNull();
  });

  it("starts at 05:30 local, yesterday before then", () => {
    // oxlint-disable-next-line effecttsgo/global-date -- the schedule is local time
    const morning = dailyScheduledAt(new Date(2026, 11, 15, 4, 0));
    expect([morning.getDate(), morning.getHours(), morning.getMinutes()]).toEqual([14, 5, 30]);
    // oxlint-disable-next-line effecttsgo/global-date -- the schedule is local time
    const afternoon = dailyScheduledAt(new Date(2026, 11, 15, 16, 0));
    expect([afternoon.getDate(), afternoon.getHours()]).toEqual([15, 5]);
  });

  it("keeps the last lines of a log, shortened and redacted", () => {
    const text = [
      ...Array.from({ length: 50 }, (_, index) => `line ${index}`),
      "\u001b[31mFLY_API_TOKEN=abc123\u001b[0m sent to someone@example.com",
      "x".repeat(900),
      "",
    ].join("\n");
    const tail = logTail(text, 40);
    expect(tail).toHaveLength(40);
    expect(tail.at(-2)).toBe("FLY_API_TOKEN=[redacted] sent to [email]");
    expect(tail.at(-1)?.length).toBe(500);
  });
});

describe("redact", () => {
  it("hides addresses, tokens and assignments of secrets", () => {
    expect(redact("by me@example.com with ghp_abcdefghijklmnopqrstuvwxyz0123")).toBe(
      "by [email] with [redacted]",
    );
    expect(redact("Authorization: Bearer abc.def.ghi-jkl")).toBe(
      "Authorization: Bearer [redacted]",
    );
    expect(redact('password: "hunter2" api_key=xyz')).toBe(
      "password: [redacted] api_key=[redacted]",
    );
    expect(redact("engine tests failed (exit 1)")).toBe("engine tests failed (exit 1)");
  });
});

describe("deploys", () => {
  it("reads each Fly app's status and last deploy", () => {
    expect(
      parseFlyApps(readJson("fly-apps.json")).map((app) => [
        app.name,
        app.status,
        iso(app.deployedAt),
      ]),
    ).toEqual([
      ["merrimo-app-preview", "suspended", "2026-12-13T14:53:42.354Z"],
      ["merrimo-web", "deployed", "2026-12-10T21:38:57.896Z"],
      ["tozer-storyforge", "deployed", "2026-12-15T21:32:01.610Z"],
      ["tozer-trips-web", "suspended", "2026-10-15T12:14:33.501Z"],
    ]);
  });

  it("treats Fly's zero time as no deploy", () => {
    expect(
      parseFlyApps([
        {
          Name: "new-app",
          Status: "pending",
          CurrentRelease: { CreatedAt: "0001-01-01T00:00:00Z" },
        },
      ]),
    ).toEqual([{ name: "new-app", status: "pending", deployedAt: null }]);
    expect(parseFlyApps({ apps: [] })).toEqual([]);
  });

  it("reads the web deploy and refuses a commit that is not a sha", () => {
    const deploy = parseWebDeploy(readJson("web-deploy.json"));
    expect(deploy?.sha).toBe("dafd3ea06cb8e2b1950ca97b1e76f79404d25b9e");
    expect(iso(deploy?.at ?? null)).toBe("2026-12-13T14:53:56.087Z");
    expect(parseWebDeploy({ deployed: "main; rm -rf /" })).toBeNull();
  });
});

describe("nightly", () => {
  it("lists dated folders newest first", () => {
    expect(nightlyFolders(["last.json", "2026-12-14", "2026-12-15", "notes"])).toEqual([
      "2026-12-15",
      "2026-12-14",
    ]);
  });

  it("reads a red report's failures and breaks", () => {
    const finished = DateTime.makeUnsafe("2026-12-15T09:00:00.000Z");
    const report = parseNightlyReport(readJson("nightly-report.json"), "2026-12-15", finished);
    expect(report).toMatchObject({ date: "2026-12-15", green: false });
    expect(report?.sha).toBe("274e6184434e7ad97a07f609736ba4de9dee79ef");
    expect(report?.failures.map((failure) => [failure.id, failure.module, failure.alone])).toEqual([
      ["web", "App/StoryForgeWasm", "fails"],
    ]);
    expect(report?.failures[0]?.message).toMatch(/^`storyforge-autopilot build web-test --full`/);
    expect(report?.breaks).toEqual([
      {
        failures: ["web"],
        culprit: "",
        subject: "",
        pr: null,
        note: "the web app's build or checks; not bisected",
      },
    ]);
  });

  it("keeps a break's PR", () => {
    const report = parseNightlyReport(
      { green: false, breaks: [{ failures: ["a"], culprit: "abc", subject: "Fix", pr: 2573 }] },
      "2026-12-16",
      null,
    );
    expect(report?.date).toBe("2026-12-16");
    expect(report?.breaks[0]?.pr).toBe(2573);
  });
});

describe("pull requests", () => {
  it("reads each PR's verdict, review time and last push", () => {
    const pulls = parsePullRequests(readJson("gh-prs.json"));
    expect(
      pulls.map((pull) => [pull.number, pull.verdict, iso(pull.reviewedAt), iso(pull.pushedAt)]),
    ).toEqual([
      [2578, null, null, "2026-12-15T21:28:52.000Z"],
      [2573, "red", "2026-12-15T20:57:05.000Z", "2026-12-15T20:49:54.000Z"],
      [2513, "green", "2026-12-13T21:40:01.000Z", "2026-12-13T21:18:40.000Z"],
    ]);
    // No author or e-mail is kept.
    expect(JSON.stringify(pulls)).not.toContain("example.com");
  });

  it("takes the verdict after a Verdict heading over an emoji quoted earlier", () => {
    expect(
      reviewVerdict("Legend: 🟢 approve, 🔴 changes\n\n### 6. Verdict\n\n🟡 **Comment**"),
    ).toBe("yellow");
    expect(reviewVerdict("🔴 needs work")).toBe("red");
    expect(reviewVerdict("Looks fine")).toBeNull();
  });

  it("reads the reviewer job's state and last exit code", () => {
    // Captured between two runs of the every-5-minutes job.
    expect(parseLaunchctlPrint(readText("launchctl-print.txt"))).toEqual({
      state: "not running",
      lastExitCode: 0,
    });
    expect(parseLaunchctlPrint("")).toEqual({ state: null, lastExitCode: null });
  });
});

describe("memory", () => {
  it("reads total memory, the compressor and the free percentage", () => {
    expect(parseMemsize("549755813888\n")).toBe(549755813888);
    expect(parseVmStatCompressor(readText("vm-stat.txt"))).toBeGreaterThan(50 * GIB);
    expect(parseMemoryPressureFree(readText("memory-pressure.txt"))).toBe(75);
  });

  it("names virtual machines after the tart or Docker process that started them", () => {
    const top = parseTopMemory(readText("top-mem.txt"));
    expect(top[0]).toEqual({ pid: 85906, bytes: 123 * GIB, command: "com.apple.Virtua" });
    const named = nameMemoryProcesses(
      top,
      parsePs(readText("ps-comm.txt")),
      parsePs(readText("ps-args.txt")),
      8,
    );
    expect(named.map((process) => process.name)).toEqual([
      "Docker VM",
      "fseventsd",
      "Tart VM ci-macos27-b",
      "mirai",
      "python",
      "Finder",
      "tuist",
      "loginwindow",
    ]);
  });

  it("parses elapsed times", () => {
    expect(parseElapsed("17:03:55")).toBe(17 * 3600 + 3 * 60 + 55);
    expect(parseElapsed("11-02:49:38")).toBe(11 * 86_400 + 2 * 3600 + 49 * 60 + 38);
    expect(parseElapsed("00:02")).toBe(2);
    expect(parseElapsed("soon")).toBeNull();
  });

  it("keeps a day of sampler readings, one per 10 minutes, worst first", () => {
    // oxlint-disable-next-line effecttsgo/global-date -- the sampler log is local time
    const now = new Date(2026, 11, 14, 12, 0, 0);
    const readings = parseMemSamplerLog(readText("mem-sampler-log.txt"), now);
    expect(readings.length).toBeGreaterThan(2);
    expect(readings.length).toBeLessThan(20);
    // The `free=-1%` sample and the process list after it are skipped.
    expect(readings.every((reading) => reading.freePercent >= 0)).toBe(true);
    const first = readings[0]!;
    expect(first.freePercent).toBe(67);
    expect(first.compressorGiB).toBeCloseTo(134.3, 1);
    // Nothing older than 24 h.
    // oxlint-disable-next-line effecttsgo/global-date -- the sampler log is local time
    const later = new Date(2026, 11, 15, 12, 0, 0);
    expect(parseMemSamplerLog(readText("mem-sampler-log.txt"), later)).toEqual([]);
  });
});

describe("doctor", () => {
  it("reads the watchdog's last check", () => {
    const doctor = parseDoctorLast(readJson("watchdog-last.json"));
    expect(iso(doctor?.checkedAt ?? null)).toBe(
      DateTime.formatIso(DateTime.makeUnsafe(1797370800512)),
    );
    expect(doctor?.alerts).toEqual([
      "pr-reviewer: log quiet for 24 min",
      "studio: only 38 GiB free",
    ]);
    expect(doctor?.summary).toMatch(/^2 leases, 0 queued/);
    expect(parseDoctorLast("nope")).toBeNull();
  });

  it("takes only the Waiting on the user section of the handoff", () => {
    const waiting = waitingOnUser(readText("handoff.md"));
    expect(waiting).toBe(
      [
        "- **FB-1192** (Export preview full screen on iPhone and iPad): the user's answer, as of 12-01.",
        "- #2147 deploy: Associated Domains on the App ID can't be checked from here.",
      ].join("\n"),
    );
    expect(waitingOnUser("# Nothing\n\n## Open work\n- x")).toBeNull();
  });
});
