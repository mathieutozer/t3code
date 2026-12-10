import { AutopilotSnapshot } from "@t3tools/contracts";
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

const DOCKER_READY = "94 GiB free; docker ready";
const NATIVE_READY = "94 GiB free; native ready";
const PROBE_FAILED = "CalledProcessError: health probe failed";

/** The disk-watch log is written in local time, and the server reads it so. */
const reading = (day: number, hour: number, minute: number, freeGiB: number, alert: boolean) => ({
  // @effect-diagnostics-next-line globalDate:off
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
    sections: {
      autopilot: section(overrides.autopilotStale),
      pool: section(overrides.poolStale),
      builds: section(),
      checks: section(),
      host: section(),
    },
  });
