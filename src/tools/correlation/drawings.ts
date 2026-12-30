// Correlation's drawing host rules: which Y a new drawing
// belongs to, and why a stored drawing is not drawn right now. A new one belongs
// to a live Y; a stored one is drawn on a live Y or a recorded set of its
// channel. Both read the same visible-Y list and density fallback `plotOption`
// draws from, so the canvas, the owner rule and the Layers reasons cannot
// disagree. Pure; tool behaviour keys on `DrawingTool.axes`, never on a kind
// string.

import { xSourceChangedIn, type Annotation } from '../../annotations/model';
import type { Catalog, SamplePoint, SnapHit } from '../../annotations/catalog/types';
import { CORRELATION_CATALOG } from '../../annotations/catalog';
import type { Projection } from '../../plot/geometry';
import { nearestPoint, type NearestSeries } from '../../plot/nearestPoint';
import type { RecordedCurve } from '../../record/recordedCurves';
import { channelOf, densityYOf, visibleYs, type CorrelationAxisInput } from './plotOption';
import { densityY, recordedSet, type CorrelationState } from './query';

/** What `correlationOwnerAxisAt` reads besides the pointer. */
export interface CorrelationOwnerContext {
  /** The chart's axis inputs, as `plotOption` receives them. */
  layout: CorrelationAxisInput;
  /** The chart's current projection; null before the first layout. */
  projection: Projection | null;
}

/**
 * The visible Ys of `layout` (or the given `columns`) as nearest-point series:
 * (x, y) samples, axis = series = PV. The magnet and the owner rule both read it.
 */
export function correlationSnapSeries(
  layout: CorrelationAxisInput,
  columns: readonly string[] = visibleYs(layout).columns
): NearestSeries[] {
  const frame = layout.frame;
  if (frame === null) return [];
  const xCells = frame.table.columns.x ?? [];
  return columns.map((column) => {
    const pv = frame.columnPvs[column];
    const yCells = frame.table.columns[column] ?? [];
    const points: SamplePoint[] = [];
    const len = Math.min(xCells.length, yCells.length);
    for (let i = 0; i < len; i++) {
      const x = xCells[i];
      if (x !== null) points.push([x, yCells[i]]);
    }
    return { id: pv, axisId: pv, points };
  });
}

/**
 * The Y PV a new drawing placed at wrapper-local (`px`, `py`) belongs to,
 * or null to place nothing:
 * - density: the density Y
 * - split: the Y of the grid under the pointer
 * - shared and overlay: the magnet hit's Y; else the Y of the series with the
 *   nearest visible point within 24 px (`nearestPoint`); else the first visible Y
 *
 * Never a recorded set: where only one is drawn, nothing is placed.
 */
export function correlationOwnerAxisAt(
  px: number,
  py: number,
  snapHit: SnapHit | null,
  { layout, projection }: CorrelationOwnerContext
): string | null {
  const { columns, pvs } = visibleYs(layout);
  const live = pvs.slice(0, columns.length);
  if (live.length === 0) return null;
  if (layout.view === 'density') {
    const shown = densityYOf(pvs, layout.densityPv);
    return live.find((pv) => pv === shown) ?? null;
  }
  if (layout.axes === 'split') {
    if (projection === null) return null;
    const grid = projection.gridAt(px, py);
    return grid?.axisIds.find((id) => live.includes(id)) ?? null;
  }
  if (snapHit !== null && live.includes(snapHit.axisId)) return snapHit.axisId;
  if (projection !== null) {
    const hit = nearestPoint(correlationSnapSeries(layout, columns), projection, px, py);
    if (hit !== null) return hit.axisId;
  }
  return live[0];
}

/**
 * Why `drawing` is not drawn over `state`'s chart, or null when it is.
 * Computed at render time, never stored. `drawnX` is the X the canvas
 * plots (the frame's X PV); a tool whose `axes` is `'y'` ignores it.
 * `recorded` are the recorded sets drawn, each against its own X.
 */
export function correlationHiddenReason(
  drawing: Annotation,
  state: CorrelationState,
  drawnX: string,
  catalog: Catalog = CORRELATION_CATALOG,
  recorded: readonly RecordedCurve[] = []
): string | null {
  const pv = drawing.axisId;
  const drawn = [
    ...state.ys
      .filter((y) => !Object.prototype.hasOwnProperty.call(state.hidden, y))
      .map((y) => ({ set: y, channel: y, x: drawnX })),
    ...recorded.map((curve) => ({
      set: recordedSet(curve.id),
      channel: channelOf(curve),
      x: curve.xChannel?.name ?? drawnX,
    })),
  ];
  let own = drawn.filter(({ channel }) => channel === pv);
  if (own.length === 0) return state.ys.includes(pv) ? 'series hidden' : 'series removed';
  if (state.view === 'density') {
    const shown = densityYOf(
      drawn.map(({ set }) => set),
      densityY(state)
    );
    own = own.filter(({ set }) => set === shown);
    if (own.length === 0) return 'not the density Y';
  }
  if (own.every(({ x }) => xSourceChangedIn(catalog, drawing, x))) return 'x source changed';
  return null;
}
