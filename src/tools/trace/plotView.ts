// A Trace plot's view settings as the plot strip reads and writes them
// (annotations/plotToggles): the tooltip is on and a left-drag zooms unless the
// plot says otherwise, and only the off-default values are stored.
import type { DragMode, PlotView } from '../../plot/plotToggles';
import type { LegendPlacement, Plot, RulerMode } from '../../types';

/** Trace's drag mode when the plot names none. */
export const TRACE_DEFAULT_DRAG: DragMode = 'zoom';

/** The view settings `plot` shows. */
export function tracePlotView(plot: Pick<Plot, 'showTooltip' | 'dragMode'>): PlotView {
  return { tooltip: plot.showTooltip !== false, drag: plot.dragMode ?? TRACE_DEFAULT_DRAG };
}

/** `plot` with `patch` applied, each field stored only off its default. */
export function withPlotView<P extends Pick<Plot, 'showTooltip' | 'dragMode'>>(
  plot: P,
  patch: Partial<PlotView>
): P {
  const out = { ...plot };
  if (patch.tooltip !== undefined) {
    if (patch.tooltip) delete out.showTooltip;
    else out.showTooltip = false;
  }
  if (patch.drag !== undefined) {
    if (patch.drag === TRACE_DEFAULT_DRAG) delete out.dragMode;
    else out.dragMode = patch.drag;
  }
  return out;
}

/** The legend placements, in the order the Properties field lists them. */
export const LEGEND_PLACEMENTS: readonly LegendPlacement[] = ['bottom', 'side', 'off'];

/** Each legend placement's name, as the Properties field, the toolbar and the menu list it. */
export const LEGEND_LABEL: Readonly<Record<LegendPlacement, string>> = {
  bottom: 'Bottom',
  side: 'Side',
  off: 'Off',
};

/** The ruler modes, in the order the Properties field lists them. */
export const RULER_MODES: readonly RulerMode[] = ['all', 'focus'];

/** Each ruler mode's name, as the Properties field, the toolbar and the menu list it. */
export const RULER_LABEL: Readonly<Record<RulerMode, string>> = {
  all: 'All axes',
  focus: 'Focused curve',
};

export function isLegendPlacement(v: unknown): v is LegendPlacement {
  return typeof v === 'string' && (LEGEND_PLACEMENTS as readonly string[]).includes(v);
}

/** Where `plot` shows its legend. `showLegend` decides "off"; the placement only names the side table. */
export function legendPlacementOf(
  plot: Pick<Plot, 'showLegend' | 'legendPlacement'>
): LegendPlacement {
  if (!plot.showLegend) return 'off';
  return plot.legendPlacement === 'side' ? 'side' : 'bottom';
}

/**
 * Whether a left-click on a legend entry is the chart's own, which takes the
 * curve off the plot and brings it back: the legend is below the plot and
 * Rulers is on every axis. With Rulers on "Focused curve" that click puts the
 * curve in focus instead (PlotArea), and the side table and "off" have no
 * chart legend to click.
 */
export function legendClickToggles(
  plot: Pick<Plot, 'showLegend' | 'legendPlacement' | 'rulers'>
): boolean {
  return legendPlacementOf(plot) === 'bottom' && plot.rulers !== 'focus';
}

/**
 * `plot` with its legend at `placement`: the one writer of `showLegend` and
 * `legendPlacement`, so `showLegend === (placement !== "off")` always holds.
 * `stated` false is for a reader of the older `showLegend` key alone: the
 * placement stays unstated, so the plot writes back the key it was read from.
 */
export function withLegendPlacement<P extends Pick<Plot, 'showLegend' | 'legendPlacement'>>(
  plot: P,
  placement: LegendPlacement,
  stated = true
): P {
  const out = { ...plot, showLegend: placement !== 'off' };
  if (placement === 'side' || (placement === 'off' && stated)) out.legendPlacement = placement;
  else delete out.legendPlacement;
  return out;
}

/** How a plot lays out its rulers and its legend: the two settings the plot's toolbar switches. */
export interface PlotLayout {
  rulers: RulerMode;
  legend: LegendPlacement;
}

/** The layout `plot` shows. */
export function plotLayoutOf(
  plot: Pick<Plot, 'rulers' | 'showLegend' | 'legendPlacement'>
): PlotLayout {
  return { rulers: plot.rulers === 'focus' ? 'focus' : 'all', legend: legendPlacementOf(plot) };
}

/**
 * `plot` with `patch` applied: the one writer of the layout, which the
 * Properties fields and the plot's own controls share. Rulers is stored only
 * as "focus"; the legend goes through `withLegendPlacement`.
 */
export function withPlotLayout<P extends Pick<Plot, 'rulers' | 'showLegend' | 'legendPlacement'>>(
  plot: P,
  patch: Partial<PlotLayout>
): P {
  let out = { ...plot };
  if (patch.rulers !== undefined) {
    if (patch.rulers === 'focus') out.rulers = 'focus';
    else delete out.rulers;
  }
  if (patch.legend !== undefined) out = withLegendPlacement(out, patch.legend);
  return out;
}
