import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import { AutopilotActionError } from "@t3tools/contracts/autopilot";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as AutopilotActions from "./AutopilotActions.ts";
import { AutopilotSource } from "./AutopilotSource.ts";
import { autopilotPaths } from "./paths.ts";

type Reply = Partial<ProcessRunner.ProcessRunOutput>;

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

const BUILD_ID = "sf-fb1529-border-corner-overshoot--20261209T121238";

const makeHarness = Effect.fn(function* (options: {
  readonly availability?: "available" | "unavailable";
  readonly reply?: Reply;
  readonly onRun?: (args: ReadonlyArray<string>) => Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "autopilot-actions-" });
  const paths = autopilotPaths(home, {});
  const bin = path.join(home, "bin");
  yield* fs.makeDirectory(bin, { recursive: true });
  for (const name of ["storyforge-autopilot", "resource-pool"]) {
    yield* fs.writeFileString(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    yield* fs.chmod(path.join(bin, name), 0o755);
  }
  const manifest = yield* fs.readFileString(
    path.join(import.meta.dirname, "fixtures", "manifest-mac.json"),
  );
  yield* fs.makeDirectory(path.join(paths.buildsDir, BUILD_ID), { recursive: true });
  yield* fs.writeFileString(path.join(paths.buildsDir, BUILD_ID, "manifest.json"), manifest);

  const calls = yield* Ref.make<Array<ReadonlyArray<string>>>([]);
  const refreshes = yield* Ref.make<Array<string>>([]);
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Ref.update(calls, (all) => [...all, [path.basename(input.command), ...input.args]]).pipe(
        Effect.andThen(options.onRun?.(input.args) ?? Effect.void),
        Effect.as(output(options.reply ?? {})),
      ),
  });
  const source = AutopilotSource.of({
    snapshot: Stream.empty,
    current: Effect.die("unused") as never,
    fresh: Effect.die("unused") as never,
    refresh: (section) => Ref.update(refreshes, (all) => [...all, section]),
    dailyLogs: Effect.die("unused") as never,
  });
  const availability = options.availability ?? "available";
  const layer = AutopilotActions.layer.pipe(
    Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)),
    Layer.provide(
      Layer.succeed(AutopilotSource, {
        ...source,
        current: Effect.succeed({ availability } as never),
      }),
    ),
    Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
    Layer.provide(Layer.succeed(HostProcess.Environment, { PATH: bin })),
  );
  return { layer, paths, calls, refreshes, home };
});

const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("AutopilotActions", () => {
  it.effect("each action calls exactly its command", () =>
    provide(
      Effect.gen(function* () {
        const harness = yield* makeHarness({});
        yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          yield* actions.setPaused(true);
          yield* actions.setPaused(false);
          yield* actions.postComment(1529, "Works");
          yield* actions.launchBuild(BUILD_ID);
          yield* actions.releaseLease("lease-1");
          yield* actions.releaseLane("w3");
        }).pipe(Effect.provide(harness.layer));
        assert.deepEqual(yield* Ref.get(harness.calls), [
          ["storyforge-autopilot", "pause"],
          ["storyforge-autopilot", "resume"],
          ["storyforge-autopilot", "notion", "comment", "FB-1529", "--as-user", "--body=Works"],
          ["open", "-n", `${harness.paths.buildsDir}/${BUILD_ID}/Merrimo.app`],
          ["resource-pool", "release", "lease-1"],
          ["storyforge-autopilot", "release", "w3"],
        ]);
        assert.deepEqual(yield* Ref.get(harness.refreshes), [
          "autopilot",
          "autopilot",
          "autopilot",
          "builds",
          "pool",
          "autopilot",
        ]);
      }),
    ),
  );

  it.effect("launchBuild rejects a build dir outside buildsDir", () =>
    provide(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const harness = yield* makeHarness({});
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "autopilot-outside-" });
        yield* fs.symlink(outside, `${harness.paths.buildsDir}/escape`);
        const error = yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          return yield* Effect.flip(actions.launchBuild("escape"));
        }).pipe(Effect.provide(harness.layer));
        assert.instanceOf(error, AutopilotActionError);
        assert.deepEqual(yield* Ref.get(harness.calls), []);
      }),
    ),
  );

  it.effect("non-zero exit becomes AutopilotActionError with stderr", () =>
    provide(
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          reply: { code: ChildProcessSpawner.ExitCode(2), stderr: "lease is owned by Air\n" },
        });
        const error = yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          return yield* Effect.flip(actions.releaseLease("lease-9"));
        }).pipe(Effect.provide(harness.layer));
        assert.instanceOf(error, AutopilotActionError);
        assert.equal(error.detail, "lease is owned by Air");
        assert.deepEqual(yield* Ref.get(harness.refreshes), []);
      }),
    ),
  );

  it.effect("duplicate comment within window posts once", () =>
    provide(
      Effect.gen(function* () {
        const harness = yield* makeHarness({});
        yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          yield* Effect.all([actions.postComment(7, "Works"), actions.postComment(7, "Works")], {
            concurrency: "unbounded",
          });
          yield* TestClock.adjust("5 seconds");
          yield* actions.postComment(7, "Works");
          assert.lengthOf(yield* Ref.get(harness.calls), 1);
          yield* TestClock.adjust("6 seconds");
          yield* actions.postComment(7, "Works");
          yield* actions.postComment(7, "Other");
          assert.lengthOf(yield* Ref.get(harness.calls), 3);
        }).pipe(Effect.provide(harness.layer));
      }),
    ),
  );

  it.effect("comment body starting with a dash is one --body= argument", () =>
    provide(
      Effect.gen(function* () {
        const harness = yield* makeHarness({});
        yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          yield* actions.postComment(3, "-x");
        }).pipe(Effect.provide(harness.layer));
        assert.deepEqual(yield* Ref.get(harness.calls), [
          ["storyforge-autopilot", "notion", "comment", "FB-3", "--as-user", "--body=-x"],
        ]);
      }),
    ),
  );

  it.effect("ids starting with a dash are rejected before any process runs", () =>
    provide(
      Effect.gen(function* () {
        const harness = yield* makeHarness({});
        yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          for (const action of [
            actions.releaseLease("-h"),
            actions.releaseLane("-h"),
            actions.launchBuild("-n"),
          ]) {
            assert.instanceOf(yield* Effect.flip(action), AutopilotActionError);
          }
        }).pipe(Effect.provide(harness.layer));
        assert.deepEqual(yield* Ref.get(harness.calls), []);
        assert.deepEqual(yield* Ref.get(harness.refreshes), []);
      }),
    ),
  );

  it.effect("comments on different tickets do not wait for each other", () =>
    provide(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const started = yield* Ref.make<Array<string>>([]);
        const harness = yield* makeHarness({
          onRun: (args) =>
            Ref.update(started, (all) => [...all, args[2] ?? ""]).pipe(
              Effect.andThen(args[2] === "FB-1" ? Deferred.await(gate) : Effect.void),
            ),
        });
        yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          const first = yield* Effect.forkChild(actions.postComment(1, "a"));
          yield* Effect.yieldNow;
          yield* actions.postComment(2, "b");
          assert.deepEqual(yield* Ref.get(started), ["FB-1", "FB-2"]);
          yield* Deferred.succeed(gate, undefined);
          yield* Fiber.join(first);
        }).pipe(Effect.provide(harness.layer));
      }),
    ),
  );

  it.effect("actions fail with AutopilotActionError when unavailable", () =>
    provide(
      Effect.gen(function* () {
        const harness = yield* makeHarness({ availability: "unavailable" });
        yield* Effect.gen(function* () {
          const actions = yield* AutopilotActions.AutopilotActions;
          for (const action of [
            actions.setPaused(true),
            actions.postComment(1, "x"),
            actions.launchBuild(BUILD_ID),
            actions.releaseLease("l"),
            actions.releaseLane("w1"),
          ]) {
            assert.instanceOf(yield* Effect.flip(action), AutopilotActionError);
          }
        }).pipe(Effect.provide(harness.layer));
        assert.deepEqual(yield* Ref.get(harness.calls), []);
      }),
    ),
  );
});
