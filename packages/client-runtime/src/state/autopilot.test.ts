import { AuthOrchestrationOperateScope, type AuthSessionState } from "@t3tools/contracts/auth";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { runAtomCommand } from "./runtime.ts";
import { createAutopilotEnvironmentAtoms, createAutopilotEnvironmentIdAtom } from "./autopilot.ts";

const environmentId = EnvironmentId.make("env");

const section = { updatedAt: null, stale: false, error: null };
const snapshot = {
  availability: "available",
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
  sections: { autopilot: section, pool: section, builds: section, checks: section, host: section },
} as unknown as AutopilotSnapshot;

const makeRuntime = (client: Record<string, unknown>) =>
  Effect.gen(function* () {
    const target = new PrimaryConnectionTarget({
      environmentId,
      label: "Test environment",
      httpBaseUrl: "https://autopilot.example.test",
      wsBaseUrl: "wss://autopilot.example.test",
    });
    const supervisor = EnvironmentSupervisor.of({
      target,
      state: yield* SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
        network: "online",
        desired: true,
        generation: 1,
      }),
      session: yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession)),
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    const environment = EnvironmentRegistry.of({
      run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
      followStream: (_id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisor),
    } as Pick<
      EnvironmentRegistry["Service"],
      "run" | "followStream"
    > as EnvironmentRegistry["Service"]);
    return Atom.runtime(Layer.succeed(EnvironmentRegistry, environment));
  });

describe("createAutopilotEnvironmentAtoms", () => {
  it.live("snapshot atom subscribes with tag subscribeAutopilot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const subscribed: Array<unknown> = [];
        const runtime = yield* makeRuntime({
          [WS_METHODS.subscribeAutopilot]: (input: unknown) => {
            subscribed.push(input);
            return Stream.make(snapshot).pipe(Stream.concat(Stream.never));
          },
        });
        const { snapshot: atomFamily } = createAutopilotEnvironmentAtoms(runtime);
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const atom = atomFamily({ environmentId, input: {} });
        const result = yield* Effect.acquireRelease(
          Effect.sync(() => registry.mount(atom)),
          (unmount) => Effect.sync(unmount),
        ).pipe(Effect.andThen(AtomRegistry.getResult(registry, atom)), Effect.scoped);
        expect(subscribed).toEqual([{}]);
        expect(result.availability).toBe("available");
      }),
    ),
  );

  it.live("postComment command sends fb and body", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sent: Array<unknown> = [];
        const runtime = yield* makeRuntime({
          [WS_METHODS.autopilotPostComment]: (input: unknown) =>
            Effect.sync(() => {
              sent.push(input);
              return {};
            }),
        });
        const { postComment } = createAutopilotEnvironmentAtoms(runtime);
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const result = yield* Effect.promise(() =>
          runAtomCommand(registry, postComment, {
            environmentId,
            input: { fb: 1529, body: "Works" },
          }),
        );
        expect(result._tag).toBe("Success");
        expect(sent).toEqual([{ fb: 1529, body: "Works" }]);
      }),
    ),
  );
});

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({
    sessionStateAtom: grantedSessions,
    initialConfigValueAtom: initialConfigs,
  }),
}));
const initialConfigs = Atom.family((_id: EnvironmentId) => Atom.make<unknown>(null));
const grantedSessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes: [AuthOrchestrationOperateScope],
    }),
  ),
);

describe("createAutopilotEnvironmentIdAtom", () => {
  const local = EnvironmentId.make("local");
  const studio = EnvironmentId.make("studio");
  const available = { availability: "available" } as AutopilotSnapshot;
  const unavailable = { availability: "unavailable" } as AutopilotSnapshot;

  const select = (input: {
    readonly primary?: EnvironmentId | null;
    readonly connected: ReadonlyArray<EnvironmentId>;
    readonly snapshots: Record<string, AutopilotSnapshot>;
  }) => {
    const atom = createAutopilotEnvironmentIdAtom({
      ...(input.primary === undefined
        ? {}
        : { primaryEnvironmentIdAtom: Atom.make<EnvironmentId | null>(input.primary) }),
      connectedEnvironmentIdsAtom: Atom.make(input.connected),
      snapshot: ({ environmentId }) =>
        Atom.make(
          environmentId in input.snapshots
            ? AsyncResult.success(input.snapshots[environmentId]!)
            : AsyncResult.initial(true),
        ),
    });
    return AtomRegistry.make().get(atom);
  };

  it("prefers the primary environment when it runs the autopilot", () => {
    expect(
      select({
        primary: local,
        connected: [studio, local],
        snapshots: { local: available, studio: available },
      }),
    ).toBe(local);
  });

  it("falls back to a connected environment when the primary is unavailable", () => {
    expect(
      select({
        primary: local,
        connected: [local, studio],
        snapshots: { local: unavailable, studio: available },
      }),
    ).toBe(studio);
  });

  it("picks the first connected environment that runs it when there is no primary", () => {
    expect(
      select({ connected: [local, studio], snapshots: { local: unavailable, studio: available } }),
    ).toBe(studio);
  });

  it("is null when no connected environment runs the autopilot", () => {
    expect(
      select({ primary: local, connected: [local, studio], snapshots: { local: unavailable } }),
    ).toBeNull();
  });
});
