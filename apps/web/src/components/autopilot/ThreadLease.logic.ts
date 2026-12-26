import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AsyncResult } from "effect/reactivity";

/**
 * Whether a thread can hold the autopilot's leases: only a thread on the environment that runs the
 * autopilot, while its snapshot is available.
 */
export function autopilotRunsOn(
  autopilot: {
    readonly environmentId: EnvironmentId | null;
    readonly snapshot: AutopilotSnapshot | null;
  },
  threadEnvironmentId: EnvironmentId,
): boolean {
  return (
    autopilot.snapshot !== null &&
    autopilot.snapshot.availability === "available" &&
    autopilot.environmentId === threadEnvironmentId
  );
}

/**
 * From git status for the thread's checkout: its branch when that is the default, null when it is
 * not, and undefined until the status loads or when it failed, which turns off branch matching.
 */
export function selectDefaultBranch(
  result: AsyncResult.AsyncResult<
    { readonly isDefaultRef: boolean; readonly refName: string | null },
    unknown
  >,
): string | null | undefined {
  const status = AsyncResult.getOrElse(result, () => null);
  if (status === null) return undefined;
  return status.isDefaultRef ? status.refName : null;
}
