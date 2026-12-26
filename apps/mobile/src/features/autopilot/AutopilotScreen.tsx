import {
  buildsNewestFirst,
  laneRows,
  latestChecks,
  needsYou,
  resourceTiles,
  upNext,
  type LaneRow,
  type NeedsYouItem,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { StackActions, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { autopilotEnvironment, useAutopilotEnvironment } from "../../state/autopilot";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  Card,
  KIND_TONE,
  KindLabel,
  SectionTitle,
  SessionStateLabel,
  StaleNotice,
  ticketLabel,
  useAutopilotCommand,
  useAutopilotDateTime,
  useAutopilotTime,
} from "./autopilotShared";
import { BuildResourcesSection } from "./BuildResourcesSection";
import {
  DailySection,
  DeploysSection,
  DoctorSection,
  MemorySection,
  NightlySection,
  PullRequestsSection,
} from "./OperationsSections";

type Segment = "work" | "builds" | "system" | "checks";

const SEGMENTS = [
  { value: "work", label: msg({ context: "autopilot tab" })`Work` },
  { value: "builds", label: msg({ context: "autopilot tab" })`Builds` },
  { value: "system", label: msg({ context: "autopilot tab, build machines and disk" })`System` },
  { value: "checks", label: msg({ context: "autopilot tab" })`Checks` },
] as const satisfies ReadonlyArray<{ readonly value: Segment; readonly label: string | Msg }>;

/** Opens a ticket's page over the tab, so Back returns to the list. */
function useOpenTicket() {
  const navigation = useNavigation();
  return (fb: number) => navigation.dispatch(StackActions.push("AutopilotTicket", { fb }));
}

function NeedsYouCard(props: { readonly item: NeedsYouItem; readonly onOpen: () => void }) {
  const gt = useGT();
  const { item } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${ticketLabel(item.fb)}, ${item.title}`}
      onPress={props.onOpen}
      className="min-h-[44px] gap-1.5 rounded-2xl border-continuous bg-grouped-card p-4 active:opacity-70"
    >
      <View className="flex-row items-baseline gap-2">
        <Text className={cn("font-mono text-xs", KIND_TONE[item.kind])}>
          {ticketLabel(item.fb)}
        </Text>
        <Text className={cn("min-w-0 flex-1 text-xs", KIND_TONE[item.kind])} numberOfLines={1}>
          <KindLabel kind={item.kind} />
        </Text>
        {item.worker === null ? null : (
          <Text className="font-mono text-xs text-foreground-muted">{item.worker}</Text>
        )}
      </View>
      <Text className="font-t3-medium text-base text-foreground">{item.title}</Text>
      {item.prNumber === null && item.buildId === null ? null : (
        <Text className="text-xs text-foreground-muted">
          {[
            item.prNumber === null ? null : gt`PR #${{ number: item.prNumber }}`,
            item.buildId === null ? null : gt`build ready`,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </Text>
      )}
    </Pressable>
  );
}

const LANE_DOT: Record<LaneRow["status"], string> = {
  held: "bg-warning-foreground",
  working: "bg-primary",
  free: "bg-foreground-tertiary",
  unknown: "bg-foreground-tertiary",
};

function LaneStatusLabel({ status }: { readonly status: LaneRow["status"] }) {
  switch (status) {
    case "held":
      return <T context="lane status">Held</T>;
    case "working":
      return <T context="lane status">Working</T>;
    case "free":
      return <T context="lane status">Free</T>;
    case "unknown":
      return <T context="lane status">Unknown</T>;
  }
}

function Lanes(props: {
  readonly snapshot: AutopilotSnapshot;
  readonly onOpen: (fb: number) => void;
}) {
  const gt = useGT();
  const rows = laneRows(props.snapshot);
  const busy = rows.filter((row) => row.fb !== null);
  const idle = rows.filter((row) => row.fb === null);
  const free = rows.filter((row) => row.status === "free").length;
  return (
    <View className="gap-2">
      <SectionTitle aside={gt`${{ busy: busy.length }} busy, ${{ free }} free`}>
        <T>Lanes</T>
      </SectionTitle>
      <Card>
        {busy.map((row) => (
          <Pressable
            key={row.worker}
            accessibilityRole="button"
            onPress={() => row.fb !== null && props.onOpen(row.fb)}
            className="min-h-[44px] flex-row items-center gap-3 border-b border-separator px-4 py-2.5 active:bg-subtle"
          >
            <View className={cn("size-2 rounded-full", LANE_DOT[row.status])} />
            <Text className="w-12 font-mono text-sm text-foreground">{row.worker}</Text>
            <View className="min-w-0 flex-1">
              <Text className="text-sm text-foreground" numberOfLines={1}>
                {row.title ?? (row.fb === null ? "" : ticketLabel(row.fb))}
              </Text>
              {row.sessionState === null ? null : (
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  <SessionStateLabel state={row.sessionState} />
                </Text>
              )}
            </View>
            <Text className="text-xs text-foreground-muted">
              <LaneStatusLabel status={row.status} />
            </Text>
          </Pressable>
        ))}
        {idle.length === 0 ? null : (
          <View className="min-h-[44px] flex-row items-center gap-3 px-4 py-2.5">
            <View className={cn("size-2 rounded-full", LANE_DOT.free)} />
            <Text className="min-w-0 flex-1 text-sm text-foreground-muted">
              <T>
                <Var>{idle.map((row) => row.worker).join(", ")}</Var> idle
              </T>
            </Text>
          </View>
        )}
      </Card>
    </View>
  );
}

function UpNext(props: { readonly snapshot: AutopilotSnapshot }) {
  const tickets = upNext(props.snapshot);
  return (
    <View className="gap-2">
      <SectionTitle aside={String(tickets.length)}>
        <T>Up next</T>
      </SectionTitle>
      <Card>
        {tickets.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>Nothing queued.</T>
          </Text>
        ) : (
          tickets.map((ticket) => (
            <View key={ticket.fb} className="gap-0.5 border-b border-separator px-4 py-2.5">
              <Text className="font-mono text-xs text-foreground-muted">
                {ticketLabel(ticket.fb)}
              </Text>
              <Text className="text-sm text-foreground">{ticket.title}</Text>
            </View>
          ))
        )}
      </Card>
    </View>
  );
}

/** A line about the build machines on the Work page; tapping it opens System. */
function SystemSummary(props: {
  readonly snapshot: AutopilotSnapshot;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const [available, , disk] = resourceTiles(props.snapshot);
  const unhealthy = props.snapshot.resources.filter((resource) => !resource.healthy).length;
  const alert = props.snapshot.resources.some((resource) => !resource.healthy);
  return (
    <View className="gap-2">
      <SectionTitle>
        <T>Build system</T>
      </SectionTitle>
      <Pressable
        accessibilityRole="button"
        onPress={props.onOpen}
        className="min-h-[44px] flex-row items-center gap-3 rounded-2xl border-continuous bg-grouped-card px-4 py-3 active:opacity-70"
      >
        <SymbolView
          name="server.rack"
          size={18}
          tintColorClassName={alert ? "accent-warning-foreground" : "accent-icon-muted"}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-sm text-foreground">
            {available?.id === "available"
              ? unhealthy > 0
                ? gt`${{ online: available.value }} of ${{ total: available.total }} available, ${{ unhealthy }} unhealthy`
                : gt`${{ online: available.value }} of ${{ total: available.total }} available`
              : null}
          </Text>
          {disk?.id === "disk" && disk.value !== null ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Studio disk ${{ free: Math.round(disk.value) }} GiB free`}
            </Text>
          ) : null}
        </View>
        <SymbolView name="chevron.right" size={14} tintColorClassName="accent-chevron" />
      </Pressable>
    </View>
  );
}

function WorkSegment(props: {
  readonly snapshot: AutopilotSnapshot;
  readonly onOpenSystem: () => void;
}) {
  const openTicket = useOpenTicket();
  const items = needsYou(props.snapshot);
  return (
    <>
      <StaleNotice section={props.snapshot.sections.autopilot} />
      <View className="gap-2">
        <SectionTitle aside={String(items.length)}>
          <T>Needs you</T>
        </SectionTitle>
        {items.length === 0 ? (
          <Card>
            <Text className="px-4 py-3 text-sm text-foreground-muted">
              <T>Nothing needs you right now.</T>
            </Text>
          </Card>
        ) : (
          items.map((item) => (
            <NeedsYouCard key={item.fb} item={item} onOpen={() => openTicket(item.fb)} />
          ))
        )}
      </View>
      <DailySection snapshot={props.snapshot} />
      <DoctorSection snapshot={props.snapshot} />
      <PullRequestsSection snapshot={props.snapshot} />
      <Lanes snapshot={props.snapshot} onOpen={openTicket} />
      <SystemSummary snapshot={props.snapshot} onOpen={props.onOpenSystem} />
      <UpNext snapshot={props.snapshot} />
    </>
  );
}

function BuildsSegment(props: {
  readonly snapshot: AutopilotSnapshot;
  readonly canAct: boolean;
  readonly launch: (buildId: string) => void;
  readonly isLaunching: (buildId: string) => boolean;
}) {
  const gt = useGT();
  const formatTime = useAutopilotDateTime();
  const builds = buildsNewestFirst(props.snapshot.builds);
  const titleOf = (fb: number | null) =>
    fb === null ? null : props.snapshot.tickets.find((ticket) => ticket.fb === fb)?.title;
  return (
    <>
      <StaleNotice section={props.snapshot.sections.builds} />
      {builds.length === 0 ? (
        <Card>
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>No builds yet.</T>
          </Text>
        </Card>
      ) : (
        builds.map((build) => {
          const title = titleOf(build.fb);
          return (
            <View
              key={build.id}
              className="gap-3 rounded-2xl border-continuous bg-grouped-card p-4"
            >
              <View className="flex-row items-center gap-3">
                <View className="size-9 items-center justify-center rounded-[9px] bg-primary/15">
                  <SymbolView
                    name={build.kind === "mac" ? "desktopcomputer" : "globe"}
                    size={18}
                    tintColorClassName="accent-primary-text"
                  />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
                    {build.fb === null ? build.branch : `${ticketLabel(build.fb)} ${title ?? ""}`}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {[
                      build.app,
                      build.kind === "mac"
                        ? gt({ context: "build platform" })`Mac`
                        : gt({ context: "build platform" })`Web`,
                      formatTime(build.createdAt),
                    ]
                      .filter((part) => part !== null)
                      .join(" · ")}
                  </Text>
                </View>
              </View>
              {build.kind === "mac" ? (
                <Button
                  label={gt`Launch on Mac Studio`}
                  icon="play"
                  tone="primary"
                  fullWidth
                  disabled={!props.canAct}
                  loading={props.isLaunching(build.id)}
                  onPress={() => props.launch(build.id)}
                />
              ) : build.webUrl === null ? null : (
                <Text selectable className="font-mono text-xs text-foreground-muted">
                  {build.webUrl}
                </Text>
              )}
            </View>
          );
        })
      )}
    </>
  );
}

function ChecksSegment(props: { readonly snapshot: AutopilotSnapshot }) {
  const formatTime = useAutopilotDateTime();
  const checks = latestChecks(props.snapshot.checks);
  return (
    <>
      <NightlySection snapshot={props.snapshot} />
      <StaleNotice section={props.snapshot.sections.checks} />
      <Card>
        {checks.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>No checks yet.</T>
          </Text>
        ) : (
          checks.map((check) => {
            const time = formatTime(check.finishedAt);
            return (
              <View
                key={check.id}
                className="min-h-[44px] flex-row items-center gap-3 border-b border-separator px-4 py-2.5"
              >
                <SymbolView
                  name={check.ok ? "checkmark.circle.fill" : "xmark.circle.fill"}
                  size={18}
                  tintColorClassName={
                    check.ok ? "accent-adaptive-emerald-600-400" : "accent-danger-foreground"
                  }
                />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm text-foreground">
                    <Text className="font-mono">
                      {check.fb === null ? check.id : ticketLabel(check.fb)}
                    </Text>{" "}
                    {check.ok ? (
                      <T context="check result">Passed</T>
                    ) : (
                      <T context="check result">Failed</T>
                    )}
                  </Text>
                  {check.ok || check.failedStep === null ? null : (
                    <Text className="text-xs text-danger-foreground" numberOfLines={1}>
                      <T>
                        Failed at <Var>{check.failedStep}</Var>
                      </T>
                    </Text>
                  )}
                </View>
                <Text className="text-xs text-foreground-muted">
                  {time === null ? check.platform : `${check.platform} · ${time}`}
                </Text>
              </View>
            );
          })
        )}
      </Card>
    </>
  );
}

function StatusLine(props: { readonly snapshot: AutopilotSnapshot }) {
  const gt = useGT();
  const formatTime = useAutopilotTime();
  const lastTick = formatTime(props.snapshot.lastTickAt);
  const paused = props.snapshot.paused;
  return (
    <View className="flex-row items-center gap-2 px-1">
      <View
        className={cn(
          "size-2 rounded-full",
          paused ? "bg-warning-foreground" : "bg-adaptive-emerald-600-400",
        )}
      />
      <Text className="min-w-0 flex-1 text-sm text-foreground-muted" numberOfLines={1}>
        {[
          paused
            ? gt({ context: "autopilot state" })`Paused`
            : gt({ context: "autopilot state" })`Running`,
          lastTick === null ? null : gt`last tick ${{ time: lastTick }}`,
          gt`${{ steps: props.snapshot.stepsToday }} steps today`,
        ]
          .filter((part) => part !== null)
          .join(" · ")}
      </Text>
    </View>
  );
}

/** The Autopilot tab: what needs the user, the lanes, builds, the build machines and checks. */
export function AutopilotScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  const { environmentId, snapshot, canAct } = useAutopilotEnvironment();
  const [segment, setSegment] = useState<Segment>("work");
  const setPaused = useAutopilotCommand(autopilotEnvironment.setPaused, environmentId);
  const launchBuild = useAutopilotCommand(autopilotEnvironment.launchBuild, environmentId);
  const releaseLease = useAutopilotCommand(autopilotEnvironment.releaseLease, environmentId);
  const available = snapshot !== null && snapshot.availability === "available";
  const segments = SEGMENTS.map((option) => ({ ...option, label: m(option.label) }));

  return (
    <SettingsScreen
      title={gt({ context: "screen title" })`Autopilot`}
      workspaceRoot
      actions={
        available && canAct
          ? [
              {
                accessibilityLabel: snapshot.paused ? gt`Resume autopilot` : gt`Pause autopilot`,
                icon: snapshot.paused ? "play" : "pause",
                loading: setPaused.isPending("paused"),
                disabled: setPaused.isPending("paused"),
                onPress: () => void setPaused.start("paused", { paused: !snapshot.paused }),
              },
            ]
          : undefined
      }
    >
      {headerOnly ? null : !available ? (
        <EmptyState
          variant="plain"
          title={gt`The autopilot is not available`}
          detail={gt`None of your connected environments runs ${{ cli: "storyforge-autopilot" }}.`}
        />
      ) : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-5 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <StatusLine snapshot={snapshot} />
          <SegmentedControl
            options={segments}
            selected={segment}
            onSelect={setSegment}
            role="tab"
          />
          {segment === "work" ? (
            <WorkSegment snapshot={snapshot} onOpenSystem={() => setSegment("system")} />
          ) : segment === "builds" ? (
            <BuildsSegment
              snapshot={snapshot}
              canAct={canAct}
              launch={(buildId) => void launchBuild.start(buildId, { buildId })}
              isLaunching={launchBuild.isPending}
            />
          ) : segment === "system" ? (
            <>
              <BuildResourcesSection
                snapshot={snapshot}
                canAct={canAct}
                releaseLease={(leaseId) => void releaseLease.start(leaseId, { leaseId })}
                isReleasing={releaseLease.isPending}
              />
              <MemorySection snapshot={snapshot} />
              <DeploysSection snapshot={snapshot} />
            </>
          ) : (
            <ChecksSegment snapshot={snapshot} />
          )}
        </ScreenScrollView>
      )}
    </SettingsScreen>
  );
}
