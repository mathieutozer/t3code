import {
  resourceTiles,
  type ResourceTile,
  type ResourceTileLevel,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { Plural, T, useGT, useLocale, Var } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { cn } from "../../lib/utils";
import { CARD_CLASS } from "./autopilotShared";

const LEVEL_CLASS: Record<ResourceTileLevel, string> = {
  ok: "",
  warning: "border-warning/50",
  alert: "border-destructive/50",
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

const Muted = ({ children }: { readonly children: ReactNode }) => (
  <span className="font-normal text-muted-foreground text-sm">{children}</span>
);

function TileValue({ tile }: { readonly tile: ResourceTile }) {
  const gt = useGT();
  const locale = useLocale();
  const gib = (mib: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(mib / 1024);
  switch (tile.id) {
    case "available":
      return (
        <T>
          <Var>{tile.value}</Var>{" "}
          <Muted>
            of <Var>{tile.total}</Var>
          </Muted>
        </T>
      );
    case "in-use": {
      const leases = tile.value;
      return (
        <T>
          <Var>{leases}</Var>{" "}
          <Muted>
            <Plural n={leases} one="lease">
              leases
            </Plural>{" "}
            · <Var>{tile.queued}</Var> queued
          </Muted>
        </T>
      );
    }
    case "disk": {
      if (tile.value === null) return <Muted>{gt`Not reported`}</Muted>;
      const free = Math.round(tile.value);
      return <>{gt`${{ free }} GiB`}</>;
    }
    case "swap": {
      if (tile.value === null || tile.total === null) return <Muted>{gt`Not reported`}</Muted>;
      const used = gib(tile.value);
      const total = gib(tile.total);
      return (
        <T>
          <Var>{used}</Var>{" "}
          <Muted>
            of <Var>{total}</Var> GiB
          </Muted>
        </T>
      );
    }
  }
}

function Tile({ tile }: { readonly tile: ResourceTile }) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      data-level={tile.level}
      className={cn(CARD_CLASS, "flex flex-col gap-1 px-3.5 py-3", LEVEL_CLASS[tile.level])}
    >
      <p id={labelId} className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <TileLabel tile={tile} />
        {tile.level === "ok" ? null : (
          <TriangleAlertIcon
            aria-hidden
            className={cn(
              "size-3.5",
              tile.level === "alert" ? "text-destructive-foreground" : "text-warning-foreground",
            )}
          />
        )}
      </p>
      <p className="font-semibold text-xl tabular-nums">
        <TileValue tile={tile} />
      </p>
    </div>
  );
}

/** Available, In use, Studio disk free and Studio swap used. */
export function ResourceTiles({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-2.5">
      {resourceTiles(snapshot).map((tile) => (
        <Tile key={tile.id} tile={tile} />
      ))}
    </div>
  );
}
