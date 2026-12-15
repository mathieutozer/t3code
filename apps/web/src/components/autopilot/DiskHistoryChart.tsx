import {
  BUCK_FLOOR_GIB,
  diskChartMax,
  type DiskBar,
} from "@t3tools/client-runtime/autopilot/viewModel";
import { T, useGT, Var } from "gt-react";

import { HistoryBarChart } from "./HistoryBarChart";

const gibLabel = (freeGiB: number) => Math.round(freeGiB);

/** The Studio's free disk over the last 24 h, one bar per disk-watch reading. */
export function DiskHistoryChart({ bars }: { readonly bars: readonly DiskBar[] }) {
  const gt = useGT();
  const chartBars = bars.map((bar) => ({ ...bar, value: bar.freeGiB }));
  return (
    <HistoryBarChart
      bars={chartBars}
      max={diskChartMax(bars)}
      title={<T>Studio free disk · last 24 h</T>}
      caption={<T>from the overnight disk watch</T>}
      plotLabel={gt`Free disk readings`}
      floor={{
        value: BUCK_FLOOR_GIB,
        label: (
          <T>
            Buck floor <Var>{BUCK_FLOOR_GIB}</Var> GiB
          </T>
        ),
      }}
      readingLabel={(bar, at) => {
        const free = gibLabel(bar.freeGiB);
        return gt`${{ at }} · ${{ free }} GiB free`;
      }}
      alertLabel={(bar, at) => {
        const free = gibLabel(bar.freeGiB);
        return gt`Alert ${{ at }} · ${{ free }} GiB free`;
      }}
      summary={(time) => {
        const first = chartBars[0];
        const last = chartBars[chartBars.length - 1];
        const lowest = chartBars.reduce<(typeof chartBars)[number] | null>(
          (low, bar) => (low === null || bar.freeGiB < low.freeGiB ? bar : low),
          null,
        );
        if (first === undefined || last === undefined || lowest === null) return null;
        const count = chartBars.length;
        const from = time(first);
        const to = time(last);
        const min = gibLabel(lowest.freeGiB);
        const minAt = time(lowest);
        return gt`${{ count }} readings from ${{ from }} to ${{ to }}. Lowest ${{ min }} GiB free at ${{ minAt }}.`;
      }}
      table={{
        caption: <T>Studio free disk readings</T>,
        columns: [
          <T key="free" context="table column">
            Free disk
          </T>,
          <T key="alert" context="table column">
            Alert
          </T>,
        ],
        cells: (bar) => {
          const free = gibLabel(bar.freeGiB);
          return [
            gt`${{ free }} GiB`,
            bar.level === "alert" ? <T context="disk reading raised an alert">Yes</T> : null,
          ];
        },
      }}
    />
  );
}
