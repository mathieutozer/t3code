import { AutopilotActionError } from "@t3tools/contracts/autopilot";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AutopilotActions from "../../../autopilot/AutopilotActions.ts";
import * as AutopilotSource from "../../../autopilot/AutopilotSource.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  AutopilotSource.AutopilotSource,
  AutopilotActions.AutopilotActions,
];

export const AutopilotToolError = Schema.Union([OrchestratorMcpFailure, AutopilotActionError]);
export type AutopilotToolError = typeof AutopilotToolError.Type;

export const AutopilotStatusSection = Schema.Literals([
  "all",
  "work",
  "builds",
  "checks",
  "resources",
  "daily",
  "deploys",
  "nightly",
  "prs",
  "memory",
  "doctor",
]);
export type AutopilotStatusSection = typeof AutopilotStatusSection.Type;

const NullableString = Schema.NullOr(Schema.String);
const NullableNumber = Schema.NullOr(Schema.Number);

/** A compact view of the snapshot: only the part asked for, times as ISO strings. */
export const AutopilotStatusResult = Schema.Struct({
  availability: Schema.Literals(["available", "unavailable"]),
  /** Sections whose last refresh failed; their rows are the last good data. */
  stale: Schema.Array(Schema.Struct({ section: Schema.String, error: NullableString })),
  work: Schema.optional(
    Schema.Struct({
      paused: Schema.Boolean,
      lastTickAt: NullableString,
      stepsToday: Schema.Number,
      queueLength: Schema.Number,
      lanes: Schema.Array(
        Schema.Struct({
          worker: Schema.String,
          branch: Schema.String,
          busy: Schema.Boolean,
          dirty: Schema.Boolean,
          ticketFb: NullableNumber,
        }),
      ),
      tickets: Schema.Array(
        Schema.Struct({
          fb: Schema.Number,
          title: Schema.String,
          phase: Schema.String,
          worker: NullableNumber,
          prNumber: NullableNumber,
          reason: Schema.String,
        }),
      ),
    }),
  ),
  builds: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        branch: Schema.String,
        kind: Schema.String,
        fb: NullableNumber,
        running: Schema.Boolean,
        createdAt: Schema.String,
      }),
    ),
  ),
  checks: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        fb: NullableNumber,
        ok: Schema.Boolean,
        platform: Schema.String,
        failedStep: NullableString,
      }),
    ),
  ),
  resources: Schema.optional(
    Schema.Struct({
      pool: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          state: Schema.String,
          healthy: Schema.Boolean,
          detail: Schema.String,
          leaseOwner: NullableString,
        }),
      ),
      diskFreeGiB: NullableNumber,
      swapUsedMiB: NullableNumber,
    }),
  ),
  daily: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        at: NullableString,
        version: NullableString,
        head: NullableString,
        /** Each step's status word and, for a failure, its message. */
        steps: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            status: Schema.String,
            ok: Schema.NullOr(Schema.Boolean),
            message: NullableString,
          }),
        ),
        /** ran, running, due (not yet 3 h past its 05:30 start), missed, or unknown. */
        today: Schema.String,
      }),
    ),
  ),
  deploys: Schema.optional(
    Schema.Struct({
      apps: Schema.Array(
        Schema.Struct({ name: Schema.String, status: Schema.String, deployedAt: NullableString }),
      ),
      web: Schema.NullOr(
        Schema.Struct({ sha: Schema.String, at: NullableString, behind: NullableNumber }),
      ),
    }),
  ),
  nightly: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        date: Schema.String,
        sha: Schema.String,
        green: Schema.Boolean,
        finishedAt: NullableString,
        failures: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            module: Schema.String,
            message: Schema.String,
            alone: Schema.String,
          }),
        ),
        breaks: Schema.Array(
          Schema.Struct({
            failures: Schema.Array(Schema.String),
            culprit: Schema.String,
            subject: Schema.String,
            pr: NullableNumber,
          }),
        ),
      }),
    ),
  ),
  prs: Schema.optional(
    Schema.Struct({
      pulls: Schema.Array(
        Schema.Struct({
          number: Schema.Number,
          title: Schema.String,
          url: Schema.String,
          draft: Schema.Boolean,
          verdict: NullableString,
          /** ready, waiting (for a review of the newest push) or needs-fixes. */
          state: Schema.String,
        }),
      ),
      reviewer: Schema.Struct({
        state: NullableString,
        lastExitCode: NullableNumber,
        logModifiedAt: NullableString,
      }),
    }),
  ),
  memory: Schema.optional(
    Schema.Struct({
      totalGiB: NullableNumber,
      freePercent: NullableNumber,
      compressorGiB: NullableNumber,
      swapUsedMiB: NullableNumber,
      top: Schema.Array(
        Schema.Struct({ pid: Schema.Number, name: Schema.String, gib: Schema.Number }),
      ),
    }),
  ),
  doctor: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        checkedAt: NullableString,
        alerts: Schema.Array(Schema.String),
        summary: Schema.String,
        waitingOnYou: NullableString,
      }),
    ),
  ),
});
export type AutopilotStatusResult = typeof AutopilotStatusResult.Type;

const StatusTool = Tool.make("t3_autopilot_status", {
  description:
    "Read StoryForge autopilot state: lanes and tickets (work), builds, checks, resources, the daily release (daily), Fly deploys (deploys), the nightly test run (nightly), open PRs and their AI reviews (prs), Studio memory (memory), or the autopilot doctor's alerts (doctor). Defaults to all.",
  parameters: Schema.Struct({ section: Schema.optional(AutopilotStatusSection) }),
  success: AutopilotStatusResult,
  failure: AutopilotToolError,
  dependencies,
})
  .annotate(Tool.Title, "Autopilot status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutAutopilot);

const SetPausedTool = Tool.make("t3_autopilot_set_paused", {
  description: "Pause or resume the autopilot. Changes the running system.",
  parameters: Schema.Struct({ paused: Schema.Boolean }),
  success: Schema.Struct({ paused: Schema.Boolean }),
  failure: AutopilotToolError,
  dependencies,
})
  .annotate(Tool.Title, "Pause or resume autopilot")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutAutopilot);

const ReleaseLaneTool = Tool.make("t3_autopilot_release_lane", {
  description:
    "Release an autopilot lane (w1, triage, nightly) so it takes new work. Changes the running system.",
  parameters: Schema.Struct({ worker: Schema.String }),
  success: Schema.Struct({ worker: Schema.String }),
  failure: AutopilotToolError,
  dependencies,
})
  .annotate(Tool.Title, "Release autopilot lane")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutAutopilot);

// No tool posts a comment: that stays in the UI, so no agent can say "works" for the user.
export const AutopilotToolkit = Toolkit.make(StatusTool, SetPausedTool, ReleaseLaneTool);
