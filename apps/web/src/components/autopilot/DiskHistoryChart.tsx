import {
  BUCK_FLOOR_GIB,
  diskChartMax,
  type DiskBar,
} from "@t3tools/client-runtime/autopilot/viewModel";
import * as DateTime from "effect/DateTime";
import { T, useGT, Var } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { CARD_CLASS, useAutopilotTime } from "./autopilotShared";

const BAR_CLASS: Record<DiskBar["level"], string> = {
  ok: "bg-primary/70",
  low: "bg-warning",
  alert: "bg-destructive",
};

const barKey = (bar: DiskBar, index: number) => `${DateTime.toEpochMillis(bar.at)}:${index}`;

const gibLabel = (freeGiB: number) => Math.round(freeGiB);

function lastIndexWhere<A>(items: readonly A[], predicate: (item: A) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index]!)) return index;
  }
  return -1;
}

/**
 * The Studio's free disk over the last 24 h, one bar per disk-watch reading. Hover or focus (then
 * arrow keys) shows a reading; the newest alert carries an icon and a label, not colour alone.
 */
export function DiskHistoryChart({ bars }: { readonly bars: readonly DiskBar[] }) {
  const gt = useGT();
  const formatTime = useAutopilotTime();
  const titleId = useId();
  const summaryId = useId();
  const tooltipId = useId();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);

  const max = diskChartMax(bars);
  const percent = (freeGiB: number) => `${Math.min(100, (freeGiB / max) * 100)}%`;
  const time = (bar: DiskBar) => formatTime(bar.at) ?? "";
  const readingLabel = (bar: DiskBar) => {
    const at = time(bar);
    const free = gibLabel(bar.freeGiB);
    return gt`${{ at }} · ${{ free }} GiB free`;
  };

  const readingFree = (bar: DiskBar) => {
    const free = gibLabel(bar.freeGiB);
    return gt`${{ free }} GiB`;
  };

  const newestAlert = lastIndexWhere(bars, (bar) => bar.level === "alert");
  const alertBar = newestAlert === -1 ? null : bars[newestAlert]!;
  const active = hoverIndex ?? focusIndex;
  const activeBar = active === null ? null : (bars[active] ?? null);
  const lowest = bars.reduce<DiskBar | null>(
    (low, bar) => (low === null || bar.freeGiB < low.freeGiB ? bar : low),
    null,
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = bars.length - 1;
    const current = focusIndex ?? last;
    const next =
      event.key === "ArrowLeft"
        ? Math.max(0, current - 1)
        : event.key === "ArrowRight"
          ? Math.min(last, current + 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setHoverIndex(null);
    setFocusIndex(next);
  };

  const onMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width === 0 || bars.length === 0) return;
    const fraction = (event.clientX - bounds.left) / bounds.width;
    setHoverIndex(Math.min(bars.length - 1, Math.max(0, Math.floor(fraction * bars.length))));
  };

  const first = bars[0];
  const middle = bars[Math.floor((bars.length - 1) / 2)];
  const last = bars[bars.length - 1];
  const alertLabel = (() => {
    if (alertBar === null) return null;
    const at = time(alertBar);
    const free = gibLabel(alertBar.freeGiB);
    return gt`Alert ${{ at }} · ${{ free }} GiB free`;
  })();
  const summary = (() => {
    if (first === undefined || last === undefined || lowest === null) return null;
    const count = bars.length;
    const from = time(first);
    const to = time(last);
    const min = gibLabel(lowest.freeGiB);
    const minAt = time(lowest);
    return gt`${{ count }} readings from ${{ from }} to ${{ to }}. Lowest ${{ min }} GiB free at ${{ minAt }}.`;
  })();

  return (
    <figure
      aria-labelledby={titleId}
      className={cn(CARD_CLASS, "m-0 flex min-w-0 flex-col gap-3 px-4 py-3.5")}
    >
      <figcaption className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h2 id={titleId} className="font-semibold text-foreground text-sm">
          <T>Studio free disk · last 24 h</T>
        </h2>
        <span className="text-muted-foreground text-xs">
          <T>from the overnight disk watch</T>
        </span>
        {alertBar === null ? null : (
          <span className="ms-auto inline-flex items-center gap-1.5 text-destructive-foreground text-xs">
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
            {alertLabel}
          </span>
        )}
      </figcaption>

      {bars.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground text-xs">
          <T>No readings yet</T>
        </p>
      ) : (
        <>
          <div className="relative">
            {/* One tab stop for the whole plot; arrow keys move between readings. */}
            <div
              role="group"
              aria-label={gt`Free disk readings`}
              aria-describedby={activeBar === null ? summaryId : `${summaryId} ${tooltipId}`}
              tabIndex={0}
              onKeyDown={onKeyDown}
              onFocus={() => setFocusIndex((index) => index ?? bars.length - 1)}
              onBlur={() => setFocusIndex(null)}
              onMouseMove={onMouseMove}
              onMouseLeave={() => setHoverIndex(null)}
              className="relative flex h-32 items-end gap-0.5 rounded-sm border-border border-b outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 z-[1] border-muted-foreground/50 border-t border-dashed"
                style={{ bottom: percent(BUCK_FLOOR_GIB) }}
              />
              <span
                className="pointer-events-none absolute start-0 z-[1] rounded-sm bg-card px-1 text-3xs text-muted-foreground"
                style={{ bottom: `calc(${percent(BUCK_FLOOR_GIB)} + 2px)` }}
              >
                <T>
                  Buck floor <Var>{BUCK_FLOOR_GIB}</Var> GiB
                </T>
              </span>
              {bars.map((bar, index) => (
                <div
                  key={barKey(bar, index)}
                  data-level={bar.level}
                  data-newest-alert={index === newestAlert ? "" : undefined}
                  className="relative flex h-full min-w-0 flex-1 items-end"
                >
                  <div
                    className={cn(
                      "min-h-0.5 w-full rounded-t-xs transition-opacity",
                      BAR_CLASS[bar.level],
                      active !== null && active !== index && "opacity-60",
                    )}
                    style={{ height: percent(bar.freeGiB) }}
                  />
                  {index === newestAlert ? (
                    <TriangleAlertIcon
                      aria-hidden
                      className="absolute start-1/2 size-3 -translate-x-1/2 text-destructive-foreground"
                      style={{ bottom: `calc(${percent(bar.freeGiB)} + 3px)` }}
                    />
                  ) : null}
                </div>
              ))}
            </div>
            {activeBar === null || active === null ? null : (
              <div
                id={tooltipId}
                role="tooltip"
                className="surface-glass pointer-events-none absolute bottom-full z-10 mb-1 whitespace-nowrap rounded-xl border border-border/50 px-2.5 py-1.5 text-xs shadow-lg"
                style={{
                  left: `${((active + 0.5) / bars.length) * 100}%`,
                  transform: `translateX(-${((active + 0.5) / bars.length) * 100}%)`,
                }}
              >
                {readingLabel(activeBar)}
              </div>
            )}
          </div>
          <div
            aria-hidden
            className="flex justify-between gap-2 text-3xs text-muted-foreground tabular-nums"
          >
            <span>{first === undefined ? null : time(first)}</span>
            {bars.length > 2 && middle !== undefined ? <span>{time(middle)}</span> : null}
            <span>{last === undefined || bars.length < 2 ? null : time(last)}</span>
          </div>
          <p id={summaryId} className="sr-only">
            {summary}
          </p>
          <div className="sr-only">
            <table>
              <caption>
                <T>Studio free disk readings</T>
              </caption>
              <thead>
                <tr>
                  <th scope="col">
                    <T context="table column">Time</T>
                  </th>
                  <th scope="col">
                    <T context="table column">Free disk</T>
                  </th>
                  <th scope="col">
                    <T context="table column">Alert</T>
                  </th>
                </tr>
              </thead>
              <tbody>
                {bars.map((bar, index) => (
                  <tr key={barKey(bar, index)}>
                    <th scope="row">{time(bar)}</th>
                    <td>{readingFree(bar)}</td>
                    <td>
                      {bar.level === "alert" ? (
                        <T context="disk reading raised an alert">Yes</T>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </figure>
  );
}
