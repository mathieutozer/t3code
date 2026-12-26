import {
  autopilotFailureDetail,
  autopilotTimeAge,
  timeSince,
  type NeedsYouItem,
} from "@t3tools/client-runtime/autopilot/viewModel";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AutopilotSectionStatus } from "@t3tools/contracts/autopilot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { T, useGT, useLocale, Var } from "gt-react-native";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { useAtomCommand } from "../../state/use-atom-command";

/** A ticket's id as the autopilot and Notion show it. */
export const ticketLabel = (fb: number) => `FB-${fb}`;

/** Formats an autopilot time as a short time of day in the app's language. */
export function useAutopilotTime(): (value: DateTime.Utc | null) => string | null {
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  return (value) => (value === null ? null : format.format(DateTime.toEpochMillis(value)));
}

/**
 * Like `useAutopilotTime`, but adds the date to anything not from today: a weekday within the last
 * week, otherwise month and day (for example "Dec 8, 12:45 AM").
 */
export function useAutopilotDateTime(): (value: DateTime.Utc | null) => string | null {
  const locale = useLocale();
  const formatTime = useAutopilotTime();
  return (value) => {
    if (value === null) return null;
    const age = autopilotTimeAge(value, DateTime.nowUnsafe());
    if (age === "today") return formatTime(value);
    return new Intl.DateTimeFormat(locale, {
      ...(age === "this-week" ? { weekday: "short" } : { month: "short", day: "numeric" }),
      hour: "numeric",
      minute: "2-digit",
    }).format(DateTime.toEpochMillis(value));
  };
}

/**
 * Runs an autopilot command at most once at a time per key: a double tap while the first is
 * pending is ignored, and the button reads `isPending` to show it. A failure opens an alert whose
 * body is the server's detail. Resolves true when the command succeeded.
 */
export function useAutopilotCommand<I>(
  command: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: I },
    unknown,
    unknown
  >,
  environmentId: EnvironmentId | null,
) {
  const gt = useGT();
  const run = useAtomCommand(command, { reportFailure: false });
  // Taken in the handler itself: a second tap can land before the pending state renders.
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const update = () => setPending(new Set(inFlight.current));
  const start = async (key: string, input: I): Promise<boolean> => {
    if (environmentId === null || inFlight.current.has(key)) return false;
    inFlight.current.add(key);
    update();
    // `.finally` rather than try/finally (React Compiler cannot compile a try without a catch); the
    // async wrapper runs `run` at once, and turns a synchronous throw into a rejection that also resets the key.
    const result = await (async () => run({ environmentId, input }))().finally(() => {
      inFlight.current.delete(key);
      update();
    });
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      // The server's detail says what went wrong; the title already says the action failed.
      Dialog.alert(gt`Autopilot action failed`, autopilotFailureDetail(failure) ?? gt`Try again.`);
    }
    return false;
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
    <View
      accessibilityRole="alert"
      className="flex-row gap-3 rounded-2xl border border-warning-border bg-warning p-4"
    >
      <SymbolView
        name="exclamationmark.triangle"
        size={16}
        tintColorClassName="accent-warning-foreground"
      />
      <View className="min-w-0 flex-1 gap-1">
        <Text className="font-t3-medium text-sm text-warning-foreground">
          <T>This may be out of date</T>
        </Text>
        <Text selectable className="font-mono text-xs text-foreground">
          {section.error ?? gt`The autopilot did not answer.`}
        </Text>
        {updated === null ? null : (
          <Text className="text-xs text-foreground-muted">
            <T>
              Last updated <Var>{updated}</Var>.
            </T>
          </Text>
        )}
      </View>
    </View>
  );
}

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

/** A grouped card with rows separated by hairlines, as the iOS lists draw them. */
export function Card(props: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <View
      className={cn(
        "overflow-hidden rounded-2xl border-continuous bg-grouped-card",
        props.className,
      )}
    >
      {props.children}
    </View>
  );
}

/** A section's heading with an optional muted summary after it. */
export function SectionTitle(props: { readonly children: ReactNode; readonly aside?: string }) {
  return (
    <View accessibilityRole="header" className="flex-row items-baseline gap-2 px-1">
      <Text className="font-t3-bold text-base text-foreground">{props.children}</Text>
      {props.aside === undefined ? null : (
        <Text className="text-sm text-foreground-muted">{props.aside}</Text>
      )}
    </View>
  );
}

export const KIND_TONE: Record<NeedsYouItem["kind"], string> = {
  held: "text-warning-foreground",
  blocked: "text-primary-text",
  "needs-input": "text-primary-text",
};

export function KindLabel({ kind }: { readonly kind: NeedsYouItem["kind"] }) {
  switch (kind) {
    case "held":
      return <T>Held · waiting for your test</T>;
    case "blocked":
      return <T>Session blocked on a prompt</T>;
    case "needs-input":
      return <T>Waiting for your input</T>;
  }
}

/** A ticket phase the autopilot reports; one it does not know shows as it is. */
export function PhaseLabel({ phase }: { readonly phase: string }) {
  switch (phase) {
    case "new":
      return <T context="ticket phase">New</T>;
    case "working":
      return <T context="ticket phase">Working</T>;
    case "held":
      return <T context="ticket phase">Held · waiting for your test</T>;
    case "landed":
      return <T context="ticket phase">Landed</T>;
    default:
      return <>{phase}</>;
  }
}

/** A session state the autopilot reports; one it does not know shows as it is. */
export function SessionStateLabel({ state }: { readonly state: string }) {
  switch (state) {
    case "blocked":
      return <T>Blocked on a prompt</T>;
    case "working":
      return <T context="agent session state">Working</T>;
    case "idle":
      return <T context="agent session state">Idle</T>;
    default:
      return <>{state}</>;
  }
}
