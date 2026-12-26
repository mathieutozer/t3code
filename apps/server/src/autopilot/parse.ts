/**
 * Pure, total parsers for the data the autopilot panel reads: `storyforge-autopilot status --json`,
 * `resource-pool status`, StoryForge build manifests, flow results, the disk-watch log, and host
 * readings. Nothing here throws; bad input yields an empty value or `null`. Input schemas are loose
 * (unknown keys are ignored, open strings stay open) so schema drift keeps rows instead of dropping them.
 */
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type {
  AutopilotBuild,
  AutopilotCheck,
  AutopilotLane,
  AutopilotTicket,
  HostHealth,
  PoolResource,
} from "@t3tools/contracts/autopilot";

type Utc = DateTime.Utc;

const opt = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const toUtc = (value: unknown): Utc | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.toUtc(parsed.value) : null;
};

const finiteOr = (value: number | null | undefined, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const SessionInput = Schema.Struct({
  id: Schema.String,
  name: opt(Schema.String),
  state: opt(Schema.String),
  active: opt(Schema.Boolean),
});

const LaneInput = Schema.Struct({
  worker: Schema.Number,
  branch: opt(Schema.String),
  busy: opt(Schema.Boolean),
  dirty: opt(Schema.Boolean),
  owner: opt(Schema.Number),
  sessions: opt(Schema.Array(Schema.Unknown)),
});

const TicketInput = Schema.Struct({
  fb: Schema.Number,
  title: opt(Schema.String),
  phase: Schema.String,
  worker: opt(Schema.Number),
  pr: opt(Schema.Number),
  prURL: opt(Schema.String),
  review: opt(
    Schema.Struct({
      verdict: opt(Schema.String),
      afterPush: opt(Schema.Boolean),
    }),
  ),
  needsYou: opt(Schema.String),
  reason: opt(Schema.String),
  notionURL: opt(Schema.String),
  lastStepAt: opt(Schema.String),
});

const StatusInput = Schema.Struct({
  paused: opt(Schema.Boolean),
  lastTick: opt(Schema.Struct({ at: opt(Schema.String) })),
  stepsToday: opt(Schema.Number),
  stepsTotal: opt(Schema.Number),
  lanes: opt(Schema.Array(Schema.Unknown)),
  tickets: opt(Schema.Array(Schema.Unknown)),
  triage: opt(Schema.Struct({ sessions: opt(Schema.Array(Schema.Unknown)) })),
});

const decodeSession = Schema.decodeUnknownOption(SessionInput);
const decodeLane = Schema.decodeUnknownOption(LaneInput);
const decodeTicket = Schema.decodeUnknownOption(TicketInput);
const decodeStatus = Schema.decodeUnknownOption(StatusInput);

const mapSessions = (raw: ReadonlyArray<unknown> | null | undefined): AutopilotLane["sessions"] =>
  (raw ?? []).flatMap((entry) => {
    const session = decodeSession(entry);
    return Option.isSome(session)
      ? [
          {
            id: session.value.id,
            name: session.value.name ?? "",
            state: session.value.state ?? "",
            active: session.value.active ?? false,
          },
        ]
      : [];
  });

export interface ParsedAutopilotStatus {
  readonly paused: boolean;
  readonly lastTickAt: Utc | null;
  readonly stepsToday: number;
  readonly stepsTotal: number;
  readonly lanes: AutopilotLane[];
  readonly tickets: AutopilotTicket[];
}

export function parseAutopilotStatus(json: unknown): ParsedAutopilotStatus {
  const decoded = decodeStatus(json);
  if (Option.isNone(decoded)) {
    return {
      paused: false,
      lastTickAt: null,
      stepsToday: 0,
      stepsTotal: 0,
      lanes: [],
      tickets: [],
    };
  }
  const status = decoded.value;

  const lanes: AutopilotLane[] = (status.lanes ?? []).flatMap((entry) => {
    const lane = decodeLane(entry);
    return Option.isSome(lane)
      ? [
          {
            worker: `w${lane.value.worker}`,
            branch: lane.value.branch ?? "",
            busy: lane.value.busy ?? false,
            dirty: lane.value.dirty ?? false,
            ticketFb: lane.value.owner ?? null,
            sessions: mapSessions(lane.value.sessions),
          },
        ]
      : [];
  });

  if (status.triage) {
    const sessions = mapSessions(status.triage.sessions);
    lanes.push({
      worker: "triage",
      branch: "",
      busy: sessions.some((session) => session.active),
      dirty: false,
      ticketFb: null,
      sessions,
    });
  }

  const tickets: AutopilotTicket[] = (status.tickets ?? []).flatMap((entry) => {
    const ticket = decodeTicket(entry);
    if (Option.isNone(ticket)) return [];
    const t = ticket.value;
    return [
      {
        fb: t.fb,
        title: t.title ?? "",
        phase: t.phase,
        worker: t.worker ?? null,
        prNumber: t.pr ?? null,
        prUrl: t.prURL ?? null,
        reviewVerdict: t.review?.verdict ?? null,
        reviewAfterPush: t.review?.afterPush ?? null,
        needsYou: t.needsYou ?? null,
        reason: t.reason ?? "",
        notionUrl: t.notionURL ?? null,
        lastStepAt: toUtc(t.lastStepAt),
      },
    ];
  });

  return {
    paused: status.paused ?? false,
    lastTickAt: toUtc(status.lastTick?.at),
    stepsToday: Math.max(0, Math.trunc(finiteOr(status.stepsToday, 0))),
    stepsTotal: Math.max(0, Math.trunc(finiteOr(status.stepsTotal, 0))),
    lanes,
    tickets,
  };
}

/**
 * `last-tick.json`, which the autopilot rewrites every tick: when the tick ran, and the rest of the
 * record as a string that changes only when what the tick decided changes.
 */
export function parseLastTick(json: unknown): { at: Utc | null; signature: string } | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const { at, ...rest } = json as Record<string, unknown>;
  const signature = JSON.stringify(
    Object.fromEntries(Object.entries(rest).toSorted(([a], [b]) => a.localeCompare(b))),
  );
  return { at: toUtc(at), signature };
}

const LeaseInput = Schema.Struct({
  id: Schema.String,
  owner: opt(Schema.String),
  purpose: opt(Schema.String),
  remaining_seconds: opt(Schema.Number),
  expires: opt(Schema.Number),
  created: opt(Schema.Number),
});

const PoolResourceInput = Schema.Struct({
  resource: Schema.Struct({ id: Schema.String, node: opt(Schema.String) }),
  state: Schema.String,
  online: opt(Schema.Boolean),
  healthy: opt(Schema.Boolean),
  detail: opt(Schema.String),
  lease: opt(Schema.Unknown),
});

const PoolInput = Schema.Struct({
  resources: opt(Schema.Array(Schema.Unknown)),
  queue: opt(Schema.Array(Schema.Unknown)),
  generated_at: opt(Schema.Number),
});

const decodeLease = Schema.decodeUnknownOption(LeaseInput);
const decodePoolResource = Schema.decodeUnknownOption(PoolResourceInput);
const decodePool = Schema.decodeUnknownOption(PoolInput);

export function parsePoolStatus(json: unknown): { resources: PoolResource[]; queueLength: number } {
  const decoded = decodePool(json);
  if (Option.isNone(decoded)) return { resources: [], queueLength: 0 };
  const generatedAt = decoded.value.generated_at ?? null;

  const resources = (decoded.value.resources ?? []).flatMap((entry): PoolResource[] => {
    const row = decodePoolResource(entry);
    if (Option.isNone(row)) return [];
    const leaseRow = row.value.lease == null ? Option.none() : decodeLease(row.value.lease);
    const lease = Option.isSome(leaseRow)
      ? (() => {
          const l = leaseRow.value;
          const remaining =
            l.remaining_seconds ??
            (l.expires != null && generatedAt != null ? Math.max(0, l.expires - generatedAt) : 0);
          return {
            id: l.id,
            owner: l.owner ?? "",
            purpose: l.purpose ?? "",
            remainingSeconds: remaining,
            createdAt: toUtc(l.created != null ? l.created * 1000 : null) ?? DateTime.makeUnsafe(0),
          };
        })()
      : null;
    return [
      {
        id: row.value.resource.id,
        node: row.value.resource.node ?? "",
        state: row.value.state,
        online: row.value.online ?? false,
        healthy: row.value.healthy ?? false,
        detail: row.value.detail ?? "",
        lease,
      },
    ];
  });

  return { resources, queueLength: decoded.value.queue?.length ?? 0 };
}

const ManifestInput = Schema.Struct({
  id: opt(Schema.String),
  branch: Schema.String,
  host: opt(Schema.String),
  builtAt: Schema.String,
  bundleID: opt(Schema.String),
  app: opt(Schema.String),
  tickets: opt(Schema.Array(Schema.Struct({ id: Schema.String }))),
  web: opt(Schema.Struct({ url: opt(Schema.String) })),
});

const decodeManifest = Schema.decodeUnknownOption(ManifestInput);

const ticketNumber = (id: string | undefined): number | null => {
  const match = id ? /^FB-(\d+)$/i.exec(id) : null;
  return match ? Number(match[1]) : null;
};

export function parseBuildManifest(json: unknown, dirName: string): AutopilotBuild | null {
  const decoded = decodeManifest(json);
  if (Option.isNone(decoded)) return null;
  const m = decoded.value;
  const createdAt = toUtc(m.builtAt);
  if (createdAt === null) return null;
  const kind = m.bundleID === "web" || m.web ? "web" : "mac";
  const appPath = m.app ?? "";
  const appName =
    kind === "web" ? "web" : (appPath.split("/").pop() ?? "").replace(/\.app$/i, "") || "app";
  return {
    id: m.id && m.id.length > 0 ? m.id : dirName,
    branch: m.branch,
    kind,
    app: appName,
    createdAt,
    host: m.host ?? null,
    fb: ticketNumber(m.tickets?.[0]?.id),
    webUrl: kind === "web" ? (m.web?.url ?? null) : null,
    running: false,
  };
}

const FlowResultInput = Schema.Struct({
  id: opt(Schema.String),
  ticket: opt(Schema.String),
  createdAt: opt(Schema.String),
  status: Schema.String,
  runs: opt(
    Schema.Array(
      Schema.Struct({
        platform: opt(Schema.String),
        flows: opt(
          Schema.Array(
            Schema.Struct({
              status: opt(Schema.String),
              steps: opt(
                Schema.Array(
                  Schema.Struct({ status: opt(Schema.String), instruction: opt(Schema.String) }),
                ),
              ),
            }),
          ),
        ),
      }),
    ),
  ),
});

const decodeFlowResult = Schema.decodeUnknownOption(FlowResultInput);

export function parseFlowResult(json: unknown, id: string): AutopilotCheck | null {
  const decoded = decodeFlowResult(json);
  if (Option.isNone(decoded)) return null;
  const r = decoded.value;
  const runs = r.runs ?? [];
  const platforms = [...new Set(runs.flatMap((run) => (run.platform ? [run.platform] : [])))];
  let failedStep: string | null = null;
  for (const run of runs) {
    for (const flow of run.flows ?? []) {
      for (const step of flow.steps ?? []) {
        if (failedStep === null && step.status === "failed" && step.instruction) {
          failedStep = step.instruction;
        }
      }
    }
  }
  return {
    id: r.id && r.id.length > 0 ? r.id : id,
    fb: ticketNumber(r.ticket ?? undefined),
    ok: r.status === "passed",
    platform: platforms.join(" + "),
    finishedAt: toUtc(r.createdAt),
    failedStep,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DISK_LINE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d+) GiB free(?: -> (\d+))?/;

/** One reading per line of the last 24 h. The log is written in local time. Partial or garbage lines are skipped. */
export function parseDiskWatchLog(text: string, now: Date): HostHealth["diskHistory"] {
  const cutoff = now.getTime() - DAY_MS;
  const points: Array<HostHealth["diskHistory"][number]> = [];
  for (const line of text.split("\n")) {
    const match = DISK_LINE.exec(line);
    if (!match) continue;
    const [, y, mo, d, h, mi, s, before, after] = match;
    // @effect-diagnostics-next-line globalDate:off
    const when = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    const at = toUtc(when.getTime());
    if (at === null || when.getTime() < cutoff) continue;
    points.push({
      at,
      freeGiB: Number(after ?? before),
      alert: line.includes("ALERT"),
    });
  }
  return points;
}

/** `sysctl vm.swapusage`: `total = 13312.00M  used = 12500.94M  free = ...`. */
export function parseSwapUsage(text: string): { usedMiB: number; totalMiB: number } | null {
  const total = /total = ([\d.]+)M/.exec(text);
  const used = /used = ([\d.]+)M/.exec(text);
  if (!total || !used) return null;
  const totalMiB = Number(total[1]);
  const usedMiB = Number(used[1]);
  return Number.isFinite(totalMiB) && Number.isFinite(usedMiB) ? { usedMiB, totalMiB } : null;
}

/** `df -k <path>` output: the first data row's Available column (1024-byte blocks), in GiB. */
export function parseDfFreeGiB(text: string): number | null {
  const row = text.split("\n").filter((line) => line.trim().length > 0)[1];
  if (!row) return null;
  const available = Number(row.trim().split(/\s+/)[3]);
  return Number.isFinite(available) ? available / (1024 * 1024) : null;
}
