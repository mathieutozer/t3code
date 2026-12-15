import * as DateTime from "effect/DateTime";
import { toEpochMillis } from "effect/DateTime";
import {
  autopilotDailyState,
  autopilotPullRequestState,
  type AutopilotBuild,
  type AutopilotCheck,
  type AutopilotDailyState,
  type AutopilotPullRequest,
  type AutopilotPullRequestState,
  type AutopilotSnapshot,
  type AutopilotTicket,
  type PoolLease,
} from "@t3tools/contracts";
import * as Predicate from "effect/Predicate";

/** Pure view model over `AutopilotSnapshot`, shared by web and mobile. */

export interface NeedsYouItem {
  readonly fb: number;
  readonly title: string;
  /** Lane id such as "w1", or null when the ticket has no lane. */
  readonly worker: string | null;
  readonly kind: "held" | "blocked" | "needs-input";
  readonly prNumber: number | null;
  /** The ticket's newest Mac build, the one "Launch build on Studio" opens; null when it has none. */
  readonly buildId: string | null;
}

export interface LaneRow {
  readonly worker: string;
  readonly status: "held" | "working" | "free" | "unknown";
  readonly fb: number | null;
  readonly title: string | null;
  readonly sessionState: string | null;
  readonly prNumber: number | null;
  /** When the most recent build for the lane's ticket was created. */
  readonly buildAt: DateTime.Utc | null;
}

export interface DiskBar {
  readonly at: DateTime.Utc;
  readonly freeGiB: number;
  readonly level: "ok" | "low" | "alert";
}

export interface BadgeCounts {
  readonly needsYou: number;
  readonly resourcesAlert: "none" | "dot" | "stale";
}

export type ResourceTileLevel = "ok" | "warning" | "alert";

/**
 * A summary tile on the Build resources page; `labelKey` names the label the UI localises.
 * available: online resources of all; in-use: leases with `queued` waiting; disk: free GiB;
 * swap: used of total MiB. `value` is null when the host did not report it.
 */
export type ResourceTile =
  | {
      readonly id: "available";
      readonly labelKey: "autopilot.resources.available";
      readonly value: number;
      readonly total: number;
      readonly level: ResourceTileLevel;
    }
  | {
      readonly id: "in-use";
      readonly labelKey: "autopilot.resources.inUse";
      readonly value: number;
      readonly queued: number;
      readonly level: ResourceTileLevel;
    }
  | {
      readonly id: "disk";
      readonly labelKey: "autopilot.resources.diskFree";
      readonly value: number | null;
      readonly level: ResourceTileLevel;
    }
  | {
      readonly id: "swap";
      readonly labelKey: "autopilot.resources.swapUsed";
      readonly value: number | null;
      readonly total: number | null;
      readonly level: ResourceTileLevel;
    };

/**
 * A pool resource as the Build resources page lists it. `status` folds the pool's state, health and
 * lease into one; `other` keeps an unknown `state`, which the UI shows raw.
 */
export interface ResourceRow {
  readonly id: string;
  readonly node: string;
  readonly status: "in-use" | "available" | "unhealthy" | "drained" | "offline" | "other";
  readonly state: string;
  readonly detail: string;
  readonly lease: PoolLease | null;
}

const DISK_LOW_GIB = 40;
const DISK_ALERT_GIB = 20;
/** Swap use above this share of the total shows as a warning. */
const SWAP_WARNING_RATIO = 0.85;

const diskLevel = (freeGiB: number, alert = false): "ok" | "low" | "alert" =>
  alert || freeGiB < DISK_ALERT_GIB ? "alert" : freeGiB < DISK_LOW_GIB ? "low" : "ok";

const millis = (value: DateTime.Utc | null): number =>
  value === null ? -Infinity : toEpochMillis(value);

const workerOrder = (worker: string): number => {
  const match = /^w(\d+)$/.exec(worker);
  if (match) return Number(match[1]);
  return worker === "triage" ? 1_000 : worker === "nightly" ? 1_001 : 2_000;
};

const latestBuild = (snapshot: AutopilotSnapshot, fb: number | null) => {
  if (fb === null) return null;
  let best: (typeof snapshot.builds)[number] | null = null;
  for (const build of snapshot.builds) {
    if (
      build.fb === fb &&
      (best === null || toEpochMillis(build.createdAt) > toEpochMillis(best.createdAt))
    ) {
      best = build;
    }
  }
  return best;
};

const laneForTicket = (snapshot: AutopilotSnapshot, ticket: AutopilotTicket) =>
  snapshot.lanes.find((lane) => lane.ticketFb === ticket.fb) ?? null;

export function needsYou(snapshot: AutopilotSnapshot): NeedsYouItem[] {
  const items: Array<NeedsYouItem & { readonly lastStepAt: number }> = [];
  for (const ticket of snapshot.tickets) {
    const lane = laneForTicket(snapshot, ticket);
    const blocked = lane?.sessions.some((session) => session.state === "blocked") ?? false;
    const kind =
      ticket.phase === "held"
        ? "held"
        : blocked
          ? "blocked"
          : ticket.needsYou !== null
            ? "needs-input"
            : null;
    if (kind === null) continue;
    items.push({
      fb: ticket.fb,
      title: ticket.title,
      worker: lane?.worker ?? (ticket.worker === null ? null : `w${ticket.worker}`),
      kind,
      prNumber: ticket.prNumber,
      buildId: latestMacBuild(snapshot, ticket.fb)?.id ?? null,
      lastStepAt: millis(ticket.lastStepAt),
    });
  }
  items.sort((a, b) => {
    const held = Number(b.kind === "held") - Number(a.kind === "held");
    return held !== 0 ? held : b.lastStepAt - a.lastStepAt;
  });
  return items.map(({ lastStepAt: _lastStepAt, ...item }) => item);
}

export function laneRows(snapshot: AutopilotSnapshot): LaneRow[] {
  const stale = snapshot.sections.autopilot.stale;
  return [...snapshot.lanes]
    .sort((a, b) => workerOrder(a.worker) - workerOrder(b.worker))
    .map((lane) => {
      const ticket =
        lane.ticketFb === null
          ? null
          : (snapshot.tickets.find((t) => t.fb === lane.ticketFb) ?? null);
      const session = lane.sessions.find((s) => s.active) ?? lane.sessions[0] ?? null;
      const status: LaneRow["status"] = stale
        ? "unknown"
        : ticket?.phase === "held"
          ? "held"
          : lane.ticketFb !== null || lane.busy
            ? "working"
            : "free";
      return {
        worker: lane.worker,
        status,
        fb: lane.ticketFb,
        title: ticket?.title ?? null,
        sessionState: session?.state ?? null,
        prNumber: ticket?.prNumber ?? null,
        buildAt: latestBuild(snapshot, lane.ticketFb)?.createdAt ?? null,
      };
    });
}

/** Tickets in phase "new", oldest first (tickets without a timestamp sort first). */
export function upNext(snapshot: AutopilotSnapshot): AutopilotTicket[] {
  return snapshot.tickets
    .filter((ticket) => ticket.phase === "new")
    .sort((a, b) => millis(a.lastStepAt) - millis(b.lastStepAt));
}

export function badgeCounts(snapshot: AutopilotSnapshot): BadgeCounts {
  const resourcesAlert = snapshot.sections.pool.stale
    ? "stale"
    : snapshot.resources.some((resource) => resource.healthy === false)
      ? "dot"
      : "none";
  return { needsYou: needsYou(snapshot).length, resourcesAlert };
}

export function diskBars(snapshot: AutopilotSnapshot): DiskBar[] {
  return snapshot.host.diskHistory.map((reading) => ({
    at: reading.at,
    freeGiB: reading.freeGiB,
    level: diskLevel(reading.freeGiB, reading.alert),
  }));
}

export function resourceTiles(snapshot: AutopilotSnapshot): ResourceTile[] {
  const { host, resources } = snapshot;
  const total = resources.length;
  const online = resources.filter((r) => r.online).length;
  const leases = resources.filter((r) => r.lease !== null).length;
  const disk = host.diskFreeGiB === null ? "ok" : diskLevel(host.diskFreeGiB);
  const swapHigh =
    host.swapUsedMiB !== null &&
    host.swapTotalMiB !== null &&
    host.swapTotalMiB > 0 &&
    host.swapUsedMiB / host.swapTotalMiB > SWAP_WARNING_RATIO;
  return [
    {
      id: "available",
      labelKey: "autopilot.resources.available",
      value: online,
      total,
      level: total > 0 && online === 0 ? "alert" : "ok",
    },
    {
      id: "in-use",
      labelKey: "autopilot.resources.inUse",
      value: leases,
      queued: snapshot.queueLength,
      level: "ok",
    },
    {
      id: "disk",
      labelKey: "autopilot.resources.diskFree",
      value: host.diskFreeGiB,
      level: disk === "low" ? "warning" : disk,
    },
    {
      id: "swap",
      labelKey: "autopilot.resources.swapUsed",
      value: host.swapUsedMiB,
      total: host.swapTotalMiB,
      level: swapHigh ? "warning" : "ok",
    },
  ];
}

/**
 * A resource's detail without the machine-readable JSON the pool appends
 * (`94 GiB free; docker ready; {...}` becomes `94 GiB free; docker ready`).
 */
export function resourceDetail(detail: string): string {
  return detail
    .split("; ")
    .filter((part) => !part.trimStart().startsWith("{"))
    .join("; ");
}

const RESOURCE_ORDER: Record<ResourceRow["status"], number> = {
  "in-use": 0,
  available: 1,
  unhealthy: 2,
  drained: 3,
  offline: 4,
  other: 5,
};

/**
 * Drained, then offline, then in use, before health: the broker clears `healthy` when a machine's
 * heartbeats stop, and a busy machine can fail a probe, so health alone would call an offline or
 * leased machine unhealthy.
 */
export const resourceStatus = (
  resource: AutopilotSnapshot["resources"][number],
): ResourceRow["status"] =>
  resource.state === "drained"
    ? "drained"
    : resource.state === "offline" || !resource.online
      ? "offline"
      : resource.lease !== null || resource.state === "active"
        ? "in-use"
        : !resource.healthy
          ? "unhealthy"
          : resource.state === "available"
            ? "available"
            : "other";

/** Resources in use first, then available, unhealthy, drained and offline; by id within each. */
export function resourceRows(snapshot: AutopilotSnapshot): ResourceRow[] {
  return snapshot.resources
    .map((resource) => ({
      id: resource.id,
      node: resource.node,
      status: resourceStatus(resource),
      state: resource.state,
      detail: resourceDetail(resource.detail),
      lease: resource.lease,
    }))
    .sort(
      (a, b) => RESOURCE_ORDER[a.status] - RESOURCE_ORDER[b.status] || a.id.localeCompare(b.id),
    );
}

const finished = (check: AutopilotCheck) => millis(check.finishedAt);

/** The newest check of each ticket, newest first; a check with no ticket stands alone. */
export function latestChecks(checks: ReadonlyArray<AutopilotCheck>): AutopilotCheck[] {
  const byTicket = new Map<string, AutopilotCheck>();
  for (const check of checks) {
    const key = check.fb === null ? `id:${check.id}` : `fb:${check.fb}`;
    const current = byTicket.get(key);
    if (current === undefined || finished(check) > finished(current)) byTicket.set(key, check);
  }
  return [...byTicket.values()].sort((a, b) => finished(b) - finished(a));
}

/** Newest first, so the build a ticket was last tested with leads. */
export function buildsNewestFirst(builds: ReadonlyArray<AutopilotBuild>): AutopilotBuild[] {
  return [...builds].sort((a, b) => toEpochMillis(b.createdAt) - toEpochMillis(a.createdAt));
}

/** A ticket's newest Mac build, the one "Launch build on Mac Studio" opens; null when it has none. */
export function latestMacBuild(snapshot: AutopilotSnapshot, fb: number): AutopilotBuild | null {
  return (
    buildsNewestFirst(snapshot.builds).find((build) => build.fb === fb && build.kind === "mac") ??
    null
  );
}

/** The pool owner name of leases the Studio's own client took; only those can be released. */
export const RELEASABLE_LEASE_OWNER = "studio-client";

export const isReleasableLease = (lease: PoolLease): boolean =>
  lease.owner === RELEASABLE_LEASE_OWNER;

/** Buck builds need this much free disk on the Studio; the disk chart draws it as a line. */
export const BUCK_FLOOR_GIB = 40;

/** The disk chart's top, in GiB: the highest reading or the floor, with headroom, in steps of 10. */
export const diskChartMax = (bars: ReadonlyArray<DiskBar>): number =>
  Math.ceil((Math.max(BUCK_FLOOR_GIB, ...bars.map((bar) => bar.freeGiB)) * 1.1) / 10) * 10;

/** A lease's time left in whole minutes, rounded up, split into hours and minutes. */
export function leaseTimeLeft(lease: PoolLease): {
  readonly hours: number;
  readonly minutes: number;
} {
  const total = Math.max(0, Math.ceil(lease.remainingSeconds / 60));
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

/** How long ago a lease was taken, in whole minutes rounded down, split into hours and minutes. */
export function leaseHeldFor(
  lease: PoolLease,
  now: DateTime.Utc,
): { readonly hours: number; readonly minutes: number } {
  const total = Math.max(
    0,
    Math.floor((toEpochMillis(now) - toEpochMillis(lease.createdAt)) / 60_000),
  );
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

/** What a thread is known by, for finding the pool leases it holds. */
export interface LeaseThread {
  /** The thread's branch; null when it has none. */
  readonly branch: string | null;
  /**
   * From git status for the thread's checkout: the default branch when the checkout is on it, else
   * null. Undefined until that status loads (or when it failed), which turns off branch matching,
   * since a branch such as `develop` may be the default. Main and master never match.
   */
  readonly defaultBranch: string | null | undefined;
  /** The thread's own worktree; null, or the project root, when it runs in the main checkout. */
  readonly worktreePath: string | null;
  /** The project's main checkout; null until the project loads, which turns off worktree matching. */
  readonly projectRoot: string | null;
}

/** A pool lease a thread holds, with the resource it holds. */
export interface ThreadLease {
  readonly resourceId: string;
  readonly lease: PoolLease;
}

/** Build tools write a lease's purpose as segments joined by " · ": what runs, then where. */
const PURPOSE_SEPARATOR = /\s+·\s+/;
const SHARED_BRANCHES = new Set(["main", "master"]);

const trimTrailingSeparators = (path: string) => path.replace(/[\\/]+$/, "");
const basename = (path: string) => trimTrailingSeparators(path).split(/[\\/]/).pop() ?? "";

/**
 * The names a thread's leases carry in their purpose: its branch unless it is the default (every
 * thread on it would match), and its own worktree's folder name. The main checkout's folder name
 * never counts, since every thread without a worktree shares it.
 */
function threadLeaseKeys(thread: LeaseThread): ReadonlySet<string> {
  const keys = new Set<string>();
  const root = thread.projectRoot === null ? null : trimTrailingSeparators(thread.projectRoot);
  const branch = thread.branch?.trim() ?? "";
  if (
    thread.defaultBranch !== undefined &&
    branch !== "" &&
    !SHARED_BRANCHES.has(branch) &&
    branch !== thread.defaultBranch
  ) {
    keys.add(branch);
  }
  // Until the project is known, a worktree path cannot be told apart from the main checkout.
  if (thread.worktreePath !== null && root !== null) {
    const worktree = trimTrailingSeparators(thread.worktreePath);
    if (worktree !== root) keys.add(basename(worktree));
  }
  if (root !== null) keys.delete(basename(root));
  keys.delete("");
  return keys;
}

/**
 * The leases a thread holds, by resource id. The pool does not know threads, so a lease belongs to
 * one when a segment of its purpose after the first is exactly the thread's branch or worktree
 * folder name (see `threadLeaseKeys`). Normally zero or one.
 */
export function leasesForThread(snapshot: AutopilotSnapshot, thread: LeaseThread): ThreadLease[] {
  if (snapshot.availability !== "available") return [];
  const keys = threadLeaseKeys(thread);
  if (keys.size === 0) return [];
  const leases: ThreadLease[] = [];
  for (const resource of snapshot.resources) {
    const lease = resource.lease;
    if (lease === null) continue;
    const segments = lease.purpose.split(PURPOSE_SEPARATOR).slice(1);
    if (segments.some((segment) => keys.has(segment.trim()))) {
      leases.push({ resourceId: resource.id, lease });
    }
  }
  return leases.sort((a, b) => a.resourceId.localeCompare(b.resourceId));
}

/**
 * What went wrong in a failed autopilot action, as the server or the error said it: the detail of
 * an `AutopilotActionError`, else an error's message. Null when there is neither; the UI then
 * shows its own text.
 */
export function autopilotFailureDetail(failure: unknown): string | null {
  if (
    Predicate.isTagged(failure, "AutopilotActionError") &&
    Predicate.hasProperty(failure, "detail") &&
    typeof failure.detail === "string"
  ) {
    return failure.detail;
  }
  return failure instanceof Error ? failure.message : null;
}

/** How far back an autopilot timestamp is, in calendar days: today, the last week, or older. */
export type AutopilotTimeAge = "today" | "this-week" | "earlier";

/**
 * Buckets `at` by calendar day (in `zone`, the local zone by default) relative to `now`: today (or the future), 1 to 6 days ago, or
 * older. Apps show the time alone for today and add the date otherwise.
 */
export function autopilotTimeAge(
  at: DateTime.Utc,
  now: DateTime.Utc,
  zone: DateTime.TimeZone = DateTime.zoneMakeLocal(),
): AutopilotTimeAge {
  const day = (value: DateTime.Utc) => {
    const { year, month, day: dayOfMonth } = DateTime.toParts(DateTime.setZone(value, zone));
    return Date.UTC(year, month - 1, dayOfMonth) / 86_400_000;
  };
  const daysAgo = day(now) - day(at);
  if (daysAgo <= 0) return "today";
  return daysAgo < 7 ? "this-week" : "earlier";
}

// ── Operations cards: daily build, deploys, nightly tests, PR pipeline, memory, doctor ──────────

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** A message's first line, cut to `max` characters; the card shows the whole text on expand. */
export function firstLine(text: string, max = 160): string {
  const line =
    text
      .split("\n")
      .find((part) => part.trim().length > 0)
      ?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** A daily step the UI has a label for; any other is shown by its key. */
export type DailyStepKind = "mac" | "app-store" | "testflight" | "web" | "other";

const DAILY_STEP_KIND: Record<string, DailyStepKind> = {
  result: "mac",
  appStore: "app-store",
  testFlight: "testflight",
  web: "web",
};

export interface DailyStepRow {
  readonly id: string;
  readonly kind: DailyStepKind;
  readonly status: string;
  readonly ok: boolean | null;
  /** The message's first line, or null when there is none. */
  readonly summary: string | null;
  readonly message: string | null;
}

export interface DailyCard {
  readonly state: AutopilotDailyState;
  readonly at: DateTime.Utc | null;
  readonly version: string | null;
  readonly head: string | null;
  readonly steps: ReadonlyArray<DailyStepRow>;
  /** Whether any step failed. */
  readonly failed: boolean;
}

/** The daily build card; null when the server has never seen a daily run. */
export function dailyCard(snapshot: AutopilotSnapshot, now: DateTime.Utc): DailyCard | null {
  const daily = snapshot.daily;
  if (daily === null) return null;
  const steps = daily.steps.map((step) => ({
    id: step.id,
    kind: DAILY_STEP_KIND[step.id] ?? "other",
    status: step.status,
    ok: step.ok,
    summary: step.message === null ? null : firstLine(step.message),
    message: step.message,
  }));
  return {
    state: autopilotDailyState(daily, now),
    at: daily.at,
    version: daily.version,
    head: daily.head,
    steps,
    failed: steps.some((step) => step.ok === false),
  };
}

/** The Fly app the daily deploys Merrimo web to. */
export const MERRIMO_WEB_APP = "merrimo-app-preview";

export interface DeployRow {
  readonly name: string;
  readonly status: string;
  /** Suspended apps are listed last and dimmed. */
  readonly suspended: boolean;
  readonly deployedAt: DateTime.Utc | null;
  /** For the Merrimo web app: the deployed commit, how far main is ahead, and any hold. */
  readonly web: {
    readonly sha: string;
    readonly behind: number | null;
    /** The first line of the last daily's web failure, which holds the deploy back. */
    readonly heldBack: string | null;
  } | null;
}

/** Deployed apps first, newest deploy first; suspended ones last. */
export function deployRows(snapshot: AutopilotSnapshot): DeployRow[] {
  const webStep = snapshot.daily?.steps.find((step) => step.id === "web") ?? null;
  const heldBack =
    webStep !== null && webStep.ok === false ? firstLine(webStep.message ?? webStep.status) : null;
  const web = snapshot.deploys.web;
  return snapshot.deploys.apps
    .map((app) => ({
      name: app.name,
      status: app.status,
      suspended: app.status === "suspended",
      deployedAt: app.deployedAt,
      web:
        app.name === MERRIMO_WEB_APP && (web !== null || heldBack !== null)
          ? { sha: web?.sha ?? "", behind: web?.behind ?? null, heldBack }
          : null,
    }))
    .sort(
      (a, b) =>
        Number(a.suspended) - Number(b.suspended) ||
        millis(b.deployedAt) - millis(a.deployedAt) ||
        a.name.localeCompare(b.name),
    );
}

/** How long ago `at` was, in whole minutes, hours or days; null when `at` is unknown. */
export function timeSince(
  at: DateTime.Utc | null,
  now: DateTime.Utc,
): { readonly unit: "minutes" | "hours" | "days"; readonly value: number } | null {
  if (at === null) return null;
  const elapsed = Math.max(0, toEpochMillis(now) - toEpochMillis(at));
  if (elapsed < HOUR_MS) return { unit: "minutes", value: Math.floor(elapsed / MINUTE_MS) };
  if (elapsed < 48 * HOUR_MS) return { unit: "hours", value: Math.floor(elapsed / HOUR_MS) };
  return { unit: "days", value: Math.floor(elapsed / (24 * HOUR_MS)) };
}

/** A nightly run older than this is stale: the 03:00 run of the day after did not report. */
export const NIGHTLY_STALE_MS = 30 * HOUR_MS;

/** Trippy's pull requests, which nightly breaks link to. */
export const trippyPullRequestUrl = (pr: number) =>
  `https://github.com/mathieutozer/Trippy/pull/${pr}`;

export interface NightlyCard {
  readonly green: boolean;
  readonly date: string;
  readonly sha: string;
  readonly finishedAt: DateTime.Utc | null;
  readonly stale: boolean;
  readonly failures: ReadonlyArray<{
    readonly id: string;
    readonly module: string;
    readonly summary: string;
    readonly message: string;
    readonly alone: string;
  }>;
  readonly breaks: ReadonlyArray<{
    readonly failures: ReadonlyArray<string>;
    readonly subject: string;
    readonly culprit: string;
    readonly note: string;
    readonly pr: number | null;
    readonly prUrl: string | null;
  }>;
}

export function nightlyCard(snapshot: AutopilotSnapshot, now: DateTime.Utc): NightlyCard | null {
  const nightly = snapshot.nightly;
  if (nightly === null) return null;
  return {
    green: nightly.green,
    date: nightly.date,
    sha: nightly.sha,
    finishedAt: nightly.finishedAt,
    stale:
      nightly.finishedAt === null ||
      toEpochMillis(now) - toEpochMillis(nightly.finishedAt) > NIGHTLY_STALE_MS,
    failures: nightly.failures.map((failure) => ({
      id: failure.id,
      module: failure.module,
      summary: firstLine(failure.message),
      message: failure.message,
      alone: failure.alone,
    })),
    breaks: nightly.breaks.map((item) => ({
      failures: item.failures,
      subject: item.subject,
      culprit: item.culprit,
      note: item.note,
      pr: item.pr,
      prUrl: item.pr === null ? null : trippyPullRequestUrl(item.pr),
    })),
  };
}

export interface PullRequestRow {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly draft: boolean;
  readonly verdict: AutopilotPullRequest["verdict"];
  readonly state: AutopilotPullRequestState;
}

const PULL_ORDER: Record<AutopilotPullRequestState, number> = {
  ready: 0,
  "needs-fixes": 1,
  waiting: 2,
};

/** Ready to land first, then those needing fixes, then those waiting; newest first within each. */
export function pullRequestRows(snapshot: AutopilotSnapshot): PullRequestRow[] {
  return snapshot.prs.pulls
    .map((pull) => ({
      number: pull.number,
      title: pull.title,
      url: pull.url,
      draft: pull.draft,
      verdict: pull.verdict,
      state: autopilotPullRequestState(pull),
    }))
    .sort((a, b) => PULL_ORDER[a.state] - PULL_ORDER[b.state] || b.number - a.number);
}

/** The reviewer's log going quiet this long is a warning: it writes on every 5-minute run. */
export const REVIEWER_QUIET_MS = 20 * MINUTE_MS;

export interface ReviewerHealth {
  /** alert: launchd does not have the job, or its last run failed; warning: its log is quiet. */
  readonly level: ResourceTileLevel;
  readonly state: string | null;
  readonly lastExitCode: number | null;
  /** Minutes since the log was written; null when there is no log. */
  readonly quietMinutes: number | null;
}

export function reviewerHealth(snapshot: AutopilotSnapshot, now: DateTime.Utc): ReviewerHealth {
  const { state, lastExitCode, logModifiedAt } = snapshot.prs.reviewer;
  const quiet = logModifiedAt === null ? null : toEpochMillis(now) - toEpochMillis(logModifiedAt);
  const level: ResourceTileLevel =
    state === null || (lastExitCode !== null && lastExitCode !== 0)
      ? "alert"
      : quiet === null || quiet > REVIEWER_QUIET_MS
        ? "warning"
        : "ok";
  return {
    level,
    state,
    lastExitCode,
    quietMinutes: quiet === null ? null : Math.max(0, Math.floor(quiet / MINUTE_MS)),
  };
}

/** Free memory under this share is a warning, under the second an alert. */
const MEMORY_FREE_WARNING = 20;
const MEMORY_FREE_ALERT = 10;
const GIB = 1024 ** 3;

export interface MemorySummary {
  readonly totalGiB: number | null;
  readonly freePercent: number | null;
  readonly compressorGiB: number | null;
  readonly level: ResourceTileLevel;
  readonly top: ReadonlyArray<{
    readonly pid: number;
    readonly name: string;
    readonly gib: number;
    /** Share of total memory, 0 to 1; null when the total is unknown. */
    readonly share: number | null;
  }>;
}

export function memorySummary(snapshot: AutopilotSnapshot): MemorySummary {
  const { totalBytes, freePercent, compressorBytes, top } = snapshot.memory;
  return {
    totalGiB: totalBytes === null ? null : totalBytes / GIB,
    freePercent,
    compressorGiB: compressorBytes === null ? null : compressorBytes / GIB,
    level:
      freePercent === null
        ? "ok"
        : freePercent < MEMORY_FREE_ALERT
          ? "alert"
          : freePercent < MEMORY_FREE_WARNING
            ? "warning"
            : "ok",
    top: top.map((process) => ({
      pid: process.pid,
      name: process.name,
      gib: process.bytes / GIB,
      share: totalBytes === null || totalBytes === 0 ? null : process.bytes / totalBytes,
    })),
  };
}

export interface MemoryBar {
  readonly at: DateTime.Utc;
  readonly freePercent: number;
  readonly compressorGiB: number | null;
  readonly level: ResourceTileLevel;
}

export function memoryBars(snapshot: AutopilotSnapshot): MemoryBar[] {
  return snapshot.memory.history.map((reading) => ({
    at: reading.at,
    freePercent: reading.freePercent,
    compressorGiB: reading.compressorGiB,
    level:
      reading.freePercent < MEMORY_FREE_ALERT
        ? "alert"
        : reading.freePercent < MEMORY_FREE_WARNING
          ? "warning"
          : "ok",
  }));
}

/** The doctor's watchdog writes every minute; a file older than this means it is not running. */
export const DOCTOR_STALE_MS = 10 * MINUTE_MS;

export interface DoctorCard {
  /**
   * missing: no watchdog file yet; stopped: it has not written for 10 minutes; alerts: its last
   * check raised some; clear: it ran and found nothing.
   */
  readonly state: "missing" | "stopped" | "alerts" | "clear";
  readonly checkedAt: DateTime.Utc | null;
  readonly alerts: ReadonlyArray<string>;
  readonly summary: string;
  /** Markdown, or null when the handoff has no such section. */
  readonly waitingOnYou: string | null;
}

export function doctorCard(snapshot: AutopilotSnapshot, now: DateTime.Utc): DoctorCard {
  const doctor = snapshot.doctor;
  const checkedAt = doctor?.checkedAt ?? null;
  const alerts = doctor?.alerts ?? [];
  const state: DoctorCard["state"] =
    checkedAt === null
      ? "missing"
      : toEpochMillis(now) - toEpochMillis(checkedAt) > DOCTOR_STALE_MS
        ? "stopped"
        : alerts.length > 0
          ? "alerts"
          : "clear";
  const waiting = doctor?.waitingOnYou ?? null;
  return {
    state,
    checkedAt,
    alerts,
    summary: doctor?.summary ?? "",
    waitingOnYou: waiting === null || waiting.trim().length === 0 ? null : waiting,
  };
}
