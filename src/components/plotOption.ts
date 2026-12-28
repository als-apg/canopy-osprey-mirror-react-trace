// The ECharts option of one Trace plot, as a pure function of the plot and its
// data. The chart (SinglePlot) and the Code tab both build it here, so what the
// Code tab prints is what the chart draws.
import { useMemo } from 'react';
import type { EChartsOption, LegendComponentOption, TooltipComponentOption } from 'echarts';
import {
  baseChartOption,
  chartAxisStyle,
  formatAxisTick,
  formatValue,
  type ChartTheme,
} from '@slaclab/canopy-charts';
import { formatDuration } from '../annotations/catalog/format';
import { isColorLiteral } from '../annotationTheme';
import { effectiveBackground } from '../plotBackground';
import type { Axis, Plot, PVTrace } from '../types';
import type { ArchiveSeriesResult } from '../hooks/useArchiveSeries';
import type { LiveSeriesResult } from '../hooks/useLiveSeries';
import type { FormulaSeriesResult } from '../hooks/useFormulaSeries';
import { archiveErrorNotice } from '../api/archiveErrors';
import { nsToMs, resolveTimeWindow, type TimeWindowNs } from '../api/time';
import { tooltipOption, type ReadoutDock } from '../plot/readoutDock';
import { lowerBound } from '../tools/trace/drawing/snap';
import { LEGEND_MENU_OPTION } from '../tools/contextMenu';
import { legendPlacementOf } from '../tools/trace/plotView';
import { AXIS_BADGE_GAP, AXIS_BADGE_SIZE } from '../tools/trace/plot/AxisBadges';
import {
  LEGEND_BOTTOM,
  LEGEND_FONT_SIZE,
  ONE_ROW_LEGEND,
  legendLayout,
  legendTextWidths,
  type LegendLayout,
  type TextMeasurer,
} from './legendLayout';
import { echartsLineType, echartsSymbol } from '../curveStyle';
import { axisTitle } from '../embed/plotConfig';
import { traceLabel } from '../traceLabel';
import { AXIS_OFFSET } from './axisHitTest';
import {
  overlaidPlot,
  shiftText,
  utcText,
  withoutRecordedGaps,
  type PlotOverlay,
} from './record/overlay';
import {
  effectiveRulers,
  rulerSettings,
  type RulerSettings,
  type RulerSide,
} from './effectiveRulers';
import {
  bandLineData,
  breaksOnGaps,
  extensionAnchor,
  heldFrom,
  isResumePoint,
  nearestSample,
  traceLineData,
  traceSamples,
  withLiveResumes,
  type LinePoint,
} from './traceGaps';
import {
  invalidMarkerSeries,
  invalidStretches,
  isInvalid,
  xAxisLabelMargin,
  type PlotSample,
} from './invalidGaps';

function formatCrosshairTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// Live value in the legend: the latest live value of a curve, at the
// PV's precision and with its units, or null when there is none to show. A
// number is shown as the SDK formats it (`displayValue`): it knows whether the
// PV has a precision, which `precision` (0 when none) cannot tell.
// Formula and archive-only curves have no live value; a disconnected PV (or
// a socket that dropped) keeps its last value in `latest`, which would be
// stale, so it shows none.
export function legendValueText(trace: PVTrace, live: LiveSeriesResult | undefined): string | null {
  if (trace.kind === 'formula' || !trace.useLive) return null;
  const v = live?.latest;
  if (!live?.connected || !v?.connected) return null;
  if (typeof v.value === 'number' && Number.isFinite(v.value)) return v.displayValue;
  if (typeof v.value === 'string' || typeof v.value === 'boolean') {
    const text = String(v.value);
    return v.units ? `${text} ${v.units}` : text;
  }
  return null; // waveforms and empty values have no one value to show
}

// Human-readable signed offset between the cursor and the sample we're showing.
// "0s" when within ±0.5s; otherwise "−12s", "+3m", "+1.4h" etc.
function formatTimeOffset(deltaMs: number): string {
  const abs = Math.abs(deltaMs);
  if (abs < 500) return '0s';
  const sign = deltaMs < 0 ? '−' : '+';
  if (abs < 60_000) return `${sign}${Math.round(abs / 1000)}s`;
  if (abs < 3_600_000) return `${sign}${Math.round(abs / 60_000)}m`;
  if (abs < 86_400_000) return `${sign}${(abs / 3_600_000).toFixed(1)}h`;
  return `${sign}${(abs / 86_400_000).toFixed(1)}d`;
}

/**
 * How the read-out dates a held value (the archive's last sample before the
 * window): when it was archived and how long before `nowMs` that was, as
 * "last archived 2026-11-24 08:31:07, 12 d 3 h ago".
 */
export function lastArchivedText(sampledMs: number, nowMs: number): string {
  return `last archived ${formatCrosshairTime(sampledMs)}, ${formatDuration(nowMs - sampledMs)} ago`;
}

// The alarm severities a read-out names. Anything else a sample carries (one
// read from a file, say) shows no severity: the tooltip is HTML.
const SHOWN_SEVERITIES: ReadonlySet<string> = new Set(['MINOR', 'MAJOR', 'INVALID']);

// Escape text for interpolation into the tooltip's HTML.
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Alarm colouring: the tint of a live segment whose starting sample is in
// alarm. Chart colours, not chrome, so hex by design (like chartTheme's): the
// conventional EPICS reading of yellow for MINOR and red for MAJOR, legible on
// both chart backgrounds. INVALID samples are not tinted: the line breaks at
// them and a marker under the axis shows the stretch (invalidGaps.ts).
export type AlarmTint = 'MINOR' | 'MAJOR';
export const ALARM_TINTS: Readonly<Record<AlarmTint, string>> = {
  MINOR: '#f1c21b',
  MAJOR: '#da1e28',
};
const ALARM_ORDER: readonly AlarmTint[] = ['MINOR', 'MAJOR'];

/**
 * The tinted runs of `points` per severity, as line data with a null marker
 * ending each run. Segment i (points[i] to points[i + 1]) takes the severity
 * of the live sample at points[i]: with `step: 'end'` that is the value it
 * draws. Points with no live sample (archive, gap markers) are untinted and
 * keep the curve colour; so is the last point, which starts no segment.
 */
function alarmRuns(
  points: readonly LinePoint[],
  live: LiveSeriesResult | undefined
): Map<AlarmTint, LinePoint[]> {
  const runs = new Map<AlarmTint, LinePoint[]>();
  if (!live || live.points.length === 0) return runs;
  const severityAt = new Map<number, string>();
  for (const p of live.points) severityAt.set(p.time, p.severity);
  let open: AlarmTint | null = null;
  for (let i = 0; i < points.length; i++) {
    const here = points[i];
    const next = points[i + 1];
    const sev = severityAt.get(here[0]);
    const tint: AlarmTint | null =
      next !== undefined &&
      here[1] !== null &&
      next[1] !== null &&
      (sev === 'MINOR' || sev === 'MAJOR')
        ? sev
        : null;
    if (open !== null && open !== tint) {
      // The previous run ended at `here`; break its line there.
      runs.get(open)!.push([here[0], null]);
      open = null;
    }
    if (tint === null) continue;
    let run = runs.get(tint);
    if (!run) runs.set(tint, (run = []));
    if (open !== tint) run.push(here);
    run.push(next!);
    open = tint;
  }
  return runs;
}

// Grid insets shared by the option builder and the per-axis hit-zones, so the
// pointer listeners hit-test against the exact numbers ECharts lays out with.
export const GRID_TOP = 40;
// The bottom inset with the legend on one row; each further row adds its
// height (legendLayout.ts).
export const GRID_BOTTOM = 60;
// Gap between a pinned tooltip and the grid's top-right corner.
const PIN_INSET = 8;
/** Focus mode: the strength of a curve whose axis is not the one in focus. */
export const UNFOCUSED_OPACITY = 0.35;

/** Tidy rulers: the longest tick label, in characters. */
export const TIDY_TICK_CHARS = 6;
// Tidy rulers: the title runs level above its ruler, on the line over the
// auto-scale badge, and is cut to the room one ruler has.
const TIDY_TITLE_GAP = AXIS_BADGE_GAP + AXIS_BADGE_SIZE + 2;
const TIDY_TITLE_WIDTH = AXIS_OFFSET - 8;

/**
 * A tick label of at most `TIDY_TICK_CHARS` characters: the value at the most
 * significant digits (four at most) that fit, plain or in exponent form
 * (`1.23e6`). Ticks closer together than the digits that fit can tell apart
 * print the same label. Only a negative value with a three-digit exponent has
 * no form that short.
 */
export function formatTidyTick(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  let shortest = '';
  for (let digits = 4; digits >= 1; digits--) {
    const rounded = Number(v.toPrecision(digits));
    for (const text of [String(rounded), rounded.toExponential()]) {
      const label = text.replace('e+', 'e');
      if (label.length <= TIDY_TICK_CHARS) return label;
      shortest = label;
    }
  }
  return shortest;
}

export interface PlotLayout {
  /** ECharts links series to axes by index: yAxis slot per visible axis id. */
  axisIndexMap: Map<string, number>;
  /**
   * Position of each visible axis that draws its ruler among the rulers on its
   * side (left/right). An axis without a ruler (effectiveRulers.ts) has no
   * entry.
   */
  sideIndexMap: Map<string, number>;
  /** The side each ruler is drawn on; the same keys as `sideIndexMap`. */
  sideMap: Map<string, RulerSide>;
  gridTop: number;
  gridBottom: number;
  gridLeft: number;
  gridRight: number;
}

/**
 * Tick labels for an axis with a set range. ECharts labels the range's edges
 * with their raw values, and a pan or zoom leaves them as long as
 * 109.63855421686748, which runs into the next axis. Round every label to
 * three decimals below the span's leading digit (a span of 100 shows 109.6, a
 * span of 2 shows 1.386); ticks already that coarse keep their own text.
 */
export function spanTickFormatter(
  min: number | undefined,
  max: number | undefined
): (v: number) => string {
  const span = min !== undefined && max !== undefined ? Math.abs(max - min) : NaN;
  if (!Number.isFinite(span) || span === 0) return formatAxisTick;
  const decimals = Math.min(20, Math.max(0, 3 - Math.floor(Math.log10(span))));
  return (v: number) => formatAxisTick(Number(v.toFixed(decimals)));
}

/** How far a left Y axis's name sits out from its axis line. */
export const AXIS_NAME_GAP = 65;

/** How far a left Y axis's name (11 px, rotated) reaches out past its gap. */
export const AXIS_NAME_EXTENT = 14;

/**
 * Free space kept between the outermost axis name and the drawing rail, or
 * the plot's left edge without one.
 */
export const AXIS_NAME_CLEARANCE = 4;

/**
 * Axis slots and grid insets for a plot's visible axes, in panel order. Every
 * visible axis takes a yAxis slot, so its curves keep its scale; only the ones
 * that draw a ruler take a place on their side and room in the grid margins.
 * `railRight` is the x of the drawing rail's right edge when the plot shows
 * one (0: no rail): the left gutter widens until the outermost left ruler's
 * name clears the rail, which floats over that gutter, or without one the
 * plot's left edge. `rulers` is the plot's Rulers setting (`rulerSettings`);
 * absent, every axis draws its own. `legend` is the layout of the legend
 * below the plot (`plotLegendLayout`), whose rows after the first deepen the
 * bottom inset; absent, the legend is one row.
 */
export function plotLayout(
  visibleAxes: readonly Axis[],
  railRight = 0,
  rulers?: RulerSettings,
  legend: LegendLayout = ONE_ROW_LEGEND
): PlotLayout {
  const axisIndexMap = new Map<string, number>();
  visibleAxes.forEach((axis, idx) => {
    axisIndexMap.set(axis.id, idx);
  });

  // Axes sharing a side (left/right) would otherwise stack at the same spot and
  // overlap, so we offset each one outward by its position within that side.
  const sideIndexMap = new Map<string, number>();
  const sideMap = new Map<string, RulerSide>();
  let leftAxesCount = 0;
  let rightAxesCount = 0;
  for (const { axis, side } of effectiveRulers(visibleAxes, rulers)) {
    sideMap.set(axis.id, side);
    if (side === 'right') sideIndexMap.set(axis.id, rightAxesCount++);
    else sideIndexMap.set(axis.id, leftAxesCount++);
  }

  return {
    axisIndexMap,
    sideIndexMap,
    sideMap,
    gridTop: GRID_TOP,
    gridBottom: GRID_BOTTOM + legend.extraInset,
    gridLeft: gridLeftFor(leftAxesCount, railRight),
    gridRight: (rightAxesCount > 0 ? 70 : 20) + Math.max(0, rightAxesCount - 1) * AXIS_OFFSET,
  };
}

/**
 * The grid's left inset: 70 px with no left axis; with one, room for the
 * first axis's name past the rail (or the plot's edge) and AXIS_OFFSET per
 * further left axis.
 */
function gridLeftFor(leftAxesCount: number, railRight: number): number {
  if (leftAxesCount === 0) return 70;
  const outer = (leftAxesCount - 1) * AXIS_OFFSET;
  // The outermost name reaches out to gridLeft - outer - gap - extent.
  return railRight + AXIS_NAME_CLEARANCE + AXIS_NAME_EXTENT + AXIS_NAME_GAP + outer;
}

/** Legend label -> live value text, for a plot with "Live value in legend" on; empty otherwise. */
function legendValueTexts(
  plot: Plot,
  liveResults: ReadonlyMap<string, LiveSeriesResult>
): Map<string, string> {
  const values = new Map<string, string>();
  if (plot.showLegendValue !== true) return values;
  for (const trace of plot.traces) {
    if (!trace.visible) continue;
    const text = legendValueText(trace, liveResults.get(trace.id));
    if (text !== null) values.set(traceLabel(trace, plot.traces), text);
  }
  return values;
}

/** A legend entry as the chart prints it: the curve's label, then its live value if it has one. */
function legendEntryText(name: string, values: ReadonlyMap<string, string>): string {
  const value = values.get(name);
  return value === undefined ? name : `${name}: ${value}`;
}

/**
 * How the legend below `plot` is laid out in a chart `width` x `height` px:
 * the rows its entries wrap onto, measured as the chart draws them (label,
 * live value, `fontFamily`), or one scrolling row past the cap
 * (legendLayout.ts). One row for a legend that is off or beside the plot, for
 * a chart that is not laid out (a width of 0), and where text cannot be
 * measured.
 */
export function plotLegendLayout(
  plot: Plot,
  liveResults: ReadonlyMap<string, LiveSeriesResult>,
  fontFamily: string | undefined,
  width: number,
  height: number,
  measure?: TextMeasurer
): LegendLayout {
  if (!(width > 0) || legendPlacementOf(plot) !== 'bottom') return ONE_ROW_LEGEND;
  const values = legendValueTexts(plot, liveResults);
  const texts = plot.traces
    .filter((t) => t.visible)
    .map((t) => legendEntryText(traceLabel(t, plot.traces), values));
  const widths = legendTextWidths(texts, fontFamily, measure);
  return widths === null ? ONE_ROW_LEGEND : legendLayout(widths, width, height);
}

export interface PlotOptionInput {
  plot: Plot;
  archiveResults: ReadonlyMap<string, ArchiveSeriesResult>;
  liveResults: ReadonlyMap<string, LiveSeriesResult>;
  formulaResults: ReadonlyMap<string, FormulaSeriesResult>;
  theme: Readonly<ChartTheme>;
  /** Chart text family; undefined until the host font has loaded. */
  fontFamily?: string;
  /**
   * The visible window the x axis spans. Given, every series is also cut to it
   * (plus one neighbour sample each side) so auto-scaled Y axes fit what is on
   * screen; absent (the Code tab) the axis spans the configured range and the
   * data is printed whole.
   */
  viewWindow?: TimeWindowNs;
  /**
   * Where the configured range ends when no `viewWindow` is given (epoch ms);
   * absent, the current time.
   */
  endMs?: number;
  /**
   * Precomputed per-trace line data (see `computeTraceData`). SinglePlot
   * memoizes it once per result change and passes it in; absent (the Code
   * tab, pure tests) the builder computes it itself, with identical output.
   */
  traceData?: TraceDataMap;
  /** Precomputed per-trace samples (see `computeTraceSamples`), the same way. */
  samples?: TraceSampleMap;
  /**
   * The plot's read-out dock: the tooltip docks in a free corner of the plot
   * and its grip moves it. Absent (the Code tab, pure tests) the tooltip
   * follows the cursor, or keeps the top-right corner while pinned.
   */
  readoutDock?: ReadoutDock;
  /**
   * The curve in focus (session state, effectiveRulers.ts `focusedTrace`).
   * Read only while the plot's Rulers is "Focused curve"; absent (the Code
   * tab, pure tests) the first drawn curve is in focus.
   */
  focusedTraceId?: string | null;
  /**
   * The layout of the legend below the plot at the chart's size
   * (`plotLegendLayout`): its rows deepen the grid's bottom inset, and past
   * the cap it scrolls. Absent (the Code tab, pure tests) the legend is one
   * row and the option names no legend type.
   */
  legend?: LegendLayout;
  /**
   * The x of the drawing rail's right edge when the plot shows the rail
   * (`plotLayout`'s `railRight`); absent (the Code tab, no rail) is 0.
   */
  railRight?: number;
  /**
   * The recorded curves drawn beside the plot's own, and the time offset of
   * those (record/overlay.ts). The plot and the results above stay without
   * them; `traceData` and `samples` are of the plot as it is drawn. Absent,
   * the plot has live curves only, at their own times.
   */
  overlay?: PlotOverlay;
}

/**
 * Per-trace `[time, value]` arrays keyed by trace id, covering the visible
 * traces. Sorted ascending by time; `[t, null]` entries are gap markers (see
 * traceGaps.ts). The chart series and the drawing overlay read the same map.
 */
export type TraceDataMap = ReadonlyMap<string, LinePoint[]>;

/**
 * Per-trace samples keyed by trace id, INVALID ones included with their
 * severity (traceGaps.ts `traceSamples`). The tooltip and the INVALID markers
 * read it.
 */
export type TraceSampleMap = ReadonlyMap<string, readonly PlotSample[]>;

/** The line data of every visible trace of `traces`, from the result maps. */
export function computeTraceData(
  traces: readonly PVTrace[],
  archiveResults: ReadonlyMap<string, ArchiveSeriesResult>,
  liveResults: ReadonlyMap<string, LiveSeriesResult>,
  formulaResults: ReadonlyMap<string, FormulaSeriesResult>
): TraceDataMap {
  const traceData = new Map<string, LinePoint[]>();
  for (const trace of traces) {
    if (!trace.visible) continue;
    traceData.set(
      trace.id,
      traceLineData(
        trace,
        archiveResults.get(trace.id),
        liveResults.get(trace.id),
        formulaResults.get(trace.id)
      )
    );
  }
  return traceData;
}

/** The samples of every visible trace of `traces`, from the result maps. */
export function computeTraceSamples(
  traces: readonly PVTrace[],
  archiveResults: ReadonlyMap<string, ArchiveSeriesResult>,
  liveResults: ReadonlyMap<string, LiveSeriesResult>,
  formulaResults: ReadonlyMap<string, FormulaSeriesResult>
): TraceSampleMap {
  const out = new Map<string, readonly PlotSample[]>();
  for (const trace of traces) {
    if (!trace.visible) continue;
    out.set(
      trace.id,
      traceSamples(
        trace,
        archiveResults.get(trace.id),
        liveResults.get(trace.id),
        formulaResults.get(trace.id)
      )
    );
  }
  return out;
}

/** `computeTraceSamples`, memoized like `useTraceData`. */
export function useTraceSamples(
  traces: readonly PVTrace[],
  archiveResults: ReadonlyMap<string, ArchiveSeriesResult>,
  liveResults: ReadonlyMap<string, LiveSeriesResult>,
  formulaResults: ReadonlyMap<string, FormulaSeriesResult>
): TraceSampleMap {
  return useMemo(
    () => computeTraceSamples(traces, archiveResults, liveResults, formulaResults),
    [traces, archiveResults, liveResults, formulaResults]
  );
}

/**
 * `computeTraceData`, memoized on the trace list and the three result maps:
 * the same Map instance comes back while none of them changes, so a re-render
 * for an unrelated reason (hover, width, font) does not recompute the lines.
 */
export function useTraceData(
  traces: readonly PVTrace[],
  archiveResults: ReadonlyMap<string, ArchiveSeriesResult>,
  liveResults: ReadonlyMap<string, LiveSeriesResult>,
  formulaResults: ReadonlyMap<string, FormulaSeriesResult>
): TraceDataMap {
  return useMemo(
    () => computeTraceData(traces, archiveResults, liveResults, formulaResults),
    [traces, archiveResults, liveResults, formulaResults]
  );
}

// A step line's hold point, a live resume point, or the archive's value held
// at the window start: not a sample there, so it never draws a symbol.
interface HoldPoint {
  value: [number, number];
  symbol: 'none';
}

type SeriesData = Float64Array | (LinePoint | HoldPoint)[];

// Every line series here may be fed flat typed-array data (toSeriesData), so each
// declares XY_DIMENSIONS. Without it ECharts' development build asserts
// ("dimensions must be given if data is TypedArray."), which the production build
// strips. The x and y dimensions map to the two values of each point (#187).
const XY_DIMENSIONS = ['x', 'y'];

/**
 * Series data for line points. Without a break it is a flat
 * [t0, v0, t1, v1, ...] typed array, which ECharts treats as primitive data:
 * setOption neither deep-clones it nor runs each point through its option
 * preprocessors. With breaks it stays point data, and a step line (`hold`)
 * first holds its last value up to each break, so the step reaches the gap.
 * A live resume point (traceGaps `withLiveResumes`) becomes a hold point on
 * either line type, so the line resumes there without a sample's symbol. So
 * does, with `symbols` (the series draws them), the archive's value held at
 * the window start (traceGaps `heldFrom`), which only ever comes first: the
 * line starts from it, and a window with nothing else shows no lone point.
 */
function toSeriesData(points: readonly LinePoint[], hold: boolean, symbols: boolean): SeriesData {
  const held = symbols && points.length > 0 && heldFrom(points[0]) !== undefined;
  const resumes = held || points.some(isResumePoint);
  if (!resumes && !points.some((p) => p[1] === null)) {
    const out = new Float64Array(points.length * 2);
    for (let i = 0; i < points.length; i++) {
      out[2 * i] = points[i][0];
      out[2 * i + 1] = points[i][1] as number;
    }
    return out;
  }
  if (!hold && !resumes) return points as LinePoint[];
  const out: (LinePoint | HoldPoint)[] = [];
  let prev: number | null = null;
  for (const p of points) {
    if (isResumePoint(p) || (held && p === points[0])) {
      out.push({ value: [p[0], p[1] as number], symbol: 'none' });
    } else {
      if (hold && p[1] === null && prev !== null) {
        out.push({ value: [p[0], prev], symbol: 'none' });
      }
      out.push(p);
    }
    prev = p[1];
  }
  return out;
}

// The last series data built from each line array (they are replaced, not
// mutated, when their samples change), with the cut it was built for.
const seriesCache = new WeakMap<
  readonly LinePoint[],
  { start: number; end: number; hold: boolean; symbols: boolean; data: SeriesData }
>();

/**
 * Series data for `data` cut to [fromMs, toMs] plus one neighbour sample on
 * each side, so the line still runs to both plot edges and auto-scaled Y axes
 * fit what is on screen. Binary search over the sorted line; gap markers
 * inside the cut are kept. While neither the samples nor the cut change, the
 * same data object comes back, so a plot that scrolls between samples (a
 * following plot moves its window on animation frames) costs ECharts no
 * series rebuild. No window: the whole line.
 */
// The bounds of `data` cut to the window plus one neighbour each side.
function cutBounds(
  data: readonly LinePoint[],
  window?: { fromMs: number; toMs: number }
): [number, number] {
  if (!window) return [0, data.length];
  return [
    Math.max(0, lowerBound(data, window.fromMs, false) - 1),
    Math.min(data.length, lowerBound(data, window.toMs, true) + 1),
  ];
}

function cutLine(
  data: readonly LinePoint[],
  window?: { fromMs: number; toMs: number }
): readonly LinePoint[] {
  const [start, end] = cutBounds(data, window);
  return start === 0 && end === data.length ? data : data.slice(start, end);
}

function seriesData(
  data: readonly LinePoint[],
  hold: boolean,
  window?: { fromMs: number; toMs: number },
  // The series draws a symbol per point (see toSeriesData).
  symbols = false
): SeriesData {
  const [start, end] = cutBounds(data, window);
  const cached = seriesCache.get(data);
  if (
    cached &&
    cached.start === start &&
    cached.end === end &&
    cached.hold === hold &&
    cached.symbols === symbols
  ) {
    return cached.data;
  }
  const built = toSeriesData(
    start === 0 && end === data.length ? data : data.slice(start, end),
    hold,
    symbols
  );
  seriesCache.set(data, { start, end, hold, symbols, data: built });
  return built;
}

/**
 * The ECharts option of one time plot. The chart and the Code tab both call
 * this, so what the Code tab prints is what the chart draws.
 */
export function buildPlotOption({
  plot: ownPlot,
  archiveResults: ownArchive,
  liveResults: ownLive,
  formulaResults: ownFormula,
  overlay,
  theme,
  fontFamily,
  viewWindow,
  endMs,
  traceData: precomputed,
  samples: precomputedSamples,
  readoutDock,
  focusedTraceId,
  legend,
  railRight = 0,
}: PlotOptionInput) {
  const drawnPlot = overlaidPlot(
    {
      plot: ownPlot,
      archiveResults: ownArchive,
      liveResults: ownLive,
      formulaResults: ownFormula,
    },
    overlay
  );
  const { plot, archiveResults, liveResults, formulaResults, curves: overlaid } = drawnPlot;
  const visibleAxes = plot.axes.filter((a) => a.visible);
  const visibleTraces = plot.traces.filter((t) => t.visible);
  const labels = new Map(plot.traces.map((t) => [t.id, traceLabel(t, plot.traces)]));
  const rulers = rulerSettings(plot, focusedTraceId);
  const { axisIndexMap, sideIndexMap, sideMap, gridBottom, gridLeft, gridRight } = plotLayout(
    visibleAxes,
    railRight,
    rulers,
    legend
  );
  // The axis whose ticks the horizontal gridlines follow: the first ruler.
  const gridlineAxisId = visibleAxes.find((a) => sideMap.has(a.id))?.id;
  // Focus mode: the curves of every other axis are dimmed (lines, min/max
  // bands, extension lines), so the one ruler reads as the scale of the rest.
  // INVALID markers and alarm tints keep their full strength.
  const dimmed = (trace: PVTrace): boolean =>
    rulers.mode === 'focus' &&
    rulers.focusAxisId !== undefined &&
    trace.axisId !== rulers.focusAxisId;
  const dim = (trace: PVTrace, opacity: number): number =>
    dimmed(trace) ? opacity * UNFOCUSED_OPACITY : opacity;

  // Pin the x-axis extent to the view window (it owns the visible range) so
  // the axis spans it even when archive data is sparse and clusters in a
  // sub-range. Without one (the Code tab) it is the configured range.
  const shown = viewWindow ?? resolveTimeWindow(plot.xAxis, endMs ?? Date.now()).window;
  const xAxisMin = nsToMs(shown.fromNs);
  const xAxisMax = nsToMs(shown.toNs);
  // The series data, cut to the view window when one is given; the tooltip
  // keeps reading the full samples.
  const cut = viewWindow ? { fromMs: xAxisMin, toMs: xAxisMax } : undefined;

  // Per-trace [time, value] arrays, computed once; series rendering and the
  // tooltip formatter both read from this map. SinglePlot passes its memoized
  // copy; other callers (the Code tab) get it computed here.
  const traceData =
    precomputed ?? computeTraceData(plot.traces, archiveResults, liveResults, formulaResults);
  const samples =
    precomputedSamples ??
    withoutRecordedGaps(
      computeTraceSamples(plot.traces, archiveResults, liveResults, formulaResults),
      drawnPlot
    );

  // Order traces by axis (in panel order) then by their position within each
  // axis. Earlier axis / earlier trace draws on top — assign higher `z` values
  // to those, and pin the order with `emphasis.disabled` so hover doesn't
  // shuffle the depth.
  const orderedTraces: PVTrace[] = [];
  for (const axis of visibleAxes) {
    for (const trace of visibleTraces) {
      if (trace.axisId === axis.id) orderedTraces.push(trace);
    }
  }

  // INVALID stretches per trace, and the marker lane each trace draws them in.
  // Only drawn traces take a lane, in draw order, so a trace on a hidden axis
  // doesn't push the drawn ones into the shared last lane. Stretches outside
  // the window take none, and an open one runs to the right edge.
  const invalidByTrace = new Map<string, { stretches: [number, number][]; lane: number }>();
  for (const trace of orderedTraces) {
    const traceSamples = samples.get(trace.id) ?? [];
    if (!traceSamples.some(isInvalid)) continue;
    const stretches = invalidStretches(traceSamples, xAxisMin, xAxisMax);
    if (stretches.length > 0)
      invalidByTrace.set(trace.id, { stretches, lane: invalidByTrace.size });
  }

  // Legend label -> live value text; empty when the toggle is off.
  const legendValues = legendValueTexts(plot, liveResults);

  // Shared Canopy chart styling from canopy-charts: animation off and themed
  // axes, tooltip and legend. Trace layers its own layout and content on top.
  // canopy-charts names its font in every text slot; canvas text does not
  // inherit CSS, so Trace names the family its wrapper computes instead, and
  // only once that family has loaded (`fontFamily`, undefined until then):
  // the option changes exactly when the face is ready, so the chart redraws
  // with it.
  const base = baseChartOption(theme);
  const baseTooltip = base.tooltip as TooltipComponentOption;
  const baseLegend = base.legend as LegendComponentOption;
  const axisStyle = chartAxisStyle(theme);
  const axisLabel = { ...axisStyle.axisLabel, fontFamily };
  const nameTextStyle = { ...axisStyle.nameTextStyle, fontFamily };

  const tidy = plot.tidyRulers === true;
  // Colour rulers: a ruler that carries one drawn curve (a formula counts)
  // takes that curve's colour for its line, ticks, labels and title. A shared
  // ruler, or one with no curve, keeps the theme's. Each helper returns
  // nothing for those, so the option then has no extra key.
  const rulerColor = (axis: Axis): string | undefined => {
    if (plot.colorRulers !== true) return undefined;
    const drawn = orderedTraces.filter((t) => t.axisId === axis.id);
    return drawn.length === 1 ? drawn[0].color : undefined;
  };
  const rulerText = (axis: Axis) => {
    const color = rulerColor(axis);
    return color === undefined ? {} : { color };
  };
  const rulerLine = (axis: Axis) => {
    const color = rulerColor(axis);
    return color === undefined ? {} : { lineStyle: { ...axisStyle.axisLine.lineStyle, color } };
  };
  const rulerTicks = (axis: Axis) => {
    const color = rulerColor(axis);
    return color === undefined
      ? {}
      : {
          axisTick: {
            ...axisStyle.axisTick,
            lineStyle: { ...axisStyle.axisTick.lineStyle, color },
          },
        };
  };

  // CanopyChart takes an EChartsOption. `satisfies` checks the option against
  // it and types its literals and callbacks, while PlotOption keeps the exact
  // shape built here for the Code tab and the tests.
  return {
    ...base,
    backgroundColor: effectiveBackground(plot.backgroundColor, theme),
    textStyle: { ...(base.textStyle as object), fontFamily },
    grid: {
      top: GRID_TOP,
      bottom: gridBottom,
      left: gridLeft,
      right: gridRight,
      // The grid stays where these numbers put it. ECharts 6 otherwise moves it
      // to keep axis labels inside the chart, so a long label (a panned axis's
      // edge) shifted the plot sideways mid-drag, and the axis hit-zones and
      // the drawing layer, which use these numbers, stopped matching it.
      outerBoundsMode: 'none',
    },
    xAxis: {
      type: 'time',
      min: xAxisMin,
      max: xAxisMax,
      ...axisStyle,
      nameTextStyle,
      // ECharts keeps its time-tick spacing however narrow the chart is (e.g.
      // grid cells), so drop labels that would overlap rather than run together.
      axisLabel: {
        ...axisLabel,
        fontSize: plot.tickFontSize,
        hideOverlap: true,
        // Clear the INVALID markers drawn under the axis.
        margin: xAxisLabelMargin(invalidByTrace.size),
      },
      splitLine: {
        show: plot.showXGridlines,
        lineStyle: {
          ...axisStyle.splitLine.lineStyle,
          type: plot.gridStyle,
          opacity: plot.gridOpacity,
        },
      },
    },
    // With every Y axis hidden there is still one, hidden: ECharts pairs the
    // time axis with a Y axis to build the grid, and a time axis left alone
    // (`yAxis: []`, applied with PlotArea's replaceMerge) throws while it is
    // drawn. No series sits on it, since hidden axes' traces are left out.
    yAxis:
      visibleAxes.length === 0
        ? [{ type: 'value', show: false }]
        : visibleAxes.map((axis) => ({
            // An axis without a ruler stays in the option so its curves keep its
            // scale; it only stops drawing and, having no slot on its side, takes
            // no room in the grid margins.
            show: sideMap.has(axis.id),
            // Intentionally no `id`: with replaceMerge, ECharts matches by id and
            // would pin a surviving axis back to its old slot index, leaving a
            // hole at the deleted slot. Series then point to that hole and ECharts
            // throws "yAxis 0 not found". Index-based mapping fills slots cleanly.
            type: axis.logScale ? 'log' : 'value',
            name: axisTitle(axis),
            ...axisStyle,
            ...rulerTicks(axis),
            nameTextStyle: { ...nameTextStyle, fontSize: 11, ...rulerText(axis) },
            // Run the title vertically alongside its own axis line so titles never
            // collide when multiple axes share a side. nameGap clears the labels.
            // Tidy rulers set it level above the ruler instead.
            ...(tidy
              ? {
                  nameLocation: 'end' as const,
                  nameRotate: 0,
                  nameGap: TIDY_TITLE_GAP,
                  nameTruncate: { maxWidth: TIDY_TITLE_WIDTH, ellipsis: '…' },
                }
              : { nameLocation: 'middle' as const, nameRotate: 90, nameGap: AXIS_NAME_GAP }),
            position: sideMap.get(axis.id) ?? axis.orientation,
            offset: (sideIndexMap.get(axis.id) ?? 0) * AXIS_OFFSET,
            min: axis.autoScale ? undefined : axis.min,
            max: axis.autoScale ? undefined : axis.max,
            scale: axis.autoScale,
            axisLabel: {
              ...axisLabel,
              fontSize: plot.tickFontSize,
              // Tidy rulers cut every label short; else a set range rounds its
              // edge labels to the span.
              formatter: tidy
                ? formatTidyTick
                : axis.autoScale
                  ? formatAxisTick
                  : spanTickFormatter(axis.min, axis.max),
              ...(tidy ? { hideOverlap: true } : {}),
              ...rulerText(axis),
            },
            // ECharts hides axisLine on secondary y-axes by default; force it on so
            // every stacked axis shows its own vertical line next to its labels.
            axisLine: { ...axisStyle.axisLine, show: true, ...rulerLine(axis) },
            splitLine: {
              // Horizontal gridlines are a property of the grid, not each axis: with
              // multiple Y axes on differing scales their ticks fall at different
              // heights, so drawing more than one set overlaps into a broken-looking
              // grid. Draw only the lines of the first axis that shows its ruler.
              show: plot.showYGridlines && axis.id === gridlineAxisId,
              lineStyle: {
                ...axisStyle.splitLine.lineStyle,
                type: plot.gridStyle,
                opacity: plot.gridOpacity,
              },
            },
          })),
    series: (() => {
      const total = orderedTraces.length;
      return orderedTraces.flatMap((trace, i) => {
        const yAxisIndex = axisIndexMap.get(trace.axisId) ?? 0;
        const archive = archiveResults.get(trace.id);
        const baseZ = (total - i) * 10;
        const step = trace.lineType === 'step';
        const series: Record<string, unknown>[] = [];

        // Min/max band, drawn as two stacked area series so ECharts fills between them.
        // `stackStrategy: 'all'`: by default ECharts adds up only values of one
        // sign, and the height on a minimum below zero would start at zero.
        // Keep the previous band rendered while a fetch is in flight (status may
        // be 'loading') so the band doesn't disappear during panning/zooming.
        if (
          trace.useArchive &&
          trace.showArchiveBand !== false &&
          archive &&
          archive.mode === 'binned' &&
          archive.band.length > 0
        ) {
          const stackId = `band-${trace.id}`;
          // Same gap and INVALID rules as the mean, so the band breaks at the same t.
          const bandData = bandLineData(archive.band, breaksOnGaps(trace));
          series.push({
            id: `${trace.id}-band-min`,
            name: `${labels.get(trace.id)} (min)`,
            type: 'line',
            dimensions: XY_DIMENSIONS,
            yAxisIndex,
            data: seriesData(bandData.min, step, cut),
            stack: stackId,
            stackStrategy: 'all',
            lineStyle: { opacity: 0 },
            areaStyle: { opacity: 0 },
            symbol: 'none',
            showInLegend: false,
            tooltip: { show: false },
            silent: true,
            animation: false,
            z: baseZ,
            emphasis: { disabled: true },
          });
          series.push({
            id: `${trace.id}-band-max`,
            name: `${labels.get(trace.id)} (max)`,
            type: 'line',
            dimensions: XY_DIMENSIONS,
            yAxisIndex,
            data: seriesData(bandData.max, step, cut),
            stack: stackId,
            stackStrategy: 'all',
            lineStyle: { opacity: 0 },
            areaStyle: { color: trace.color, opacity: dim(trace, 0.18) },
            symbol: 'none',
            showInLegend: false,
            tooltip: { show: false },
            silent: true,
            animation: false,
            z: baseZ,
            emphasis: { disabled: true },
          });
        }

        const fullPoints = traceData.get(trace.id) ?? [];
        // The line as drawn: with the live resume points, which only the
        // curve and its extension see (traceData stays samples and gaps).
        const drawn = withLiveResumes(trace, fullPoints, liveResults.get(trace.id));
        series.push({
          id: trace.id,
          name: labels.get(trace.id),
          type: 'line',
          dimensions: XY_DIMENSIONS,
          yAxisIndex,
          data: seriesData(drawn, step, cut, trace.showSymbol),
          step: step ? 'end' : false,
          lineStyle: {
            color: trace.color,
            width: trace.lineWidth,
            type: echartsLineType(trace.lineStyle),
            opacity: trace.lineStyle === 'none' ? 0 : dim(trace, 1),
          },
          itemStyle: dimmed(trace)
            ? { color: trace.color, opacity: UNFOCUSED_OPACITY }
            : { color: trace.color },
          symbol: trace.showSymbol ? echartsSymbol(trace.symbolShape) : 'none',
          symbolSize: trace.symbolSize,
          showSymbol: trace.showSymbol,
          sampling: 'lttb',
          animation: false,
          z: baseZ + 1,
          emphasis: { disabled: true },
        });

        const invalid = invalidByTrace.get(trace.id);
        if (invalid) {
          series.push(
            invalidMarkerSeries({
              id: `${trace.id}-invalid`,
              name: `${labels.get(trace.id)} (invalid)`,
              color: trace.color,
              yAxisIndex,
              lane: invalid.lane,
              stretches: invalid.stretches,
              z: baseZ + 1,
            })
          );
        }

        // Alarm colouring: one overlay per severity drawn over the curve,
        // so only the in-alarm live segments change colour. Off restores the
        // curve colour by emitting nothing. Formula curves carry no severity.
        if (
          trace.alarmColoring === true &&
          trace.kind !== 'formula' &&
          trace.useLive &&
          trace.lineStyle !== 'none'
        ) {
          const runs = alarmRuns(cutLine(fullPoints, cut), liveResults.get(trace.id));
          for (const severity of ALARM_ORDER) {
            const data = runs.get(severity);
            if (!data) continue;
            series.push({
              id: `${trace.id}-alarm-${severity}`,
              name: `${labels.get(trace.id)} (${severity})`,
              type: 'line',
              dimensions: XY_DIMENSIONS,
              yAxisIndex,
              data,
              step: step ? 'end' : false,
              lineStyle: {
                color: ALARM_TINTS[severity],
                width: trace.lineWidth,
                type: echartsLineType(trace.lineStyle),
              },
              itemStyle: { color: ALARM_TINTS[severity] },
              symbol: 'none',
              showSymbol: false,
              showInLegend: false,
              tooltip: { show: false },
              silent: true,
              animation: false,
              z: baseZ + 2,
              emphasis: { disabled: true },
            });
          }
        }

        if (trace.showExtensionLine !== false && trace.lineStyle !== 'none') {
          // Anchors on the last non-null point (a resume point included);
          // none while a live trace with live samples is disconnected, the
          // tail of an archive-only trace opted in to gap breaks is stale, or
          // the curve ends INVALID (traceGaps.ts). The x axis spans
          // exactly the window, so the line's two ends are its whole data.
          const last = extensionAnchor(trace, drawn, archive, liveResults.get(trace.id));
          // Beside recorded curves it also ends where the period does.
          const endTime = Math.min(xAxisMax, overlaid.get(trace.id)?.endMs ?? xAxisMax);
          if (last && last[0] < endTime && endTime > xAxisMin) {
            const startTime = Math.max(last[0], xAxisMin);
            const data = new Float64Array([startTime, last[1], endTime, last[1]]);
            series.push({
              id: `${trace.id}-extension`,
              name: `${trace.displayName} (extension)`,
              type: 'line',
              dimensions: XY_DIMENSIONS,
              yAxisIndex,
              data,
              lineStyle: {
                color: trace.color,
                width: trace.lineWidth,
                type: 'dashed',
                opacity: dim(trace, 0.7),
              },
              itemStyle: { color: trace.color },
              symbol: 'none',
              showSymbol: false,
              showInLegend: false,
              tooltip: { show: false },
              silent: true,
              animation: false,
              z: baseZ + 1,
              emphasis: { disabled: true },
            });
          }
        }

        return series;
      });
    })(),
    tooltip: {
      ...baseTooltip,
      // The strip's tooltip toggle hides the read-out box only, so the
      // crosshair keeps working. Always set: the option is merged, so an
      // absent key would keep the last value.
      showContent: plot.showTooltip !== false,
      trigger: 'axis',
      // Pin data window: a fixed spot at the grid's top-right instead of
      // following the cursor. Always set, even when off: the tooltip is
      // merged, not replaced, so an absent key would keep a stale pin.
      ...(readoutDock ? tooltipOption(readoutDock) : {}),
      position: readoutDock
        ? readoutDock.position
        : plot.pinDataWindow === true
          ? (
              _point: unknown,
              _params: unknown,
              _dom: unknown,
              _rect: unknown,
              size: { contentSize: number[]; viewSize: number[] }
            ): [number, number] => [
              Math.max(0, size.viewSize[0] - gridRight - size.contentSize[0] - PIN_INSET),
              GRID_TOP + PIN_INSET,
            ]
          : undefined,
      axisPointer: {
        ...baseTooltip.axisPointer,
        type: plot.showCrosshair ? 'cross' : 'none', // 'cross' adds Y-axis readout; 'none' hides crosshair but keeps tooltip
        snap: false,
        label: {
          ...baseTooltip.axisPointer?.label,
          // X --> timestamp, Y --> raw value. Both axes are numeric (time in ms,
          // value or log), so the label value is always a number here.
          formatter: (p) =>
            p.axisDimension === 'y'
              ? formatValue(Number(p.value))
              : formatCrosshairTime(Number(p.value)),
        },
      },
      textStyle: { ...baseTooltip.textStyle, fontFamily, fontSize: 11 },
      // Walk every visible trace ourselves rather than trusting `params`. With
      // snap: false, ECharts only includes series that have a sample exactly
      // under the cursor — sparse archive data leaves most traces out. The
      // closure captures `samples` and `visibleTraces` from the surrounding
      // render so each line shows the trace's nearest sample plus the time
      // offset between cursor and that sample.
      formatter: (params: unknown) => {
        const arr: unknown[] = Array.isArray(params) ? params : [params];
        if (arr.length === 0) return '';
        // Axis-triggered params carry the cursor's axis value, which ECharts'
        // callback types leave out.
        const cursorMs = (arr[0] as { axisValue?: unknown } | undefined)?.axisValue;
        if (typeof cursorMs !== 'number' || !Number.isFinite(cursorMs)) return '';
        const time = formatCrosshairTime(cursorMs);
        const lines: string[] = [];
        for (const trace of visibleTraces) {
          const data = samples.get(trace.id);
          const sample = data ? nearestSample(data, cursorMs) : undefined;
          // An INVALID value isn't plotted, but the read-out still shows it.
          const severity =
            sample?.severity !== undefined && SHOWN_SEVERITIES.has(sample.severity)
              ? ` ${sample.severity}`
              : '';
          // A held value was not measured where it is drawn from (the window
          // start): it reads with its sample's own time, not an offset. So does
          // a sample of a curve drawn at another time, which names that shift.
          const shiftMs = overlaid.get(trace.id)?.shiftMs ?? 0;
          const at = !sample
            ? ''
            : sample.heldFrom !== undefined
              ? lastArchivedText(sample.heldFrom - shiftMs, Date.now())
              : shiftMs !== 0
                ? `${utcText(sample.time - shiftMs)} UTC`
                : formatTimeOffset(sample.time - cursorMs);
          const when = shiftMs === 0 ? at : `${at}, ${shiftText(shiftMs)}`;
          const valueCell = sample
            ? `${escapeHtml(formatValue(sample.value))}${severity} <span style="color:${theme.tooltipMuted}">(${when})</span>`
            : `<span style="color:${theme.tooltipMuted}">no data</span>`;
          // The tooltip is HTML: escape the label (PV names and display names are
          // user text) and the value, name only a known severity, and use the
          // color only when it is a plain color literal.
          const name = overlaid.get(trace.id)?.name ?? labels.get(trace.id) ?? '';
          const label = escapeHtml(name);
          const swatch = isColorLiteral(trace.color) ? ` style="color:${trace.color}"` : '';
          lines.push(`<span${swatch}>${label}</span>: ${valueCell}`);
        }
        return `<div style="font-size:11px"><div style="color:${theme.tooltipMuted};margin-bottom:4px">${time}</div>${lines.join('<br/>')}</div>`;
      },
    },
    legend: {
      ...baseLegend,
      // The side legend is a table outside the chart (plot/SideLegend); the
      // entries stay in the option, hidden, so a capture can show them.
      show: plot.legendPlacement === 'side' ? false : plot.showLegend,
      bottom: LEGEND_BOTTOM,
      // Wrapped rows, which the grid's bottom inset leaves room for, or one
      // row that pages when they would take too much of the plot. Stated only
      // with a measured layout, and then always: the legend is merged, so an
      // absent type would keep the last one.
      ...(legend === undefined
        ? {}
        : { type: legend.scroll ? ('scroll' as const) : ('plain' as const) }),
      textStyle: { ...baseLegend.textStyle, fontFamily, fontSize: LEGEND_FONT_SIZE },
      data: visibleTraces.map((t) => labels.get(t.id) ?? ''),
      // Always set, even when off: the legend is merged, not replaced, so an
      // absent formatter would leave the last one (and its stale values) on.
      formatter: (name: string) => legendEntryText(name, legendValues),
      // Selectable only so a right-click reaches an entry (its curve's menu);
      // a left-click toggles nothing, as trace.visible is the Outline eye's.
      ...LEGEND_MENU_OPTION,
    },
  } satisfies EChartsOption;
}

export type PlotOption = ReturnType<typeof buildPlotOption>;

/**
 * The lines of the not-archived notice, one per PV with its code's text
 * (`archiveErrorNotice`): every visible curve's archive result is a
 * not-archived error and no live sample is plotted. Any other state (a curve
 * with data, still loading, a different error, a formula curve, live points on
 * screen) returns none, so the notice only ever replaces an otherwise blank
 * chart.
 */
export function notArchivedPvs(
  plot: Plot,
  archiveResults: ReadonlyMap<string, ArchiveSeriesResult>,
  liveResults: ReadonlyMap<string, LiveSeriesResult>
): { pv: string; notice: string }[] {
  const visible = plot.traces.filter((t) => t.visible);
  if (visible.length === 0) return [];
  const lines: { pv: string; notice: string }[] = [];
  for (const trace of visible) {
    const result = archiveResults.get(trace.id);
    const notice = result?.status === 'error' ? archiveErrorNotice(result.error?.code) : undefined;
    if (notice === undefined) return [];
    if (trace.useLive && (liveResults.get(trace.id)?.points.length ?? 0) > 0) return [];
    if (!lines.some((l) => l.pv === trace.pvName)) lines.push({ pv: trace.pvName, notice });
  }
  return lines;
}
