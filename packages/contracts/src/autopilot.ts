import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestrationV2RunStatus } from "./orchestrationV2.ts";
import { OrchestratorMcpClientRequestId } from "./orchestratorMcp.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { RuntimeMode } from "./providerPolicy.ts";

const AUTOPILOT_WORKER_PATTERN = /^(w[1-9][0-9]?|triage|nightly)$/;
const AUTOPILOT_BUILD_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const AUTOPILOT_LEASE_ID_PATTERN = /^[A-Za-z0-9-]+$/;

const AUTOPILOT_COMMENT_MAX_LENGTH = 4000;

const OptionalDateTime = Schema.NullOr(Schema.DateTimeUtcFromString);

export const AutopilotSectionStatus = Schema.Struct({
  updatedAt: OptionalDateTime,
  stale: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
export type AutopilotSectionStatus = typeof AutopilotSectionStatus.Type;

export const AutopilotLaneSession = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: Schema.String,
  active: Schema.Boolean,
});
export type AutopilotLaneSession = typeof AutopilotLaneSession.Type;

export const AutopilotLane = Schema.Struct({
  /** "w1".."w7", "triage" or "nightly". */
  worker: Schema.String,
  branch: Schema.String,
  busy: Schema.Boolean,
  dirty: Schema.Boolean,
  ticketFb: Schema.NullOr(Schema.Number),
  sessions: Schema.Array(AutopilotLaneSession),
});
export type AutopilotLane = typeof AutopilotLane.Type;

export const AutopilotTicket = Schema.Struct({
  fb: Schema.Number,
  title: Schema.String,
  /** Open string: an unknown phase passes through as its raw value. */
  phase: Schema.String,
  worker: Schema.NullOr(Schema.Number),
  prNumber: Schema.NullOr(Schema.Number),
  prUrl: Schema.NullOr(Schema.String),
  reviewVerdict: Schema.NullOr(Schema.String),
  reviewAfterPush: Schema.NullOr(Schema.Boolean),
  needsYou: Schema.NullOr(Schema.String),
  reason: Schema.String,
  notionUrl: Schema.NullOr(Schema.String),
  lastStepAt: OptionalDateTime,
});
export type AutopilotTicket = typeof AutopilotTicket.Type;

export const AutopilotBuild = Schema.Struct({
  id: Schema.String,
  branch: Schema.String,
  kind: Schema.Literals(["mac", "web"]),
  app: Schema.String,
  createdAt: Schema.DateTimeUtcFromString,
  host: Schema.NullOr(Schema.String),
  fb: Schema.NullOr(Schema.Number),
  webUrl: Schema.NullOr(Schema.String),
  running: Schema.Boolean,
});
export type AutopilotBuild = typeof AutopilotBuild.Type;

export const AutopilotCheck = Schema.Struct({
  id: Schema.String,
  fb: Schema.NullOr(Schema.Number),
  ok: Schema.Boolean,
  platform: Schema.String,
  finishedAt: OptionalDateTime,
  failedStep: Schema.NullOr(Schema.String),
});
export type AutopilotCheck = typeof AutopilotCheck.Type;

export const PoolLease = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  purpose: Schema.String,
  remainingSeconds: Schema.Number,
  createdAt: Schema.DateTimeUtcFromString,
});
export type PoolLease = typeof PoolLease.Type;

export const PoolResource = Schema.Struct({
  id: Schema.String,
  node: Schema.String,
  /** Open string: an unknown state passes through as its raw value. */
  state: Schema.String,
  online: Schema.Boolean,
  healthy: Schema.Boolean,
  detail: Schema.String,
  lease: Schema.NullOr(PoolLease),
});
export type PoolResource = typeof PoolResource.Type;

export const HostDiskReading = Schema.Struct({
  at: Schema.DateTimeUtcFromString,
  freeGiB: Schema.Number,
  alert: Schema.Boolean,
});
export type HostDiskReading = typeof HostDiskReading.Type;

export const HostHealth = Schema.Struct({
  diskFreeGiB: Schema.NullOr(Schema.Number),
  swapUsedMiB: Schema.NullOr(Schema.Number),
  swapTotalMiB: Schema.NullOr(Schema.Number),
  diskHistory: Schema.Array(HostDiskReading),
});
export type HostHealth = typeof HostHealth.Type;

export const AutopilotSnapshot = Schema.Struct({
  availability: Schema.Literals(["available", "unavailable"]),
  paused: Schema.Boolean,
  lastTickAt: OptionalDateTime,
  stepsToday: NonNegativeInt,
  stepsTotal: NonNegativeInt,
  lanes: Schema.Array(AutopilotLane),
  tickets: Schema.Array(AutopilotTicket),
  builds: Schema.Array(AutopilotBuild),
  checks: Schema.Array(AutopilotCheck),
  resources: Schema.Array(PoolResource),
  queueLength: NonNegativeInt,
  host: HostHealth,
  sections: Schema.Struct({
    autopilot: AutopilotSectionStatus,
    pool: AutopilotSectionStatus,
    builds: AutopilotSectionStatus,
    checks: AutopilotSectionStatus,
    host: AutopilotSectionStatus,
  }),
});
export type AutopilotSnapshot = typeof AutopilotSnapshot.Type;

export const AutopilotSetPausedInput = Schema.Struct({ paused: Schema.Boolean });
export type AutopilotSetPausedInput = typeof AutopilotSetPausedInput.Type;

export const AutopilotPostCommentInput = Schema.Struct({
  fb: PositiveInt,
  body: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(AUTOPILOT_COMMENT_MAX_LENGTH),
  ),
});
export type AutopilotPostCommentInput = typeof AutopilotPostCommentInput.Type;

export const AutopilotLaunchBuildInput = Schema.Struct({
  buildId: Schema.String.check(
    Schema.isPattern(AUTOPILOT_BUILD_ID_PATTERN),
    Schema.makeFilter((value) => !value.includes("..") || "buildId must not contain '..'"),
  ),
});
export type AutopilotLaunchBuildInput = typeof AutopilotLaunchBuildInput.Type;

export const AutopilotReleaseLeaseInput = Schema.Struct({
  leaseId: Schema.String.check(Schema.isPattern(AUTOPILOT_LEASE_ID_PATTERN)),
});
export type AutopilotReleaseLeaseInput = typeof AutopilotReleaseLeaseInput.Type;

export const AutopilotReleaseLaneInput = Schema.Struct({
  worker: Schema.String.check(Schema.isPattern(AUTOPILOT_WORKER_PATTERN)),
});
export type AutopilotReleaseLaneInput = typeof AutopilotReleaseLaneInput.Type;

export class AutopilotActionError extends Schema.TaggedError<AutopilotActionError>()(
  "AutopilotActionError",
  {
    detail: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Autopilot action failed: ${this.detail}`;
  }
}

/** Moves an existing Claude session into a thread whose workspace is a project worktree. */
export const SessionAdoptInput = Schema.Struct({
  projectId: ProjectId,
  /** The Claude provider instance that runs the session, such as `autopilot`. */
  instanceId: ProviderInstanceId,
  /** The Claude session id, the name of its transcript file. */
  providerSessionId: TrimmedNonEmptyString,
  /** One of the project's git worktrees, as for an `existing_worktree` launch. */
  worktreePath: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  /** Full access when omitted; never above the caller's ceiling. */
  runtimeMode: Schema.optional(RuntimeMode),
  /**
   * The model the thread runs on. Omitted, it keeps the model the transcript last ran on; given,
   * a thread an earlier adopt made is switched to it.
   */
  model: Schema.optional(TrimmedNonEmptyString),
  /** Sent to the thread once it holds the session. */
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(120000))),
  /** As for `t3_thread_launch`: a retry with the same key queues `message` only once. */
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type SessionAdoptInput = typeof SessionAdoptInput.Type;

export const SessionAdoptResult = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  runId: Schema.NullOr(RunId),
  status: Schema.NullOr(OrchestrationV2RunStatus),
});
export type SessionAdoptResult = typeof SessionAdoptResult.Type;

export const SessionAdoptFailureCode = Schema.Literals([
  "session_not_found",
  "session_unreadable",
  "worktree_not_in_project",
  "session_conflict",
  "runtime_mode_escalation_denied",
]);
export type SessionAdoptFailureCode = typeof SessionAdoptFailureCode.Type;

/** An MCP result keeps only the message, so the message starts with the code. */
export class SessionAdoptFailure extends Schema.TaggedError<SessionAdoptFailure>()(
  "SessionAdoptFailure",
  {
    code: SessionAdoptFailureCode,
    detail: TrimmedNonEmptyString,
  },
) {
  override get message(): string {
    return `${this.code}: ${this.detail}`;
  }
}
