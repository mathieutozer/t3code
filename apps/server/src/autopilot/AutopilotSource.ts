import type {
  AutopilotDailyLogs,
  AutopilotSectionStatus,
  AutopilotSnapshot,
} from "@t3tools/contracts/autopilot";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import {
  parseAutopilotStatus,
  parseBuildManifest,
  parseDfFreeGiB,
  parseDiskWatchLog,
  parseFlowResult,
  parseLastTick,
  parsePoolStatus,
  parseSwapUsage,
} from "./parse.ts";
import {
  dailyScheduledAt,
  logTail,
  nameMemoryProcesses,
  nightlyFolders,
  parseCount,
  parseDailyLastRun,
  parseDoctorLast,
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
  waitingOnUser,
} from "./opsParse.ts";
import { autopilotPaths } from "./paths.ts";

export type AutopilotSectionName = keyof AutopilotSnapshot["sections"];
export type AutopilotRefreshTarget = AutopilotSectionName | "all";

export class AutopilotSource extends Context.Service<
  AutopilotSource,
  {
    /** The current snapshot first, then each change. */
    readonly snapshot: Stream.Stream<AutopilotSnapshot>;
    readonly current: Effect.Effect<AutopilotSnapshot>;
    /**
     * For readers that do not subscribe (the MCP status tool): `current`, after a `status --json`
     * run when its inputs changed or 5 minutes passed. The run still honours the 30 s minimum, and
     * this waits for it at most 15 s.
     */
    readonly fresh: Effect.Effect<AutopilotSnapshot>;
    /**
     * Re-reads a section now. `autopilot` reads `PAUSE` and `last-tick.json` before returning, then
     * marks `status --json` due: it runs while someone is subscribed, no sooner than 30 s after the
     * last run. The other sections finish before this returns.
     */
    readonly refresh: (section: AutopilotRefreshTarget) => Effect.Effect<void>;
    /** The last lines of the daily build's logs, read on demand; empty where a log is missing. */
    readonly dailyLogs: Effect.Effect<AutopilotDailyLogs>;
  }
>()("t3/autopilot/AutopilotSource") {}

/** Replaces `fs.watch` for a directory; tests drive file changes through it. */
export const WatchDirectory = Context.Reference<
  | ((
      directory: string,
      /** Call once the watch is installed; until then a failure counts as "could not start". */
      onReady: () => void,
    ) => Stream.Stream<unknown, PlatformError.PlatformError>)
  | null
>("t3/autopilot/AutopilotSource/WatchDirectory", { defaultValue: () => null });

// `status --json` costs ~4 s wall and ~39 s CPU on the Studio.
const STATUS_TIMEOUT = Duration.seconds(60);
const STATUS_MIN_INTERVAL = Duration.seconds(30);
const STATUS_POLL_INTERVAL = Duration.minutes(5);
const WATCH_DEBOUNCE = Duration.seconds(2);
const LIVE_INTERVAL = Duration.seconds(15);
const IDLE_INTERVAL = Duration.minutes(5);
const WATCH_RETRY_BASE = Duration.seconds(1);
const WATCH_RETRY_MAX = Duration.minutes(1);
const FRESH_WAIT = Duration.seconds(15);
const COMMAND_TIMEOUT = Duration.seconds(15);
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const ERROR_MAX_LENGTH = 300;
const READ_CONCURRENCY = 8;
const DF = "/bin/df";
const SYSCTL = "/usr/sbin/sysctl";
const TAIL = "/usr/bin/tail";
const TOP = "/usr/bin/top";
const PS = "/bin/ps";
const VM_STAT = "/usr/bin/vm_stat";
const MEMORY_PRESSURE = "/usr/bin/memory_pressure";
const LAUNCHCTL = "/bin/launchctl";
// `fly` and `gh` go over the network; they get the longer limit actions get.
const NETWORK_TIMEOUT = Duration.seconds(30);
const TRIPPY_REPO = "mathieutozer/Trippy";
// GitHub refuses a query that could reach 500,000 nodes, and each pull request's commits and
// their authors count 100 × 100: 40 pull requests stay under it. gh lists the newest first.
const PR_LIMIT = 40;
const REVIEWER_JOB = "com.user.pr-reviewer";
const DAILY_LOG_LINES = 40;
// The sampler writes a line a minute; this covers a day plus the process lists low samples add.
const MEM_SAMPLER_LINES = 4000;
const TOP_PROCESSES = 8;
const NIGHTLY_FOLDERS_TRIED = 3;

/** How often each of the operations sections is read: while a client watches, and otherwise. */
const POLL = {
  daily: { live: Duration.minutes(1), idle: Duration.minutes(10) },
  deploys: {
    live: Duration.minutes(10),
    idle: Duration.minutes(30),
    backoffMax: Duration.hours(1),
  },
  nightly: { live: Duration.minutes(2), idle: Duration.minutes(15) },
  prs: { live: Duration.minutes(3), idle: Duration.minutes(15), backoffMax: Duration.minutes(30) },
  memory: { live: Duration.minutes(1), idle: Duration.minutes(5) },
  doctor: { live: Duration.seconds(30), idle: Duration.minutes(5) },
} satisfies Record<
  string,
  { live: Duration.Duration; idle: Duration.Duration; backoffMax?: Duration.Duration }
>;

const emptySection: AutopilotSectionStatus = { updatedAt: null, stale: false, error: null };

const emptySnapshot = (availability: AutopilotSnapshot["availability"]): AutopilotSnapshot => ({
  availability,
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
  daily: null,
  deploys: { apps: [], web: null },
  nightly: null,
  prs: { pulls: [], reviewer: { state: null, lastExitCode: null, logModifiedAt: null } },
  memory: { totalBytes: null, freePercent: null, compressorBytes: null, top: [], history: [] },
  doctor: null,
  sections: {
    autopilot: emptySection,
    pool: emptySection,
    builds: emptySection,
    checks: emptySection,
    host: emptySection,
    daily: emptySection,
    deploys: emptySection,
    nightly: emptySection,
    prs: emptySection,
    memory: emptySection,
    doctor: emptySection,
  },
});

type SnapshotData = Omit<AutopilotSnapshot, "availability" | "sections">;

const truncateError = (text: string) => text.trim().slice(0, ERROR_MAX_LENGTH);

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toUtc = (millis: number) => DateTime.makeUnsafe(millis);

const newestFirst = (a: DateTime.Utc | null, b: DateTime.Utc | null) =>
  (b === null ? -Infinity : DateTime.toEpochMillis(b)) -
  (a === null ? -Infinity : DateTime.toEpochMillis(a));

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const paths = autopilotPaths(yield* HostProcess.HomeDirectory, yield* HostProcess.Environment);
  const watchOverride = yield* WatchDirectory;
  const snapshotRef = yield* SubscriptionRef.make(emptySnapshot("unavailable"));
  const current = SubscriptionRef.get(snapshotRef);

  // Server startup put the login shell's PATH into the environment, as for provider CLIs.
  const autopilotCli = yield* resolveCommandPath("storyforge-autopilot");
  if (autopilotCli === null) {
    return AutopilotSource.of({
      snapshot: SubscriptionRef.changes(snapshotRef),
      current,
      fresh: current,
      refresh: Effect.fn("AutopilotSource.refresh")(() => Effect.void),
      dailyLogs: Effect.succeed({ stdout: [], stderr: [] }),
    });
  }
  const poolCli = yield* resolveCommandPath("resource-pool");
  const flyCli = (yield* resolveCommandPath("fly")) ?? (yield* resolveCommandPath("flyctl"));
  const ghCli = yield* resolveCommandPath("gh");
  const gitCli = yield* resolveCommandPath("git");
  const userId = yield* HostProcess.UserId;
  yield* SubscriptionRef.set(snapshotRef, emptySnapshot("available"));

  const writeLock = yield* Semaphore.make(1);
  const now = Effect.map(Clock.currentTimeMillis, (millis) => DateTime.makeUnsafe(millis));

  // A failed section keeps its data and its last update time; the others are untouched.
  const applySection = Effect.fn("AutopilotSource.refreshSection")(function* <
    K extends keyof SnapshotData,
  >(section: AutopilotSectionName, read: Effect.Effect<Pick<SnapshotData, K>, string>) {
    const outcome = yield* Effect.result(read);
    const at = yield* now;
    yield* Semaphore.withPermits(
      writeLock,
      1,
    )(
      Effect.gen(function* () {
        const previous = yield* SubscriptionRef.get(snapshotRef);
        const status = previous.sections[section];
        let next: AutopilotSnapshot;
        if (outcome._tag === "Failure") {
          next = {
            ...previous,
            sections: {
              ...previous.sections,
              [section]: { ...status, stale: true, error: truncateError(outcome.failure) },
            },
          };
        } else {
          const data = outcome.success;
          const changed = (Object.keys(data) as Array<K>).some(
            (key) => !Equal.equals(previous[key], data[key]),
          );
          // Moves only with the data, so an unchanged read publishes nothing.
          const updatedAt =
            changed || status.updatedAt === null || status.stale ? at : status.updatedAt;
          next = {
            ...previous,
            ...data,
            sections: {
              ...previous.sections,
              [section]: { updatedAt, stale: false, error: null },
            },
          };
        }
        if (!Equal.equals(previous, next)) {
          yield* SubscriptionRef.set(snapshotRef, next);
        }
      }),
    );
    return outcome._tag === "Success";
  });

  const runCommand = (command: string, args: ReadonlyArray<string>, timeout: Duration.Duration) => {
    const label = [path.basename(command), ...args].join(" ");
    return runner
      .run({
        command,
        args,
        timeout,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: MAX_OUTPUT_BYTES,
      })
      .pipe(
        Effect.mapError((error) => error.message),
        Effect.flatMap((output) => {
          if (output.timedOut) {
            return Effect.fail(`${label} timed out after ${Duration.toSeconds(timeout)} s`);
          }
          if (output.code !== 0) {
            const stderr = output.stderr.trim();
            return Effect.fail(
              stderr.length > 0 ? stderr : `${label} exited with code ${output.code ?? "unknown"}`,
            );
          }
          return Effect.succeed(output.stdout);
        }),
      );
  };

  const parseJsonObject = (label: string) => (text: string) =>
    Effect.fromOption(decodeJson(text)).pipe(
      Effect.mapError(() => `${label} printed invalid JSON`),
      Effect.filterOrFail(isRecord, () => `${label} printed JSON that is not an object`),
    );

  const readOptionalFile = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.asSome,
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    );

  const listDirectory = (directory: string) =>
    fs
      .readDirectory(directory)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([] as string[])));

  const refreshAutopilot = applySection(
    "autopilot",
    runCommand(autopilotCli, ["status", "--json"], STATUS_TIMEOUT).pipe(
      Effect.flatMap(parseJsonObject("storyforge-autopilot status --json")),
      Effect.map(parseAutopilotStatus),
    ),
  );

  const refreshPool = applySection(
    "pool",
    poolCli === null
      ? Effect.fail("resource-pool was not found on PATH")
      : runCommand(poolCli, ["status"], COMMAND_TIMEOUT).pipe(
          Effect.flatMap(parseJsonObject("resource-pool status")),
          Effect.map(parsePoolStatus),
        ),
  );

  const refreshHost = applySection(
    "host",
    Effect.gen(function* () {
      const [df, swapText, log, at] = yield* Effect.all(
        [
          runCommand(DF, ["-k", "/"], COMMAND_TIMEOUT),
          runCommand(SYSCTL, ["vm.swapusage"], COMMAND_TIMEOUT),
          readOptionalFile(paths.diskWatchLog).pipe(Effect.mapError((error) => error.message)),
          Clock.currentTimeMillis,
        ],
        { concurrency: "unbounded" },
      );
      const swap = parseSwapUsage(swapText);
      return {
        host: {
          diskFreeGiB: parseDfFreeGiB(df),
          swapUsedMiB: swap?.usedMiB ?? null,
          swapTotalMiB: swap?.totalMiB ?? null,
          // The log is in local time; a Date from the Effect clock keeps the 24 h window testable.
          diskHistory: parseDiskWatchLog(
            Option.getOrElse(log, () => ""),
            // oxlint-disable-next-line effecttsgo/global-date-in-effect -- the log is local time
            new Date(at),
          ),
        },
      };
    }),
  );

  // One unreadable build or result is skipped; only an unreadable folder makes the section stale.
  const readJsonEntry = (file: string) =>
    readOptionalFile(file).pipe(
      Effect.map(Option.flatMap(decodeJson)),
      Effect.orElseSucceed(() => Option.none<unknown>()),
    );

  const refreshBuilds = applySection(
    "builds",
    Effect.gen(function* () {
      const entries = (yield* listDirectory(paths.buildsDir)).filter(
        (entry) => !entry.startsWith("."),
      );
      const builds = yield* Effect.forEach(
        entries,
        (entry) =>
          readJsonEntry(path.join(paths.buildsDir, entry, "manifest.json")).pipe(
            Effect.map((json) =>
              Option.isSome(json) ? parseBuildManifest(json.value, entry) : null,
            ),
          ),
        { concurrency: READ_CONCURRENCY },
      );
      return {
        builds: builds
          .filter((build) => build !== null)
          .toSorted((a, b) => newestFirst(a.createdAt, b.createdAt)),
      };
    }).pipe(Effect.mapError((error) => error.message)),
  );

  const refreshChecks = applySection(
    "checks",
    Effect.gen(function* () {
      const entries = (yield* listDirectory(paths.flowResultsDir)).filter((entry) =>
        entry.endsWith(".json"),
      );
      const checks = yield* Effect.forEach(
        entries,
        (entry) =>
          readJsonEntry(path.join(paths.flowResultsDir, entry)).pipe(
            Effect.map((json) =>
              Option.isSome(json)
                ? parseFlowResult(json.value, entry.slice(0, -".json".length))
                : null,
            ),
          ),
        { concurrency: READ_CONCURRENCY },
      );
      return {
        checks: checks
          .filter((check) => check !== null)
          .toSorted((a, b) => newestFirst(a.finishedAt, b.finishedAt)),
      };
    }).pipe(Effect.mapError((error) => error.message)),
  );

  // ── Operations sections: the daily release, deploys, the nightly run, PRs, memory, the doctor ──

  const parseJson = (label: string) => (text: string) =>
    Effect.fromOption(decodeJson(text)).pipe(Effect.mapError(() => `${label} is not valid JSON`));

  const fileTime = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) =>
        Option.match(info.mtime, { onNone: () => null, onSome: (date) => toUtc(date.getTime()) }),
      ),
      Effect.orElseSucceed(() => null),
    );

  /** The last `lines` lines of a file, or "" when it does not exist. */
  const tailFile = (file: string, lines: number) =>
    fs.exists(file).pipe(
      Effect.mapError((error) => error.message),
      Effect.flatMap((exists) =>
        exists
          ? runCommand(TAIL, ["-n", String(lines), file], COMMAND_TIMEOUT)
          : Effect.succeed(""),
      ),
    );

  // Log times and the daily's schedule are local; a Date from the Effect clock keeps them testable.
  // oxlint-disable-next-line effecttsgo/global-date -- local calendar time, from the Effect clock
  const localNow = Effect.map(Clock.currentTimeMillis, (millis) => new Date(millis));

  const refreshDaily = applySection(
    "daily",
    Effect.gen(function* () {
      const [text, logModifiedAt] = yield* Effect.all(
        [
          readOptionalFile(paths.dailyLastRun).pipe(Effect.mapError((error) => error.message)),
          fileTime(paths.dailyStdoutLog),
        ],
        { concurrency: "unbounded" },
      );
      const scheduledAt = toUtc(dailyScheduledAt(yield* localNow).getTime());
      if (Option.isNone(text)) return { daily: null };
      const json = yield* parseJson("last-run.json")(text.value);
      return { daily: parseDailyLastRun(json, scheduledAt, logModifiedAt) };
    }),
  );

  const dailyLogs = Effect.forEach(
    [paths.dailyStdoutLog, paths.dailyStderrLog],
    (file) =>
      tailFile(file, DAILY_LOG_LINES).pipe(
        Effect.map((text) => logTail(text, DAILY_LOG_LINES)),
        Effect.orElseSucceed(() => [] as string[]),
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map(([stdout = [], stderr = []]) => ({ stdout, stderr })));

  const refreshDeploys = applySection(
    "deploys",
    Effect.gen(function* () {
      if (flyCli === null) return yield* Effect.fail("fly was not found on PATH");
      const [flyText, webText] = yield* Effect.all(
        [
          runCommand(flyCli, ["apps", "list", "--json"], NETWORK_TIMEOUT),
          readOptionalFile(paths.dailyWebDeploy).pipe(Effect.orElseSucceed(() => Option.none())),
        ],
        { concurrency: "unbounded" },
      );
      const flyJson = yield* parseJson("fly apps list --json")(flyText);
      if (!Array.isArray(flyJson)) {
        return yield* Effect.fail("fly apps list --json printed JSON that is not a list");
      }
      const web = Option.isSome(webText)
        ? Option.match(decodeJson(webText.value), {
            onNone: () => null,
            onSome: parseWebDeploy,
          })
        : null;
      // Read only: no fetch, so this counts against what the checkout last fetched.
      const behind =
        web === null || gitCli === null
          ? null
          : yield* runCommand(
              gitCli,
              [
                "--no-optional-locks",
                "-C",
                paths.trippyCheckout,
                "rev-list",
                "--count",
                `${web.sha}..origin/main`,
              ],
              COMMAND_TIMEOUT,
            ).pipe(
              Effect.map(parseCount),
              Effect.orElseSucceed(() => null),
            );
      return {
        deploys: { apps: parseFlyApps(flyJson), web: web === null ? null : { ...web, behind } },
      };
    }),
  );

  const readNightlyFolder = (folder: string) => {
    const file = path.join(paths.nightlyDir, folder, "report.json");
    return readJsonEntry(file).pipe(
      Effect.flatMap((json) =>
        Option.isNone(json)
          ? Effect.succeed(null)
          : fileTime(file).pipe(
              Effect.map((finishedAt) => parseNightlyReport(json.value, folder, finishedAt)),
            ),
      ),
    );
  };

  const refreshNightly = applySection(
    "nightly",
    Effect.gen(function* () {
      // The newest folder has no report while that night's run is still going; use the one before.
      const folders = nightlyFolders(yield* listDirectory(paths.nightlyDir)).slice(
        0,
        NIGHTLY_FOLDERS_TRIED,
      );
      for (const folder of folders) {
        const report = yield* readNightlyFolder(folder);
        if (report !== null) return { nightly: report };
      }
      return { nightly: null };
    }).pipe(Effect.mapError((error) => error.message)),
  );

  const readReviewer = Effect.all(
    [
      userId === undefined
        ? Effect.succeed("")
        : runCommand(LAUNCHCTL, ["print", `gui/${userId}/${REVIEWER_JOB}`], COMMAND_TIMEOUT).pipe(
            // A job that is not loaded makes launchctl exit non-zero.
            Effect.orElseSucceed(() => ""),
          ),
      fileTime(paths.reviewerLog),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(([launchctl, logModifiedAt]) => ({
      ...parseLaunchctlPrint(launchctl),
      logModifiedAt,
    })),
  );

  const refreshPrs = applySection(
    "prs",
    Effect.gen(function* () {
      if (ghCli === null) return yield* Effect.fail("gh was not found on PATH");
      const [text, reviewer] = yield* Effect.all(
        [
          runCommand(
            ghCli,
            [
              "pr",
              "list",
              "-R",
              TRIPPY_REPO,
              "--state",
              "open",
              "--limit",
              String(PR_LIMIT),
              "--json",
              "number,title,headRefName,headRefOid,isDraft,url,commits,reviews",
            ],
            NETWORK_TIMEOUT,
          ),
          readReviewer,
        ],
        { concurrency: "unbounded" },
      );
      const json = yield* parseJson("gh pr list")(text);
      if (!Array.isArray(json))
        return yield* Effect.fail("gh pr list printed JSON that is not a list");
      return { prs: { pulls: parsePullRequests(json), reviewer } };
    }),
  );

  const refreshMemory = applySection(
    "memory",
    Effect.gen(function* () {
      const optional = (effect: Effect.Effect<string, string>) =>
        effect.pipe(Effect.orElseSucceed(() => ""));
      const [memsize, vmStat, pressure, top, names, commands, log, now] = yield* Effect.all(
        [
          runCommand(SYSCTL, ["-n", "hw.memsize"], COMMAND_TIMEOUT),
          runCommand(VM_STAT, [], COMMAND_TIMEOUT),
          optional(runCommand(MEMORY_PRESSURE, ["-Q"], COMMAND_TIMEOUT)),
          optional(
            runCommand(
              TOP,
              ["-l", "1", "-o", "mem", "-n", "12", "-stats", "pid,mem,command"],
              COMMAND_TIMEOUT,
            ),
          ),
          optional(runCommand(PS, ["-axww", "-o", "pid=,etime=,comm="], COMMAND_TIMEOUT)),
          optional(runCommand(PS, ["-axww", "-o", "pid=,etime=,args="], COMMAND_TIMEOUT)),
          optional(tailFile(paths.memSamplerLog, MEM_SAMPLER_LINES)),
          localNow,
        ],
        { concurrency: "unbounded" },
      );
      const topRows = parseTopMemory(top);
      return {
        memory: {
          totalBytes: parseMemsize(memsize),
          freePercent: parseMemoryPressureFree(pressure),
          compressorBytes: parseVmStatCompressor(vmStat),
          top: nameMemoryProcesses(topRows, parsePs(names), parsePs(commands), TOP_PROCESSES),
          history: parseMemSamplerLog(log, now),
        },
      };
    }),
  );

  const refreshDoctor = applySection(
    "doctor",
    Effect.gen(function* () {
      const [last, handoff] = yield* Effect.all(
        [readOptionalFile(paths.doctorLast), readOptionalFile(paths.doctorHandoff)],
        { concurrency: "unbounded" },
      ).pipe(Effect.mapError((error) => error.message));
      if (Option.isNone(last) && Option.isNone(handoff)) return { doctor: null };
      const watchdog = Option.isSome(last)
        ? parseDoctorLast(yield* parseJson("watchdog-last.json")(last.value))
        : null;
      return {
        doctor: {
          checkedAt: watchdog?.checkedAt ?? null,
          startedAt: watchdog?.startedAt ?? null,
          alerts: watchdog?.alerts ?? [],
          summary: watchdog?.summary ?? "",
          waitingOnYou: Option.isSome(handoff) ? waitingOnUser(handoff.value) : null,
        },
      };
    }),
  );

  // The cheap half of the header: whether `PAUSE` exists and when the last tick ran, read straight
  // from the files so Pause shows at once and a routine tick costs no `status --json` run.
  // `last-tick.json` is rewritten every tick; only a change to what the tick decided (not its time)
  // makes `status --json` worth running again.
  const lastTickSignature = yield* Ref.make<string | null>(null);
  const statusDirty = yield* Ref.make(true);
  const statusWake = yield* Queue.sliding<void>(1);
  const markStatusDirty = Ref.set(statusDirty, true).pipe(
    Effect.andThen(Queue.offer(statusWake, undefined)),
    Effect.asVoid,
  );

  const refreshTickFiles = Effect.gen(function* () {
    const [paused, lastTick] = yield* Effect.all(
      [
        fs.exists(paths.pauseFile).pipe(Effect.orElseSucceed(() => null)),
        readOptionalFile(paths.lastTickFile).pipe(
          Effect.map(Option.flatMap(decodeJson)),
          Effect.map((json) => (Option.isSome(json) ? parseLastTick(json.value) : null)),
          Effect.orElseSucceed(() => null),
        ),
      ],
      { concurrency: "unbounded" },
    );
    if (lastTick !== null) {
      const previous = yield* Ref.getAndSet(lastTickSignature, lastTick.signature);
      if (previous !== null && previous !== lastTick.signature) yield* markStatusDirty;
    }
    yield* Semaphore.withPermits(
      writeLock,
      1,
    )(
      Effect.gen(function* () {
        const snapshot = yield* SubscriptionRef.get(snapshotRef);
        const next = {
          ...snapshot,
          ...(paused === null ? {} : { paused }),
          ...(lastTick?.at == null ? {} : { lastTickAt: lastTick.at }),
        };
        if (!Equal.equals(snapshot, next)) yield* SubscriptionRef.set(snapshotRef, next);
      }),
    );
  });

  // Status files whose change can change what `status --json` reports. `PAUSE` also changes ticket
  // reasons; `last-tick.json` is judged by content in `refreshTickFiles`. Everything else in the
  // folder (`blocking-branches.json`, locks, temp files) is the tick's own bookkeeping.
  const STATUS_INPUTS = new Set(["state.json", "runs.jsonl", "config.json", "inbox", "codex"]);
  const onStateEvents = Effect.fn("AutopilotSource.onStateEvents")(function* (
    names: ReadonlySet<string | null>,
  ) {
    const tickFiles = names.has("PAUSE") || names.has("last-tick.json");
    // An event without a name (some watch backends) could be anything.
    const statusInput =
      names.has(null) || names.has("PAUSE") || [...names].some((n) => STATUS_INPUTS.has(n ?? ""));
    if (tickFiles) yield* refreshTickFiles;
    if (statusInput) yield* markStatusDirty;
  });

  // Pool and host poll every 15 s while someone watches the snapshot, every 5 minutes otherwise.
  const subscribers = yield* Ref.make(0);
  const liveWake = yield* Queue.sliding<void>(1);

  // `status --json` runs only while someone is subscribed (or the MCP status tool asks through
  // `fresh`): when its inputs changed, or every 5 minutes, and never within 30 s of the last run.
  // With nobody watching, file changes only mark it dirty.
  const lastStatusRunAt = yield* Ref.make<number | null>(null);
  const statusWaiters = yield* Ref.make<ReadonlyArray<Deferred.Deferred<void>>>([]);
  const statusDue = Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    const lastRun = yield* Ref.get(lastStatusRunAt);
    return (
      (yield* Ref.get(statusDirty)) ||
      lastRun === null ||
      at - lastRun >= Duration.toMillis(STATUS_POLL_INTERVAL)
    );
  });
  yield* forkParked(
    Effect.gen(function* () {
      while (true) {
        yield* Queue.clear(statusWake);
        const subscribed = (yield* Ref.get(subscribers)) > 0;
        const demanded = (yield* Ref.get(statusWaiters)).length > 0;
        if (!demanded && !(subscribed && (yield* statusDue))) {
          // Subscribed and clean: wake for the 5-minute safety run. Otherwise wait for a change.
          const lastRun = yield* Ref.get(lastStatusRunAt);
          const at = yield* Clock.currentTimeMillis;
          const take = Queue.take(statusWake);
          yield* subscribed && lastRun !== null
            ? take.pipe(
                Effect.timeoutOption(
                  Duration.millis(Duration.toMillis(STATUS_POLL_INTERVAL) - (at - lastRun)),
                ),
              )
            : take;
          continue;
        }
        const lastRun = yield* Ref.get(lastStatusRunAt);
        const wait =
          lastRun === null
            ? 0
            : Duration.toMillis(STATUS_MIN_INTERVAL) - ((yield* Clock.currentTimeMillis) - lastRun);
        if (wait > 0) {
          // Whatever arrives meanwhile is served by the run after the wait.
          yield* Effect.sleep(Duration.millis(wait));
          continue;
        }
        yield* Ref.set(lastStatusRunAt, yield* Clock.currentTimeMillis);
        yield* Ref.set(statusDirty, false);
        yield* refreshAutopilot;
        // Files read after the run are at least as new as what `status --json` saw.
        yield* refreshTickFiles;
        const waiters = yield* Ref.getAndSet(statusWaiters, []);
        yield* Effect.forEach(waiters, (waiter) => Deferred.succeed(waiter, undefined), {
          discard: true,
        });
      }
    }),
  );

  yield* forkParked(
    Effect.gen(function* () {
      while (true) {
        yield* Queue.clear(liveWake);
        yield* Effect.all([refreshPool, refreshHost, refreshTickFiles], {
          concurrency: "unbounded",
        });
        const interval = (yield* Ref.get(subscribers)) > 0 ? LIVE_INTERVAL : IDLE_INTERVAL;
        yield* Queue.take(liveWake).pipe(Effect.timeoutOption(interval));
      }
    }),
  );

  // Each operations section polls on its own clock: its live interval while someone watches the
  // snapshot, its idle one otherwise. A first viewer wakes them, and a section whose live interval
  // has passed reads at once. Failures of a network-bound read (`fly`, `gh`) back off, doubling up
  // to `backoffMax`, so a rate limit or an outage is not hammered.
  const pollWakes: Array<Queue.Queue<void>> = [];
  const poll = Effect.fn("AutopilotSource.poll")(function* (
    read: Effect.Effect<boolean>,
    spec: { live: Duration.Duration; idle: Duration.Duration; backoffMax?: Duration.Duration },
  ) {
    const wake = yield* Queue.sliding<void>(1);
    pollWakes.push(wake);
    yield* forkParked(
      Effect.gen(function* () {
        let failures = 0;
        while (true) {
          yield* Queue.clear(wake);
          failures = (yield* read) ? 0 : failures + 1;
          const ranAt = yield* Clock.currentTimeMillis;
          while (true) {
            const subscribed = (yield* Ref.get(subscribers)) > 0;
            const base = Duration.toMillis(subscribed ? spec.live : spec.idle);
            const interval =
              spec.backoffMax === undefined || failures === 0
                ? base
                : Math.max(
                    base,
                    Math.min(base * 2 ** failures, Duration.toMillis(spec.backoffMax)),
                  );
            const wait = ranAt + interval - (yield* Clock.currentTimeMillis);
            if (wait <= 0) break;
            yield* Queue.take(wake).pipe(Effect.timeoutOption(Duration.millis(wait)));
          }
        }
      }),
    );
  });
  yield* poll(refreshDaily, POLL.daily);
  yield* poll(refreshDeploys, POLL.deploys);
  yield* poll(refreshNightly, POLL.nightly);
  yield* poll(refreshPrs, POLL.prs);
  yield* poll(refreshMemory, POLL.memory);
  yield* poll(refreshDoctor, POLL.doctor);

  const markWatchDown = (section: AutopilotSectionName, directory: string, reason: string) =>
    Semaphore.withPermits(
      writeLock,
      1,
    )(
      Effect.gen(function* () {
        const previous = yield* SubscriptionRef.get(snapshotRef);
        const status = previous.sections[section];
        const error = truncateError(`Not watching ${directory}: ${reason}`);
        if (status.stale && status.error === error) return;
        yield* SubscriptionRef.set(snapshotRef, {
          ...previous,
          sections: { ...previous.sections, [section]: { ...status, stale: true, error } },
        });
      }),
    );

  const watchDirectory =
    watchOverride ?? ((directory: string, onReady: () => void) => fs.watch(directory, { onReady }));

  // Watches a folder for as long as the server runs. A watch that cannot start is retried with a
  // backoff; one that closes or fails after starting is started again. While it is down the section
  // is stale, except while the folder does not exist yet: then the section is correctly empty.
  // A restarted watch re-reads the section (the first read is the startup one below).
  const watch = (
    section: AutopilotSectionName,
    directory: string,
    onEvents: (names: ReadonlySet<string | null>) => Effect.Effect<unknown>,
    onReattach: Effect.Effect<unknown>,
  ) => {
    let attempts = 0;
    const session = Effect.gen(function* () {
      // Every watch but one that started at the first try has missed changes (including a folder
      // that did not exist yet and has now appeared).
      const missedChanges = attempts++ > 0;
      const ready = Deferred.makeUnsafe<void>();
      const pending = yield* Ref.make(new Set<string | null>());
      const consume = Stream.runForEach(
        watchDirectory(directory, () => {
          Deferred.doneUnsafe(ready, Effect.void);
        }).pipe(
          Stream.tap((event) =>
            Ref.update(pending, (names) =>
              new Set(names).add(
                isRecord(event) && typeof event.path === "string"
                  ? path.basename(event.path)
                  : null,
              ),
            ),
          ),
          Stream.debounce(WATCH_DEBOUNCE),
        ),
        () => Ref.getAndSet(pending, new Set()).pipe(Effect.flatMap(onEvents)),
      );
      const attached = Deferred.await(ready).pipe(
        Effect.andThen(missedChanges ? onReattach : Effect.void),
        Effect.andThen(Effect.never),
      );
      const exit = yield* Effect.exit(Effect.raceFirst(consume, attached));
      const failure = exit._tag === "Failure" ? Cause.squash(exit.cause) : null;
      const reason =
        failure === null
          ? "the watch closed"
          : failure instanceof Error
            ? failure.message
            : "the watch failed";
      const missing = PlatformError.isPlatformError(failure) && failure.reason._tag === "NotFound";
      if (!missing) yield* markWatchDown(section, directory, reason);
      // Retried with backoff until a watch starts; a watch that ran restarts with a fresh backoff.
      if (!Deferred.isDoneUnsafe(ready)) return yield* Effect.fail(reason);
    });
    return forkParked(
      session.pipe(
        // oxlint-disable-next-line t3code/no-unbounded-retry -- a folder watch lasts as long as the server; the backoff is capped at a minute and the fiber ends with the server's scope
        Effect.retry(
          Schedule.exponential(WATCH_RETRY_BASE).pipe(
            Schedule.modifyDelay(({ duration }) =>
              Effect.succeed(Duration.min(duration, WATCH_RETRY_MAX)),
            ),
          ),
        ),
        Effect.repeat(Schedule.spaced(WATCH_RETRY_BASE)),
        Effect.ignore,
      ),
    );
  };
  yield* watch(
    "autopilot",
    paths.stateDir,
    onStateEvents,
    Effect.all([refreshTickFiles, markStatusDirty]),
  );
  yield* watch("builds", paths.buildsDir, () => refreshBuilds, refreshBuilds);
  yield* watch("checks", paths.flowResultsDir, () => refreshChecks, refreshChecks);
  yield* forkParked(
    Effect.all([refreshBuilds, refreshChecks, refreshTickFiles], { concurrency: "unbounded" }),
  );

  const snapshot = Stream.unwrap(
    Effect.acquireRelease(
      Ref.getAndUpdate(subscribers, (count) => count + 1).pipe(
        // The first viewer gets fresh data instead of waiting out the idle interval; the
        // `status --json` loop starts running again, still no sooner than 30 s after its last run.
        Effect.tap((previous) =>
          previous === 0
            ? Effect.all([
                Queue.offer(liveWake, undefined),
                Queue.offer(statusWake, undefined),
                ...pollWakes.map((wake) => Queue.offer(wake, undefined)),
              ])
            : Effect.void,
        ),
      ),
      () => Ref.update(subscribers, (count) => count - 1),
    ).pipe(Effect.as(SubscriptionRef.changes(snapshotRef))),
  );

  const fresh = Effect.gen(function* () {
    if (yield* statusDue) {
      const waiter = yield* Deferred.make<void>();
      yield* Ref.update(statusWaiters, (all) => [...all, waiter]);
      yield* Queue.offer(statusWake, undefined);
      yield* Deferred.await(waiter).pipe(Effect.timeoutOption(FRESH_WAIT));
    }
    return yield* current;
  });

  const requestStatus = refreshTickFiles.pipe(Effect.andThen(markStatusDirty));

  const refresh = (section: AutopilotRefreshTarget): Effect.Effect<void> => {
    switch (section) {
      case "autopilot":
        return requestStatus;
      case "pool":
        return Effect.asVoid(refreshPool);
      case "host":
        return Effect.asVoid(refreshHost);
      case "builds":
        return Effect.asVoid(refreshBuilds);
      case "checks":
        return Effect.asVoid(refreshChecks);
      case "daily":
        return Effect.asVoid(refreshDaily);
      case "deploys":
        return Effect.asVoid(refreshDeploys);
      case "nightly":
        return Effect.asVoid(refreshNightly);
      case "prs":
        return Effect.asVoid(refreshPrs);
      case "memory":
        return Effect.asVoid(refreshMemory);
      case "doctor":
        return Effect.asVoid(refreshDoctor);
      case "all":
        return Effect.all(
          [
            requestStatus,
            refreshPool,
            refreshHost,
            refreshBuilds,
            refreshChecks,
            refreshDaily,
            refreshDeploys,
            refreshNightly,
            refreshPrs,
            refreshMemory,
            refreshDoctor,
          ],
          { concurrency: "unbounded", discard: true },
        );
    }
  };

  return AutopilotSource.of({ snapshot, current, fresh, refresh, dailyLogs });
});

export const layer = Layer.effect(AutopilotSource, make);
