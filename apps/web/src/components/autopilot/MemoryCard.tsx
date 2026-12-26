import { memorySummary, type MemoryBar } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, useGT, useLocale, Var } from "gt-react";

import { cn } from "../../lib/utils";
import { CARD_CLASS, SectionHeading, StaleNotice } from "./autopilotShared";
import { HistoryBarChart } from "./HistoryBarChart";

const LEVEL_TEXT = {
  ok: "",
  warning: "text-warning-foreground",
  alert: "text-destructive-foreground",
} as const;

/** Free memory under this share is a warning; the chart draws it as a floor. */
const FREE_WARNING_PERCENT = 20;

function useGiB() {
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return (gib: number) => format.format(gib);
}

/** The Studio's free memory and compressor over the last 24 h, from the memory sampler. */
export function MemoryHistoryChart({ bars }: { readonly bars: readonly MemoryBar[] }) {
  const gt = useGT();
  const formatGiB = useGiB();
  const chartBars = bars.map((bar) => ({
    ...bar,
    value: bar.freePercent,
    line: bar.compressorGiB,
  }));
  const compressorPeak = chartBars.reduce((peak, bar) => Math.max(peak, bar.compressorGiB ?? 0), 0);
  return (
    <HistoryBarChart
      bars={chartBars}
      max={100}
      title={<T>Studio memory · last 24 h</T>}
      caption={<T>free memory, from the memory sampler</T>}
      plotLabel={gt`Free memory readings`}
      floor={{
        value: FREE_WARNING_PERCENT,
        label: (
          <T>
            <Var>{FREE_WARNING_PERCENT}</Var>% free
          </T>
        ),
      }}
      {...(compressorPeak > 0
        ? { line: { max: compressorPeak * 1.1, legend: <T>compressor</T> } }
        : {})}
      readingLabel={(bar, at) => {
        const free = Math.round(bar.freePercent);
        if (bar.compressorGiB === null) return gt`${{ at }} · ${{ free }}% free`;
        const compressor = formatGiB(bar.compressorGiB);
        return gt`${{ at }} · ${{ free }}% free · compressor ${{ compressor }} GiB`;
      }}
      alertLabel={(bar, at) => {
        const free = Math.round(bar.freePercent);
        return gt`Low ${{ at }} · ${{ free }}% free`;
      }}
      summary={(time) => {
        const first = chartBars[0];
        const last = chartBars[chartBars.length - 1];
        const lowest = chartBars.reduce<(typeof chartBars)[number] | null>(
          (low, bar) => (low === null || bar.freePercent < low.freePercent ? bar : low),
          null,
        );
        if (first === undefined || last === undefined || lowest === null) return null;
        const count = chartBars.length;
        const from = time(first);
        const to = time(last);
        const min = Math.round(lowest.freePercent);
        const minAt = time(lowest);
        return gt`${{ count }} readings from ${{ from }} to ${{ to }}. Lowest ${{ min }}% free at ${{ minAt }}.`;
      }}
      table={{
        caption: <T>Studio memory readings</T>,
        columns: [
          <T key="free" context="table column">
            Free memory
          </T>,
          <T key="compressor" context="table column">
            Compressor
          </T>,
        ],
        cells: (bar) => {
          const free = Math.round(bar.freePercent);
          const compressor = bar.compressorGiB === null ? null : formatGiB(bar.compressorGiB);
          return [gt`${{ free }}%`, compressor === null ? null : gt`${{ compressor }} GiB`];
        },
      }}
    />
  );
}

function Stat({
  label,
  children,
}: {
  readonly label: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="font-semibold text-base tabular-nums">{children}</span>
    </div>
  );
}

/** The Studio's memory now, and the processes holding the most of it. */
export function MemoryCard({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const formatGiB = useGiB();
  const summary = memorySummary(snapshot);
  const swapUsed = snapshot.host.swapUsedMiB;
  const dash = (
    <span className="font-normal text-muted-foreground">
      <T context="memory value the host did not report">n/a</T>
    </span>
  );
  return (
    <section aria-labelledby="autopilot-memory" className="flex flex-col gap-2.5">
      <SectionHeading id="autopilot-memory">
        <T>Studio memory</T>
      </SectionHeading>
      <StaleNotice section={snapshot.sections.memory} />
      <div className={cn(CARD_CLASS, "flex flex-col")}>
        <div className="grid grid-cols-2 gap-3 px-3.5 py-3 sm:grid-cols-4">
          <Stat label={<T>Total</T>}>
            {summary.totalGiB === null ? dash : `${formatGiB(summary.totalGiB)} GiB`}
          </Stat>
          <Stat label={<T>Free</T>}>
            <span className={LEVEL_TEXT[summary.level]}>
              {summary.freePercent === null ? dash : `${Math.round(summary.freePercent)}%`}
            </span>
          </Stat>
          <Stat label={<T>Compressor</T>}>
            {summary.compressorGiB === null ? dash : `${formatGiB(summary.compressorGiB)} GiB`}
          </Stat>
          <Stat label={<T>Swap used</T>}>
            {swapUsed === null ? dash : `${formatGiB(swapUsed / 1024)} GiB`}
          </Stat>
        </div>
        {summary.top.length === 0 ? null : (
          <table className="w-full border-border/50 border-t text-xs">
            <caption className="sr-only">
              <T>Processes using the most memory</T>
            </caption>
            <thead className="sr-only">
              <tr>
                <th scope="col">
                  <T context="table column">Process</T>
                </th>
                <th scope="col">
                  <T context="table column">Memory</T>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {summary.top.map((process) => (
                <tr key={process.pid}>
                  <td className="relative px-3.5 py-1.5">
                    {process.share === null ? null : (
                      <span
                        aria-hidden
                        className="absolute inset-y-1 start-0 rounded-e-sm bg-primary/10"
                        style={{ width: `${Math.min(100, process.share * 100)}%` }}
                      />
                    )}
                    <span className="relative truncate">{process.name}</span>
                  </td>
                  <td className="w-24 px-3.5 py-1.5 text-end text-muted-foreground tabular-nums">
                    {formatGiB(process.gib)} GiB
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
