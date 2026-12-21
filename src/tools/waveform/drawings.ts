// Waveform's drawing glue: the projection of its one grid,
// bumped through the projection gate, the render-time hide reason that
// binds a drawing to the x the chart plots, to Δ and to its axis, and the
// axis a new drawing belongs to.
//
// Waveform has one grid, one value x axis (element index or an X-source PV's
// values) and one or two y axes: the left one, WAVEFORM_AXIS_ID, and, while
// the model has a second unit, the right one, WAVEFORM_AXIS2_ID. A drawing
// names its axis in `axisId`; a drawing saved before the right axis existed
// names the left one. Pure apart from the store; reaches ECharts only
// through duck-typed instances.
import { xSourceChangedIn, type Annotation } from '../../annotations/model';
import type { AxisRef, SnapHit } from '../../annotations/catalog/types';
import { nearestPoint, type NearestSeries } from '../../plot/nearestPoint';
import type { Catalog } from '../../annotations/catalog/types';
import { WAVEFORM_CATALOG } from '../../annotations/catalog';
import {
  buildProjection,
  createProjectionStore,
  type Projection,
  type ProjectionInstance,
  type ProjectionLayout,
  type ProjectionStore,
} from '../../plot/geometry';
import {
  createProjectionGate,
  readProjectionFrame,
  type GateInstance,
} from '../../plot/projectionGate';
import { WAVEFORM_GRID_INSETS } from './plotOption';
import { WAVEFORM_AXIS2_ID, WAVEFORM_AXIS_ID } from './query';
import type { WaveformModel } from './model';

export { WAVEFORM_AXIS2_ID, WAVEFORM_AXIS_ID } from './query';

/** The fallback when the chart's model has no grid rect: the option's plain insets. */
const LAYOUT: ProjectionLayout = {
  axisIndexMap: new Map([
    [WAVEFORM_AXIS_ID, 0],
    [WAVEFORM_AXIS2_ID, 1],
  ]),
  gridTop: WAVEFORM_GRID_INSETS.top,
  gridBottom: WAVEFORM_GRID_INSETS.bottom,
  gridLeft: WAVEFORM_GRID_INSETS.left,
  gridRight: WAVEFORM_GRID_INSETS.right,
};

const AXES = [{ id: WAVEFORM_AXIS_ID }, { id: WAVEFORM_AXIS2_ID }] as const;

/**
 * The drawing axes of a model, left first: the left one alone (named "Y", as
 * before the right axis existed), or, with a second unit, both, each named
 * for its side and carrying its unit.
 */
export function waveformDrawingAxes(
  model: Pick<WaveformModel, 'unit' | 'unit2'> | null | undefined
): AxisRef[] {
  const unit = model?.unit ?? null;
  const unit2 = model?.unit2 ?? null;
  const units = (u: string | null) => (u ? { units: u } : {});
  if (unit2 === null) return [{ id: WAVEFORM_AXIS_ID, name: 'Y', ...units(unit) }];
  return [
    { id: WAVEFORM_AXIS_ID, name: 'Left Y', ...units(unit) },
    { id: WAVEFORM_AXIS2_ID, name: 'Right Y', ...units(unit2) },
  ];
}

/** What the projection reads from the chart: the projection and the gate slices. */
export type WaveformChartInstance = ProjectionInstance & GateInstance;

/**
 * The single-grid projection source: x axis 0 (value x — index or the X source),
 * y axis 0 as WAVEFORM_AXIS_ID and, while `rightAxis()` says the chart has
 * one, y axis 1 as WAVEFORM_AXIS2_ID; the grid's laid-out rect from the
 * instance model, else the option's insets. A drawing on an axis the chart
 * does not have projects nowhere. Null while no live chart exists. Resolves
 * the instance on every call; never caches one.
 */
export function waveformProjectionSource(
  getInstance: () => WaveformChartInstance | null | undefined,
  rightAxis: () => boolean = () => false
): () => Projection | null {
  return () => {
    const instance = getInstance();
    if (!instance || instance.isDisposed?.()) return null;
    const right = rightAxis();
    return buildProjection(instance, LAYOUT, AXES, (id) =>
      id === WAVEFORM_AXIS2_ID && !right
        ? null
        : { gridIndex: 0, xAxisIndex: 0, yAxisIndex: id === WAVEFORM_AXIS2_ID ? 1 : 0 }
    );
  };
}

/** Waveform's projection store with its bump gate. */
export interface WaveformProjection {
  /** The store the overlay subscribes to. */
  store: ProjectionStore;
  /**
   * Call on ECharts `finished` (and resize): bumps only when the size, the
   * grid rect or an axis extent changed since the last bump. Returns whether
   * it bumped.
   */
  finished(): boolean;
  /** Forget the last frame (e.g. a new instance), so the next `finished` bumps. */
  reset(): void;
}

/**
 * A projection store over the chart `getInstance` returns, bumped through the
 * gate; `rightAxis` says, at call time, whether the chart has a right y axis.
 */
export function createWaveformProjection(
  getInstance: () => WaveformChartInstance | null | undefined,
  rightAxis: () => boolean = () => false
): WaveformProjection {
  const store = createProjectionStore(waveformProjectionSource(getInstance, rightAxis));
  const gate = createProjectionGate(() => store.bump());
  return {
    store,
    finished() {
      const instance = getInstance();
      if (!instance || instance.isDisposed?.()) return false;
      // Both y axes: the right one appearing or going is a change of frame.
      return gate.offer(readProjectionFrame(instance, { grids: 1, xAxes: 1, yAxes: 2 }));
    },
    reset() {
      gate.reset();
    },
  };
}

/** The hide reasons this plot gives. */
export const X_SOURCE_CHANGED = 'x source changed';
export const DELTA_CHANGED = 'Δ changed';
export const NO_RIGHT_AXIS = 'no right axis';

/**
 * Why `drawing` is hidden at render time, else null. `rendered` is
 * `renderedXSource(model, frames)`; `deltaOn` is whether the chart draws Δ.
 *   - "x source changed": the drawing's `xRef` differs from `rendered`. A tool
 *     with `axes === 'y'` (H-line) ignores x, as does a drawing with no `xRef`.
 *   - "Δ changed": Δ on/off differs from the drawing's `delta`.
 *   - "no right axis": the drawing is on the right axis (`axisId` 'y2') and
 *     the plot has none (`rightAxis` false), unless its tool ignores y (V-line).
 * Never mutates; the drawing returns once the context matches again.
 */
export function waveformHiddenReason(
  drawing: Annotation,
  rendered: string,
  deltaOn: boolean,
  catalog: Catalog = WAVEFORM_CATALOG,
  rightAxis = false
): string | null {
  if (xSourceChangedIn(catalog, drawing, rendered)) return X_SOURCE_CHANGED;
  if ((drawing.delta === true) !== deltaOn) return DELTA_CHANGED;
  if (drawing.axisId === WAVEFORM_AXIS2_ID && !rightAxis) {
    const tool = catalog.byKind(drawing.kind);
    if (tool?.axes !== 'x') return NO_RIGHT_AXIS;
  }
  return null;
}

/**
 * The axis a new drawing placed at (`px`, `py`) belongs to, as in
 * Correlation's overlay: the axis of the curve the magnet snapped to, else of
 * the drawn curve nearest the pointer, else the left axis.
 */
export function waveformOwnerAxisAt(
  px: number,
  py: number,
  snapHit: SnapHit | null,
  series: readonly NearestSeries[],
  projection: Projection | null
): string {
  const axes = new Set(series.map((s) => s.axisId));
  if (snapHit !== null && axes.has(snapHit.axisId)) return snapHit.axisId;
  if (projection !== null) {
    const hit = nearestPoint(series, projection, px, py);
    if (hit !== null) return hit.axisId;
  }
  return WAVEFORM_AXIS_ID;
}
