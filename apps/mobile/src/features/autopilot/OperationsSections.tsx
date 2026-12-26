import {
  dailyCard,
  deployRows,
  doctorCard,
  memoryBars,
  memorySummary,
  nightlyCard,
  pullRequestRows,
  reviewerHealth,
  type DailyStepRow,
  type MemoryBar,
  type PullRequestRow,
  type ResourceTileLevel,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import * as DateTime from "effect/DateTime";
import { Plural, T, useGT, useLocale, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import {
  Card,
  SectionTitle,
  StaleNotice,
  useAutopilotDateTime,
  useAutopilotNow,
  useAutopilotTime,
  useTimeAgo,
} from "./autopilotShared";

const LEVEL_TEXT: Record<ResourceTileLevel, string> = {
  ok: "text-foreground-muted",
  warning: "text-warning-foreground",
  alert: "text-danger-foreground",
};

const LEVEL_DOT: Record<ResourceTileLevel, string> = {
  ok: "bg-adaptive-emerald-600-400",
  warning: "bg-warning-foreground",
  alert: "bg-danger-foreground",
};

function useGiB() {
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return (gib: number) => format.format(gib);
}

/** Server text cut to its first line; a tap shows the whole of it. */
function ExpandableLine(props: { readonly summary: string; readonly full: string | null }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const expandable = props.full !== null && props.full.trim() !== props.summary.trim();
  const text = (
    <Text selectable className="font-mono text-xs text-foreground-muted">
      {open && props.full !== null ? props.full : props.summary}
    </Text>
  );
  if (!expandable) return text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        open
          ? gt({ context: "collapses a message" })`Less`
          : gt({ context: "expands a message" })`More`
      }
      accessibilityState={{ expanded: open }}
      onPress={() => setOpen((value) => !value)}
      className="active:opacity-70"
    >
      {text}
    </Pressable>
  );
}

function StepLabel({ step }: { readonly step: DailyStepRow }) {
  switch (step.kind) {
    case "mac":
      return <T context="daily build step">Mac release</T>;
    case "app-store":
      return <T context="daily build step">App Store</T>;
    case "testflight":
      return <T context="daily build step">TestFlight</T>;
    case "web":
      return <T context="daily build step">Web</T>;
    case "other":
      return <>{step.id}</>;
  }
}

function StepStatus({ step }: { readonly step: DailyStepRow }) {
  switch (step.status) {
    case "published":
      return <T context="daily build step status">Published</T>;
    case "failed":
      return <T context="daily build step status">Failed</T>;
    case "skipped":
      return <T context="daily build step status">Skipped</T>;
    case "deployed":
      return <T context="daily build step status">Deployed</T>;
    default:
      return <>{step.status}</>;
  }
}

/** The daily release: when it ran, the version and commit, and each step's result. */
export function DailySection(props: { readonly snapshot: AutopilotSnapshot }) {
  const now = useAutopilotNow();
  const formatDateTime = useAutopilotDateTime();
  const card = dailyCard(props.snapshot, now);
  const ranAt = formatDateTime(card?.at ?? null);
  return (
    <View className="gap-2">
      <SectionTitle aside={ranAt ?? undefined}>
        <T>Daily build</T>
      </SectionTitle>
      <StaleNotice section={props.snapshot.sections.daily} />
      <Card>
        {card === null ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>No daily build has run yet.</T>
          </Text>
        ) : (
          <>
            <View className="gap-0.5 border-b border-separator px-4 py-2.5">
              <Text
                className={cn(
                  "font-t3-medium text-sm",
                  card.state === "missed" ? "text-danger-foreground" : "text-foreground",
                )}
              >
                {card.state === "missed" ? (
                  <T context="daily build state">Did not run today</T>
                ) : card.state === "running" ? (
                  <T context="daily build state">Running</T>
                ) : card.state === "due" ? (
                  <T context="daily build state">Not run yet today</T>
                ) : card.failed ? (
                  <T context="daily build result">Some steps failed</T>
                ) : (
                  <T context="daily build result">All published</T>
                )}
              </Text>
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                {[card.version, card.head].filter((part) => part !== null).join(" · ")}
              </Text>
            </View>
            {card.steps.map((step) => (
              <View key={step.id} className="gap-1 border-b border-separator px-4 py-2.5">
                <View className="flex-row items-center gap-2">
                  <SymbolView
                    name={
                      step.ok === true
                        ? "checkmark.circle.fill"
                        : step.ok === false
                          ? "xmark.circle.fill"
                          : "circle.dashed"
                    }
                    size={16}
                    tintColorClassName={
                      step.ok === true
                        ? "accent-adaptive-emerald-600-400"
                        : step.ok === false
                          ? "accent-danger-foreground"
                          : "accent-icon-muted"
                    }
                  />
                  <Text className="min-w-0 flex-1 text-sm text-foreground">
                    <StepLabel step={step} />
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    <StepStatus step={step} />
                  </Text>
                </View>
                {step.summary === null ? null : (
                  <ExpandableLine summary={step.summary} full={step.message} />
                )}
              </View>
            ))}
          </>
        )}
      </Card>
    </View>
  );
}

/** The doctor's watchdog, and what its handoff says waits on the user. */
export function DoctorSection(props: { readonly snapshot: AutopilotSnapshot }) {
  const now = useAutopilotNow();
  const timeAgo = useTimeAgo();
  const card = doctorCard(props.snapshot, now);
  const checked = timeAgo(card.checkedAt, now);
  return (
    <View className="gap-2">
      <SectionTitle aside={checked ?? undefined}>
        <T>Doctor</T>
      </SectionTitle>
      <StaleNotice section={props.snapshot.sections.doctor} />
      <Card>
        <View className="gap-1.5 px-4 py-3">
          <Text
            className={cn(
              "text-sm",
              card.state === "stopped" ? "text-warning-foreground" : "text-foreground",
            )}
          >
            {card.state === "stopped" ? (
              <T>The watchdog is not running</T>
            ) : card.state === "missing" ? (
              <T>The watchdog has not written a check yet.</T>
            ) : card.state === "clear" ? (
              <T>All clear</T>
            ) : null}
          </Text>
          {card.state === "missing"
            ? null
            : card.alerts.map((alert) => (
                <Text key={alert} selectable className="font-mono text-xs text-warning-foreground">
                  {alert}
                </Text>
              ))}
        </View>
        {card.waitingOnYou === null ? null : (
          <View className="gap-1 border-t border-separator px-4 py-3">
            <Text className="font-t3-medium text-sm text-foreground">
              <T>Waiting on you</T>
            </Text>
            {/* The handoff is markdown; bold markers are dropped, the rest reads as written. */}
            <Text selectable className="text-xs text-foreground">
              {card.waitingOnYou.replaceAll("**", "")}
            </Text>
          </View>
        )}
      </Card>
    </View>
  );
}

function PullState({ row }: { readonly row: PullRequestRow }) {
  switch (row.state) {
    case "ready":
      return <T context="pull request review state">Ready</T>;
    case "needs-fixes":
      return <T context="pull request review state">Needs fixes</T>;
    case "waiting":
      return <T context="pull request review state">Waiting for review</T>;
  }
}

const PULL_TONE: Record<PullRequestRow["state"], string> = {
  ready: "text-adaptive-emerald-600-400",
  "needs-fixes": "text-danger-foreground",
  waiting: "text-foreground-muted",
};

/** Open Trippy PRs, where each stands with the AI reviewer, and the reviewer's health. */
export function PullRequestsSection(props: { readonly snapshot: AutopilotSnapshot }) {
  const gt = useGT();
  const now = useAutopilotNow();
  const rows = pullRequestRows(props.snapshot);
  const health = reviewerHealth(props.snapshot, now);
  const ready = rows.filter((row) => row.state === "ready").length;
  const exitCode = health.lastExitCode;
  return (
    <View className="gap-2">
      <SectionTitle aside={gt`${{ open: rows.length }} open · ${{ ready }} ready`}>
        <T>Pull requests</T>
      </SectionTitle>
      <StaleNotice section={props.snapshot.sections.prs} />
      <Card>
        <View className="flex-row items-center gap-2 border-b border-separator px-4 py-2.5">
          <View className={cn("size-2 rounded-full", LEVEL_DOT[health.level])} />
          <Text className={cn("min-w-0 flex-1 text-xs", LEVEL_TEXT[health.level])}>
            {health.state === null ? (
              <T>Reviewer is not loaded in launchd</T>
            ) : exitCode !== null && exitCode !== 0 ? (
              <T>
                Reviewer last exited with <Var>{exitCode}</Var>
              </T>
            ) : health.quietMinutes === null ? (
              <T>Reviewer has no log yet</T>
            ) : (
              <T>
                Reviewer log written <Var>{health.quietMinutes}</Var> min ago
              </T>
            )}
          </Text>
        </View>
        {rows.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>No open pull requests.</T>
          </Text>
        ) : (
          rows.map((row) => (
            <Pressable
              key={row.number}
              accessibilityRole="link"
              accessibilityLabel={`#${row.number}, ${row.title}`}
              onPress={() => void tryOpenExternalUrl(row.url)}
              className="min-h-[44px] gap-0.5 border-b border-separator px-4 py-2.5 active:bg-subtle"
            >
              <View className="flex-row items-baseline gap-2">
                <Text className="font-mono text-xs text-foreground-muted">#{row.number}</Text>
                <Text className={cn("min-w-0 flex-1 text-xs", PULL_TONE[row.state])}>
                  <PullState row={row} />
                  {row.draft ? (
                    <>
                      {" · "}
                      <T context="pull request state">Draft</T>
                    </>
                  ) : null}
                </Text>
              </View>
              <Text className="text-sm text-foreground" numberOfLines={2}>
                {row.title}
              </Text>
            </Pressable>
          ))
        )}
      </Card>
    </View>
  );
}

/** The newest nightly full-suite run on main, and what failed in it. */
export function NightlySection(props: { readonly snapshot: AutopilotSnapshot }) {
  const now = useAutopilotNow();
  const formatDateTime = useAutopilotDateTime();
  const card = nightlyCard(props.snapshot, now);
  const finished = formatDateTime(card?.finishedAt ?? null);
  return (
    <View className="gap-2">
      <SectionTitle aside={finished ?? undefined}>
        <T>Nightly tests</T>
      </SectionTitle>
      <StaleNotice section={props.snapshot.sections.nightly} />
      <Card>
        {card === null ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>No nightly run has reported yet.</T>
          </Text>
        ) : (
          <>
            <View className="min-h-[44px] flex-row items-center gap-3 border-b border-separator px-4 py-2.5">
              <SymbolView
                name={card.green ? "checkmark.circle.fill" : "xmark.circle.fill"}
                size={18}
                tintColorClassName={
                  card.green ? "accent-adaptive-emerald-600-400" : "accent-danger-foreground"
                }
              />
              <Text className="min-w-0 flex-1 text-sm text-foreground">
                {card.green ? (
                  <T context="nightly test run result">Green</T>
                ) : (
                  <T context="nightly test run result">Red</T>
                )}
                {card.stale ? (
                  <Text className="text-warning-foreground">
                    {" · "}
                    <T context="nightly test run is old">Stale</T>
                  </Text>
                ) : null}
              </Text>
              <Text className="font-mono text-xs text-foreground-muted">
                {`${card.date} · ${card.sha.slice(0, 10)}`}
              </Text>
            </View>
            {card.failures.map((failure) => (
              <View key={failure.id} className="gap-1 border-b border-separator px-4 py-2.5">
                <Text className="font-t3-medium text-sm text-foreground">{failure.module}</Text>
                <ExpandableLine summary={failure.summary} full={failure.message} />
              </View>
            ))}
            {card.breaks.map((item) =>
              item.prUrl === null ? null : (
                <Pressable
                  key={`${item.culprit}:${item.subject}`}
                  accessibilityRole="link"
                  onPress={() => item.prUrl !== null && void tryOpenExternalUrl(item.prUrl)}
                  className="min-h-[44px] justify-center border-b border-separator px-4 py-2.5 active:bg-subtle"
                >
                  <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                    <T>Broken by</T> <Text className="font-mono text-foreground">#{item.pr}</Text>{" "}
                    {item.subject}
                  </Text>
                </Pressable>
              ),
            )}
          </>
        )}
      </Card>
    </View>
  );
}

const CHART_HEIGHT = 72;

const BAR_CLASS: Record<ResourceTileLevel, string> = {
  ok: "bg-primary/70",
  warning: "bg-warning-foreground",
  alert: "bg-danger-foreground",
};

function MemoryHistory(props: { readonly bars: readonly MemoryBar[] }) {
  const gt = useGT();
  const formatTime = useAutopilotTime();
  const { bars } = props;
  const newest = bars.at(-1);
  const lowest = bars.reduce<MemoryBar | null>(
    (low, bar) => (low === null || bar.freePercent < low.freePercent ? bar : low),
    null,
  );
  if (bars.length === 0) return null;
  return (
    <View className="gap-1.5 border-t border-separator px-4 py-3">
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={
          newest === undefined || lowest === null
            ? undefined
            : gt`Free memory now ${{ now: Math.round(newest.freePercent) }}%, lowest ${{ low: Math.round(lowest.freePercent) }}%`
        }
        className="flex-row items-end gap-px"
        style={{ height: CHART_HEIGHT }}
      >
        {bars.map((bar) => (
          <View
            // One bucket per 10 minutes, so its time names it.
            key={DateTime.toEpochMillis(bar.at)}
            className={cn("flex-1 rounded-t-[2px]", BAR_CLASS[bar.level])}
            style={{ height: Math.max(2, (bar.freePercent / 100) * CHART_HEIGHT) }}
          />
        ))}
      </View>
      <View className="flex-row justify-between">
        <Text className="text-xs text-foreground-muted">{formatTime(bars[0]?.at ?? null)}</Text>
        <Text className="text-xs text-foreground-muted">{formatTime(newest?.at ?? null)}</Text>
      </View>
    </View>
  );
}

/** The Studio's memory now, its biggest processes, and free memory over the last day. */
export function MemorySection(props: { readonly snapshot: AutopilotSnapshot }) {
  const gt = useGT();
  const formatGiB = useGiB();
  const summary = memorySummary(props.snapshot);
  const swapUsed = props.snapshot.host.swapUsedMiB;
  const notReported = gt({ context: "memory value the host did not report" })`n/a`;
  const stats = [
    {
      key: "free",
      label: gt`Free`,
      value: summary.freePercent === null ? notReported : `${Math.round(summary.freePercent)}%`,
    },
    {
      key: "compressor",
      label: gt`Compressor`,
      value:
        summary.compressorGiB === null ? notReported : `${formatGiB(summary.compressorGiB)} GiB`,
    },
    {
      key: "swap",
      label: gt`Swap used`,
      value: swapUsed === null ? notReported : `${formatGiB(swapUsed / 1024)} GiB`,
    },
  ];
  return (
    <View className="gap-2">
      <SectionTitle
        aside={summary.totalGiB === null ? undefined : `${formatGiB(summary.totalGiB)} GiB`}
      >
        <T>Studio memory</T>
      </SectionTitle>
      <StaleNotice section={props.snapshot.sections.memory} />
      <Card>
        <View className="flex-row gap-3 px-4 py-3">
          {stats.map((stat) => (
            <View key={stat.key} className="min-w-0 flex-1 gap-0.5">
              <Text className="text-xs text-foreground-muted">{stat.label}</Text>
              <Text
                className={cn(
                  "font-t3-medium text-base",
                  stat.key === "free" ? LEVEL_TEXT[summary.level] : "text-foreground",
                  stat.key === "free" && summary.level === "ok" && "text-foreground",
                )}
              >
                {stat.value}
              </Text>
            </View>
          ))}
        </View>
        {summary.top.map((process) => (
          <View
            key={process.pid}
            className="flex-row items-center gap-3 border-t border-separator px-4 py-2"
          >
            <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
              {process.name}
            </Text>
            <Text className="text-xs text-foreground-muted">{`${formatGiB(process.gib)} GiB`}</Text>
          </View>
        ))}
        <MemoryHistory bars={memoryBars(props.snapshot)} />
      </Card>
    </View>
  );
}

/** The Fly apps, newest deploy first, with the Merrimo web deploy's commit and any hold. */
export function DeploysSection(props: { readonly snapshot: AutopilotSnapshot }) {
  const gt = useGT();
  const now = useAutopilotNow();
  const timeAgo = useTimeAgo();
  const rows = deployRows(props.snapshot);
  return (
    <View className="gap-2">
      <SectionTitle>
        <T>Deploys</T>
      </SectionTitle>
      <StaleNotice section={props.snapshot.sections.deploys} />
      <Card>
        {rows.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>No Fly apps to show.</T>
          </Text>
        ) : (
          rows.map((row) => {
            const ago = timeAgo(row.deployedAt, now);
            const behind = row.web?.behind ?? null;
            return (
              <View key={row.name} className="gap-1 border-b border-separator px-4 py-2.5">
                <View className="flex-row items-center gap-3">
                  <Text
                    className="min-w-0 flex-1 font-mono text-sm text-foreground"
                    numberOfLines={1}
                  >
                    {row.name}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {[
                      row.status === "deployed"
                        ? gt({ context: "Fly app status" })`Deployed`
                        : row.status === "suspended"
                          ? gt({
                              context:
                                "Fly app status: no machine is running; Fly starts one on the next request",
                            })`Asleep`
                          : row.status === "pending"
                            ? gt({ context: "Fly app status" })`Pending`
                            : row.status,
                      ago,
                    ]
                      .filter((part) => part !== null)
                      .join(" · ")}
                  </Text>
                </View>
                {row.web === null ? null : (
                  <>
                    {row.web.sha.length === 0 ? null : (
                      <Text className="text-xs text-foreground-muted">
                        <Text className="font-mono">{row.web.sha.slice(0, 10)}</Text>
                        {behind === null ? null : behind === 0 ? (
                          <>
                            {" · "}
                            <T>up to date with main</T>
                          </>
                        ) : (
                          <>
                            {" · "}
                            <T>
                              main is <Var>{behind}</Var>{" "}
                              <Plural n={behind} one="commit">
                                commits
                              </Plural>{" "}
                              ahead
                            </T>
                          </>
                        )}
                      </Text>
                    )}
                    {row.web.heldBack === null ? null : (
                      <Text selectable className="text-xs text-warning-foreground">
                        <T>
                          Held back: <Var>{row.web.heldBack}</Var>
                        </T>
                      </Text>
                    )}
                  </>
                )}
              </View>
            );
          })
        )}
      </Card>
    </View>
  );
}
