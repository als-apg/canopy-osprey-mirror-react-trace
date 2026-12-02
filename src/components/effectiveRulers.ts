// Which axes of a plot draw a ruler, and on which side. Every reader goes
// through here (the layout, the option, the hit zones, the auto-scale badges),
// so the Rulers setting changes them together.
//
// "All axes" (the default): every visible axis draws its ruler on its own
// side unless it has `showRuler: false`. "Focused curve": one ruler, the axis
// of the curve in focus, on the left, whatever its side or `showRuler`.
import type { Axis, Plot, PVTrace, RulerMode } from '../types';

export type RulerSide = 'left' | 'right';

/** What decides the rulers besides the axes themselves. */
export interface RulerSettings {
  /** The plot's `rulers`; absent is "all". */
  mode?: RulerMode;
  /** The axis of the curve in focus; read in focus mode only. */
  focusAxisId?: string;
}

type RulerAxis = Pick<Axis, 'id' | 'orientation' | 'showRuler'>;

export interface EffectiveRuler<A extends RulerAxis = RulerAxis> {
  axis: A;
  side: RulerSide;
}

/**
 * The rulers of `visibleAxes`, in panel order. In focus mode with no curve in
 * focus (nothing drawn) the first visible axis keeps the one ruler, so the
 * plot is never left without a scale.
 */
export function effectiveRulers<A extends RulerAxis>(
  visibleAxes: readonly A[],
  settings: RulerSettings = {}
): EffectiveRuler<A>[] {
  if (settings.mode === 'focus') {
    const axis = visibleAxes.find((a) => a.id === settings.focusAxisId) ?? visibleAxes[0];
    return axis ? [{ axis, side: 'left' }] : [];
  }
  return visibleAxes.filter(hasRuler).map((axis) => ({ axis, side: axis.orientation }));
}

/** Whether `axis` draws its own ruler (line, ticks, labels, title) with Rulers on every axis. */
export function hasRuler(axis: Pick<Axis, 'showRuler'>): boolean {
  return axis.showRuler !== false;
}

type FocusPlot = Pick<Plot, 'axes' | 'traces'>;

/** The curves a plot draws: visible, on a visible axis. In list order. */
export function drawnTraces(plot: FocusPlot): PVTrace[] {
  const visibleAxisIds = new Set(plot.axes.filter((a) => a.visible).map((a) => a.id));
  return plot.traces.filter((t) => t.visible && visibleAxisIds.has(t.axisId));
}

/**
 * The curve in focus: `focusedTraceId` while that curve is drawn, else the
 * first drawn curve. So focus moves on when its curve is hidden or removed, or
 * its axis is hidden; none when the plot draws nothing.
 */
export function focusedTrace(plot: FocusPlot, focusedTraceId?: string | null): PVTrace | undefined {
  const drawn = drawnTraces(plot);
  return drawn.find((t) => t.id === focusedTraceId) ?? drawn[0];
}

/** The ruler settings of `plot` with `focusedTraceId` in focus. */
export function rulerSettings(
  plot: FocusPlot & Pick<Plot, 'rulers'>,
  focusedTraceId?: string | null
): RulerSettings {
  if (plot.rulers !== 'focus') return {};
  return { mode: 'focus', focusAxisId: focusedTrace(plot, focusedTraceId)?.axisId };
}
