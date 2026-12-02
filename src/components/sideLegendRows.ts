// The rows of a plot's side legend (plot/SideLegend): one per visible curve,
// in list order, as the legend below the plot lists them.
import { formatValue } from '@slaclab/canopy-charts';
import type { LiveSeriesResult } from '../hooks/useLiveSeries';
import type { SideLegendRow } from '../plot/SideLegend';
import { traceLabel } from '../traceLabel';
import type { Axis, Plot } from '../types';
import { legendValueText } from './plotOption';

/** What the range column shows for a curve on an auto-scaled axis. */
export const AUTO_RANGE = 'auto';

/** The range column of `axis`: "min … max" when it is fixed, else "auto". */
export function axisRangeText(axis: Pick<Axis, 'autoScale' | 'min' | 'max'> | undefined): string {
  if (!axis || axis.autoScale || axis.min === undefined || axis.max === undefined) {
    return AUTO_RANGE;
  }
  return `${formatValue(axis.min)} … ${formatValue(axis.max)}`;
}

/**
 * The side-legend rows of `plot`. The value column is filled only with Live
 * value on (`showLegendValue`), from the same text the legend below the plot
 * appends; a curve with no live value to show leaves it empty.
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
        const value = legendValueText(trace, liveResults.get(trace.id));
        if (value !== null) row.value = value;
      }
      if (trace.description) row.description = trace.description;
      return row;
    });
}
