import { AutopilotActionError } from "@t3tools/contracts/autopilot";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import { type AutopilotRefreshTarget, AutopilotSource } from "./AutopilotSource.ts";
import { parseBuildManifest } from "./parse.ts";
import { autopilotPaths } from "./paths.ts";

type ActionResult = Effect.Effect<void, AutopilotActionError>;

export class AutopilotActions extends Context.Service<
  AutopilotActions,
  {
    readonly setPaused: (paused: boolean) => ActionResult;
    readonly postComment: (fb: number, body: string) => ActionResult;
    readonly launchBuild: (buildId: string) => ActionResult;
    readonly releaseLease: (leaseId: string) => ActionResult;
    readonly releaseLane: (worker: string) => ActionResult;
  }
>()("t3/autopilot/AutopilotActions") {}

const COMMAND_TIMEOUT = Duration.seconds(30);
const MAX_OUTPUT_BYTES = 1024 * 1024;
const DETAIL_MAX_LENGTH = 300;
// Two devices pressing "Works" for one ticket within this window post once.
const COMMENT_DEDUPE_WINDOW_MILLIS = 10_000;
const OPEN = "/usr/bin/open";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

// A leading dash would be read by the CLI as a flag (`resource-pool release -h` exits 0).
const rejectLeadingDash = (label: string, value: string) =>
  value.startsWith("-") ? fail(`${label} must not start with "-"`) : Effect.void;

const fail = (detail: string, cause?: unknown) =>
  Effect.fail(
    new AutopilotActionError({ detail: detail.trim().slice(0, DETAIL_MAX_LENGTH), cause }),
  );

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const source = yield* AutopilotSource;
  const paths = autopilotPaths(yield* HostProcess.HomeDirectory, yield* HostProcess.Environment);
  // Server startup put the login shell's PATH into the environment, as for the source.
  const autopilotCli = yield* resolveCommandPath("storyforge-autopilot");
  const poolCli = yield* resolveCommandPath("resource-pool");

  // One lock per ticket, so two devices pressing "Works" for FB-1 queue but FB-2 never waits.
  const lockRegistry = yield* Semaphore.make(1);
  const ticketLocks = new Map<number, Semaphore.Semaphore>();
  const ticketLock = (fb: number) =>
    Semaphore.withPermits(
      lockRegistry,
      1,
    )(
      Effect.gen(function* () {
        const existing = ticketLocks.get(fb);
        if (existing !== undefined) return existing;
        const created = yield* Semaphore.make(1);
        ticketLocks.set(fb, created);
        return created;
      }),
    );
  const recentComments = yield* Ref.make(new Map<string, number>());

  const run = (command: string, args: ReadonlyArray<string>) => {
    const label = [path.basename(command), ...args.slice(0, 2)].join(" ");
    return runner
      .run({
        command,
        args,
        timeout: COMMAND_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: MAX_OUTPUT_BYTES,
      })
      .pipe(
        Effect.catch((error) => fail(`${label} could not run: ${error.message}`, error)),
        Effect.flatMap((output) => {
          if (output.timedOut) {
            return fail(`${label} timed out after ${Duration.toSeconds(COMMAND_TIMEOUT)} s`);
          }
          if (output.code !== 0) {
            const stderr = output.stderr.trim();
            return fail(
              stderr.length > 0 ? stderr : `${label} exited with code ${output.code ?? "unknown"}`,
            );
          }
          return Effect.void;
        }),
      );
  };

  const requireCli = Effect.fn("AutopilotActions.requireCli")(function* (
    cli: string | null,
    name: string,
  ) {
    const snapshot = yield* source.current;
    if (snapshot.availability !== "available" || cli === null) {
      return yield* fail(`${name} is not available on this server`);
    }
    return cli;
  });

  const after = (section: AutopilotRefreshTarget) => source.refresh(section);

  const setPaused = Effect.fn("AutopilotActions.setPaused")(function* (paused: boolean) {
    const cli = yield* requireCli(autopilotCli, "storyforge-autopilot");
    yield* run(cli, [paused ? "pause" : "resume"]);
    yield* after("autopilot");
  });

  const postComment = Effect.fn("AutopilotActions.postComment")(function* (
    fb: number,
    body: string,
  ) {
    const cli = yield* requireCli(autopilotCli, "storyforge-autopilot");
    const key = `${fb}\u0000${body}`;
    const lock = yield* ticketLock(fb);
    yield* Semaphore.withPermits(
      lock,
      1,
    )(
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        const posted = (yield* Ref.get(recentComments)).get(key);
        if (posted !== undefined && at - posted < COMMENT_DEDUPE_WINDOW_MILLIS) return;
        yield* run(cli, ["notion", "comment", `FB-${fb}`, "--as-user", `--body=${body}`]);
        yield* Ref.update(recentComments, (all) => {
          const next = new Map(all);
          for (const [other, time] of next) {
            if (at - time >= COMMENT_DEDUPE_WINDOW_MILLIS) next.delete(other);
          }
          return next.set(key, at);
        });
      }),
    );
    yield* after("autopilot");
  });

  const launchBuild = Effect.fn("AutopilotActions.launchBuild")(function* (buildId: string) {
    yield* rejectLeadingDash("Build", buildId);
    yield* requireCli(autopilotCli, "storyforge-autopilot");
    const buildDir = path.join(paths.buildsDir, buildId);
    const resolved = yield* Effect.all([fs.realPath(paths.buildsDir), fs.realPath(buildDir)], {
      concurrency: "unbounded",
    }).pipe(Effect.catch((error) => fail(`Build ${buildId} was not found`, error)));
    const [root, real] = resolved;
    const relative = path.relative(root, real);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      return yield* fail(`Build ${buildId} is outside the builds folder`);
    }
    const manifest = yield* fs.readFileString(path.join(real, "manifest.json")).pipe(
      Effect.map((text) => decodeJson(text)),
      Effect.catch((error) => fail(`Build ${buildId} has no readable manifest`, error)),
    );
    const build = Option.isSome(manifest) ? parseBuildManifest(manifest.value, buildId) : null;
    if (build === null) return yield* fail(`Build ${buildId} has an invalid manifest`);
    if (build.kind !== "mac") return yield* fail(`Build ${buildId} is not a Mac app`);
    yield* run(OPEN, ["-n", path.join(buildDir, `${build.app}.app`)]);
    yield* after("builds");
  });

  const releaseLease = Effect.fn("AutopilotActions.releaseLease")(function* (leaseId: string) {
    // The pool refuses leases this machine does not own; its message comes back as the error.
    yield* rejectLeadingDash("Lease", leaseId);
    const cli = yield* requireCli(poolCli, "resource-pool");
    yield* run(cli, ["release", leaseId]);
    yield* after("pool");
  });

  const releaseLane = Effect.fn("AutopilotActions.releaseLane")(function* (worker: string) {
    yield* rejectLeadingDash("Lane", worker);
    const cli = yield* requireCli(autopilotCli, "storyforge-autopilot");
    yield* run(cli, ["release", worker]);
    yield* after("autopilot");
  });

  return AutopilotActions.of({ setPaused, postComment, launchBuild, releaseLease, releaseLane });
});

export const layer = Layer.effect(AutopilotActions, make);
