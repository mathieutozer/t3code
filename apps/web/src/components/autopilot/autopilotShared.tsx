import {
  autopilotFailureDetail,
  autopilotTimeAge,
  leaseHeldFor,
  leaseTimeLeft,
} from "@t3tools/client-runtime/autopilot/viewModel";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AutopilotSectionStatus, EnvironmentId, PoolLease } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg, T, useGT, Var } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { getActiveLocale, m } from "../../i18n/messages";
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
  return (value) => {
    if (value === null) return null;
    const age = autopilotTimeAge(value, DateTime.nowUnsafe());
    if (age === "today") return formatTime(value);
    return new Intl.DateTimeFormat(getActiveLocale(), {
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
