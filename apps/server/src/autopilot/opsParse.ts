/**
 * Pure, total parsers for the operations cards around the autopilot: the daily release, Fly deploys,
 * the nightly full-suite run, open pull requests and their AI reviews, the Studio's memory, and the
 * autopilot doctor's watchdog. As in `parse.ts`, nothing throws: bad input yields an empty value or
 * `null`, and unknown keys are ignored. Free text that reaches the screen goes through `redact`.
 */
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type {
  AutopilotDaily,
  AutopilotDailyStep,
  AutopilotDoctor,
  AutopilotFlyApp,
  AutopilotNightly,
  AutopilotPullRequest,
  AutopilotReviewer,
  AutopilotWebDeploy,
  HostMemoryProcess,
  HostMemoryReading,
} from "@t3tools/contracts/autopilot";

type Utc = DateTime.Utc;

const opt = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const toUtc = (value: unknown): Utc | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.toUtc(parsed.value) : null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const TEXT_MAX_LENGTH = 4000;
const LOG_LINE_MAX_LENGTH = 500;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const SECRET_ASSIGNMENT =
  /\b((?:[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY))|token|secret|password|api[_-]?key)(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const KNOWN_TOKENS =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|FlyV1 [A-Za-z0-9_,+/=-]{20,})/g;
// Terminal colour and cursor codes in logs.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * Text from a log or a status file, safe to put on screen: no e-mail addresses, nothing that looks
 * like a token, password or key, and no terminal escape codes.
 */
export function redact(text: string): string {
  return text
    .replace(ANSI, "")
    .replace(KNOWN_TOKENS, "[redacted]")
    .replace(BEARER, "$1 [redacted]")
    .replace(SECRET_ASSIGNMENT, "$1$2[redacted]")
    .replace(EMAIL, "[email]");
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const screenText = (text: string) => clip(redact(text).trim(), TEXT_MAX_LENGTH);

// ── Daily release ──────────────────────────────────────────────────────────────────────────────

/** The steps the daily always reports, in the order the card lists them. */
const DAILY_STEPS = ["result", "appStore", "testFlight", "web"];
const DAILY_OK = new Set([
  "published",
  "deployed",
  "uploaded",
  "ok",
  "passed",
  "success",
  "succeeded",
  "done",
]);
const DAILY_FAILED = new Set(["failed", "failure", "error", "errored"]);
const DAILY_NEUTRAL = new Set(["skipped", "held", "pending", "running", "none", "unchanged"]);
const STATUS_TEXT = /^\s*([A-Za-z][\w-]*)\s*(?::\s*([\s\S]*))?$/;

const dailyStep = (id: string, value: unknown, known: boolean): AutopilotDailyStep | null => {
  // A step may one day be an object; read its status and message the same way.
  const text = isRecord(value)
    ? [value.status ?? value.result, value.message ?? value.error]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .join(": ")
    : typeof value === "string"
      ? value
      : null;
  if (text === null || text.trim().length === 0) return null;
  const match = STATUS_TEXT.exec(text);
  const word = match?.[1]?.toLowerCase() ?? "";
  const recognised = DAILY_OK.has(word) || DAILY_FAILED.has(word) || DAILY_NEUTRAL.has(word);
  // An unknown key counts as a step only when it reads like one, so `notes: "llm"` stays out.
  if (!known && !recognised) return null;
  const message = match ? (match[2] ?? null) : text;
  return {
    id,
    status: match ? word : "unknown",
    ok: DAILY_OK.has(word) ? true : DAILY_FAILED.has(word) ? false : null,
    message: message === null || message.trim().length === 0 ? null : screenText(message),
  };
};

/** `~/.storyforge-daily/last-run.json`; its keys vary from run to run. */
export function parseDailyLastRun(
  json: unknown,
  scheduledAt: Utc | null,
  logModifiedAt: Utc | null,
): AutopilotDaily | null {
  if (!isRecord(json)) return null;
  const known = DAILY_STEPS.flatMap((id) => {
    const step = dailyStep(id, json[id], true);
    return step === null ? [] : [step];
  });
  const extra = Object.keys(json)
    .filter((key) => !DAILY_STEPS.includes(key) && !["version", "head", "at"].includes(key))
    .toSorted()
    .flatMap((key) => {
      const step = dailyStep(key, json[key], false);
      return step === null ? [] : [step];
    });
  const text = (value: unknown) =>
    typeof value === "string" && value.trim().length > 0 ? clip(redact(value.trim()), 200) : null;
  return {
    at: toUtc(json.at),
    version: text(json.version),
    head: text(json.head),
    steps: [...known, ...extra],
    scheduledAt,
    logModifiedAt,
  };
}

const DAILY_START_HOUR = 5;
const DAILY_START_MINUTE = 30;

/** The daily's most recent start time at or before `now`: 05:30 on the server's clock. */
export function dailyScheduledAt(now: Date): Date {
  // oxlint-disable-next-line effecttsgo/global-date -- the daily's schedule is in the server's local time
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    DAILY_START_HOUR,
    DAILY_START_MINUTE,
  );
  if (today.getTime() <= now.getTime()) return today;
  // oxlint-disable-next-line effecttsgo/global-date -- the daily's schedule is in the server's local time
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
    DAILY_START_HOUR,
    DAILY_START_MINUTE,
  );
}

/** The last `count` lines of a log, each shortened and redacted for the screen. */
export function logTail(text: string, count: number): string[] {
  const lines = text.split("\n");
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  return lines
    .slice(-count)
    .map((line) => clip(redact(line.replace(/\r$/, "")), LOG_LINE_MAX_LENGTH));
}

// ── Deploys ────────────────────────────────────────────────────────────────────────────────────

const FlyAppInput = Schema.Struct({
  Name: opt(Schema.String),
  ID: opt(Schema.String),
  Status: opt(Schema.String),
  CurrentRelease: opt(Schema.Struct({ CreatedAt: opt(Schema.String) })),
});
const decodeFlyApp = Schema.decodeUnknownOption(FlyAppInput);

/** `fly apps list --json`. Fly writes `0001-01-01…` for a time it does not have. */
export function parseFlyApps(json: unknown): AutopilotFlyApp[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((entry) => {
    const app = decodeFlyApp(entry);
    if (Option.isNone(app)) return [];
    const name = app.value.Name || app.value.ID;
    if (!name) return [];
    const createdAt = app.value.CurrentRelease?.CreatedAt ?? null;
    const deployedAt =
      createdAt === null || createdAt.startsWith("0001-") ? null : toUtc(createdAt);
    return [{ name, status: (app.value.Status ?? "").toLowerCase(), deployedAt }];
  });
}

const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;

/** `~/.storyforge-daily/web-deploy.json`: `{"deployed": "<sha>", "at": "…"}`. */
export function parseWebDeploy(json: unknown): Omit<AutopilotWebDeploy, "behind"> | null {
  if (!isRecord(json)) return null;
  const sha = typeof json.deployed === "string" ? json.deployed.trim() : "";
  if (!COMMIT_SHA.test(sha)) return null;
  return { sha: sha.toLowerCase(), at: toUtc(json.at) };
}

/** `git rev-list --count`: one number. */
export function parseCount(text: string): number | null {
  const value = Number(text.trim());
  return text.trim().length > 0 && Number.isInteger(value) && value >= 0 ? value : null;
}

// ── Nightly ────────────────────────────────────────────────────────────────────────────────────

const NightlyInput = Schema.Struct({
  date: opt(Schema.String),
  sha: opt(Schema.String),
  green: opt(Schema.Boolean),
  failures: opt(Schema.Array(Schema.Unknown)),
  breaks: opt(Schema.Array(Schema.Unknown)),
});
const NightlyFailureInput = Schema.Struct({
  id: opt(Schema.String),
  module: opt(Schema.String),
  message: opt(Schema.String),
  alone: opt(Schema.String),
});
const NightlyBreakInput = Schema.Struct({
  failures: opt(Schema.Array(Schema.String)),
  culprit: opt(Schema.String),
  subject: opt(Schema.String),
  pr: opt(Schema.Number),
  note: opt(Schema.String),
});
const decodeNightly = Schema.decodeUnknownOption(NightlyInput);
const decodeNightlyFailure = Schema.decodeUnknownOption(NightlyFailureInput);
const decodeNightlyBreak = Schema.decodeUnknownOption(NightlyBreakInput);

/** The nightly folders, newest first: only `YYYY-MM-DD` names count. */
export function nightlyFolders(entries: ReadonlyArray<string>): string[] {
  return entries
    .filter((entry) => /^\d{4}-\d{2}-\d{2}$/.test(entry))
    .toSorted()
    .toReversed();
}

/** `~/.storyforge-autopilot/nightly/<date>/report.json`; `finishedAt` is the file's time. */
export function parseNightlyReport(
  json: unknown,
  folder: string,
  finishedAt: Utc | null,
): AutopilotNightly | null {
  const decoded = decodeNightly(json);
  if (Option.isNone(decoded)) return null;
  const report = decoded.value;
  const failures = (report.failures ?? []).flatMap((entry, index) => {
    const failure = decodeNightlyFailure(entry);
    if (Option.isNone(failure)) return [];
    const f = failure.value;
    return [
      {
        id: f.id || `failure-${index + 1}`,
        module: f.module ?? "",
        message: screenText(f.message ?? ""),
        alone: f.alone ?? "",
      },
    ];
  });
  const breaks = (report.breaks ?? []).flatMap((entry) => {
    const item = decodeNightlyBreak(entry);
    if (Option.isNone(item)) return [];
    const b = item.value;
    const pr = b.pr != null && Number.isInteger(b.pr) && b.pr > 0 ? b.pr : null;
    return [
      {
        failures: [...(b.failures ?? [])],
        culprit: b.culprit ?? "",
        subject: screenText(b.subject ?? ""),
        pr,
        note: screenText(b.note ?? ""),
      },
    ];
  });
  return {
    date: report.date || folder,
    sha: report.sha ?? "",
    green: report.green ?? failures.length === 0,
    finishedAt,
    failures,
    breaks,
  };
}

// ── Pull requests ──────────────────────────────────────────────────────────────────────────────

const VERDICTS = [
  ["🟢", "green"],
  ["🟡", "yellow"],
  ["🔴", "red"],
] as const;

/**
 * The verdict of an AI review: the first 🟢, 🟡 or 🔴 in it. When the review has a "Verdict"
 * heading, the first one after it, so an emoji quoted earlier in the review does not count.
 */
export function reviewVerdict(body: string): AutopilotPullRequest["verdict"] {
  const heading = /^#+\s*(?:\d+\.\s*)?Verdict\b/im.exec(body);
  const firstIn = (text: string) => {
    let best: { index: number; verdict: AutopilotPullRequest["verdict"] } | null = null;
    for (const [emoji, verdict] of VERDICTS) {
      const index = text.indexOf(emoji);
      if (index !== -1 && (best === null || index < best.index)) best = { index, verdict };
    }
    return best?.verdict ?? null;
  };
  return (heading === null ? null : firstIn(body.slice(heading.index))) ?? firstIn(body);
}

const PullInput = Schema.Struct({
  number: Schema.Number,
  title: opt(Schema.String),
  headRefName: opt(Schema.String),
  isDraft: opt(Schema.Boolean),
  url: opt(Schema.String),
  commits: opt(Schema.Array(Schema.Struct({ committedDate: opt(Schema.String) }))),
  reviews: opt(
    Schema.Array(Schema.Struct({ body: opt(Schema.String), submittedAt: opt(Schema.String) })),
  ),
});
const decodePull = Schema.decodeUnknownOption(PullInput);

const newest = (values: ReadonlyArray<Utc | null>): Utc | null =>
  values.reduce<Utc | null>(
    (best, value) =>
      value !== null &&
      (best === null || DateTime.toEpochMillis(value) > DateTime.toEpochMillis(best))
        ? value
        : best,
    null,
  );

/**
 * `gh pr list --json number,title,headRefName,headRefOid,isDraft,url,commits,reviews`. Only dates,
 * titles and verdicts are kept: commit authors (and their e-mail) and review text stay behind.
 */
export function parsePullRequests(json: unknown): AutopilotPullRequest[] {
  if (!Array.isArray(json)) return [];
  return json
    .flatMap((entry) => {
      const pull = decodePull(entry);
      if (Option.isNone(pull)) return [];
      const p = pull.value;
      if (!Number.isInteger(p.number) || p.number <= 0) return [];
      let reviewedAt: Utc | null = null;
      let verdict: AutopilotPullRequest["verdict"] = null;
      for (const review of p.reviews ?? []) {
        const at = toUtc(review.submittedAt);
        const reviewVerdictValue = reviewVerdict(review.body ?? "");
        // The newest review that gives a verdict; a plain comment does not replace it.
        if (reviewVerdictValue === null || at === null) continue;
        if (
          reviewedAt === null ||
          DateTime.toEpochMillis(at) >= DateTime.toEpochMillis(reviewedAt)
        ) {
          reviewedAt = at;
          verdict = reviewVerdictValue;
        }
      }
      return [
        {
          number: p.number,
          title: p.title ?? "",
          branch: p.headRefName ?? "",
          url: p.url ?? "",
          draft: p.isDraft ?? false,
          verdict,
          reviewedAt,
          pushedAt: newest((p.commits ?? []).map((commit) => toUtc(commit.committedDate))),
        },
      ];
    })
    .toSorted((a, b) => b.number - a.number);
}

/** `launchctl print gui/<uid>/<label>`: the job's state and last exit code. */
export function parseLaunchctlPrint(
  text: string,
): Pick<AutopilotReviewer, "state" | "lastExitCode"> {
  // The job's own keys are indented by one tab; deeper ones belong to nested blocks.
  const state = /^\tstate = (.+)$/m.exec(text)?.[1]?.trim() ?? null;
  const exit = /^\tlast exit code = (-?\d+)/m.exec(text)?.[1];
  return { state, lastExitCode: exit === undefined ? null : Number(exit) };
}

// ── Memory ─────────────────────────────────────────────────────────────────────────────────────

const UNIT: Record<string, number> = {
  B: 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4,
};

const bytesOf = (value: string, unit: string | undefined) => {
  const amount = Number(value);
  const scale = UNIT[(unit ?? "B").toUpperCase()];
  return Number.isFinite(amount) && scale !== undefined ? amount * scale : null;
};

/** `sysctl -n hw.memsize`: bytes. */
export function parseMemsize(text: string): number | null {
  const value = Number(text.trim());
  return text.trim().length > 0 && Number.isFinite(value) && value > 0 ? value : null;
}

/** `vm_stat`: the bytes the compressor occupies. */
export function parseVmStatCompressor(text: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(text)?.[1];
  const pages = /Pages occupied by compressor:\s+(\d+)/.exec(text)?.[1];
  if (pageSize === undefined || pages === undefined) return null;
  return Number(pages) * Number(pageSize);
}

/** `memory_pressure -Q`: the system-wide free percentage. */
export function parseMemoryPressureFree(text: string): number | null {
  const value = /memory free percentage:\s*(\d+(?:\.\d+)?)%/i.exec(text)?.[1];
  return value === undefined ? null : Number(value);
}

export interface TopMemoryRow {
  readonly pid: number;
  readonly bytes: number;
  /** As `top` shows it, cut to 16 characters. */
  readonly command: string;
}

/** `top -l 1 -o mem -n <n> -stats pid,mem,command`: the rows under the `PID MEM COMMAND` header. */
export function parseTopMemory(text: string): TopMemoryRow[] {
  const lines = text.split("\n");
  const header = lines.findIndex((line) => /^\s*PID\s+MEM\s+COMMAND/.test(line));
  if (header === -1) return [];
  return lines.slice(header + 1).flatMap((line) => {
    const match = /^\s*(\d+)\s+([\d.]+)([BKMGT])?[+-]?\s+(.+?)\s*$/.exec(line);
    if (!match) return [];
    const bytes = bytesOf(match[2]!, match[3]);
    return bytes === null ? [] : [{ pid: Number(match[1]), bytes, command: match[4]! }];
  });
}

/** `ps` elapsed time, `[[dd-]hh:]mm:ss`, in seconds. */
export function parseElapsed(text: string): number | null {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds)
  );
}

export interface PsRow {
  readonly pid: number;
  readonly elapsedSeconds: number;
  /** The rest of the line: `comm` or `args`, as the `ps` call asked. */
  readonly text: string;
}

/** `ps -o pid=,etime=,<comm or args>=`. */
export function parsePs(text: string): PsRow[] {
  return text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match) return [];
    const elapsedSeconds = parseElapsed(match[2]!);
    return elapsedSeconds === null
      ? []
      : [{ pid: Number(match[1]), elapsedSeconds, text: match[3]! }];
  });
}

const VM_PROCESS = /com\.apple\.Virtualization\.VirtualMachine|^com\.apple\.Virtua/;
const TART_RUN = /(?:^|\/)tart run\s+(?:--\S+\s+)*([^\s-][^\s]*)/;
const DOCKER_VM = /com\.docker\.(?:virtualization|krun|hyperkit)\b/;
/** A VM's XPC process starts within this many seconds of the tart or Docker process that asked for it. */
const VM_START_SLACK_SECONDS = 30;

/**
 * Names the biggest processes. A virtual machine runs as Apple's `VirtualMachine` XPC service, whose
 * parent is launchd, so it is matched to the `tart run <name>` or Docker process that started at
 * the same moment: "Tart VM <name>" or "Docker VM".
 */
export function nameMemoryProcesses(
  top: ReadonlyArray<TopMemoryRow>,
  names: ReadonlyArray<PsRow>,
  commands: ReadonlyArray<PsRow>,
  limit: number,
): HostMemoryProcess[] {
  const byPid = new Map(names.map((row) => [row.pid, row]));
  const owners = commands.flatMap((row) => {
    const tart = TART_RUN.exec(row.text);
    if (tart) return [{ elapsed: row.elapsedSeconds, name: `Tart VM ${tart[1]}` }];
    return DOCKER_VM.test(row.text) ? [{ elapsed: row.elapsedSeconds, name: "Docker VM" }] : [];
  });
  return top.slice(0, limit).map((row) => {
    const ps = byPid.get(row.pid);
    const full = ps?.text ?? row.command;
    const base = full.split("/").pop() || full;
    if (VM_PROCESS.test(full) || VM_PROCESS.test(row.command)) {
      const elapsed = ps?.elapsedSeconds;
      const owner =
        elapsed === undefined
          ? null
          : (owners
              .map((candidate) => ({ ...candidate, gap: Math.abs(candidate.elapsed - elapsed) }))
              .filter((candidate) => candidate.gap <= VM_START_SLACK_SECONDS)
              .toSorted((a, b) => a.gap - b.gap)[0] ?? null);
      return { pid: row.pid, name: owner?.name ?? "Virtual machine", bytes: row.bytes };
    }
    return { pid: row.pid, name: redact(base), bytes: row.bytes };
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MEMORY_BUCKET_MS = 10 * 60 * 1000;
const MEM_LINE =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) free=(\d+(?:\.\d+)?)%(?:.*?\bcompressor=([\d.]+)([KMGT])?)?/;

/**
 * The memory sampler's log over the last 24 h, in local time, one reading per 10 minutes: the
 * lowest free percentage and the largest compressor in each. Lines that are not a sample (the
 * process lists after a low-memory sample) are skipped.
 */
export function parseMemSamplerLog(text: string, now: Date): HostMemoryReading[] {
  const cutoff = now.getTime() - DAY_MS;
  const buckets = new Map<number, { free: number; compressor: number | null }>();
  for (const line of text.split("\n")) {
    const match = MEM_LINE.exec(line);
    if (!match) continue;
    const [, y, mo, d, h, mi, s, free, compressor, unit] = match;
    // oxlint-disable-next-line effecttsgo/global-date -- the sampler writes local time
    const when = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    const time = when.getTime();
    if (!Number.isFinite(time) || time < cutoff || time > now.getTime()) continue;
    const bucket = Math.floor(time / MEMORY_BUCKET_MS) * MEMORY_BUCKET_MS;
    const compressorGiB =
      compressor === undefined ? null : (bytesOf(compressor, unit ?? "G") ?? 0) / UNIT.G!;
    const current = buckets.get(bucket);
    buckets.set(bucket, {
      free: Math.min(current?.free ?? Infinity, Number(free)),
      compressor:
        compressorGiB === null
          ? (current?.compressor ?? null)
          : Math.max(current?.compressor ?? 0, compressorGiB),
    });
  }
  return [...buckets.entries()]
    .toSorted(([a], [b]) => a - b)
    .flatMap(([bucket, reading]) => {
      const at = toUtc(bucket);
      return at === null
        ? []
        : [{ at, freePercent: reading.free, compressorGiB: reading.compressor }];
    });
}

// ── Doctor ─────────────────────────────────────────────────────────────────────────────────────

const DoctorInput = Schema.Struct({
  at: opt(Schema.Number),
  started: opt(Schema.Number),
  alerts: opt(Schema.Array(Schema.Unknown)),
  summary: opt(Schema.String),
});
const decodeDoctor = Schema.decodeUnknownOption(DoctorInput);

const fromEpochSeconds = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? null : toUtc(Math.round(value * 1000));

/** `watchdog-last.json`: `{"at": <epoch s>, "started": <epoch s>, "alerts": [...], "summary": "…"}`. */
export function parseDoctorLast(json: unknown): Omit<AutopilotDoctor, "waitingOnYou"> | null {
  const decoded = decodeDoctor(json);
  if (Option.isNone(decoded)) return null;
  const d = decoded.value;
  return {
    checkedAt: fromEpochSeconds(d.at),
    startedAt: fromEpochSeconds(d.started),
    alerts: (d.alerts ?? []).flatMap((alert) =>
      typeof alert === "string" && alert.trim().length > 0 ? [screenText(alert)] : [],
    ),
    summary: screenText(d.summary ?? ""),
  };
}

/** The doctor's handoff: what is under `## Waiting on the user`, up to the next `## ` heading. */
export function waitingOnUser(markdown: string): string | null {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => /^##\s+Waiting on the user\s*$/i.test(line));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  return screenText((end === -1 ? rest : rest.slice(0, end)).join("\n"));
}
