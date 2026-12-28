import { captureChartPng, chartThemeFor } from '@slaclab/canopy-charts';
import { init, type ECharts, type EChartsOption } from 'echarts';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Plot } from './types';
import { AnnotationLayer } from './annotations/AnnotationLayer';
import type { ChartDrawingTheme } from './annotationTheme';
import { rulerSettings } from './components/effectiveRulers';
import {
  buildPlotOption,
  computeTraceData,
  plotLayout,
  plotLegendLayout,
  type PlotOptionInput,
} from './components/plotOption';
import { effectiveBackground } from './plotBackground';
import { composeOverlayPng } from './plot/capture';
import { buildProjection, createProjectionStore, type ProjectionInstance } from './plot/geometry';
import { createTraceHostConfig } from './tools/trace/drawing/hostConfig';
import { legendPlacementOf } from './tools/trace/plotView';

/** The pixel ratio of every plot capture (print, export, copy, e-log). */
export const PLOT_CAPTURE_PIXEL_RATIO = 2;

/** The part of an ECharts instance a capture reads. */
export interface CapturableChart {
  getDataURL(opts: { type: 'png'; pixelRatio: number; backgroundColor: string }): string;
  getWidth(): number;
  getHeight(): number;
  /** Merges an option; a capture uses it to show the chart's legend. */
  setOption?(option: { legend: { show: boolean } }): void;
}

/**
 * `capture()` with the chart's own legend shown. A plot whose legend is the
 * side table keeps the chart's legend hidden; an image of the chart would then
 * name no curve, so the capture shows it and hides it again, also when the
 * capture throws.
 */
function withChartLegend<T>(chart: CapturableChart, on: boolean, capture: () => T): T {
  if (!on || !chart.setOption) return capture();
  chart.setOption({ legend: { show: true } });
  try {
    return capture();
  } finally {
    chart.setOption({ legend: { show: false } });
  }
}

// Each mounted plot's chart, keyed by its data-plot-id wrapper. SinglePlot
// registers a proxy over the instance CanopyChart reported ready, so capture
// never goes looking for an ECharts instance in the DOM.
const chartSources = new WeakMap<Element, CapturableChart>();

/**
 * Make `chart` the chart captured for the plot wrapper `wrapper` (the element
 * carrying data-plot-id). Returns the unregister function.
 */
export function registerPlotChart(wrapper: Element, chart: CapturableChart): () => void {
  chartSources.set(wrapper, chart);
  return () => {
    chartSources.delete(wrapper);
  };
}

/** The size of a chart, in CSS pixels. */
export interface PlotSize {
  width: number;
  height: number;
}

/** The size of the first chart mounted in this document; null without one that is laid out. */
export function mountedPlotSize(): PlotSize | null {
  for (const wrapper of document.querySelectorAll('[data-plot-id]')) {
    const chart = chartSources.get(wrapper);
    const [width, height] = [chart?.getWidth() ?? 0, chart?.getHeight() ?? 0];
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

/**
 * The chart as a PNG data URL with its drawings (every
 * `svg[data-annotation-layer]` overlay under `root`, one per grid) composed on
 * top, on `background`. The chart itself is captured by canopy-charts'
 * captureChartPng, so a disposed chart or an ECharts error yields '' rather
 * than throwing. With `drawingsHidden` no overlay is composed. A failed
 * compose (image decode, no 2D context) still yields the chart alone. With
 * `sideLegend` (the plot's legend is the side table) the chart's own legend is
 * shown for the capture and hidden again.
 */
export async function composePlotCapture(
  root: ParentNode,
  chart: CapturableChart,
  background: string,
  pixelRatio: number = PLOT_CAPTURE_PIXEL_RATIO,
  drawingsHidden = false,
  sideLegend = false
): Promise<string> {
  const dataUrl = withChartLegend(
    chart,
    sideLegend,
    () => captureChartPng(chart, { background, pixelRatio }) ?? ''
  );
  if (drawingsHidden || dataUrl === '') return dataUrl;
  const svgs = Array.from(root.querySelectorAll('svg[data-annotation-layer]')).filter(
    (el): el is SVGSVGElement => el instanceof SVGSVGElement
  );
  if (svgs.length === 0) return dataUrl;
  try {
    return await composeOverlayPng(dataUrl, svgs.length === 1 ? svgs[0] : svgs, background, {
      width: chart.getWidth(),
      height: chart.getHeight(),
      pixelRatio,
    });
  } catch {
    return dataUrl;
  }
}

/**
 * Snapshot a mounted plot's chart as a PNG data URL, drawings composed on top
 * (`composePlotCapture`). The effective background (theme default or user
 * override) is baked into the image so the result is legible on paper in
 * both dark and light mode. Resolves null when the plot's chart isn't mounted
 * in this document (e.g. detached to its own window), or when canopy-charts'
 * captureChartPng can't get an image (chart not ready yet, disposed, ECharts
 * error).
 *
 * When `fullscreen` is set, only the popped-out copy is captured. Both copies
 * are mounted with the same `data-plot-id`, and the in-window copy comes first
 * in the DOM, so a plain query would grab the chart the user isn't looking at
 * (and in grid view it's a distorted tile). While the fullscreen copy isn't
 * mounted (e.g. its chart crashed and an error boundary replaced it), the
 * result is null rather than the in-window copy hidden behind the overlay.
 *
 * The chart is the one registered for the wrapper (`registerPlotChart`), not
 * one found in the DOM, so chrome mounted around the chart (a rail, badges)
 * cannot hide it, and a wrapper with nothing registered yields null. With
 * `annotationsHidden` (hide all) no overlay is composed. A plot with a side
 * legend is captured with the chart's own legend shown.
 */
export async function capturePlotPng(
  plot: Plot,
  colorMode: 'dark' | 'light',
  fullscreen = false,
  annotationsHidden = false
): Promise<string | null> {
  const root = document.querySelector(
    fullscreen ? `[data-plot-id="${plot.id}"][data-fullscreen]` : `[data-plot-id="${plot.id}"]`
  );
  if (!root) return null;
  const chart = chartSources.get(root);
  if (!chart) return null;
  const background = effectiveBackground(plot.backgroundColor, chartThemeFor(colorMode));
  const dataUrl = await composePlotCapture(
    root,
    chart,
    background,
    PLOT_CAPTURE_PIXEL_RATIO,
    annotationsHidden,
    legendPlacementOf(plot) === 'side'
  );
  return dataUrl === '' ? null : dataUrl;
}

/** What a plot that is not mounted is drawn from. */
export interface OffScreenPlot extends PlotOptionInput {
  theme: Readonly<ChartDrawingTheme>;
}

/** Render the drawings of `plot` over `chart` into `into`; returns the clean-up. */
function drawDrawings(
  { plot, archiveResults, liveResults, formulaResults, theme }: OffScreenPlot,
  chart: ECharts,
  layout: ReturnType<typeof plotLayout>,
  into: HTMLElement
): () => void {
  const axes = plot.axes.filter((a) => a.visible);
  const binned = [...archiveResults].filter(([, result]) => result.mode === 'binned');
  // ECharts' typings keep getModel(), which the projection reads, private.
  const instance = chart as unknown as ProjectionInstance;
  const projectionStore = createProjectionStore(() => buildProjection(instance, layout, axes));
  projectionStore.bump();
  const config = createTraceHostConfig({
    traceData: computeTraceData(plot.traces, archiveResults, liveResults, formulaResults),
    traces: plot.traces
      .filter((t) => t.visible)
      .map(({ id, axisId, color, displayName, pvName }) => ({
        id,
        axisId,
        color,
        name: displayName || pvName,
      })),
    binnedTraceIds: new Set(binned.map(([id]) => id)),
    archiveEndMs: new Map(
      binned.flatMap(([id, { mean }]) => {
        const last = mean.at(-1);
        return last === undefined ? [] : [[id, last.time] as const];
      })
    ),
    axes,
  });
  const annotations = plot.annotations ?? [];
  const root = createRoot(into);
  flushSync(() =>
    root.render(
      createElement(AnnotationLayer, { projectionStore, annotations, axes, theme, config })
    )
  );
  return () => root.unmount();
}

/**
 * A plot as a PNG data URL without a chart of it on the page: the same option,
 * legend and drawings as a mounted one, at `size`, without the room the drawing
 * rail takes. The chart is drawn before this returns its promise, so the
 * picture shows `shown` as it is at the call. Null when no image can be made.
 */
export async function drawPlotOffScreen(
  shown: OffScreenPlot,
  { width, height }: PlotSize,
  drawingsHidden: boolean
): Promise<string | null> {
  const { plot, theme, liveResults } = shown;
  const root = document.createElement('div');
  root.setAttribute('aria-hidden', 'true');
  root.style.cssText = `position:fixed;left:-${2 * width}px;top:0;width:${width}px;height:${height}px`;
  const [canvas, drawings] = [document.createElement('div'), document.createElement('div')];
  root.append(canvas, drawings);
  document.body.append(root);
  const chart = init(canvas, null, { renderer: 'canvas', width, height });
  let clear = () => {};
  try {
    const fontFamily = getComputedStyle(root).fontFamily || undefined;
    const legend = plotLegendLayout(plot, liveResults, fontFamily, width, height);
    const option: EChartsOption = buildPlotOption({ ...shown, fontFamily, legend });
    chart.setOption(option);
    if (!drawingsHidden && (plot.annotations ?? []).length > 0) {
      const visible = plot.axes.filter((a) => a.visible);
      const rulers = rulerSettings(plot, shown.focusedTraceId);
      clear = drawDrawings(shown, chart, plotLayout(visible, 0, rulers, legend), drawings);
    }
    const dataUrl = await composePlotCapture(
      root,
      chart,
      effectiveBackground(plot.backgroundColor, theme),
      PLOT_CAPTURE_PIXEL_RATIO,
      drawingsHidden,
      legendPlacementOf(plot) === 'side'
    );
    return dataUrl === '' ? null : dataUrl;
  } finally {
    clear();
    chart.dispose();
    root.remove();
  }
}
