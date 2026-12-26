import { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import * as Schema from "effect/Schema";

/** Server-authored error text, which the UI shows as is. */
const STALE_ERROR = "status --json timed out";

const section = (stale = false) => ({
  updatedAt: "2026-12-09T21:27:47.000Z",
  stale,
  error: stale ? STALE_ERROR : null,
});

const ticket = (fb: number, title: string, phase: string, extra: Record<string, unknown> = {}) => ({
  fb,
  title,
  phase,
  worker: null,
  prNumber: null,
  prUrl: null,
  reviewVerdict: null,
  reviewAfterPush: null,
  needsYou: null,
  reason: "",
  notionUrl: null,
  lastStepAt: null,
  ...extra,
});

const lane = (
  worker: string,
  ticketFb: number | null,
  sessions: ReadonlyArray<{ id: string; state: string }> = [],
) => ({
  worker,
  branch: ticketFb === null ? "" : `sf-fb${ticketFb}`,
  busy: ticketFb !== null,
  dirty: false,
  ticketFb,
  sessions: sessions.map((s) => ({ ...s, name: `Session ${s.id}`, active: true })),
});

const resource = (
  id: string,
  node: string,
  state: string,
  online: boolean,
  healthy: boolean,
  detail: string,
  lease: {
    id: string;
    owner: string;
    purpose: string;
    remainingSeconds: number;
    createdAt: string;
  } | null = null,
) => ({ id, node, state, online, healthy, detail, lease });

const GIB = 1024 ** 3;

const pull = (
  number: number,
  verdict: "green" | "yellow" | "red" | null,
  reviewedAt: string | null,
  pushedAt: string,
) => ({
  number,
  title: `PR ${number}`,
  branch: `branch-${number}`,
  url: `https://github.com/mathieutozer/Trippy/pull/${number}`,
  draft: false,
  verdict,
  reviewedAt,
  pushedAt,
});

const DOCKER_READY = "94 GiB free; docker ready";
const NATIVE_READY = "94 GiB free; native ready";
const PROBE_FAILED = "CalledProcessError: health probe failed";

/** The disk-watch log is written in local time, and the server reads it so. */
const reading = (day: number, hour: number, minute: number, freeGiB: number, alert: boolean) => ({
  // oxlint-disable-next-line effecttsgo/global-date -- the disk-watch log is local time
  at: new Date(2026, 11, day, hour, minute).toISOString(),
  freeGiB,
  alert,
});

const decodeSnapshot = Schema.decodeSync(AutopilotSnapshot);

/**
 * For tests only (exported as `@t3tools/client-runtime/autopilot/testing`): production code must
 * not import it.
 *
 * Typed snapshot mirroring the redacted server fixtures (apps/server/src/autopilot/fixtures):
 * the pool is the real 12 resources, with a second lease another machine owns. */
export const makeAutopilotFixture = (
  overrides: Partial<{ autopilotStale: boolean; poolStale: boolean }> = {},
): AutopilotSnapshot =>
  decodeSnapshot({
    availability: "available",
    paused: false,
    lastTickAt: "2026-12-09T21:27:47.000Z",
    stepsToday: 12,
    stepsTotal: 340,
    lanes: [
      lane("nightly", null),
      lane("triage", null),
      lane("w3", 1531, [{ id: "00000003", state: "blocked" }]),
      lane("w1", 1529, [{ id: "00000001", state: "working" }]),
      lane("w2", null),
      lane("w4", null),
      lane("w5", null),
      lane("w6", null),
      lane("w7", null),
    ],
    tickets: [
      ticket(1476, "Add rounded corners", "new", { lastStepAt: "2026-12-08T09:00:00.000Z" }),
      ticket(1480, "Older new ticket", "new", { lastStepAt: "2026-12-07T09:00:00.000Z" }),
      ticket(1529, "Border corner overshoot", "held", {
        worker: 1,
        prNumber: 2410,
        prUrl: "https://example.invalid/pull/2410",
        notionUrl: "https://example.invalid/fb-1529",
        lastStepAt: "2026-12-09T21:00:00.000Z",
      }),
      ticket(1531, "Hide layers", "working", {
        worker: 3,
        notionUrl: "https://example.invalid/fb-1531",
        lastStepAt: "2026-12-09T20:00:00.000Z",
      }),
    ],
    builds: [
      {
        id: "build-1529-a",
        branch: "sf-fb1529",
        kind: "mac",
        app: "Trippy",
        createdAt: "2026-12-09T20:30:00.000Z",
        host: null,
        fb: 1529,
        webUrl: null,
        running: false,
      },
      {
        id: "build-1529-b",
        branch: "sf-fb1529",
        kind: "mac",
        app: "Trippy",
        createdAt: "2026-12-09T21:10:00.000Z",
        host: null,
        fb: 1529,
        webUrl: null,
        running: false,
      },
      {
        id: "build-1531-web",
        branch: "sf-fb1531",
        kind: "web",
        app: "Trippy",
        createdAt: "2026-12-09T19:00:00.000Z",
        host: null,
        fb: null,
        webUrl: "http://localhost:8093",
        running: true,
      },
    ],
    checks: [
      {
        id: "check-1529-a",
        fb: 1529,
        ok: false,
        platform: "mac",
        finishedAt: "2026-12-09T20:00:00.000Z",
        failedStep: "unit tests",
      },
      {
        id: "check-1529-b",
        fb: 1529,
        ok: true,
        platform: "mac",
        finishedAt: "2026-12-09T21:05:00.000Z",
        failedStep: null,
      },
      {
        id: "check-1531-a",
        fb: 1531,
        ok: false,
        platform: "web",
        finishedAt: "2026-12-09T20:40:00.000Z",
        failedStep: "lint",
      },
    ],
    resources: [
      resource("air-apple-tools", "air", "offline", false, true, "19 GiB free; native ready"),
      resource("air-macos", "air", "offline", false, true, "19 GiB free; native ready"),
      resource(
        "cirrus-buck-linux",
        "cirrus",
        "available",
        true,
        true,
        '185 GiB free; docker ready; {"cpu_limit": 6, "free_gib": 186.0, "ready": true}',
      ),
      resource("cirrus-linux", "cirrus", "drained", false, true, "148 GiB free; docker ready"),
      resource("imac-linux", "imac", "available", true, true, "267 GiB free; docker ready"),
      resource("studio-apple-tools", "studio", "available", true, true, NATIVE_READY),
      resource("studio-buck-linux", "studio", "available", true, true, DOCKER_READY),
      resource("studio-buck-linux-2", "studio", "active", true, true, DOCKER_READY, {
        id: "9a1c0e52d7b84f0f8e3b6a2d4c5e7f81",
        owner: "air-client",
        purpose: "Buck tests · sf-fb1531",
        remainingSeconds: 1560,
        createdAt: "2026-12-09T21:23:00.000Z",
      }),
      resource("studio-buck-linux-3", "studio", "available", true, true, DOCKER_READY),
      resource("studio-linux", "studio", "drained", true, false, PROBE_FAILED),
      resource("studio-linux-2", "studio", "drained", true, false, PROBE_FAILED),
      resource("studio-macos", "studio", "active", true, true, NATIVE_READY, {
        id: "4f5d675e449045e595067ba4c34e59d9",
        owner: "studio-client",
        purpose: "autopilot test · sf-fb1529-border-corner-overshoot · test",
        remainingSeconds: 107,
        createdAt: "2026-12-09T21:21:37.000Z",
      }),
    ],
    queueLength: 1,
    host: {
      diskFreeGiB: 105,
      swapUsedMiB: 12500.94,
      swapTotalMiB: 13312,
      diskHistory: [
        reading(8, 21, 31, 70, false),
        reading(8, 23, 32, 52, false),
        reading(9, 2, 34, 38, false),
        reading(9, 4, 35, 23, true),
        reading(9, 5, 36, 17, true),
        reading(9, 6, 38, 61, false),
        reading(9, 9, 48, 102, false),
        reading(9, 14, 38, 105, false),
      ],
    },
    // The daily of 2026-12-09 (05:30 NZDT = 16:30 UTC the day before), whose web step failed.
    daily: {
      at: "2026-12-09T02:09:23.000Z",
      version: "0.2.0",
      head: "68f72f03d",
      steps: [
        { id: "result", status: "published", ok: true, message: null },
        { id: "appStore", status: "published", ok: true, message: null },
        { id: "testFlight", status: "failed", ok: false, message: null },
        {
          id: "web",
          status: "failed",
          ok: false,
          message:
            // oxlint-disable-next-line t3code/no-untranslated-copy -- server-authored text in a test fixture
            "browser smoke (exit 1); engine tests failed: native Medium choices\nsecond line",
        },
      ],
      scheduledAt: "2026-12-08T16:30:00.000Z",
      logModifiedAt: "2026-12-09T02:11:09.000Z",
    },
    deploys: {
      apps: [
        { name: "tozer-trips-web", status: "suspended", deployedAt: "2026-10-15T12:14:33.000Z" },
        { name: "merrimo-app-preview", status: "deployed", deployedAt: "2026-12-07T14:53:42.000Z" },
        { name: "merrimo-web", status: "deployed", deployedAt: "2026-12-08T21:38:57.000Z" },
      ],
      web: {
        sha: "dafd3ea06cb8e2b1950ca97b1e76f79404d25b9e",
        at: "2026-12-07T14:53:56.000Z",
        behind: 12,
      },
    },
    nightly: {
      date: "2026-12-09",
      sha: "274e6184434e7ad97a07f609736ba4de9dee79ef",
      green: false,
      finishedAt: "2026-12-08T15:20:00.000Z",
      failures: [
        {
          id: "web",
          module: "App/StoryForgeWasm",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- server-authored text in a test fixture
          message: "`storyforge-autopilot build web-test --full` failed (exit 1)\nat TestContext",
          alone: "fails",
        },
      ],
      breaks: [
        { failures: ["web"], culprit: "abc1234", subject: "Medium picker", pr: 2573, note: "" },
      ],
    },
    prs: {
      pulls: [
        pull(2578, null, null, "2026-12-09T21:28:52.000Z"),
        pull(2573, "red", "2026-12-09T20:57:05.000Z", "2026-12-09T20:49:54.000Z"),
        pull(2513, "green", "2026-12-09T21:40:01.000Z", "2026-12-09T21:18:40.000Z"),
        pull(2510, "yellow", "2026-12-09T19:00:00.000Z", "2026-12-09T20:00:00.000Z"),
      ],
      reviewer: {
        state: "not running",
        lastExitCode: 0,
        logModifiedAt: "2026-12-09T21:20:00.000Z",
      },
    },
    memory: {
      totalBytes: 512 * GIB,
      freePercent: 74,
      compressorBytes: 110 * GIB,
      top: [
        { pid: 85906, name: "Docker VM", bytes: 123 * GIB },
        { pid: 5221, name: "Tart VM ci-macos27-b", bytes: 48 * GIB },
      ],
      history: [
        { at: "2026-12-09T20:00:00.000Z", freePercent: 67, compressorGiB: 134.3 },
        { at: "2026-12-09T20:10:00.000Z", freePercent: 15, compressorGiB: 140 },
        { at: "2026-12-09T20:20:00.000Z", freePercent: 5, compressorGiB: null },
      ],
    },
    doctor: {
      checkedAt: "2026-12-09T21:27:00.000Z",
      startedAt: "2026-12-09T20:30:00.000Z",
      alerts: ["pr-reviewer: log quiet for 24 min"],
      // oxlint-disable-next-line t3code/no-untranslated-copy -- server-authored text in a test fixture
      summary: "2 leases, 0 queued",
      waitingOnYou: "- **FB-1192**: the user's answer",
    },
    sections: {
      autopilot: section(overrides.autopilotStale),
      pool: section(overrides.poolStale),
      builds: section(),
      checks: section(),
      host: section(),
      daily: section(),
      deploys: section(),
      nightly: section(),
      prs: section(),
      memory: section(),
      doctor: section(),
    },
  });
