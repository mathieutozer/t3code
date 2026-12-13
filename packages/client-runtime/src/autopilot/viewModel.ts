import * as DateTime from "effect/DateTime";
import { toEpochMillis } from "effect/DateTime";
import type {
  AutopilotBuild,
  AutopilotCheck,
  AutopilotSnapshot,
  AutopilotTicket,
  PoolLease,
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

const resourceStatus = (resource: AutopilotSnapshot["resources"][number]): ResourceRow["status"] =>
  !resource.healthy
    ? "unhealthy"
    : resource.lease !== null || resource.state === "active"
      ? "in-use"
      : resource.state === "available"
        ? "available"
        : resource.state === "drained"
          ? "drained"
          : resource.state === "offline" || !resource.online
            ? "offline"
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
