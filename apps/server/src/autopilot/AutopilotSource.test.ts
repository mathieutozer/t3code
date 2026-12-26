import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, expect, it } from "@effect/vitest";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as AutopilotSource from "./AutopilotSource.ts";
import { parsePoolStatus } from "./parse.ts";
import { autopilotPaths } from "./paths.ts";

const DF_OUTPUT = [
  "Filesystem   1024-blocks      Used Available Capacity iused ifree %iused  Mounted on",
  "/dev/disk3s1s1 971350180 10000000 104857600    10%  400000 4000000   10%   /",
  "",
].join("\n");

type Reply = Partial<ProcessRunner.ProcessRunOutput>;
type Handler = (input: ProcessRunner.ProcessRunInput) => Reply;

const output = (reply: Reply): ProcessRunner.ProcessRunOutput => ({
  stdout: "",
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
  ...reply,
});

/** Lays out a home directory with the captured fixtures, and the CLIs on a PATH directory. */
const makeHarness = Effect.fn(function* (options: {
  readonly cliPresent: boolean;
  readonly handlers?: Partial<Record<string, Handler>>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fixtures = path.join(import.meta.dirname, "fixtures");
  const fixture = (name: string) => fs.readFileString(path.join(fixtures, name));
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "autopilot-source-" });
  const paths = autopilotPaths(home, {});
  const bin = path.join(home, "bin");
  yield* fs.makeDirectory(bin, { recursive: true });
  if (options.cliPresent) {
    for (const name of ["storyforge-autopilot", "resource-pool", "fly", "gh", "git"]) {
      yield* fs.writeFileString(path.join(bin, name), "#!/bin/sh\nexit 0\n");
      yield* fs.chmod(path.join(bin, name), 0o755);
    }
  }
  yield* fs.makeDirectory(paths.stateDir, { recursive: true });
  yield* fs.makeDirectory(paths.flowResultsDir, { recursive: true });
  for (const [dir, file] of [
    ["mac-build", "manifest-mac.json"],
    ["web-build", "manifest-web.json"],
  ] as const) {
    yield* fs.makeDirectory(path.join(paths.buildsDir, dir), { recursive: true });
    yield* fs.writeFileString(
      path.join(paths.buildsDir, dir, "manifest.json"),
      yield* fixture(file),
    );
  }
  yield* fs.writeFileString(
    path.join(paths.flowResultsDir, "FB-1110.json"),
    yield* fixture("flow-result.json"),
  );
  yield* fs.writeFileString(paths.lastTickFile, lastTickJson(LAST_TICK_AT));
  yield* fs.makeDirectory(path.dirname(paths.diskWatchLog), { recursive: true });
  yield* fs.writeFileString(paths.diskWatchLog, yield* fixture("disk-watch-log.txt"));
  yield* fs.makeDirectory(path.dirname(paths.dailyLastRun), { recursive: true });
  yield* fs.writeFileString(paths.dailyLastRun, yield* fixture("daily-last-run.json"));
  yield* fs.writeFileString(paths.dailyWebDeploy, yield* fixture("web-deploy.json"));
  yield* fs.writeFileString(paths.dailyStdoutLog, "build started\nbuild finished\n");
  yield* fs.makeDirectory(path.join(paths.nightlyDir, "2026-12-15"), { recursive: true });
  yield* fs.writeFileString(
    path.join(paths.nightlyDir, "2026-12-15", "report.json"),
    yield* fixture("nightly-report.json"),
  );
  yield* fs.makeDirectory(path.dirname(paths.doctorLast), { recursive: true });
  yield* fs.writeFileString(paths.doctorLast, yield* fixture("watchdog-last.json"));
  yield* fs.writeFileString(paths.doctorHandoff, yield* fixture("handoff.md"));

  const statusJson = yield* fixture("status.json");
  const poolJson = yield* fixture("pool.json");
  const swap = yield* fixture("swapusage.txt");
  const flyApps = yield* fixture("fly-apps.json");
  const prs = yield* fixture("gh-prs.json");
  const launchctl = yield* fixture("launchctl-print.txt");
  const top = yield* fixture("top-mem.txt");
  const psComm = yield* fixture("ps-comm.txt");
  const psArgs = yield* fixture("ps-args.txt");
  const vmStat = yield* fixture("vm-stat.txt");
  const pressure = yield* fixture("memory-pressure.txt");
  const memLog = yield* fixture("mem-sampler-log.txt");
  const defaults: Record<string, Handler> = {
    "storyforge-autopilot": () => ({ stdout: statusJson }),
    "resource-pool": () => ({ stdout: poolJson }),
    df: () => ({ stdout: DF_OUTPUT }),
    sysctl: (input) => ({ stdout: input.args.includes("hw.memsize") ? "549755813888\n" : swap }),
    fly: () => ({ stdout: flyApps }),
    gh: () => ({ stdout: prs }),
    git: () => ({ stdout: "12\n" }),
    launchctl: () => ({ stdout: launchctl }),
    top: () => ({ stdout: top }),
    ps: (input) => ({ stdout: input.args.some((arg) => arg.includes("args=")) ? psArgs : psComm }),
    vm_stat: () => ({ stdout: vmStat }),
    memory_pressure: () => ({ stdout: pressure }),
    tail: (input) => ({
      stdout:
        input.args.at(-1) === paths.memSamplerLog ? memLog : "build started\nbuild finished\n",
    }),
  };
  const handlers = yield* Ref.make<Record<string, Handler>>({
    ...defaults,
    ...(options.handlers as Record<string, Handler>),
  });
  const calls = yield* Ref.make<Array<string>>([]);
  const statusCalls = yield* Queue.unbounded<void>();
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.gen(function* () {
        const name = path.basename(input.command);
        yield* Ref.update(calls, (all) => [...all, [name, ...input.args].join(" ")]);
        if (name === "storyforge-autopilot") yield* Queue.offer(statusCalls, undefined);
        const handler = (yield* Ref.get(handlers))[name];
        return output(handler ? handler(input) : { code: ChildProcessSpawner.ExitCode(127) });
      }),
  });

  // One queue per watch attempt, so a test can close a watch and see it come back.
  type WatchQueue = Queue.Queue<unknown, PlatformError.PlatformError | Cause.Done>;
  const watched = [paths.stateDir, paths.buildsDir, paths.flowResultsDir];
  const watches = new Map<string, WatchQueue>();
  const attaches = yield* Ref.make<Record<string, number>>({});
  // Attempts at a folder's watch that fail before the watch starts.
  const failingAttaches = new Map<
    string,
    { readonly count: number; readonly reason: "NotFound" | "PermissionDenied" }
  >();
  const watchDirectory = (dir: string, onReady: () => void) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (!watched.includes(dir)) return yield* Effect.die(`unexpected watch of ${dir}`);
        yield* Ref.update(attaches, (all) => ({ ...all, [dir]: (all[dir] ?? 0) + 1 }));
        const failures = failingAttaches.get(dir);
        if (failures !== undefined && failures.count > 0) {
          failingAttaches.set(dir, { ...failures, count: failures.count - 1 });
          return Stream.fail(
            PlatformError.systemError({
              _tag: failures.reason,
              module: "FileSystem",
              method: "watch",
              pathOrDescriptor: dir,
              description: "watch refused",
            }),
          );
        }
        const queue: WatchQueue = yield* Queue.unbounded<
          unknown,
          PlatformError.PlatformError | Cause.Done
        >();
        watches.set(dir, queue);
        onReady();
        return Stream.fromQueue(queue);
      }),
    );
  const currentWatch = (dir: string): Effect.Effect<WatchQueue> =>
    Effect.suspend(() => {
      const queue = watches.get(dir);
      return queue === undefined
        ? Effect.yieldNow.pipe(Effect.andThen(currentWatch(dir)))
        : Effect.succeed(queue);
    });
  /** A change in `dir`; `name` is the changed entry, as `fs.watch` reports it. */
  const touch = (dir: string, name?: string) =>
    currentWatch(dir).pipe(
      Effect.flatMap((queue) =>
        Queue.offer(queue, name === undefined ? undefined : { _tag: "Update", path: name }),
      ),
    );
  const closeWatch = (dir: string) => currentWatch(dir).pipe(Effect.flatMap(Queue.end));

  const layer = AutopilotSource.layer.pipe(
    Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)),
    Layer.provide(Layer.succeed(AutopilotSource.WatchDirectory, watchDirectory)),
    Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
    Layer.provide(Layer.succeed(HostProcess.Environment, { PATH: bin })),
    Layer.provide(Layer.succeed(HostProcess.UserId, 501)),
  );
  return {
    layer,
    paths,
    calls,
    statusCalls,
    handlers,
    touch,
    closeWatch,
    attaches,
    failingAttaches,
    poolJson,
  };
});

const firstSnapshot = (predicate: (snapshot: AutopilotSnapshot) => boolean) =>
  Effect.gen(function* () {
    const source = yield* AutopilotSource.AutopilotSource;
    const head = yield* source.snapshot.pipe(Stream.filter(predicate), Stream.runHead);
    return Option.getOrThrow(head);
  });

/** Keeps a viewer on the snapshot until the returned fiber is interrupted. */
const subscribe = Effect.gen(function* () {
  const source = yield* AutopilotSource.AutopilotSource;
  const started = yield* Queue.unbounded<void>();
  const fiber = yield* Effect.forkChild(
    source.snapshot.pipe(Stream.runForEach(() => Queue.offer(started, undefined))),
  );
  yield* Queue.take(started);
  return fiber;
});

/** Moves the clock a second at a time (a watch event is debounced by 2 s) until `predicate` holds. */
const untilSnapshot = (predicate: (snapshot: AutopilotSnapshot) => boolean) =>
  Effect.gen(function* () {
    const source = yield* AutopilotSource.AutopilotSource;
    for (let second = 0; second < 10; second++) {
      if (predicate(yield* source.current)) return;
      yield* TestClock.adjust("1 second");
    }
    assert.fail("the snapshot never matched");
  });

const LAST_TICK_AT = "2026-12-10T00:01:05+00:00";
const lastTickJson = (at: string, waits: Record<string, string> = { "1531": "working" }) =>
  JSON.stringify({ actions: [], at, phases: {}, prs: {}, schema: 1, waits }, null, 2);

const allSectionsRead = (snapshot: AutopilotSnapshot) =>
  Object.values(snapshot.sections).every((section) => section.updatedAt !== null || section.stale);

// Local noon on the fixture log's last day, so its readings fall inside the 24 h window.
// oxlint-disable-next-line effecttsgo/global-date -- the fixture log is local time
const fixtureNoon = new Date(2026, 11, 9, 12, 0, 0).getTime();

describe("AutopilotSource", () => {
  it.effect("unavailable when CLI missing", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: false });
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        assert.equal((yield* source.current).availability, "unavailable");
        // A subscriber gets one unavailable snapshot and starts no polling.
        const first = yield* source.snapshot.pipe(Stream.runHead);
        assert.equal(Option.getOrThrow(first).availability, "unavailable");
        yield* TestClock.adjust("10 minutes");
        assert.equal((yield* source.fresh).availability, "unavailable");
        yield* source.refresh("all");
        assert.deepEqual(yield* Ref.get(harness.calls), []);
        assert.equal((yield* source.current).availability, "unavailable");
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("initial snapshot assembles all sections", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixtureNoon);
      const harness = yield* makeHarness({ cliPresent: true });
      yield* Effect.gen(function* () {
        const snapshot = yield* firstSnapshot(allSectionsRead);
        assert.equal(snapshot.availability, "available");
        for (const section of Object.values(snapshot.sections)) {
          assert.deepInclude(section, { stale: false, error: null });
        }
        assert.equal(snapshot.stepsToday, 13);
        assert.deepEqual(
          snapshot.lanes.map((lane) => lane.worker),
          ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "triage"],
        );
        assert.isTrue(snapshot.tickets.some((ticket) => ticket.fb === 1529));
        assert.deepEqual(snapshot.builds.map((build) => build.kind).toSorted(), ["mac", "web"]);
        assert.deepEqual(
          snapshot.checks.map((check) => check.fb),
          [1110],
        );
        const pool = parsePoolStatus(JSON.parse(harness.poolJson));
        assert.deepEqual(snapshot.resources, pool.resources);
        assert.equal(snapshot.queueLength, pool.queueLength);
        assert.equal(snapshot.host.diskFreeGiB, 100);
        assert.equal(snapshot.host.swapTotalMiB, 13312);
        assert.isAbove(snapshot.host.diskHistory.length, 0);
        assert.includeMembers(yield* Ref.get(harness.calls), [
          "storyforge-autopilot status --json",
          "resource-pool status",
          "df -k /",
          "sysctl vm.swapusage",
        ]);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("operations sections read their files and commands", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixtureNoon);
      const harness = yield* makeHarness({ cliPresent: true });
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        const snapshot = yield* firstSnapshot(allSectionsRead);
        expect(snapshot.daily?.version).toBe("0.2.0");
        expect(snapshot.daily?.steps.map((step) => step.id)).toEqual([
          "result",
          "appStore",
          "testFlight",
          "web",
        ]);
        expect(snapshot.deploys.apps.map((app) => app.name)).toContain("merrimo-app-preview");
        expect(snapshot.deploys.web).toMatchObject({
          sha: "dafd3ea06cb8e2b1950ca97b1e76f79404d25b9e",
          behind: 12,
        });
        expect(snapshot.nightly?.date).toBe("2026-12-15");
        expect(snapshot.prs.pulls.map((pull) => pull.number)).toEqual([2578, 2573, 2513]);
        expect(snapshot.prs.reviewer.state).toBe("not running");
        expect(snapshot.memory.totalBytes).toBe(549755813888);
        expect(snapshot.memory.freePercent).toBe(75);
        expect(snapshot.memory.top[0]?.name).toBe("Docker VM");
        expect(snapshot.doctor?.alerts).toHaveLength(2);
        expect(snapshot.doctor?.waitingOnYou).toMatch(/^- \*\*FB-1192\*\*/);
        // Read only: rev-list is the one git command, against what was last fetched.
        const calls = yield* Ref.get(harness.calls);
        expect(calls.filter((call) => call.startsWith("git "))).toEqual([
          `git --no-optional-locks -C ${harness.paths.trippyCheckout} rev-list --count dafd3ea06cb8e2b1950ca97b1e76f79404d25b9e..origin/main`,
        ]);
        expect(calls).toContain("launchctl print gui/501/com.user.pr-reviewer");
        // 40 pull requests keep the query under GitHub's 500,000-node limit; 100 went over it.
        expect(calls).toContain(
          "gh pr list -R mathieutozer/Trippy --state open --limit 40 --json number,title,headRefName,headRefOid,isDraft,url,commits,reviews",
        );
        // The logs are read only when asked for.
        expect(calls.some((call) => call.startsWith(`tail -n 40`))).toBe(false);
        expect(yield* source.dailyLogs).toEqual({
          stdout: ["build started", "build finished"],
          stderr: [],
        });
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a failing gh keeps its pull requests and backs off", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        yield* firstSnapshot((snapshot) => snapshot.prs.pulls.length === 3);
        yield* Ref.update(harness.handlers, (all) => ({
          ...all,
          gh: () => ({ code: ChildProcessSpawner.ExitCode(1), stderr: "API rate limit exceeded" }),
        }));
        const ghCalls = Effect.map(
          Ref.get(harness.calls),
          (calls) => calls.filter((call) => call.startsWith("gh ")).length,
        );
        const viewer = yield* subscribe;
        // Live, gh runs every 3 minutes; each failure doubles the wait. Fails at 3 and 9 minutes.
        yield* TestClock.adjust("15 minutes");
        const stale = yield* source.current;
        expect(stale.sections.prs).toMatchObject({ stale: true, error: "API rate limit exceeded" });
        expect(stale.prs.pulls).toHaveLength(3);
        const afterFailure = yield* ghCalls;
        // After the second failure the next read waits 12 minutes, until 21.
        yield* TestClock.adjust("4 minutes");
        expect(yield* ghCalls).toBe(afterFailure);
        yield* TestClock.adjust("3 minutes");
        expect(yield* ghCalls).toBe(afterFailure + 1);
        yield* Fiber.interrupt(viewer);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("status --json not rerun within 30 s", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      yield* Effect.gen(function* () {
        const viewer = yield* subscribe;
        yield* Queue.take(harness.statusCalls);
        // Two state-file writes 5 s apart, both inside the 30 s after the first run.
        yield* harness.touch(harness.paths.stateDir, "state.json");
        yield* TestClock.adjust("5 seconds");
        yield* harness.touch(harness.paths.stateDir, "state.json");
        yield* TestClock.adjust("5 seconds");
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        // Both writes are picked up by one run once the 30 s have passed.
        yield* TestClock.adjust("20 seconds");
        yield* Queue.take(harness.statusCalls);
        yield* TestClock.adjust("1 minute");
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        yield* Fiber.interrupt(viewer);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("status --json runs only while someone is subscribed", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      yield* Effect.gen(function* () {
        // Nobody watching: state changes and the 5-minute safety run start nothing.
        yield* harness.touch(harness.paths.stateDir, "state.json");
        yield* TestClock.adjust("20 minutes");
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        // The first viewer gets a run.
        const viewer = yield* subscribe;
        yield* Queue.take(harness.statusCalls);
        // While subscribed, the safety run comes every 5 minutes.
        yield* TestClock.adjust("5 minutes");
        yield* Queue.take(harness.statusCalls);
        yield* Fiber.interrupt(viewer);
        yield* harness.touch(harness.paths.stateDir, "state.json");
        yield* TestClock.adjust("20 minutes");
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        // A viewer arriving within 30 s of the last run waits out the rest of the 30 s.
        const second = yield* subscribe;
        yield* Queue.take(harness.statusCalls);
        yield* Fiber.interrupt(second);
        yield* harness.touch(harness.paths.stateDir, "state.json");
        yield* TestClock.adjust("10 seconds");
        const third = yield* subscribe;
        yield* TestClock.adjust("10 seconds");
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        yield* TestClock.adjust("10 seconds");
        yield* Queue.take(harness.statusCalls);
        yield* Fiber.interrupt(third);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fresh runs status --json for a reader that does not subscribe", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        const snapshot = yield* source.fresh;
        assert.isNotNull(snapshot.sections.autopilot.updatedAt);
        assert.equal(snapshot.stepsToday, 13);
        assert.equal(yield* Queue.size(harness.statusCalls), 1);
        // Still fresh: no second run.
        yield* source.fresh;
        assert.equal(yield* Queue.size(harness.statusCalls), 1);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a routine tick updates the last tick time without status --json", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.gen(function* () {
        const viewer = yield* subscribe;
        yield* Queue.take(harness.statusCalls);
        // After the run, the time comes from the file (the status fixture has an older one).
        yield* firstSnapshot(
          (snapshot) =>
            snapshot.sections.autopilot.updatedAt !== null &&
            snapshot.lastTickAt !== null &&
            DateTime.toEpochMillis(snapshot.lastTickAt) === Date.parse(LAST_TICK_AT),
        );
        yield* TestClock.adjust("1 minute");
        // The tick rewrote its record with only a new time, plus its own bookkeeping.
        const nextTick = "2026-12-10T00:02:05+00:00";
        yield* fs.writeFileString(harness.paths.lastTickFile, lastTickJson(nextTick));
        yield* harness.touch(harness.paths.stateDir, ".last-tick-abc.tmp");
        yield* harness.touch(harness.paths.stateDir, "last-tick.json");
        yield* harness.touch(harness.paths.stateDir, "blocking-branches.json");
        yield* untilSnapshot(
          (snapshot) =>
            snapshot.lastTickAt !== null &&
            DateTime.toEpochMillis(snapshot.lastTickAt) === Date.parse(nextTick),
        );
        yield* TestClock.adjust("1 minute");
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        // A tick that decided something new is worth a run.
        yield* fs.writeFileString(
          harness.paths.lastTickFile,
          lastTickJson("2026-12-10T00:03:05+00:00", { "1531": "waiting on review" }),
        );
        yield* harness.touch(harness.paths.stateDir, "last-tick.json");
        for (
          let second = 0;
          second < 10 && (yield* Queue.size(harness.statusCalls)) === 0;
          second++
        ) {
          yield* TestClock.adjust("1 second");
        }
        yield* Queue.take(harness.statusCalls);
        yield* Fiber.interrupt(viewer);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("pause shows at once without status --json", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        const viewer = yield* subscribe;
        yield* Queue.take(harness.statusCalls);
        assert.isFalse((yield* source.current).paused);
        // What `storyforge-autopilot pause` does, then what the action asks of the source.
        yield* fs.writeFileString(harness.paths.pauseFile, "");
        yield* source.refresh("autopilot");
        assert.isTrue((yield* source.current).paused);
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        yield* fs.remove(harness.paths.pauseFile);
        yield* source.refresh("autopilot");
        assert.isFalse((yield* source.current).paused);
        assert.equal(yield* Queue.size(harness.statusCalls), 0);
        // Ticket reasons mention pausing, so the full status follows once the 30 s are up.
        yield* TestClock.adjust("30 seconds");
        yield* Queue.take(harness.statusCalls);
        assert.isFalse((yield* source.current).paused);
        yield* Fiber.interrupt(viewer);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a closed folder watch restarts and re-reads its section", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        yield* firstSnapshot((snapshot) => snapshot.builds.length === 2);
        yield* harness.closeWatch(harness.paths.buildsDir);
        const down = yield* firstSnapshot((snapshot) => snapshot.sections.builds.stale);
        assert.match(down.sections.builds.error ?? "", /^Not watching .*: the watch closed$/);
        assert.equal(down.builds.length, 2);
        // A build that lands while the watch is down shows once it is back.
        yield* fs.makeDirectory(path.join(harness.paths.buildsDir, "mac-build-2"));
        yield* fs.copyFile(
          path.join(harness.paths.buildsDir, "mac-build", "manifest.json"),
          path.join(harness.paths.buildsDir, "mac-build-2", "manifest.json"),
        );
        yield* TestClock.adjust("1 second");
        const back = yield* firstSnapshot((snapshot) => !snapshot.sections.builds.stale);
        assert.equal(back.builds.length, 3);
        assert.equal((yield* Ref.get(harness.attaches))[harness.paths.buildsDir], 2);
        assert.isFalse((yield* source.current).sections.checks.stale);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a folder that does not exist yet is not stale and is read once watched", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      harness.failingAttaches.set(harness.paths.buildsDir, { count: 1, reason: "NotFound" });
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        yield* firstSnapshot((snapshot) => snapshot.builds.length === 2);
        yield* fs.makeDirectory(path.join(harness.paths.buildsDir, "mac-build-2"));
        yield* fs.copyFile(
          path.join(harness.paths.buildsDir, "mac-build", "manifest.json"),
          path.join(harness.paths.buildsDir, "mac-build-2", "manifest.json"),
        );
        assert.isFalse((yield* source.current).sections.builds.stale);
        yield* TestClock.adjust("1 second");
        const back = yield* firstSnapshot((snapshot) => snapshot.builds.length === 3);
        assert.isFalse(back.sections.builds.stale);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a folder watch that cannot start is retried with backoff", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      harness.failingAttaches.set(harness.paths.flowResultsDir, {
        count: 2,
        reason: "PermissionDenied",
      });
      yield* Effect.gen(function* () {
        const attachesOf = Ref.get(harness.attaches).pipe(
          Effect.map((all) => all[harness.paths.flowResultsDir] ?? 0),
        );
        const down = yield* firstSnapshot((snapshot) => snapshot.sections.checks.stale);
        assert.match(down.sections.checks.error ?? "", /^Not watching /);
        assert.equal(yield* attachesOf, 1);
        yield* TestClock.adjust("1 second");
        assert.equal(yield* attachesOf, 2);
        // The second delay doubles.
        yield* TestClock.adjust("1 second");
        assert.equal(yield* attachesOf, 2);
        yield* TestClock.adjust("1 second");
        assert.equal(yield* attachesOf, 3);
        const back = yield* firstSnapshot((snapshot) => !snapshot.sections.checks.stale);
        assert.isNull(back.sections.checks.error);
        assert.equal(back.checks.length, 1);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("stale section keeps last good data", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cliPresent: true });
      yield* Effect.gen(function* () {
        const source = yield* AutopilotSource.AutopilotSource;
        const before = yield* firstSnapshot(allSectionsRead);
        assert.isAbove(before.resources.length, 0);
        yield* Ref.update(harness.handlers, (handlers) => ({
          ...handlers,
          "resource-pool": () => ({
            code: ChildProcessSpawner.ExitCode(1),
            stderr: `broker unreachable ${"x".repeat(400)}`,
          }),
        }));
        yield* source.refresh("pool");
        const after = yield* source.current;
        assert.isTrue(after.sections.pool.stale);
        assert.equal(after.sections.pool.error?.length, 300);
        assert.isTrue(after.sections.pool.error?.startsWith("broker unreachable"));
        assert.deepEqual(after.sections.pool.updatedAt, before.sections.pool.updatedAt);
        assert.deepEqual(after.resources, before.resources);
        assert.isFalse(after.sections.autopilot.stale);
        assert.isFalse(after.sections.host.stale);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("timeout marks autopilot stale", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        cliPresent: true,
        handlers: { "storyforge-autopilot": () => ({ timedOut: true, code: null }) },
      });
      yield* Effect.gen(function* () {
        const snapshot = yield* firstSnapshot(allSectionsRead);
        assert.isTrue(snapshot.sections.autopilot.stale);
        assert.match(snapshot.sections.autopilot.error ?? "", /timed out after 60 s/);
        assert.isNull(snapshot.sections.autopilot.updatedAt);
        assert.isFalse(snapshot.sections.pool.stale);
        assert.isAbove(snapshot.resources.length, 0);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
