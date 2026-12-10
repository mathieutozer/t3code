import type { AutopilotSnapshot } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as AutopilotActions from "../../../autopilot/AutopilotActions.ts";
import * as AutopilotSource from "../../../autopilot/AutopilotSource.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  AutopilotToolkit,
  type AutopilotStatusResult,
  type AutopilotStatusSection,
} from "./tools.ts";

const iso = (value: DateTime.DateTime | null): string | null =>
  value === null ? null : DateTime.formatIso(value);

/** What the status tool reports for a snapshot; exported so the shape is testable without a layer. */
function compactStatus(
  snapshot: AutopilotSnapshot,
  section: AutopilotStatusSection = "all",
): AutopilotStatusResult {
  const wants = (name: Exclude<AutopilotStatusSection, "all">) =>
    section === "all" || section === name;
  const stale = Object.entries(snapshot.sections)
    .filter(([, status]) => status.stale)
    .map(([name, status]) => ({ section: name, error: status.error }));
  return {
    availability: snapshot.availability,
    stale,
    ...(wants("work")
      ? {
          work: {
            paused: snapshot.paused,
            lastTickAt: iso(snapshot.lastTickAt),
            stepsToday: snapshot.stepsToday,
            queueLength: snapshot.queueLength,
            lanes: snapshot.lanes.map((lane) => ({
              worker: lane.worker,
              branch: lane.branch,
              busy: lane.busy,
              dirty: lane.dirty,
              ticketFb: lane.ticketFb,
            })),
            tickets: snapshot.tickets.map((ticket) => ({
              fb: ticket.fb,
              title: ticket.title,
              phase: ticket.phase,
              worker: ticket.worker,
              prNumber: ticket.prNumber,
              reason: ticket.reason,
            })),
          },
        }
      : {}),
    ...(wants("builds")
      ? {
          builds: snapshot.builds.map((build) => ({
            id: build.id,
            branch: build.branch,
            kind: build.kind,
            fb: build.fb,
            running: build.running,
            createdAt: DateTime.formatIso(build.createdAt),
          })),
        }
      : {}),
    ...(wants("checks")
      ? {
          checks: snapshot.checks.map((check) => ({
            id: check.id,
            fb: check.fb,
            ok: check.ok,
            platform: check.platform,
            failedStep: check.failedStep,
          })),
        }
      : {}),
    ...(wants("resources")
      ? {
          resources: {
            pool: snapshot.resources.map((resource) => ({
              id: resource.id,
              state: resource.state,
              healthy: resource.healthy,
              detail: resource.detail,
              leaseOwner: resource.lease?.owner ?? null,
            })),
            diskFreeGiB: snapshot.host.diskFreeGiB,
            swapUsedMiB: snapshot.host.swapUsedMiB,
          },
        }
      : {}),
  };
}

const make = Effect.gen(function* () {
  const source = yield* AutopilotSource.AutopilotSource;
  const actions = yield* AutopilotActions.AutopilotActions;
  return {
    t3_autopilot_status: McpToolAccess.reads((input) =>
      source.fresh.pipe(Effect.map((snapshot) => compactStatus(snapshot, input.section))),
    ),
    t3_autopilot_set_paused: McpToolAccess.writesOwnerWork("change autopilot", (input) =>
      actions.setPaused(input.paused).pipe(Effect.as({ paused: input.paused })),
    ),
    t3_autopilot_release_lane: McpToolAccess.writesOwnerWork("change autopilot", (input) =>
      actions.releaseLane(input.worker).pipe(Effect.as({ worker: input.worker })),
    ),
  } satisfies McpToolAccess.Handlers<typeof AutopilotToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(AutopilotToolkit, make);
