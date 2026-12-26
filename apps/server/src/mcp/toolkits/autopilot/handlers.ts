import {
  autopilotDailyState,
  autopilotPullRequestState,
  type AutopilotSnapshot,
} from "@t3tools/contracts/autopilot";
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

/** Bytes as GiB with one decimal. */
const gib = (bytes: number | null): number | null =>
  bytes === null ? null : Math.round((bytes / 1024 ** 3) * 10) / 10;

/** What the status tool reports for a snapshot; exported so the shape is testable without a layer. */
function compactStatus(
  snapshot: AutopilotSnapshot,
  section: AutopilotStatusSection,
  now: DateTime.Utc,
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
    ...(wants("daily")
      ? {
          daily:
            snapshot.daily === null
              ? null
              : {
                  at: iso(snapshot.daily.at),
                  version: snapshot.daily.version,
                  head: snapshot.daily.head,
                  steps: snapshot.daily.steps,
                  today: autopilotDailyState(snapshot.daily, now),
                },
        }
      : {}),
    ...(wants("deploys")
      ? {
          deploys: {
            apps: snapshot.deploys.apps.map((app) => ({
              name: app.name,
              status: app.status,
              deployedAt: iso(app.deployedAt),
            })),
            web:
              snapshot.deploys.web === null
                ? null
                : {
                    sha: snapshot.deploys.web.sha,
                    at: iso(snapshot.deploys.web.at),
                    behind: snapshot.deploys.web.behind,
                  },
          },
        }
      : {}),
    ...(wants("nightly")
      ? {
          nightly:
            snapshot.nightly === null
              ? null
              : {
                  date: snapshot.nightly.date,
                  sha: snapshot.nightly.sha,
                  green: snapshot.nightly.green,
                  finishedAt: iso(snapshot.nightly.finishedAt),
                  failures: snapshot.nightly.failures,
                  breaks: snapshot.nightly.breaks.map((item) => ({
                    failures: item.failures,
                    culprit: item.culprit,
                    subject: item.subject,
                    pr: item.pr,
                  })),
                },
        }
      : {}),
    ...(wants("prs")
      ? {
          prs: {
            pulls: snapshot.prs.pulls.map((pull) => ({
              number: pull.number,
              title: pull.title,
              url: pull.url,
              draft: pull.draft,
              verdict: pull.verdict,
              state: autopilotPullRequestState(pull),
            })),
            reviewer: {
              state: snapshot.prs.reviewer.state,
              lastExitCode: snapshot.prs.reviewer.lastExitCode,
              logModifiedAt: iso(snapshot.prs.reviewer.logModifiedAt),
            },
          },
        }
      : {}),
    ...(wants("memory")
      ? {
          memory: {
            totalGiB: gib(snapshot.memory.totalBytes),
            freePercent: snapshot.memory.freePercent,
            compressorGiB: gib(snapshot.memory.compressorBytes),
            swapUsedMiB: snapshot.host.swapUsedMiB,
            top: snapshot.memory.top.map((process) => ({
              pid: process.pid,
              name: process.name,
              gib: gib(process.bytes) ?? 0,
            })),
          },
        }
      : {}),
    ...(wants("doctor")
      ? {
          doctor:
            snapshot.doctor === null
              ? null
              : {
                  checkedAt: iso(snapshot.doctor.checkedAt),
                  alerts: snapshot.doctor.alerts,
                  summary: snapshot.doctor.summary,
                  waitingOnYou: snapshot.doctor.waitingOnYou,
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
      Effect.all([source.fresh, DateTime.now]).pipe(
        Effect.map(([snapshot, now]) => compactStatus(snapshot, input.section ?? "all", now)),
      ),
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
