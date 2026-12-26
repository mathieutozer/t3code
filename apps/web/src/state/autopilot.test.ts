import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

import { autopilotEnvironmentIdAtom } from "./autopilot";

const state = vi.hoisted(() => ({ snapshots: new Map<string, unknown>() }));
vi.mock("@t3tools/client-runtime/state/autopilot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/autopilot")>()),
  createAutopilotEnvironmentAtoms: () => ({
    snapshot: ({ environmentId }: { environmentId: string }) =>
      Atom.make(
        state.snapshots.has(environmentId)
          ? AsyncResult.success(state.snapshots.get(environmentId))
          : AsyncResult.initial(true),
      ),
    setPaused: { permissionAtom: () => Atom.make(true) },
  }),
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("./session", () => ({ useEnvironmentScope: () => true }));
vi.mock("./presentation", () => ({
  environmentSummaries: {
    connectedEnvironmentIdsAtom: Atom.make<ReadonlyArray<EnvironmentId>>([]),
  },
}));
vi.mock("./primaryEnvironment", () => ({
  primaryEnvironmentIdAtom: Atom.make<EnvironmentId | null>(null),
}));

const { environmentSummaries } = await import("./presentation");
const { primaryEnvironmentIdAtom } = await import("./primaryEnvironment");

const local = EnvironmentId.make("local");
const studio = EnvironmentId.make("studio");
const available = { availability: "available" } as AutopilotSnapshot;
const unavailable = { availability: "unavailable" } as AutopilotSnapshot;

function select(input: {
  readonly primary: EnvironmentId | null;
  readonly connected: ReadonlyArray<EnvironmentId>;
  readonly snapshots: Record<string, AutopilotSnapshot>;
}) {
  state.snapshots = new Map(Object.entries(input.snapshots));
  const registry = AtomRegistry.make();
  registry.set(primaryEnvironmentIdAtom as Atom.Writable<EnvironmentId | null>, input.primary);
  registry.set(
    environmentSummaries.connectedEnvironmentIdsAtom as Atom.Writable<ReadonlyArray<EnvironmentId>>,
    input.connected,
  );
  return registry.get(autopilotEnvironmentIdAtom);
}

it("prefers the primary environment when it runs the autopilot", () => {
  expect(
    select({
      primary: local,
      connected: [studio, local],
      snapshots: { local: available, studio: available },
    }),
  ).toBe(local);
});

it("falls back to a connected device when the primary is unavailable", () => {
  expect(
    select({
      primary: local,
      connected: [local, studio],
      snapshots: { local: unavailable, studio: available },
    }),
  ).toBe(studio);
});

it("is null when no connected environment runs the autopilot", () => {
  expect(
    select({
      primary: local,
      connected: [local, studio],
      snapshots: { local: unavailable },
    }),
  ).toBeNull();
});
