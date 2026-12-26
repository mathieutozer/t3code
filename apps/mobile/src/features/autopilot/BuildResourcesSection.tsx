import {
  diskBars,
  diskChartMax,
  isReleasableLease,
  leaseTimeLeft,
  resourceRows,
  resourceTiles,
  type DiskBar,
  type ResourceRow,
  type ResourceTile,
  type ResourceTileLevel,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot, PoolLease } from "@t3tools/contracts/autopilot";
import * as DateTime from "effect/DateTime";
import { T, useGT, useLocale, Var } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { Card, SectionTitle, StaleNotice, useAutopilotTime } from "./autopilotShared";

const CHART_HEIGHT = 96;

const TILE_BORDER: Record<ResourceTileLevel, string> = {
  ok: "border-transparent",
  warning: "border-warning-border",
  alert: "border-danger-border",
};

function TileLabel({ tile }: { readonly tile: ResourceTile }) {
  switch (tile.labelKey) {
    case "autopilot.resources.available":
      return <T context="build resources, count of reachable machines">Available</T>;
    case "autopilot.resources.inUse":
      return <T context="build resources, leased machines">In use</T>;
    case "autopilot.resources.diskFree":
      return <T>Studio disk free</T>;
    case "autopilot.resources.swapUsed":
      return <T>Studio swap used</T>;
  }
}

function TileValue({ tile }: { readonly tile: ResourceTile }) {
  const gt = useGT();
  const locale = useLocale();
  const gib = (mib: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(mib / 1024);
  switch (tile.id) {
    case "available":
      return <>{gt`${{ value: tile.value }} of ${{ total: tile.total }}`}</>;
    case "in-use":
      return <>{gt`${{ leases: tile.value }} · ${{ queued: tile.queued }} queued`}</>;
    case "disk":
      return (
        <>{tile.value === null ? gt`Not reported` : gt`${{ free: Math.round(tile.value) }} GiB`}</>
      );
    case "swap":
      return (
        <>
          {tile.value === null || tile.total === null
            ? gt`Not reported`
            : gt`${{ used: gib(tile.value) }} of ${{ total: gib(tile.total) }} GiB`}
        </>
      );
  }
}

function Tile({ tile }: { readonly tile: ResourceTile }) {
  return (
    <View
      className={cn(
        "min-w-[45%] flex-1 gap-1 rounded-2xl border border-continuous bg-grouped-card px-4 py-3",
        TILE_BORDER[tile.level],
      )}
    >
      <View className="flex-row items-center gap-1.5">
        <Text className="text-xs text-foreground-muted">
          <TileLabel tile={tile} />
        </Text>
        {tile.level === "ok" ? null : (
          <SymbolView
            name="exclamationmark.triangle"
            size={12}
            tintColorClassName={
              tile.level === "alert" ? "accent-danger-foreground" : "accent-warning-foreground"
            }
          />
        )}
      </View>
      <Text className="font-t3-bold text-lg text-foreground">
        <TileValue tile={tile} />
      </Text>
    </View>
  );
}

const BAR_CLASS: Record<DiskBar["level"], string> = {
  ok: "bg-primary/70",
  low: "bg-warning-foreground",
  alert: "bg-danger-foreground",
};

/** The Studio's free disk over the last day, one bar per disk-watch reading. */
function DiskHistory(props: { readonly bars: readonly DiskBar[] }) {
  const gt = useGT();
  const formatTime = useAutopilotTime();
  const { bars } = props;
  const max = diskChartMax(bars);
  const newest = bars.at(-1);
  const lowest = bars.reduce<DiskBar | null>(
    (low, bar) => (low === null || bar.freeGiB < low.freeGiB ? bar : low),
    null,
  );
  return (
    <View className="gap-2">
      <SectionTitle>
        <T>Studio disk, last 24 h</T>
      </SectionTitle>
      <Card className="gap-2 p-4">
        {bars.length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            <T>No readings yet.</T>
          </Text>
        ) : (
          <>
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={
                newest === undefined || lowest === null
                  ? undefined
                  : gt`Free disk now ${{ now: Math.round(newest.freeGiB) }} GiB, lowest ${{ low: Math.round(lowest.freeGiB) }} GiB`
              }
              className="flex-row items-end gap-1"
              style={{ height: CHART_HEIGHT }}
            >
              {bars.map((bar) => (
                <View
                  // One disk-watch reading per minute at most, so its time names it.
                  key={DateTime.toEpochMillis(bar.at)}
                  className={cn("flex-1 rounded-t-[3px]", BAR_CLASS[bar.level])}
                  style={{ height: Math.max(2, (bar.freeGiB / max) * CHART_HEIGHT) }}
                />
              ))}
            </View>
            <View className="flex-row justify-between">
              <Text className="text-xs text-foreground-muted">
                {formatTime(bars[0]?.at ?? null)}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {formatTime(newest?.at ?? null)}
              </Text>
            </View>
          </>
        )}
      </Card>
    </View>
  );
}

const STATUS_DOT: Record<ResourceRow["status"], string> = {
  "in-use": "bg-primary",
  available: "bg-adaptive-emerald-600-400",
  unhealthy: "bg-danger-foreground",
  drained: "bg-foreground-tertiary",
  offline: "bg-foreground-tertiary",
  other: "bg-foreground-tertiary",
};

function ResourceStatus({ row }: { readonly row: ResourceRow }) {
  switch (row.status) {
    case "in-use":
      return <T context="build resource state">In use</T>;
    case "available":
      return <T context="build resource state">Available</T>;
    case "unhealthy":
      return <T context="build resource state">Unhealthy</T>;
    case "drained":
      return <T context="build resource state">Drained</T>;
    case "offline":
      return <T context="build resource state">Offline</T>;
    case "other":
      return <>{row.state}</>;
  }
}

function useTimeLeft(): (lease: PoolLease) => string {
  const gt = useGT();
  return (lease) => {
    const { hours, minutes } = leaseTimeLeft(lease);
    return hours === 0 ? gt`${{ minutes }} min left` : gt`${{ hours }} h ${{ minutes }} min left`;
  };
}

/** The System page: the resource pool (Buck builders and the like), the Studio's disk and swap. */
export function BuildResourcesSection(props: {
  readonly snapshot: AutopilotSnapshot;
  readonly canAct: boolean;
  readonly releaseLease: (leaseId: string) => void;
  readonly isReleasing: (leaseId: string) => boolean;
}) {
  const gt = useGT();
  const timeLeft = useTimeLeft();
  const { snapshot } = props;
  return (
    <>
      <StaleNotice section={snapshot.sections.pool} />
      <StaleNotice section={snapshot.sections.host} />
      <View className="flex-row flex-wrap gap-2.5">
        {resourceTiles(snapshot).map((tile) => (
          <Tile key={tile.id} tile={tile} />
        ))}
      </View>
      <DiskHistory bars={diskBars(snapshot)} />
      <View className="gap-2">
        <SectionTitle>
          <T>Build resources</T>
        </SectionTitle>
        <Card>
          {resourceRows(snapshot).map((row) => (
            <View key={row.id} className="min-h-[44px] gap-1 border-b border-separator px-4 py-2.5">
              <View className="flex-row items-center gap-2">
                <View className={cn("size-2 rounded-full", STATUS_DOT[row.status])} />
                <Text
                  className="min-w-0 flex-1 font-mono text-sm text-foreground"
                  numberOfLines={1}
                >
                  {row.id}
                </Text>
                <Text
                  className={cn(
                    "text-xs",
                    row.status === "unhealthy" ? "text-danger-foreground" : "text-foreground-muted",
                  )}
                >
                  <ResourceStatus row={row} />
                </Text>
              </View>
              {row.lease === null ? null : (
                <View className="flex-row items-center gap-3">
                  <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
                    <T>
                      <Var>{row.lease.purpose}</Var> · <Var>{timeLeft(row.lease)}</Var>
                    </T>
                  </Text>
                  {isReleasableLease(row.lease) ? (
                    <Button
                      label={gt({ context: "verb, ends a build resource lease" })`Release`}
                      tone="secondary"
                      disabled={!props.canAct}
                      loading={props.isReleasing(row.lease.id)}
                      onPress={() => {
                        if (row.lease !== null) props.releaseLease(row.lease.id);
                      }}
                    />
                  ) : (
                    <Text className="text-xs text-foreground-muted">{row.lease.owner}</Text>
                  )}
                </View>
              )}
              {row.detail === "" ? null : (
                <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                  {row.detail}
                </Text>
              )}
            </View>
          ))}
        </Card>
      </View>
    </>
  );
}
