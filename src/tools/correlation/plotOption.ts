// The correlation chart's ECharts option: scatter or density
// series with their fit lines, laid out by the Y layout (`axes`). Pure, so the
// option is rebuilt only when its inputs change (Plot.tsx memoizes it).
// Colours by PV (colors.ts `yColorMap`), per-Y markers, the fit
// toggle, legend/grid/crosshair fields and the section axis scales. Hidden Ys
// are not drawn and the legend is not clickable — the Outline eye is
// visibility's one home.
// Fade older points draws each Y as FADE_BUCKETS age buckets,
// one scatter series per bucket with one opacity step, in large mode at every n.
// Log axes: a point ≤ 0 on a log axis is left out of every series (ECharts
// cannot place it, and one such value can empty the whole axis) and counted
// by `logAxisOmitted` for the health line; the fit line and the density are
// computed in the axes' scales (log10 on a log axis), so the line drawn is the
// fit of what the plot shows; the split layout's linked X range is the
// positive X.
// Recorded sets (`recorded`, of a page opened from a record) are drawn beside
// the live Ys, from the kept points of the record: hollow marks where a live Y
// has filled ones, and among sets of one channel against one X a shape each.
// With them on the plot the legend has a line per entry, and every entry says
// what its set is against, a recorded one also the time of its data. The line
// fitted to a recorded set is the record's, never fitted again here, dashed
// where a live one is solid, and its legend entry says so. Sets of one channel
// share an axis and a panel.

import { tooltipOption, type ReadoutDock } from '../../plot/readoutDock';
import type { EChartsOption, SeriesOption } from 'echarts';
import {
  DEFAULT_MARKER,
  MARKER_SHAPES,
  recordedSet,
  type CorrelationAxes,
  type CorrelationAxisScale,
  type CorrelationMarker,
  type CorrelationView,
  type MarkerShape,
} from './query';
import { densitySeries, hexBin, keptPointsNote } from './Density';
import { fitStats, pairStats, yColumns, type FrameLike, type PairStats } from './stats';
import type { AxisPlacement } from '../../plot/geometry';
import { LEGEND_MENU_OPTION, quietLegendHover } from '../contextMenu';
import { autoYColor } from '../shared/colors';
import type { ChartDrawingTheme } from '../../annotationTheme';
import { LEGEND_ROW_PITCH } from '../../components/legendLayout';
import type { RecordedCurve } from '../../record/recordedCurves';
import type { ToolRecordFit } from '../../record/types';

/** The recorded sets of a view and the lines fitted to them. */
export interface CorrelationRecorded {
  curves: readonly RecordedCurve[];
  /** By the ids of `curves`; a set without one has no line. */
  fits: readonly ToolRecordFit[];
}

/** A curve's `look` in a record of this tool; an absent field has its default. */
export interface CorrelationLook extends CorrelationMarker {
  color?: string;
  /** A recorded set whose Y was hidden when it was logged: it is not drawn. */
  hidden?: boolean;
  /**
   * The log axes its fit was made on: `slope` and `intercept` are then those
   * of the line through the log10 of the values. Absent, of the values.
   */
  fitLog?: Partial<LogAxes>;
}

/** Which axes are logarithmic. */
interface LogAxes {
  x: boolean;
  y: boolean;
}

function logAxesOf(
  xScale: CorrelationAxisScale | undefined,
  yScale: CorrelationAxisScale | undefined
): LogAxes {
  return { x: xScale?.log === true, y: yScale?.log === true };
}

/** Whether the axes can place (x, y): a log axis only places positive values. */
function placeable(x: number, y: number, log: LogAxes): boolean {
  return (!log.x || x > 0) && (!log.y || y > 0);
}

function scatterPoints(
  xCells: (number | null)[],
  yCells: (number | null)[],
  log: LogAxes
): [number, number][] {
  const out: [number, number][] = [];
  const len = Math.min(xCells.length, yCells.length);
  for (let i = 0; i < len; i++) {
    const x = xCells[i];
    const y = yCells[i];
    if (x !== null && y !== null && placeable(x, y, log)) out.push([x, y]);
  }
  return out;
}

/** Age buckets per Y when Fade older points is on. */
export const FADE_BUCKETS = 5;

// Splits a Y's rows into FADE_BUCKETS age buckets on the data clock (`tsNs`):
// the frame's time span is cut into equal slices, oldest first, so the last
// bucket holds the newest rows. Rows are bucketed by index before null cells
// are dropped, so every drawn point lands in exactly one bucket.
function fadeBuckets(
  tsNs: readonly number[],
  xCells: (number | null)[],
  yCells: (number | null)[],
  log: LogAxes
): [number, number][][] {
  const buckets: [number, number][][] = Array.from({ length: FADE_BUCKETS }, () => []);
  const len = Math.min(xCells.length, yCells.length);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < len; i++) {
    const t = tsNs[i];
    if (t === undefined || !Number.isFinite(t)) continue;
    if (t < min) min = t;
    if (t > max) max = t;
  }
  const span = max - min;
  for (let i = 0; i < len; i++) {
    const x = xCells[i];
    const y = yCells[i];
    if (x === null || y === null || !placeable(x, y, log)) continue;
    const t = tsNs[i];
    // No usable span (one timestamp, or none): everything is newest.
    const k =
      span > 0 && t !== undefined && Number.isFinite(t)
        ? Math.min(FADE_BUCKETS - 1, Math.floor(((t - min) / span) * FADE_BUCKETS))
        : FADE_BUCKETS - 1;
    buckets[k].push([x, y]);
  }
  return buckets;
}

/** Bucket k's opacity: steps up from the oldest to fully opaque for the newest. */
function fadeOpacity(k: number): number {
  return (k + 1) / FADE_BUCKETS;
}

function axisName(pv: string | undefined, units: string): string {
  if (pv === undefined) return units;
  return units === '' ? pv : `${pv} [${units}]`;
}

/** The last two `:` segments of a PV (`SIM:RF:CAVITY:01:POWER:REV` → `POWER:REV`). */
export function shortPv(pv: string): string {
  const parts = pv.split(':');
  return parts.length > 2 ? parts.slice(-2).join(':') : pv;
}

/** The chart's floor; it otherwise fills its box. */
export const PLOT_MIN_HEIGHT = 240;
/** The height the split layout assumes for one row of panels. */
export const PLOT_HEIGHT = 420;
const SHARED_GRID = { left: 80, right: 24, top: 36, bottom: 56 };
/** Room each extra right-hand Y axis takes in the overlay layout. */
export const OVERLAY_AXIS_WIDTH = 64;
// Split layout, in px: panels under the legend, each with a title line.
const SPLIT_TOP = 32;
const SPLIT_TITLE = 20;
const SPLIT_LEFT = 64;
const SPLIT_RIGHT = 16;
const SPLIT_BOTTOM = 50;
const SPLIT_ROW_HEIGHT = 260;
/** Narrowest panel before the split layout wraps into another row. */
const SPLIT_MIN_PANEL_WIDTH = 300;
/** Width assumed before the chart is measured (and in tests). */
const FALLBACK_WIDTH = 900;

export interface SplitGeometry {
  columns: number;
  rows: number;
  rowHeight: number;
  /** Chart height in px. */
  height: number;
}

// One panel per Y: as many columns as fit the width, balanced across rows
// (5 panels that fit 4 a row go 3 + 2). One row keeps the usual plot height.
export function splitGeometry(count: number, width: number): SplitGeometry {
  const n = Math.max(1, count);
  const fit = Math.max(1, Math.floor((width > 0 ? width : FALLBACK_WIDTH) / SPLIT_MIN_PANEL_WIDTH));
  const rows = Math.ceil(n / Math.min(n, fit));
  const columns = Math.ceil(n / rows);
  const rowHeight = rows === 1 ? PLOT_HEIGHT - SPLIT_TOP - 4 : SPLIT_ROW_HEIGHT;
  return { columns, rows, rowHeight, height: SPLIT_TOP + rows * rowHeight + 4 };
}

// The X extent over all rows of all sets, so every split panel shows the same
// X range; on a log X, over the positive X.
function xExtent(
  columns: readonly ArrayLike<number | null>[],
  logX: boolean
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const xCells of columns) {
    for (let i = 0; i < xCells.length; i++) {
      const x = xCells[i];
      if (x === null || !Number.isFinite(x) || (logX && x <= 0)) continue;
      if (x < min) min = x;
      if (x > max) max = x;
    }
  }
  return min <= max ? { min, max } : null;
}

/** The cells in an axis's scale: log10 on a log axis, null where it cannot draw. */
function inScale(cells: (number | null)[], log: boolean): (number | null)[] {
  return log ? cells.map((v) => (v !== null && v > 0 ? Math.log10(v) : null)) : cells;
}

/** A value of an axis's scale back in data units. */
function fromScale(v: number, log: boolean): number {
  return log ? 10 ** v : v;
}

// The fit line: the fit in the axes' scales (`fit` itself on linear axes),
// drawn as its two ends — a straight segment in those scales, which is how
// the chart draws it.
function fitLine(
  linearFit: PairStats | undefined,
  cells: { x: (number | null)[]; y: (number | null)[] },
  log: LogAxes,
  name: string,
  color: string,
  axes: { xAxisIndex?: number; yAxisIndex?: number }
): SeriesOption | null {
  const fit =
    log.x || log.y ? pairStats(inScale(cells.x, log.x), inScale(cells.y, log.y)) : linearFit;
  if (!fit || fit.slope === null || fit.intercept === null) return null;
  if (fit.xMin === null || fit.xMax === null) return null;
  const end = (u: number): [number, number] => [
    fromScale(u, log.x),
    fromScale(fit.intercept! + fit.slope! * u, log.y),
  ];
  return lineSeries(name, color, axes, [end(fit.xMin), end(fit.xMax)]);
}

function lineSeries(
  name: string,
  color: string,
  axes: { xAxisIndex?: number; yAxisIndex?: number },
  data: [number, number][],
  type: 'solid' | 'dashed' = 'solid'
): SeriesOption {
  return {
    type: 'line',
    name,
    silent: true,
    showSymbol: false,
    color,
    lineStyle: { width: 1.5, type },
    tooltip: { show: false },
    ...axes,
    data,
  };
}

/** The steps a line is drawn in where it is not straight on the axes. */
const CURVED_STEPS = 64;

/**
 * The points of a record's fit over the X of its set: the two ends on the axes
 * it was made on, where it is straight, else a curve. Empty when the record has
 * no line or the set no points.
 */
function storedFitPoints(
  fit: ToolRecordFit,
  { fitLog }: CorrelationLook,
  points: readonly [number, number][],
  log: LogAxes
): [number, number][] {
  const { slope, intercept } = fit;
  const extent = xExtent([points.map(([x]) => x)], log.x);
  if (slope === null || intercept === null || extent === null) return [];
  const made: LogAxes = { x: fitLog?.x === true, y: fitLog?.y === true };
  const [from, to] = [extent.min, extent.max].map((x) => (log.x ? Math.log10(x) : x));
  const steps = made.x === log.x && made.y === log.y ? 1 : CURVED_STEPS;
  return Array.from({ length: steps + 1 }, (_, k): [number, number] => {
    const x = k === steps ? extent.max : fromScale(from + ((to - from) * k) / steps, log.x);
    return [x, fromScale(intercept + slope * (made.x ? Math.log10(x) : x), made.y)];
  }).filter(([x, y]) => Number.isFinite(y) && placeable(x, y, log));
}

// A section axis scale as ECharts axis fields: `log` switches the axis type;
// `min`/`max` apply only once Auto-scale is off (`auto: false`).
function scaleFields(s: CorrelationAxisScale | undefined): {
  type: 'value' | 'log';
  min?: number;
  max?: number;
} {
  const fixed = s?.auto === false;
  return {
    type: s?.log === true ? 'log' : 'value',
    ...(fixed && s?.min !== undefined ? { min: s.min } : {}),
    ...(fixed && s?.max !== undefined ? { max: s.max } : {}),
  };
}

function markerFields(m: CorrelationMarker | undefined) {
  return {
    symbol: m?.shape ?? DEFAULT_MARKER.shape,
    symbolSize: m?.size ?? DEFAULT_MARKER.size,
    itemStyle: { opacity: m?.opacity ?? DEFAULT_MARKER.opacity },
  };
}

export interface PlotOptionInput {
  frame: FrameLike | null;
  view: CorrelationView;
  axes: CorrelationAxes;
  densityPv: string;
  unitsOf: (pv: string) => string;
  theme: ChartDrawingTheme;
  /** Hidden Y PVs; they are not drawn. */
  hidden: ReadonlySet<string>;
  /** The recorded sets drawn beside the frame's Ys; keep its identity across renders. */
  recorded?: CorrelationRecorded;
  /** Chart width in px (0 when not measured); places the split panels. */
  width: number;
  /** PV -> colour (colors.ts `yColorMap`); a PV absent from it takes its frame position's automatic colour. */
  colors?: ReadonlyMap<string, string>;
  /** Pinned marker fields by Y PV; absent fields draw `DEFAULT_MARKER`. */
  markers?: Readonly<Record<string, CorrelationMarker>>;
  /** Draw the fit lines; default true. */
  fit?: boolean;
  /** Show the legend; default true. */
  legend?: boolean;
  /** X/Y gridlines; default true. */
  grid?: boolean;
  /** Crosshair axis pointers; default false. */
  crosshair?: boolean;
  /** The hover read-out (the chart tooltip box); default true. */
  tooltip?: boolean;
  /** The X axis scale; absent = automatic. */
  xScale?: CorrelationAxisScale;
  /** The scale of every Y axis; absent = automatic. */
  yScale?: CorrelationAxisScale;
  /** Fade older points: each Y as FADE_BUCKETS age-bucket series; default false. Density ignores it. */
  fade?: boolean;
  /** The read-out dock (the canvas's): the tooltip docks in a free corner and its grip moves it. */
  readoutDock?: ReadoutDock;
}

/** What decides which axis a Y is drawn on: the frame, the view, the layout, the hidden Ys and the recorded sets. */
export type CorrelationAxisInput = Pick<
  PlotOptionInput,
  'frame' | 'view' | 'axes' | 'densityPv' | 'hidden' | 'recorded'
>;

/** The sets the chart draws, live Ys first, and the axes and grids the option gives them. */
export interface VisibleYs {
  /** Visible Y columns, in frame (colour) order. */
  columns: string[];
  /** The sets: the PV of each of `columns`, then the name (`recordedSet`) of each of `recorded`. */
  pvs: string[];
  recorded: readonly RecordedCurve[];
  /**
   * The channel of each overlay y axis and split grid. Every live Y has its
   * own, at its index in `pvs`; the recorded sets of a channel share one.
   */
  channels: string[];
  /** For each of `pvs`, the index of its channel in `channels`. */
  axisOf: number[];
  /** The layout drawn: the density view is always shared. */
  layout: CorrelationAxes;
  /** Index in `pvs` of the set the density view draws. */
  densityIndex: number;
}

const NO_RECORDED: readonly RecordedCurve[] = [];

/** What a recorded set is of: its channel, with which it shares an axis and its drawings. */
export const channelOf = ({ channel, expression, id }: RecordedCurve): string =>
  channel ?? expression ?? id;

/**
 * The density view's set among the drawn `pvs`: `densityPv` when drawn, else
 * the first one; undefined with none. The one density fallback.
 */
export function densityYOf(pvs: readonly string[], densityPv: string): string | undefined {
  return pvs[Math.max(0, pvs.indexOf(densityPv))];
}

/**
 * The sets `plotOption` indexes: the frame's Y columns without hidden Ys, then
 * the recorded sets, with the drawn layout and the density view's set.
 */
export function visibleYs({
  frame,
  view,
  axes,
  densityPv,
  hidden,
  recorded,
}: CorrelationAxisInput): VisibleYs {
  const columnPvs = frame?.columnPvs ?? {};
  const columns = yColumns(columnPvs).filter((c) => !hidden.has(columnPvs[c]));
  const live = columns.map((c) => columnPvs[c]);
  const curves = recorded?.curves ?? NO_RECORDED;
  const pvs = [...live, ...curves.map((c) => recordedSet(c.id))];
  const channelOfSet = [...live, ...curves.map(channelOf)];
  const channels = [...new Set(channelOfSet)];
  return {
    columns,
    pvs,
    recorded: curves,
    channels,
    axisOf: channelOfSet.map((c) => channels.indexOf(c)),
    layout: view === 'density' ? 'shared' : axes,
    densityIndex: Math.max(0, pvs.indexOf(densityPv)),
  };
}

/**
 * Where the set `pv` (a Y PV, or a `recordedSet`) is drawn in the option
 * `plotOption(input)` builds, or null when it is not drawn (hidden, absent
 * from the frame, or not the density view's). A Y PV also names the recorded
 * sets of its channel, which share its axis:
 * - shared: grid, x axis and y axis 0
 * - overlay: y axis i over the drawn channels, grid and x axis 0
 * - split: grid, x axis and y axis i over the drawn channels
 * - density: only the density view's set maps, to 0
 */
export function correlationAxisPlacement(
  input: CorrelationAxisInput,
  pv: string
): AxisPlacement | null {
  const { pvs, channels, axisOf, layout, densityIndex } = visibleYs(input);
  const named = (set: number) => pvs[set] === pv || channels[axisOf[set]] === pv;
  const set = input.view === 'density' ? densityIndex : pvs.findIndex((_, k) => named(k));
  if (set < 0 || set >= pvs.length || !named(set)) return null;
  const i = axisOf[set];
  if (layout === 'split') return { gridIndex: i, xAxisIndex: i, yAxisIndex: i };
  if (layout === 'overlay') return { gridIndex: 0, xAxisIndex: 0, yAxisIndex: i };
  return { gridIndex: 0, xAxisIndex: 0, yAxisIndex: 0 };
}

/** The channels of the sets drawn, live Ys first: the axes a drawing can stand on. */
export function drawnChannels(input: CorrelationAxisInput): string[] {
  const { channels, axisOf, densityIndex } = visibleYs(input);
  if (input.view !== 'density') return channels;
  const shown = channels[axisOf[densityIndex]];
  return shown === undefined ? [] : [shown];
}

/**
 * How many points the chart leaves out because a log axis cannot show them
 * (a finite value ≤ 0 on a log axis), counted once per drawn set: every one of
 * the scatter, the density view's one there.
 */
export function logAxisOmitted(
  input: CorrelationAxisInput & Pick<PlotOptionInput, 'xScale' | 'yScale'>
): number {
  const log = logAxesOf(input.xScale, input.yScale);
  if (!log.x && !log.y) return 0;
  const { columns, recorded, densityIndex } = visibleYs(input);
  const table = input.frame?.table.columns ?? {};
  const cells = [
    ...columns.map((column) => ({ xCells: table.x ?? [], yCells: table[column] ?? [] })),
    ...recorded.map(cellsOf),
  ];
  const drawn = input.view === 'density' ? cells.slice(densityIndex, densityIndex + 1) : cells;
  let omitted = 0;
  for (const { xCells, yCells } of drawn) {
    const len = Math.min(xCells.length, yCells.length);
    for (let i = 0; i < len; i++) {
      const x = xCells[i];
      const y = yCells[i];
      if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (!placeable(x, y, log)) omitted++;
    }
  }
  return omitted;
}

// ───────────────────────────────────────────────────────── recorded sets ──

const NO_CELLS: (number | null)[] = [];

/** The kept points of a recorded set; none when the record has no data for it. */
export function cellsOf({ columns }: RecordedCurve): {
  xCells: (number | null)[];
  yCells: (number | null)[];
} {
  if (columns?.x === undefined) return { xCells: NO_CELLS, yCells: NO_CELLS };
  return {
    xCells: columns.x as (number | null)[],
    yCells: columns.y as (number | null)[],
  };
}

const lookOf = (curve: RecordedCurve) => curve.look as CorrelationLook;

/** `label` with the X its set is against, once however often the set is logged. */
function against(label: string, x: string | undefined): string {
  const text = ` vs ${x}`;
  return x === undefined || label.includes(text) ? label : label + text;
}

/** What a recorded set is called: its label, which has the time of its data, and its own X. */
function recordedName(curve: RecordedCurve): string {
  const { label, columns, recorded, xChannel } = curve;
  const captured = recorded.capturedAt.slice(0, 19).replace('T', ' ');
  const name = columns === null ? `${label}, no data at ${captured} UTC` : label;
  return against(name, xChannel?.name);
}

/** What the live Y `pv` is called: the PV, beside recorded sets with the X it is against. */
function liveName(pv: string, { frame, recorded }: CorrelationAxisInput): string {
  return recorded === undefined || recorded.curves.length === 0
    ? pv
    : against(pv, frame?.columnPvs.x);
}

/** The PV of the live Y the legend entry `name` stands for; null for any other entry. */
export function liveYOfLegend(input: CorrelationAxisInput, name: string): string | null {
  const { columns, pvs } = visibleYs(input);
  return pvs.slice(0, columns.length).find((pv) => liveName(pv, input) === name) ?? null;
}

const FIT_TEXT = { capture: 'from the capture', kept: 'from kept points' } as const;

/** The smallest hollow mark: ECharts fills a smaller one of a large set. */
const MIN_HOLLOW_SIZE = 4;

/**
 * The shape of each recorded set: its own, unless an earlier set of the same
 * channel against the same X has it; then the first one free.
 */
function recordedShapes(curves: readonly RecordedCurve[]): MarkerShape[] {
  const taken = new Map<string, Set<MarkerShape>>();
  return curves.map((curve) => {
    const pair = JSON.stringify([channelOf(curve), curve.xChannel?.name]);
    const others = taken.get(pair) ?? new Set();
    taken.set(pair, others);
    const own = lookOf(curve).shape ?? DEFAULT_MARKER.shape;
    const shape = others.has(own) ? (MARKER_SHAPES.find((s) => !others.has(s)) ?? own) : own;
    others.add(shape);
    return shape;
  });
}

/** A recorded set's mark: an outline in its colour, which the marks under it show through. */
function hollowMarker(look: CorrelationLook, shape: MarkerShape, color: string) {
  return {
    symbol: shape,
    symbolSize: Math.max(MIN_HOLLOW_SIZE, look.size ?? DEFAULT_MARKER.size),
    itemStyle: {
      color: 'transparent',
      borderColor: color,
      borderWidth: 1.5,
      opacity: look.opacity ?? DEFAULT_MARKER.opacity,
    },
  };
}

/** The legend rows a plot with recorded sets shows at once; further ones are paged to. */
const MAX_LEGEND_ROWS = 6;

/** Between the last of those rows and the grid, where the y axes have their units. */
const UNIT_BAND = 16;

/** What the legend of a plot with recorded sets takes above the grid, beyond the one row of an ordinary view. */
function legendInset(entries: number): number {
  return Math.max(0, Math.min(entries, MAX_LEGEND_ROWS) - 1) * LEGEND_ROW_PITCH + UNIT_BAND;
}

/** What an axis has to say of a set drawn on it. */
interface DrawnSet {
  /** The index of its channel. */
  axis: number;
  x: { name: string; units: string } | undefined;
  units: string;
  color: string;
}

/** The units of the sets on one Y axis, each once. */
function unitsText(sets: readonly DrawnSet[]): string {
  return [...new Set(sets.map((s) => s.units).filter((u) => u !== ''))].join(' / ');
}

/** What the legend of `option` takes above the plot beyond the one row of an ordinary view. */
export function legendInsetOf({ legend }: EChartsOption): number {
  const { show, type, data } = legend as { show: boolean; type?: string; data: string[] };
  return show && type === 'scroll' ? legendInset(data.length) : 0;
}

/** `X [A] / X2`: the channels the sets are against, each once with every unit it is known in. */
function xAxisName(sets: readonly DrawnSet[]): string {
  const units = new Map<string, Set<string>>();
  for (const { x } of sets) {
    if (x === undefined) continue;
    const known = units.get(x.name) ?? new Set();
    units.set(x.name, known);
    if (x.units !== '') known.add(x.units);
  }
  return [...units]
    .flatMap(([name, known]) =>
      (known.size === 0 ? [''] : [...known]).map((u) => axisName(name, u))
    )
    .join(' / ');
}

// The chart option. The legend's selection is part of it: the chart is set
// with `notMerge`, so a selection left out would be reset on every frame.
// The density view always draws on one shared axis pair; `axes` lays
// out the scatter only.
export function plotOption({
  frame,
  view,
  axes,
  densityPv,
  unitsOf,
  theme,
  hidden,
  recorded,
  width,
  colors,
  markers = {},
  fit = true,
  legend = true,
  grid = true,
  crosshair = false,
  tooltip = true,
  xScale,
  yScale,
  fade = false,
  readoutDock,
}: PlotOptionInput): EChartsOption {
  const columnPvs = frame?.columnPvs ?? {};
  const allPvs = yColumns(columnPvs).map((c) => columnPvs[c]);
  const colorOf = (pv: string): string =>
    colors?.get(pv) ?? autoYColor(Math.max(0, allPvs.indexOf(pv)));
  // Hidden Ys are not drawn: no series, no axis, no panel.
  const axisInput: CorrelationAxisInput = { frame, view, axes, densityPv, hidden, recorded };
  const sets = visibleYs(axisInput);
  const { columns: ys, pvs, channels, axisOf, layout, densityIndex } = sets;
  const beside = sets.recorded.length > 0;
  const xCells = frame?.table.columns.x ?? [];
  const liveX =
    columnPvs.x === undefined ? undefined : { name: columnPvs.x, units: unitsOf(columnPvs.x) };
  const statsByColumn = new Map(fitStats(frame).ys.map((row) => [row.column, row.stats]));
  const log = logAxesOf(xScale, yScale);
  const series: SeriesOption[] = [];
  const legendNames: string[] = [];
  /** Each drawn set's X, unit and colour, by the index of its axis. */
  const drawnSets: DrawnSet[] = [];
  const axesOf = (i: number) =>
    layout === 'split'
      ? { xAxisIndex: i, yAxisIndex: i }
      : layout === 'overlay'
        ? { yAxisIndex: i }
        : {};

  ys.forEach((column, i) => {
    if (view === 'density' && i !== densityIndex) return;
    const pv = columnPvs[column];
    const name = liveName(pv, axisInput);
    const yCells = frame?.table.columns[column] ?? [];
    const color = colorOf(pv);
    const on = axesOf(i);
    legendNames.push(name);
    drawnSets.push({ axis: i, x: liveX, units: unitsOf(pv), color });
    if (view === 'density') {
      series.push(densitySeries(hexBin(xCells, yCells, undefined, log), name, color));
    } else if (fade) {
      const marker = markerFields(markers[pv]);
      fadeBuckets(frame?.table.tsNs ?? [], xCells, yCells, log).forEach((data, k) => {
        series.push({
          type: 'scatter',
          name,
          // Large mode at every n: one style per series is what the buckets assume.
          large: true,
          largeThreshold: 1,
          color,
          ...marker,
          itemStyle: { opacity: fadeOpacity(k) },
          ...on,
          data,
        });
      });
    } else {
      series.push({
        type: 'scatter',
        name,
        large: true,
        color,
        ...markerFields(markers[pv]),
        ...on,
        data: scatterPoints(xCells, yCells, log),
      });
    }
    if (!fit) return;
    const line = fitLine(statsByColumn.get(column), { x: xCells, y: yCells }, log, name, color, on);
    if (line) series.push(line);
  });

  const shapes = recordedShapes(sets.recorded);
  sets.recorded.forEach((curve, k) => {
    const i = ys.length + k;
    if (view === 'density' && i !== densityIndex) return;
    const look = lookOf(curve);
    const color = look.color ?? autoYColor(k);
    const cells = cellsOf(curve);
    const points = scatterPoints(cells.xCells, cells.yCells, log);
    const on = axesOf(axisOf[i]);
    const x = curve.xChannel;
    const name =
      recordedName(curve) +
      (view === 'density' ? keptPointsNote(cells.yCells.length, curve.counts.drawn) : '');
    legendNames.push(name);
    drawnSets.push({
      axis: axisOf[i],
      x: x === null ? undefined : { name: x.name, units: x.units ?? '' },
      units: curve.units ?? '',
      color,
    });
    if (view === 'density') {
      series.push(densitySeries(hexBin(cells.xCells, cells.yCells, undefined, log), name, color));
    } else {
      series.push({
        type: 'scatter',
        name,
        large: true,
        color,
        ...hollowMarker(look, shapes[k], color),
        ...on,
        data: points,
      });
    }
    const stored = fit ? recorded?.fits.find((f) => f.curve === curve.id) : undefined;
    const line = stored === undefined ? [] : storedFitPoints(stored, look, points, log);
    if (stored === undefined || line.length === 0) return;
    const fitName = `Fit ${FIT_TEXT[stored.basis]}: ${stored.text}, ${recordedName(curve)}`;
    legendNames.push(fitName);
    series.push({ ...lineSeries(fitName, color, on, line, 'dashed'), symbol: 'none' });
  });

  const splitLine = { show: grid, lineStyle: { color: theme.splitLine } };
  const axisPointer = { show: crosshair, type: 'line' as const, snap: false };
  const axisStyle = {
    axisLabel: { color: theme.axisLabel },
    axisLine: { lineStyle: { color: theme.axisLine } },
    splitLine,
    nameTextStyle: { color: theme.axisName },
  };
  const xScaleFields = scaleFields(xScale);
  const yScaleFields = scaleFields(yScale);
  const xName = beside ? xAxisName(drawnSets) : axisName(liveX?.name, liveX?.units ?? '');
  const inset = beside && legend ? legendInset(legendNames.length) : 0;
  const sharedGrid = { ...SHARED_GRID, top: SHARED_GRID.top + inset };
  const xAxisBase = {
    scale: true,
    name: xName,
    nameLocation: 'middle' as const,
    nameGap: 30,
    axisPointer,
    ...axisStyle,
    ...xScaleFields,
  };
  const yAxisBase = { scale: true, axisPointer, ...yScaleFields };
  const base: EChartsOption = {
    animation: false,
    legend: {
      show: legend,
      data: legendNames,
      // Not clickable: visibility lives on the card eye. Selectable only so a
      // right-click reaches an entry (the Y's menu); a left-click toggles
      // nothing (Plot.tsx).
      ...LEGEND_MENU_OPTION,
      // The state's hidden Ys, unselected.
      selected: Object.fromEntries(allPvs.map((pv) => [liveName(pv, axisInput), !hidden.has(pv)])),
      top: 4,
      // Names with a time and an X are long: one below the other, paged past the last row.
      ...(beside
        ? {
            type: 'scroll' as const,
            orient: 'vertical' as const,
            left: SHARED_GRID.left,
            height: Math.min(legendNames.length, MAX_LEGEND_ROWS) * LEGEND_ROW_PITCH,
          }
        : {}),
      textStyle: { color: theme.legend },
    },
    tooltip: {
      // The strip's tooltip toggle hides the read-out box only.
      showContent: tooltip,
      trigger: 'item',
      ...(readoutDock ? tooltipOption(readoutDock) : {}),
      backgroundColor: theme.tooltipBg,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText },
    },
    series: quietLegendHover(series),
  };

  if (layout === 'overlay' && pvs.length > 0) {
    // The first channel on the left, the rest on the right, each further one offset
    // outward; every axis in the colour of its first series, grid lines from the first only.
    const rightAxes = channels.length - 1;
    return {
      ...base,
      grid: {
        ...sharedGrid,
        right: rightAxes === 0 ? SHARED_GRID.right : rightAxes * OVERLAY_AXIS_WIDTH + 8,
      },
      xAxis: xAxisBase,
      yAxis: channels.map((channel, i) => {
        const on = drawnSets.filter((s) => s.axis === i);
        const { color } = on[0];
        const units = unitsText(on);
        return {
          ...yAxisBase,
          name: units !== '' ? units : shortPv(channel),
          position: i === 0 ? ('left' as const) : ('right' as const),
          offset: i <= 1 ? 0 : (i - 1) * OVERLAY_AXIS_WIDTH,
          axisLine: { show: true, lineStyle: { color } },
          axisTick: { show: true, lineStyle: { color } },
          axisLabel: { color },
          nameTextStyle: { color },
          splitLine: i === 0 ? splitLine : { show: false },
        };
      }),
    };
  }

  if (layout === 'split' && pvs.length > 0) {
    // One grid per channel, each with its own auto-scaled Y axis; every panel's X
    // axis gets the same explicit range (linked X).
    const geo = splitGeometry(channels.length, width);
    const cellWidth = (width > 0 ? width : FALLBACK_WIDTH) / geo.columns;
    const extent = xExtent(
      [
        ...(beside && ys.length === 0 ? [] : [xCells]),
        ...sets.recorded.map((c) => cellsOf(c).xCells),
      ],
      log.x
    );
    const onPanel = (i: number) => drawnSets.filter((s) => s.axis === i);
    const cell = (i: number) => ({
      left: (i % geo.columns) * cellWidth,
      top: SPLIT_TOP + inset + Math.floor(i / geo.columns) * geo.rowHeight,
    });
    return {
      ...base,
      title: channels.map((channel, i) => ({
        text: geo.columns > 2 ? shortPv(channel) : channel,
        left: cell(i).left + SPLIT_LEFT,
        top: cell(i).top,
        textStyle: {
          fontSize: 12,
          fontWeight: 'normal' as const,
          color: onPanel(i)[0].color,
        },
      })),
      grid: channels.map((_, i) => ({
        left: cell(i).left + SPLIT_LEFT,
        top: cell(i).top + SPLIT_TITLE + 8,
        width: Math.max(10, cellWidth - SPLIT_LEFT - SPLIT_RIGHT),
        height: Math.max(10, geo.rowHeight - SPLIT_TITLE - 8 - SPLIT_BOTTOM),
      })),
      xAxis: channels.map((_, i) => ({
        ...xAxisBase,
        ...(beside ? { name: xAxisName(onPanel(i)) } : {}),
        gridIndex: i,
        nameGap: 26,
        // Linked X: the data extent, unless the X section pins its own range.
        ...(extent && xScale?.auto !== false ? { min: extent.min, max: extent.max } : {}),
        ...xScaleFields,
      })),
      yAxis: channels.map((_, i) => ({
        gridIndex: i,
        name: unitsText(onPanel(i)),
        ...axisStyle,
        ...yAxisBase,
      })),
    };
  }

  return {
    ...base,
    grid: sharedGrid,
    xAxis: xAxisBase,
    yAxis: {
      name: beside ? unitsText(drawnSets) : pvs.length > 0 ? unitsOf(pvs[0]) : '',
      ...axisStyle,
      ...yAxisBase,
    },
  };
}
