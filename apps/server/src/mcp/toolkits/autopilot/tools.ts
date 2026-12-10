import { AutopilotActionError, OrchestratorMcpFailure } from "@t3tools/contracts";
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
});
export type AutopilotStatusResult = typeof AutopilotStatusResult.Type;

const StatusTool = Tool.make("t3_autopilot_status", {
  description:
    "Read StoryForge autopilot state: lanes and tickets (work), builds, checks, or resources. Defaults to all.",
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
