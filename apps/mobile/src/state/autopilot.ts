import { useAtomValue } from "@effect/atom-react";
import {
  createAutopilotEnvironmentAtoms,
  createAutopilotEnvironmentIdAtom,
} from "@t3tools/client-runtime/state/autopilot";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope } from "./session";

export const autopilotEnvironment = createAutopilotEnvironmentAtoms(connectionAtomRuntime);

/** The live autopilot snapshot, and whether this session may run its actions. */
function useAutopilot(environmentId: EnvironmentId | null): {
  readonly snapshot: AutopilotSnapshot | null;
  readonly canAct: boolean;
} {
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  // Every action shares one scope, so any one of them tells whether this session may act.
  const canAct = useAtomValue(autopilotEnvironment.setPaused.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    environmentId === null || !canRead
      ? null
      : autopilotEnvironment.snapshot({ environmentId, input: {} }),
  );
  return { snapshot: query.data, canAct };
}

/**
 * The connected environment that runs the autopilot (a phone has no primary, so the first one
 * whose snapshot is available). Null when none does, which hides the Autopilot tab.
 */
export const autopilotEnvironmentIdAtom = createAutopilotEnvironmentIdAtom({
  connectedEnvironmentIdsAtom,
  snapshot: autopilotEnvironment.snapshot,
}).pipe(Atom.withLabel("mobile-autopilot-environment-id"));

/** The connected environment that runs the autopilot, or null when none does. */
export function useAutopilotEnvironmentId(): EnvironmentId | null {
  return useAtomValue(autopilotEnvironmentIdAtom);
}

/** The autopilot's environment with its snapshot; the id is null when none is available. */
export function useAutopilotEnvironment(): {
  readonly environmentId: EnvironmentId | null;
  readonly snapshot: AutopilotSnapshot | null;
  readonly canAct: boolean;
} {
  const environmentId = useAutopilotEnvironmentId();
  return { environmentId, ...useAutopilot(environmentId) };
}
