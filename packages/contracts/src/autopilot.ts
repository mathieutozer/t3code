import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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

/** One step of the daily release, such as the Mac release, App Store, TestFlight or web. */
export const AutopilotDailyStep = Schema.Struct({
  /** The key in `last-run.json`: `result` (the Mac release), `appStore`, `testFlight`, `web`, … */
  id: Schema.String,
  /** The status word the run wrote, such as `published`, `failed` or `skipped`. */
  status: Schema.String,
  /** True when it went through, false when it failed, null when it did neither (skipped). */
  ok: Schema.NullOr(Schema.Boolean),
  /** What the run wrote after the status word, such as a failure's reason. */
  message: Schema.NullOr(Schema.String),
});
export type AutopilotDailyStep = typeof AutopilotDailyStep.Type;

/** The last daily build, from `~/.storyforge-daily/last-run.json`. */
export const AutopilotDaily = Schema.Struct({
  at: OptionalDateTime,
  version: Schema.NullOr(Schema.String),
  head: Schema.NullOr(Schema.String),
  steps: Schema.Array(AutopilotDailyStep),
  /** When the daily last should have started: 05:30 on the server's clock, today or yesterday. */
  scheduledAt: OptionalDateTime,
  /** When its output log was last written; recent while a run is going. */
  logModifiedAt: OptionalDateTime,
});
export type AutopilotDaily = typeof AutopilotDaily.Type;

/** The tail of the daily build's logs, read when asked for rather than sent with every snapshot. */
export const AutopilotDailyLogs = Schema.Struct({
  stdout: Schema.Array(Schema.String),
  stderr: Schema.Array(Schema.String),
});
export type AutopilotDailyLogs = typeof AutopilotDailyLogs.Type;

/** A Fly app, from `fly apps list --json`. */
export const AutopilotFlyApp = Schema.Struct({
  name: Schema.String,
  /** Open string: `deployed`, `suspended`, `pending`, … */
  status: Schema.String,
  deployedAt: OptionalDateTime,
});
export type AutopilotFlyApp = typeof AutopilotFlyApp.Type;

/** The Merrimo web deploy, from `~/.storyforge-daily/web-deploy.json`. */
export const AutopilotWebDeploy = Schema.Struct({
  sha: Schema.String,
  at: OptionalDateTime,
  /** Commits on Trippy's `origin/main` since the deployed one; null when git could not tell. */
  behind: Schema.NullOr(NonNegativeInt),
});
export type AutopilotWebDeploy = typeof AutopilotWebDeploy.Type;

export const AutopilotDeploys = Schema.Struct({
  apps: Schema.Array(AutopilotFlyApp),
  web: Schema.NullOr(AutopilotWebDeploy),
});
export type AutopilotDeploys = typeof AutopilotDeploys.Type;

export const AutopilotNightlyFailure = Schema.Struct({
  id: Schema.String,
  module: Schema.String,
  message: Schema.String,
  /** Whether it fails when run alone: `fails`, `passes`, or empty when not tried. */
  alone: Schema.String,
});
export type AutopilotNightlyFailure = typeof AutopilotNightlyFailure.Type;

export const AutopilotNightlyBreak = Schema.Struct({
  failures: Schema.Array(Schema.String),
  culprit: Schema.String,
  subject: Schema.String,
  pr: Schema.NullOr(PositiveInt),
  note: Schema.String,
});
export type AutopilotNightlyBreak = typeof AutopilotNightlyBreak.Type;

/** The newest nightly full-suite run, from `~/.storyforge-autopilot/nightly/<date>/report.json`. */
export const AutopilotNightly = Schema.Struct({
  date: Schema.String,
  sha: Schema.String,
  green: Schema.Boolean,
  /** When the report was written. */
  finishedAt: OptionalDateTime,
  failures: Schema.Array(AutopilotNightlyFailure),
  breaks: Schema.Array(AutopilotNightlyBreak),
});
export type AutopilotNightly = typeof AutopilotNightly.Type;

/** An open Trippy pull request and its AI review. */
export const AutopilotPullRequest = Schema.Struct({
  number: PositiveInt,
  title: Schema.String,
  branch: Schema.String,
  url: Schema.String,
  draft: Schema.Boolean,
  /** The newest review's verdict, from the first 🟢, 🟡 or 🔴 in it; null before any. */
  verdict: Schema.NullOr(Schema.Literals(["green", "yellow", "red"])),
  reviewedAt: OptionalDateTime,
  /** When the newest commit was committed. */
  pushedAt: OptionalDateTime,
});
export type AutopilotPullRequest = typeof AutopilotPullRequest.Type;

/** The AI reviewer's launchd job and log. */
export const AutopilotReviewer = Schema.Struct({
  /** launchd's state for the job (`running`, `not running`), or null when it is not loaded. */
  state: Schema.NullOr(Schema.String),
  lastExitCode: Schema.NullOr(Schema.Number),
  logModifiedAt: OptionalDateTime,
});
export type AutopilotReviewer = typeof AutopilotReviewer.Type;

export const AutopilotPullRequests = Schema.Struct({
  pulls: Schema.Array(AutopilotPullRequest),
  reviewer: AutopilotReviewer,
});
export type AutopilotPullRequests = typeof AutopilotPullRequests.Type;

export const HostMemoryProcess = Schema.Struct({
  pid: Schema.Number,
  /** The process name, or what a virtual machine runs (`Docker VM`, `Tart VM <name>`). */
  name: Schema.String,
  bytes: Schema.Number,
});
export type HostMemoryProcess = typeof HostMemoryProcess.Type;

export const HostMemoryReading = Schema.Struct({
  at: Schema.DateTimeUtcFromString,
  freePercent: Schema.Number,
  compressorGiB: Schema.NullOr(Schema.Number),
});
export type HostMemoryReading = typeof HostMemoryReading.Type;

export const HostMemory = Schema.Struct({
  totalBytes: Schema.NullOr(Schema.Number),
  freePercent: Schema.NullOr(Schema.Number),
  compressorBytes: Schema.NullOr(Schema.Number),
  top: Schema.Array(HostMemoryProcess),
  /** The memory sampler's readings over the last 24 h, at most one per 10 minutes. */
  history: Schema.Array(HostMemoryReading),
});
export type HostMemory = typeof HostMemory.Type;

/** The autopilot doctor's watchdog, and what its handoff says is waiting on the user. */
export const AutopilotDoctor = Schema.Struct({
  checkedAt: OptionalDateTime,
  startedAt: OptionalDateTime,
  alerts: Schema.Array(Schema.String),
  summary: Schema.String,
  /** Markdown: the bullets under `## Waiting on the user` in the doctor's `HANDOFF.md`. */
  waitingOnYou: Schema.NullOr(Schema.String),
});
export type AutopilotDoctor = typeof AutopilotDoctor.Type;

const emptySectionStatus = () => ({
  updatedAt: null,
  stale: false,
  error: null,
});

// Sections added after the first release decode as empty from a server that does not send them.
const withDefault = <S extends Schema.Top>(schema: S, value: () => S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefault(Effect.sync(value)));
const sectionStatusWithDefault = withDefault(AutopilotSectionStatus, emptySectionStatus);

const emptyHostMemory = () => ({
  totalBytes: null,
  freePercent: null,
  compressorBytes: null,
  top: [],
  history: [],
});

const emptyPullRequests = () => ({
  pulls: [],
  reviewer: { state: null, lastExitCode: null, logModifiedAt: null },
});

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
  daily: withDefault(Schema.NullOr(AutopilotDaily), () => null),
  deploys: withDefault(AutopilotDeploys, () => ({ apps: [], web: null })),
  nightly: withDefault(Schema.NullOr(AutopilotNightly), () => null),
  prs: withDefault(AutopilotPullRequests, emptyPullRequests),
  memory: withDefault(HostMemory, emptyHostMemory),
  doctor: withDefault(Schema.NullOr(AutopilotDoctor), () => null),
  sections: Schema.Struct({
    autopilot: AutopilotSectionStatus,
    pool: AutopilotSectionStatus,
    builds: AutopilotSectionStatus,
    checks: AutopilotSectionStatus,
    host: AutopilotSectionStatus,
    daily: sectionStatusWithDefault,
    deploys: sectionStatusWithDefault,
    nightly: sectionStatusWithDefault,
    prs: sectionStatusWithDefault,
    memory: sectionStatusWithDefault,
    doctor: sectionStatusWithDefault,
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

/**
 * Where a pull request stands with the AI reviewer: `ready` when the newest review came after the
 * last push and is 🟢 or 🟡, `needs-fixes` when it came after the last push and is 🔴, and
 * `waiting` otherwise (no review yet, or a push since the last one).
 */
export type AutopilotPullRequestState = "ready" | "waiting" | "needs-fixes";

export function autopilotPullRequestState(pull: AutopilotPullRequest): AutopilotPullRequestState {
  const reviewed = pull.reviewedAt;
  if (pull.verdict === null || reviewed === null) return "waiting";
  const afterPush =
    pull.pushedAt === null ||
    DateTime.toEpochMillis(reviewed) >= DateTime.toEpochMillis(pull.pushedAt);
  if (!afterPush) return "waiting";
  return pull.verdict === "red" ? "needs-fixes" : "ready";
}

/** How long after its 05:30 start the daily may take before a missing run counts as missed. */
export const AUTOPILOT_DAILY_GRACE_MS = 3 * 60 * 60 * 1000;
/** A daily log written to this recently means the daily is running now. */
export const AUTOPILOT_DAILY_ACTIVE_MS = 15 * 60 * 1000;

/**
 * Where today's daily stands: `ran` (the last run is from after today's start), `running` (no
 * result yet, but its log was written in the last 15 minutes), `due` (not yet 3 hours past the
 * start), or `missed`. `unknown` when the server has no daily or did not say when it starts.
 */
export type AutopilotDailyState = "ran" | "running" | "due" | "missed" | "unknown";

export function autopilotDailyState(
  daily: AutopilotDaily | null,
  now: DateTime.Utc,
): AutopilotDailyState {
  const scheduled = daily?.scheduledAt ?? null;
  if (daily === null || scheduled === null) return "unknown";
  const start = DateTime.toEpochMillis(scheduled);
  const nowMs = DateTime.toEpochMillis(now);
  if (daily.at !== null && DateTime.toEpochMillis(daily.at) >= start) return "ran";
  const log = daily.logModifiedAt === null ? null : DateTime.toEpochMillis(daily.logModifiedAt);
  if (log !== null && log >= start && nowMs - log <= AUTOPILOT_DAILY_ACTIVE_MS) return "running";
  return nowMs < start + AUTOPILOT_DAILY_GRACE_MS ? "due" : "missed";
}
