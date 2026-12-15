import * as DateTime from "effect/DateTime";
import { T } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { CARD_CLASS, useAutopilotTime } from "./autopilotShared";

/** One reading: a bar `value` (of the chart's `max`) and, optionally, a point on the line. */
export interface HistoryBar {
  readonly at: DateTime.Utc;
  readonly value: number;
  readonly level: "ok" | "low" | "warning" | "alert";
  /** The line series' value at this reading, of `line.max`; null for a gap. */
  readonly line?: number | null;
}

const BAR_CLASS: Record<HistoryBar["level"], string> = {
  ok: "bg-primary/70",
  low: "bg-warning",
  warning: "bg-warning",
  alert: "bg-destructive",
};

const barKey = (bar: HistoryBar, index: number) => `${DateTime.toEpochMillis(bar.at)}:${index}`;

function lastIndexWhere<A>(items: readonly A[], predicate: (item: A) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index]!)) return index;
  }
  return -1;
}

/**
 * A 24 h history as bars, one per reading, with an optional dashed floor and an optional line
 * series. Hover or focus (then arrow keys) shows a reading; the newest alert carries an icon and a
 * label, not colour alone. A screen reader gets a summary and a table of every reading.
 */
export function HistoryBarChart<B extends HistoryBar>(props: {
  readonly bars: readonly B[];
  readonly max: number;
  readonly title: ReactNode;
  readonly caption: ReactNode;
  /** The plot's accessible name, such as "Free disk readings". */
  readonly plotLabel: string;
  readonly floor?: { readonly value: number; readonly label: ReactNode };
  readonly line?: { readonly max: number; readonly legend: ReactNode };
  /** One reading in the tooltip and the screen-reader table. */
  readonly readingLabel: (bar: B, time: string) => string;
  readonly alertLabel: (bar: B, time: string) => string;
  readonly summary: (time: (bar: B) => string) => string | null;
  readonly table: {
    readonly caption: ReactNode;
    readonly columns: ReadonlyArray<ReactNode>;
    readonly cells: (bar: B) => ReadonlyArray<ReactNode>;
  };
}) {
  const formatTime = useAutopilotTime();
  const titleId = useId();
  const summaryId = useId();
  const tooltipId = useId();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const { bars, max, line } = props;

  const percent = (value: number) => `${Math.min(100, Math.max(0, (value / max) * 100))}%`;
  const time = (bar: B) => formatTime(bar.at) ?? "";

  const newestAlert = lastIndexWhere(bars, (bar) => bar.level === "alert");
  const alertBar = newestAlert === -1 ? null : bars[newestAlert]!;
  const active = hoverIndex ?? focusIndex;
  const activeBar = active === null ? null : (bars[active] ?? null);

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
  const summary = props.summary(time);

  // The line series as one polyline over the bars' centres, in a 0–100 box; gaps split it.
  const linePaths = (() => {
    if (line === undefined || line.max <= 0 || bars.length === 0) return [];
    const paths: string[] = [];
    let current: string[] = [];
    bars.forEach((bar, index) => {
      const value = bar.line ?? null;
      if (value === null) {
        if (current.length > 0) paths.push(current.join(" "));
        current = [];
        return;
      }
      const x = ((index + 0.5) / bars.length) * 100;
      const y = 100 - Math.min(100, Math.max(0, (value / line.max) * 100));
      current.push(`${x.toFixed(2)},${y.toFixed(2)}`);
    });
    if (current.length > 0) paths.push(current.join(" "));
    return paths;
  })();

  return (
    <figure
      aria-labelledby={titleId}
      className={cn(CARD_CLASS, "m-0 flex min-w-0 flex-col gap-3 px-4 py-3.5")}
    >
      <figcaption className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h2 id={titleId} className="font-semibold text-foreground text-sm">
          {props.title}
        </h2>
        <span className="text-muted-foreground text-xs">{props.caption}</span>
        {line === undefined ? null : (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
            <span aria-hidden className="inline-block h-0.5 w-3 rounded-full bg-info" />
            {line.legend}
          </span>
        )}
        {alertBar === null ? null : (
          <span className="ms-auto inline-flex items-center gap-1.5 text-destructive-foreground text-xs">
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
            {props.alertLabel(alertBar, time(alertBar))}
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
              aria-label={props.plotLabel}
              aria-describedby={activeBar === null ? summaryId : `${summaryId} ${tooltipId}`}
              tabIndex={0}
              onKeyDown={onKeyDown}
              onFocus={() => setFocusIndex((index) => index ?? bars.length - 1)}
              onBlur={() => setFocusIndex(null)}
              onMouseMove={onMouseMove}
              onMouseLeave={() => setHoverIndex(null)}
              className="relative flex h-32 items-end gap-0.5 rounded-sm border-border border-b outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {props.floor === undefined ? null : (
                <>
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 z-[1] border-muted-foreground/50 border-t border-dashed"
                    style={{ bottom: percent(props.floor.value) }}
                  />
                  <span
                    className="pointer-events-none absolute start-0 z-[1] rounded-sm bg-card px-1 text-3xs text-muted-foreground"
                    style={{ bottom: `calc(${percent(props.floor.value)} + 2px)` }}
                  >
                    {props.floor.label}
                  </span>
                </>
              )}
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
                      line !== undefined && "opacity-80",
                      active !== null && active !== index && "opacity-60",
                    )}
                    style={{ height: percent(bar.value) }}
                  />
                  {index === newestAlert ? (
                    <TriangleAlertIcon
                      aria-hidden
                      className="absolute start-1/2 size-3 -translate-x-1/2 text-destructive-foreground"
                      style={{ bottom: `calc(${percent(bar.value)} + 3px)` }}
                    />
                  ) : null}
                </div>
              ))}
              {linePaths.length === 0 ? null : (
                <svg
                  aria-hidden
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 z-[2] size-full overflow-visible text-info"
                >
                  {linePaths.map((points) => (
                    <polyline
                      key={points}
                      points={points}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </svg>
              )}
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
                {props.readingLabel(activeBar, time(activeBar))}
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
              <caption>{props.table.caption}</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <T context="table column">Time</T>
                  </th>
                  {props.table.columns.map((column, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- the columns are fixed per chart
                    <th key={index} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {bars.map((bar, index) => (
                  <tr key={barKey(bar, index)}>
                    <th scope="row">{time(bar)}</th>
                    {props.table.cells(bar).map((cell, cellIndex) => (
                      // oxlint-disable-next-line react/no-array-index-key -- the columns are fixed per chart
                      <td key={cellIndex}>{cell}</td>
                    ))}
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
