import type { AutopilotSectionStatus, AutopilotSnapshot } from "@t3tools/contracts";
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
  sections: {
    autopilot: emptySection,
    pool: emptySection,
    builds: emptySection,
    checks: emptySection,
    host: emptySection,
  },
});

type SnapshotData = Omit<AutopilotSnapshot, "availability" | "sections">;

const truncateError = (text: string) => text.trim().slice(0, ERROR_MAX_LENGTH);

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
    });
  }
  const poolCli = yield* resolveCommandPath("resource-pool");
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
            // @effect-diagnostics-next-line globalDateInEffect:off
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
            ? Effect.all([Queue.offer(liveWake, undefined), Queue.offer(statusWake, undefined)])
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
        return refreshPool;
      case "host":
        return refreshHost;
      case "builds":
        return refreshBuilds;
      case "checks":
        return refreshChecks;
      case "all":
        return Effect.all([requestStatus, refreshPool, refreshHost, refreshBuilds, refreshChecks], {
          concurrency: "unbounded",
          discard: true,
        });
    }
  };

  return AutopilotSource.of({ snapshot, current, fresh, refresh });
});

export const layer = Layer.effect(AutopilotSource, make);
