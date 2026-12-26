import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

/**
 * The live autopilot snapshot of an environment, plus its actions. Actions run serially per
 * environment: the server serialises them per ticket, and a double press must not interleave.
 */
export function createAutopilotEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;
  const action = <TTag extends AutopilotActionTag>(tag: TTag) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:autopilot:${tag}`,
      tag,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    });
  return {
    snapshot: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:autopilot:snapshot",
      tag: WS_METHODS.subscribeAutopilot,
      idleTtlMs: 30_000,
    }),
    setPaused: action(WS_METHODS.autopilotSetPaused),
    postComment: action(WS_METHODS.autopilotPostComment),
    launchBuild: action(WS_METHODS.autopilotLaunchBuild),
    releaseLease: action(WS_METHODS.autopilotReleaseLease),
    releaseLane: action(WS_METHODS.autopilotReleaseLane),
    /** The daily build's log tails, read while a card shows them and every 30 s meanwhile. */
    dailyLogs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:autopilot:daily-logs",
      tag: WS_METHODS.autopilotReadDailyLogs,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
      refreshIntervalMs: 30_000,
    }),
  };
}

type AutopilotActionTag =
  | typeof WS_METHODS.autopilotSetPaused
  | typeof WS_METHODS.autopilotPostComment
  | typeof WS_METHODS.autopilotLaunchBuild
  | typeof WS_METHODS.autopilotReleaseLease
  | typeof WS_METHODS.autopilotReleaseLane;

/**
 * The environment that runs the autopilot: the first connected one whose snapshot is available,
 * the primary (this computer) first when there is one. Null when no connected environment runs it.
 */
export function createAutopilotEnvironmentIdAtom(input: {
  readonly primaryEnvironmentIdAtom?: Atom.Atom<EnvironmentId | null>;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly snapshot: (key: {
    readonly environmentId: EnvironmentId;
    readonly input: {};
  }) => Atom.Atom<AsyncResult.AsyncResult<AutopilotSnapshot, unknown>>;
}): Atom.Atom<EnvironmentId | null> {
  return Atom.make((get): EnvironmentId | null => {
    const primary =
      input.primaryEnvironmentIdAtom === undefined ? null : get(input.primaryEnvironmentIdAtom);
    const connected = get(input.connectedEnvironmentIdsAtom);
    const candidates =
      primary === null ? connected : [primary, ...connected.filter((id) => id !== primary)];
    return (
      candidates.find((environmentId) => {
        const result = get(input.snapshot({ environmentId, input: {} }));
        return AsyncResult.getOrElse(result, () => null)?.availability === "available";
      }) ?? null
    );
  });
}
