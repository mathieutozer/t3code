import {
  autopilotFailureDetail,
  autopilotTimeAge,
  leaseHeldFor,
  leaseTimeLeft,
  timeSince,
} from "@t3tools/client-runtime/autopilot/viewModel";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AutopilotSectionStatus, PoolLease } from "@t3tools/contracts/autopilot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatShortTimestamp } from "../../timestampFormat";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { toastManager } from "../ui/toast";

/** A ticket's id as the autopilot and Notion show it. */
export const ticketLabel = (fb: number) => `FB-${fb}`;

/** Formats an autopilot time as a short time of day in the user's 12/24-hour setting. */
export function useAutopilotTime(): (value: DateTime.Utc | null) => string | null {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (value) =>
    value === null ? null : formatShortTimestamp(DateTime.formatIso(value), timestampFormat);
}

/**
 * Like `useAutopilotTime`, but adds the date to anything not from today: a weekday within the last
 * week, otherwise month and day (for example "Dec 8, 12:45 AM").
 */
export function useAutopilotDateTime(): (value: DateTime.Utc | null) => string | null {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const formatTime = useAutopilotTime();
  const locale = useLocale();
  return (value) => {
    if (value === null) return null;
    const age = autopilotTimeAge(value, DateTime.nowUnsafe());
    if (age === "today") return formatTime(value);
    return new Intl.DateTimeFormat(locale, {
      ...(age === "this-week" ? { weekday: "short" } : { month: "short", day: "numeric" }),
      hour: "numeric",
      minute: "2-digit",
      ...(timestampFormat === "locale" ? {} : { hour12: timestampFormat === "12-hour" }),
    }).format(DateTime.toEpochMillis(value));
  };
}

/** A lease's time left, as "26 min left" or "1 h 5 min left". */
export function useLeaseTimeLeft(): (lease: PoolLease) => string {
  const gt = useGT();
  return (lease) => {
    const { hours, minutes } = leaseTimeLeft(lease);
    return hours === 0 ? gt`${{ minutes }} min left` : gt`${{ hours }} h ${{ minutes }} min left`;
  };
}

/** How long a lease has been held at `now`, as "4 min" or "1 h 5 min"; under a minute is "<1 min". */
export function useLeaseHeldTime(): (lease: PoolLease, now: DateTime.Utc) => string {
  const gt = useGT();
  return (lease, now) => {
    const { hours, minutes } = leaseHeldFor(lease, now);
    if (hours === 0 && minutes === 0) {
      return gt({ context: "how long a build resource has been held: under a minute" })`<1 min`;
    }
    return hours === 0
      ? gt({ context: "how long a build resource has been held" })`${{ minutes }} min`
      : gt({
          context: "how long a build resource has been held",
        })`${{ hours }} h ${{ minutes }} min`;
  };
}

/**
 * Runs an autopilot command, at most once at a time per key: a double press while the first is
 * pending is ignored, and the button reads `isPending` to show it.
 */
export function useAutopilotCommand<I>(
  command: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: I },
    unknown,
    unknown
  >,
  environmentId: EnvironmentId | null,
) {
  const run = useAtomCommand(command, { reportFailure: false });
  const m = useMessages();
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const update = () => setPending(new Set(inFlight.current));
  const start = async (key: string, input: I) => {
    if (environmentId === null || inFlight.current.has(key)) return;
    inFlight.current.add(key);
    update();
    // `.finally` rather than try/finally (React Compiler cannot compile a try without a catch); the
    // async wrapper runs `run` at once, and turns a synchronous throw into a rejection that also resets the key.
    const result = await (async () => run({ environmentId, input }))().finally(() => {
      inFlight.current.delete(key);
      update();
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      // The server's detail says what went wrong; the title already says the action failed.
      const description = autopilotFailureDetail(failure) ?? m(msg("Try again."));
      toastManager.add({
        type: "error",
        title: m(msg("Autopilot action failed")),
        description,
      });
    }
  };
  return { start, isPending: (key: string) => pending.has(key) };
}

/** Shown above a section whose source failed: its data is the last good copy. */
export function StaleNotice({ section }: { readonly section: AutopilotSectionStatus }) {
  const gt = useGT();
  const formatTime = useAutopilotTime();
  if (!section.stale) return null;
  const updated = formatTime(section.updatedAt);
  return (
    <Alert variant="warning" size="compact">
      <TriangleAlertIcon />
      <AlertTitle>
        <T>This may be out of date</T>
      </AlertTitle>
      <AlertDescription>
        <span className="font-mono">{section.error ?? gt`The autopilot did not answer.`}</span>
        {updated === null ? null : (
          <span>
            <T>
              Last updated <Var>{updated}</Var>.
            </T>
          </span>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** A section heading with an optional muted count or summary after it. */
export function SectionHeading({
  id,
  children,
  aside,
}: {
  readonly id: string;
  readonly children: ReactNode;
  readonly aside?: ReactNode;
}) {
  return (
    <h2 id={id} className="flex items-baseline gap-2 font-semibold text-sm text-foreground">
      {children}
      {aside === undefined ? null : (
        <span className="font-normal text-muted-foreground text-xs">{aside}</span>
      )}
    </h2>
  );
}

export const CARD_CLASS = "rounded-xl border border-border/60 bg-card/40 shadow-xs/5";

const NOW_TICK_MS = 30_000;

/** The current time, updated every 30 s, for ages and "has not run" checks. */
export function useAutopilotNow(): DateTime.Utc {
  const [now, setNow] = useState(() => DateTime.nowUnsafe());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer keeps the clock current while mounted
  useEffect(() => {
    const timer = setInterval(() => setNow(DateTime.nowUnsafe()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** How long ago something happened: "just now", "5 min ago", "3 h ago" or "2 d ago". */
export function useTimeAgo(): (at: DateTime.Utc | null, now: DateTime.Utc) => string | null {
  const gt = useGT();
  return (at, now) => {
    const since = timeSince(at, now);
    if (since === null) return null;
    const { value } = since;
    switch (since.unit) {
      case "minutes":
        return value === 0 ? gt`just now` : gt`${{ value }} min ago`;
      case "hours":
        return gt`${{ value }} h ago`;
      case "days":
        return gt`${{ value }} d ago`;
    }
  };
}

/**
 * A line of server text cut to its first line, with a toggle that shows the whole of it. Without
 * more than the summary to show, there is no toggle.
 */
export function ExpandableText({
  summary,
  full,
  className,
}: {
  readonly summary: string;
  readonly full: string | null;
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const expandable = full !== null && full.trim() !== summary.trim();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <div className="flex min-w-0 items-start gap-1.5">
        <span className="min-w-0 flex-1 break-words font-mono text-muted-foreground">
          {summary}
        </span>
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {open ? (
              <T context="collapses a message">Less</T>
            ) : (
              <T context="expands a message">More</T>
            )}
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 transition-transform", open && "rotate-180")}
            />
          </button>
        ) : null}
      </div>
      {expandable && open ? (
        <pre
          id={panelId}
          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 px-2.5 py-2 font-mono text-2xs leading-relaxed text-foreground/90"
        >
          {full}
        </pre>
      ) : null}
    </div>
  );
}
