// Waveform's surface for the shared plot gestures (plot/gestures.ts): one
// grid, the X axis (element index or the X source) and its y axes — the left
// one, written to the state's `yScale`, and, while the model has a second
// unit, the right one, written to `y2Scale`; the X axis is written to
// `xScale`. A gesture on an axis's gutter acts on that axis alone; one in the
// plot area acts on the X axis and every y axis, as the shared layer says
// (the left axis is the grid's primary y). The grid comes from the drawing
// projection, rebuilt on each laid-out frame.
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { EChartsType } from 'echarts';
import { roundExtent, type Extent, type ProjectionStore } from '../../plot/geometry';
import {
  bandAt,
  usePlotGestures,
  type GestureAxis,
  type PlotGestureSurface,
} from '../../plot/gestures';
import type { DragMode } from '../../plot/plotToggles';
import {
  WAVEFORM_AXIS2_ID,
  WAVEFORM_AXIS_ID,
  type WaveformAxisScale,
  type WaveformState,
} from './query';
import { siteDefaults } from '../../site/store';
import { wheelModifierPage } from '../../workbench/embedding';

/** The width a y axis band claims beside the grid, on either side (the option's insets). */
const Y_BAND_PX = 64;

/** `scale` zoomed to `extent` (bounds rounded to readable values): manual, its log flag kept. */
export function zoomedScale(
  scale: WaveformAxisScale | undefined,
  extent: Extent
): WaveformAxisScale {
  const { min, max } = roundExtent(extent, scale?.log === true);
  return { ...scale, auto: false, min, max };
}

/** `scale` back on auto-scale: only its log flag kept; undefined when nothing is left. */
export function autoScale(scale: WaveformAxisScale | undefined): WaveformAxisScale | undefined {
  return scale?.log === true ? { log: true } : undefined;
}

export interface WaveformGestureInputs {
  /** The stage: the gestures' wrapper. */
  stageRef: RefObject<HTMLDivElement | null>;
  chart: RefObject<EChartsType | null>;
  projection: ProjectionStore;
  state: WaveformState;
  /** The plot has a right y axis (the model has a second unit). */
  rightAxis: boolean;
  update?: (fn: (state: WaveformState) => WaveformState) => void;
  claimsPointer(e: MouseEvent): boolean;
}

type ScaleKey = 'xScale' | 'yScale' | 'y2Scale';

/** The state key an axis's gestures write. */
export function scaleKeyOf(axis: GestureAxis): ScaleKey {
  if (axis.dim === 'x') return 'xScale';
  return axis.id === WAVEFORM_AXIS2_ID ? 'y2Scale' : 'yScale';
}

/** The gesture axis of a y scale: its log flag, auto unless set manual. */
function yAxisOf(id: string, scale: WaveformAxisScale | undefined, fixed: boolean): GestureAxis {
  return { id, dim: 'y', log: scale?.log === true, auto: scale?.auto !== false, fixed };
}

/** Mounts the shared plot gestures on Waveform's stage. */
export function useWaveformGestures({
  stageRef,
  chart,
  projection,
  state,
  rightAxis,
  update,
  claimsPointer,
}: WaveformGestureInputs): void {
  const latest = useRef({ state, update, claimsPointer });
  const axes = useRef<{ x: GestureAxis; ys: GestureAxis[] }>({
    x: { id: 'x', dim: 'x', log: false, auto: true },
    ys: [{ id: WAVEFORM_AXIS_ID, dim: 'y', log: false, auto: true }],
  });
  // The embedding page's wheel choice (`wheel=mod`); its URL is fixed for the mount.
  const [wheelModifier] = useState(() => wheelModifierPage());
  // Rebuilt from the state after each render; a gesture's freeze marks them manual at once.
  useLayoutEffect(() => {
    latest.current = { state, update, claimsPointer };
    const fixed = update === undefined;
    const ys = [yAxisOf(WAVEFORM_AXIS_ID, state.yScale, fixed)];
    if (rightAxis) ys.push(yAxisOf(WAVEFORM_AXIS2_ID, state.y2Scale, fixed));
    axes.current = {
      x: { id: 'x', dim: 'x', log: false, auto: state.xScale?.auto !== false, fixed },
      ys,
    };
  });

  const surface = useMemo<PlotGestureSurface>(() => {
    const live = () => {
      const inst = chart.current;
      return inst && !inst.isDisposed() ? inst : null;
    };
    const grid = () => {
      const proj = projection.get();
      const rect = proj?.grids[0]?.gridRect;
      return rect ? { rect, x: axes.current.x, ys: axes.current.ys } : null;
    };
    // ECharts' index of a y axis: the left one is 0, the right one 1.
    const yIndex = (axis: GestureAxis) => (axis.id === WAVEFORM_AXIS2_ID ? 1 : 0);
    return {
      chart() {
        const ec = live();
        if (!ec) return null;
        return {
          getWidth: () => ec.getWidth(),
          getHeight: () => ec.getHeight(),
          setCursor: (cursor) => ec.getZr?.()?.setCursorStyle(cursor),
        };
      },
      grids() {
        const g = grid();
        return g ? [g] : [];
      },
      axisAt(x, y) {
        const g = grid();
        if (!g) return null;
        const sides = g.ys.map((axis) => ({
          axis,
          side: axis.id === WAVEFORM_AXIS2_ID ? ('right' as const) : ('left' as const),
          slot: 0,
        }));
        return bandAt(x, y, g, sides, Y_BAND_PX);
      },
      extent(axis) {
        const model = (live() as unknown as { getModel?(): unknown } | null)?.getModel?.() as
          | {
              getComponent(
                type: string,
                index: number
              ): { axis?: { scale?: { getExtent?(): [number, number] } } } | undefined;
            }
          | undefined;
        const ext = model
          ?.getComponent(axis.dim === 'x' ? 'xAxis' : 'yAxis', axis.dim === 'x' ? 0 : yIndex(axis))
          ?.axis?.scale?.getExtent?.();
        return ext ? { min: ext[0], max: ext[1] } : null;
      },
      valueAt(axis, _grid, px) {
        const finder = axis.dim === 'x' ? { xAxisIndex: 0 } : { yAxisIndex: yIndex(axis) };
        const v = live()?.convertFromPixel(finder, px);
        return typeof v === 'number' ? v : NaN;
      },
      write(axis, extent) {
        const write = latest.current.update;
        if (!write) return false;
        const k = scaleKeyOf(axis);
        write((s) => ({ ...s, [k]: zoomedScale(s[k], extent) }));
        return true;
      },
      reset(axis) {
        const k = scaleKeyOf(axis);
        latest.current.update?.((s) => ({ ...s, [k]: autoScale(s[k]) }));
      },
      dragMode: (): DragMode => latest.current.state.drag,
      claimsPointer: (e) => latest.current.claimsPointer(e),
      prefs: () => siteDefaults().waveform.plot,
      wheelNeedsModifier: () => wheelModifier,
    };
  }, [chart, projection, wheelModifier]);
  usePlotGestures(stageRef, surface);
}
