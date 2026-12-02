// The rows of a plot's side legend (plot/SideLegend): one per visible curve,
// in list order, as the legend below the plot lists them.
import type { LiveSeriesResult } from '../hooks/useLiveSeries';
import type { SideLegendRow } from '../plot/SideLegend';
import { traceLabel } from '../traceLabel';
import type { Axis, Plot, PVTrace } from '../types';
import { formatTidyTick, legendValueText } from './plotOption';

/** What the range column shows for a curve on an auto-scaled axis. */
export const AUTO_RANGE = 'auto';

/** The range column of `axis`: "min … max" when it is fixed, else "auto". */
export function axisRangeText(axis: Pick<Axis, 'autoScale' | 'min' | 'max'> | undefined): string {
  if (!axis || axis.autoScale || axis.min === undefined || axis.max === undefined) {
    return AUTO_RANGE;
  }
  return `${formatTidyTick(axis.min)} … ${formatTidyTick(axis.max)}`;
}

/**
 * The value column of a curve: its latest live value with its units, or null
 * where the legend below the plot shows none (`legendValueText`). A number is
 * printed as a tidy tick is (`formatTidyTick`: four significant digits at
 * most), so it stays short enough to be shown whole; anything else as the
 * legend below prints it.
 */
export function sideLegendValue(trace: PVTrace, live: LiveSeriesResult | undefined): string | null {
  const text = legendValueText(trace, live);
  const latest = live?.latest;
  if (text === null || typeof latest?.value !== 'number') return text;
  const value = formatTidyTick(latest.value);
  return latest.units ? `${value} ${latest.units}` : value;
}

/**
 * The side-legend rows of `plot`. The value column is filled only with Live
 * value on (`showLegendValue`), for the curves the legend below the plot
 * appends a value to; a curve with no live value to show leaves it empty.
 */
export function sideLegendRows(
  plot: Pick<Plot, 'traces' | 'axes' | 'showLegendValue'>,
  liveResults: ReadonlyMap<string, LiveSeriesResult>
): SideLegendRow[] {
  const axes = new Map(plot.axes.map((a) => [a.id, a]));
  return plot.traces
    .filter((t) => t.visible)
    .map((trace) => {
      const row: SideLegendRow = {
        id: trace.id,
        name: traceLabel(trace, plot.traces),
        color: trace.color,
        range: axisRangeText(axes.get(trace.axisId)),
      };
      if (plot.showLegendValue === true) {
        const value = sideLegendValue(trace, liveResults.get(trace.id));
        if (value !== null) row.value = value;
      }
      if (trace.description) row.description = trace.description;
      return row;
    });
}
