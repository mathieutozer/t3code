import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type AutopilotSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { McpSchema } from "effect/ai";
import type { Tool } from "effect/ai";

import * as AutopilotActions from "../../../autopilot/AutopilotActions.ts";
import * as AutopilotSource from "../../../autopilot/AutopilotSource.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as AutopilotHandlers from "./handlers.ts";
import { AutopilotToolkit } from "./tools.ts";

const THREAD_ID = ThreadId.make("thread-1");

const scope = (autopilot: boolean | undefined): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  ...(autopilot === undefined ? {} : { autopilot }),
});

const at = DateTime.makeUnsafe("2026-12-10T10:00:00.000Z");
const status = { updatedAt: at, stale: false, error: null };

const snapshot: AutopilotSnapshot = {
  availability: "available",
  paused: false,
  lastTickAt: at,
  stepsToday: 3,
  stepsTotal: 30,
  lanes: [
    { worker: "w1", branch: "fb-1529", busy: true, dirty: false, ticketFb: 1529, sessions: [] },
  ],
  tickets: [
    {
      fb: 1529,
      title: "Fix it",
      phase: "building",
      worker: 1,
      prNumber: null,
      prUrl: null,
      reviewVerdict: null,
      reviewAfterPush: null,
      needsYou: null,
      reason: "",
      notionUrl: null,
      lastStepAt: at,
    },
  ],
  builds: [],
  checks: [],
  resources: [],
  queueLength: 2,
  host: { diskFreeGiB: 50, swapUsedMiB: 0, swapTotalMiB: 0, diskHistory: [] },
  sections: { autopilot: status, pool: status, builds: status, checks: status, host: status },
};

const makeHarness = Effect.fn("makeAutopilotHarness")(function* () {
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const record = (call: string) => Ref.update(calls, (all) => [...all, call]);
  const layerDependencies = Layer.mergeAll(
    Layer.mock(AutopilotSource.AutopilotSource)({
      snapshot: Stream.make(snapshot),
      // The status tool reads through `fresh`, which refreshes the snapshot when it is out of date.
      current: Effect.die("the status tool must read fresh"),
      fresh: Effect.succeed(snapshot),
    }),
    Layer.mock(AutopilotActions.AutopilotActions)({
      setPaused: (paused) => record(`setPaused:${paused}`),
      releaseLane: (worker) => record(`releaseLane:${worker}`),
    }),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  const toolkit = yield* AutopilotToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(AutopilotHandlers.layer).pipe(
        Layer.provide(layerDependencies),
      ),
    ),
  );
  const call = <Name extends keyof typeof AutopilotToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof AutopilotToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope(true)),
      Effect.provide(layerDependencies),
    );
  return { calls, call };
});

describe("autopilot toolkit", () => {
  it.effect("status tool returns lanes", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness();
      const all = yield* call("t3_autopilot_status", {});
      expect(all.availability).toBe("available");
      expect(all.work?.lanes).toEqual([
        { worker: "w1", branch: "fb-1529", busy: true, dirty: false, ticketFb: 1529 },
      ]);
      expect(all.work?.lastTickAt).toBe("2026-12-10T10:00:00.000Z");
      expect(all.builds).toEqual([]);
      const builds = yield* call("t3_autopilot_status", { section: "builds" });
      expect(builds.work).toBeUndefined();
      expect(builds.builds).toEqual([]);
    }),
  );

  it.effect("tools absent when unavailable", () =>
    Effect.gen(function* () {
      const hiddenFor = (autopilot: boolean | undefined) =>
        Effect.sync(() => McpInvocationContext.hiddenWithoutAutopilot()).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope(autopilot)),
        );
      expect(yield* hiddenFor(true)).toBe(true);
      expect(yield* hiddenFor(false)).toBe(false);
      expect(yield* hiddenFor(undefined)).toBe(false);
      for (const tool of Object.values(AutopilotToolkit.tools)) {
        expect(Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen)).toBe(
          McpInvocationContext.hiddenWithoutAutopilot,
        );
      }
    }),
  );

  it("no tool name contains comment", () => {
    for (const name of Object.keys(AutopilotToolkit.tools)) {
      expect(name.toLowerCase()).not.toContain("comment");
    }
  });

  it.effect("set_paused calls the action once", () =>
    Effect.gen(function* () {
      const { call, calls } = yield* makeHarness();
      const result = yield* call("t3_autopilot_set_paused", { paused: true });
      expect(result).toEqual({ paused: true });
      expect(yield* Ref.get(calls)).toEqual(["setPaused:true"]);
    }),
  );

  it.effect("release_lane passes the worker through", () =>
    Effect.gen(function* () {
      const { call, calls } = yield* makeHarness();
      yield* call("t3_autopilot_release_lane", { worker: "w2" });
      expect(yield* Ref.get(calls)).toEqual(["releaseLane:w2"]);
    }),
  );
});
