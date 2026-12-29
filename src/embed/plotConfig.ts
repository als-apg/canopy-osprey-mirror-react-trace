// The display configuration of one plot, carried in the embed query (see
// query.ts: the first plot's in the `plot` key, the others' in their entries of
// `plots`) so a host keeps what an operator set up: the
// y-axes (ranges or auto, log scale, side, units, visibility), each trace's
// axis and look, and the plot's own display options.
//
//   plot={"v":1,"axes":[{"name":"Current","min":0,"max":5}, ...],
//         "traces":[{"axis":1,"color":"#B80058"}, {}, ...],
//         "legend":"side", ...}
//
// Sparse: a field equal to what Trace opens with is left out, and so is the
// whole key when nothing differs, so an untouched plot still reports the bare
// `pv=...&range=...` form. Trace entries line up with the query's `pv`
// entries; an axis is named by its index in `axes`. A trace with no `color`
// takes the palette color of its index, as on any open. A plot whose palette
// is not the default states it (`palette`) and writes every trace's color
// explicitly, so an older reader, which drops `palette`, still draws the
// right colors. On a plot that also draws recorded curves a trace or formula
// with no `color` takes the first palette color no other curve there has
// (palettes.ts `curveColours`). Live-window state (auto-scroll, panning) is
// not part of it.
//
// Formula curves are not in the config, whose traces line up with the PVs.
// Each is a `FormulaConfig` in the query's `plots` key: the plot it is on, its
// expression, its inputs by PV name, and a look written like a trace's.
//
// The legend's place is `legend` ("side", "bottom" or "off"; absent is the
// bottom). `showLegend` is the key older readers know: "off" is written with
// `showLegend: false` beside it so they hide the legend too, `showLegend:
// false` alone still reads as off, and `legend` wins when both are present.
//
// Drawings ride as `drawings`, one tuple each (annotations/
// config.ts); a derived key, never spread onto the Plot.
//
// Parsing is lenient: a field of the wrong type or out of range is dropped
// (one warning), an unreadable or newer config is ignored (one warning), and
// the PVs and range open regardless.

import {
  decodeMetricTokens,
  encodeMetricTokens,
  MAX_METRICS,
  type Metric,
} from '../statistics/model';
import { plotMetrics, storedMetrics, TRACE_METRICS } from '../tools/trace/metrics';
import { BUILTIN_CATALOG } from '../annotations/catalog';
import type { Catalog } from '../annotations/catalog/types';
import { TIME_X_AXIS } from '../annotations/catalog/xAxis';
import { decodeDrawings, encodeDrawings, type DrawingTuple } from '../annotations/config';
import { isColorLiteral } from '../annotationTheme';
import { type Annotation } from '../annotations/model';
import { DRAG_MODES, type DragMode } from '../plot/plotToggles';
import { withAnnotations } from '../tools/trace/drawing/plotDrawings';
import { TRACE_DEFAULT_DRAG, withLegendPlacement } from '../tools/trace/plotView';
import type { Axis, LegendPlacement, Plot, PVTrace, RulerMode } from '../types';
import {
  DEFAULT_PALETTE_ID,
  automaticCurves,
  automaticWireColour,
  colorForIndex,
  getPalette,
  isPaletteId,
  paletteOf,
  storedPaletteId,
  themelessColour,
  withAutomaticColours,
  type Palette,
} from '../palettes';

export const PLOT_CONFIG_VERSION = 1;

export interface AxisConfig {
  name?: string;
  orientation?: Axis['orientation'];
  min?: number;
  max?: number;
  autoScale?: boolean;
  logScale?: boolean;
  visible?: boolean;
  /** False hides the axis's ruler only; readers before it drop the key. */
  showRuler?: boolean;
  units?: string;
  /** The Unit override; readers before it drop the key. */
  unitLabel?: string;
}

export interface TraceConfig {
  /** Index into `PlotConfig.axes` (0 when absent). */
  axis?: number;
  color?: string;
  displayName?: string;
  /** The side legend's second line; readers before it drop the key. */
  description?: string;
  visible?: boolean;
  useLive?: boolean;
  useArchive?: boolean;
  showArchiveBand?: boolean;
  optimizedDataBins?: number;
  archiver?: string;
  lineWidth?: number;
  lineType?: PVTrace['lineType'];
  lineStyle?: PVTrace['lineStyle'];
  showExtensionLine?: boolean;
  /** ✚ Alarm colouring; written only when on. */
  alarmColoring?: boolean;
  showSymbol?: boolean;
  symbolShape?: PVTrace['symbolShape'];
  symbolSize?: number;
}

/** A formula curve, on any plot of the query. */
export interface FormulaConfig extends TraceConfig {
  /** Its plot, counted from 0. */
  plot: number;
  /** Its place among the plot's curves, counted from 0; absent means after them. */
  at?: number;
  expression: string;
  /** Variable name to the PV of a curve on the same plot. */
  inputs: Record<string, string>;
}

export interface PlotConfig {
  v: number;
  title?: string;
  /** The key older readers know; `legend` wins when both are present. */
  showLegend?: boolean;
  /** Where the legend sits; absent means under the plot. Readers before it drop the key. */
  legend?: LegendPlacement;
  /** Which axes draw a ruler; written only as "focus" ("all" still reads). */
  rulers?: RulerMode;
  /** Single-curve rulers in the curve's colour; written only when on. */
  colorRulers?: boolean;
  /** Short tick labels and the unit on top; written only when on. */
  tidyRulers?: boolean;
  /** ✚ Live value in the legend; written only when on. */
  showLegendValue?: boolean;
  /** ✚ Pinned hover readout; written only when on. */
  pinDataWindow?: boolean;
  /** ✚ Hover readout docked in a corner; off (following the cursor) by default, written only when on. */
  dockReadout?: boolean;
  /** ✚ Status line; on by default, written only when off. */
  showStatusLine?: boolean;
  /** Hover read-out; on by default, written only when off. */
  showTooltip?: boolean;
  /** ✚ Drawing tools (the drawing rail); on by default, written only when off. */
  showDrawingTools?: boolean;
  /** Left-drag in the plot; zoom by default, written only as "pan" ("zoom" still reads). */
  dragMode?: DragMode;
  showXGridlines?: boolean;
  showYGridlines?: boolean;
  /** On by default, as on main; written only when off (a written `true` still reads). */
  showCrosshair?: boolean;
  gridStyle?: Plot['gridStyle'];
  gridOpacity?: number;
  tickFontSize?: number;
  refreshIntervalS?: number;
  archiver?: string;
  /** The plot's palette id; absent means the automatic palette (the host theme's, else the default). */
  palette?: string;
  /** Show statistics; written only when on. */
  showStats?: boolean;
  /** Show distribution; written only when on. */
  showDist?: boolean;
  /** The statistics metric tokens (src/statistics/model.ts), only off the default list. */
  metrics?: string[];
  /** Every y-axis, in order; absent means the one default axis. */
  axes?: AxisConfig[];
  /** One entry per PV of the query, in order; trailing defaults are trimmed. */
  traces?: TraceConfig[];
  /** The plot's drawings, at most MAX_DRAWINGS; absent means none. */
  drawings?: DrawingTuple[];
}

// What Trace opens a plot with (initialPlots.ts); the sparse baseline.
export const PLOT_DEFAULTS = {
  title: 'Plot 1',
  showLegend: true,
  showXGridlines: true,
  showYGridlines: true,
  showCrosshair: true,
  gridStyle: 'solid',
  gridOpacity: 1,
  tickFontSize: 11,
  refreshIntervalS: 5,
} as const;

export const TRACE_DEFAULTS = {
  displayName: '',
  visible: true,
  useLive: true,
  useArchive: true,
  lineWidth: 2,
  lineType: 'step',
  lineStyle: 'solid',
  showSymbol: false,
  symbolShape: 'circle',
  symbolSize: 10,
} as const;

/** The title a plot opens with, by its position. */
function plotTitle(index: number): string {
  return `Plot ${index + 1}`;
}

export function axisDefaults(
  index: number
): Required<Omit<AxisConfig, 'min' | 'max' | 'units' | 'unitLabel' | 'showRuler'>> {
  return {
    name: `Y-Axis ${index + 1}`,
    orientation: 'left',
    autoScale: true,
    logScale: false,
    visible: true,
  };
}

export function axisId(index: number): string {
  return `y-axis-${index + 1}`;
}

// ── New objects ──────────────────────────────────────────────────────────────
//
// Every creation path (Trace's add actions, the unit axis) spreads the tables
// above, so a field added to a table reaches each new object.

/** The axis at `index` of a plot; axes alternate sides, starting on the left. */
export function newAxis(id: string, index: number): Axis {
  // axisDefaults' orientation is the wire baseline (always left); a new axis
  // takes its side by parity.
  return { id, ...axisDefaults(index), orientation: index % 2 === 0 ? 'left' : 'right' };
}

/** The unit text an axis shows: the Unit override, else its stamped EGU. */
export function axisUnitText(axis: Pick<Axis, 'units' | 'unitLabel'>): string | undefined {
  return axis.unitLabel ?? axis.units;
}

// The Label `axisDefaults` gives an axis (the automatic rule of
// tools/trace/dots.ts reads the same shape).
const DEFAULT_AXIS_NAME = /^Y-Axis [1-9]\d*$/;

/**
 * The y-axis title. An axis whose Label is automatic shows its unit text when
 * it has one: one still titled by its stamped EGU, so a ✚ Unit override
 * reaches the chart, and one left at `Y-Axis <n>` while it states units (a
 * `plot=` entry with `units` and no `name`). `Y-Axis <n>` is printed only for
 * an axis with neither a Label nor units; a Label the user set is shown as
 * written.
 */
export function axisTitle(axis: Axis): string {
  const automatic = DEFAULT_AXIS_NAME.test(axis.name) || (!!axis.units && axis.name === axis.units);
  return (automatic ? axisUnitText(axis) : undefined) ?? axis.name;
}

/** A new axis at `index` for a PV's engineering units, named for them. */
export function unitAxis(id: string, index: number, unit: string): Axis {
  return { ...newAxis(id, index), name: unit, units: unit };
}

/**
 * The plot at `index` of a workspace: no traces, one default axis. The
 * background is left automatic (the theme's default).
 */
export function newPlot(id: string, index: number): Plot {
  return {
    ...PLOT_DEFAULTS,
    id,
    title: plotTitle(index),
    xAxis: { timeRange: '-1h' },
    autoScroll: true,
    axes: [newAxis(`${id}-axis-1`, 0)],
    traces: [],
  };
}

/**
 * A PV trace; both sources on (live is the headline, archive backfills). Live
 * retention is left automatic.
 */
export function newTrace(
  id: string,
  pvName: string,
  axisId: string,
  color: string,
  data: PVTrace['data']
): PVTrace {
  return { ...TRACE_DEFAULTS, id, pvName, axisId, color, data };
}

/** An empty formula curve: no PV source, its values come from the Formula Engine. */
export function newFormula(id: string, axisId: string, color: string): PVTrace {
  return {
    ...TRACE_DEFAULTS,
    id,
    kind: 'formula',
    pvName: '',
    displayName: 'New Formula',
    axisId,
    color,
    useLive: false,
    useArchive: false,
    lineType: 'direct',
    expression: '',
    bindings: {},
    data: [],
  };
}

// ── Building a config from a plot ────────────────────────────────────────────

/** The parts of a plot the config reads; anything absent counts as default. */
export interface PlotConfigSource {
  traces: readonly (Partial<PVTrace> & { pvName: string })[];
  axes?: readonly Axis[];
  title?: string;
  showLegend?: boolean;
  legendPlacement?: Plot['legendPlacement'];
  rulers?: RulerMode;
  colorRulers?: boolean;
  tidyRulers?: boolean;
  showLegendValue?: boolean;
  pinDataWindow?: boolean;
  dockReadout?: boolean;
  showStatusLine?: boolean;
  showTooltip?: boolean;
  showDrawingTools?: boolean;
  dragMode?: DragMode;
  showXGridlines?: boolean;
  showYGridlines?: boolean;
  showCrosshair?: boolean;
  gridStyle?: Plot['gridStyle'];
  gridOpacity?: number;
  tickFontSize?: number;
  refreshIntervalS?: number;
  archiver?: string;
  palette?: string;
  showStats?: boolean;
  showDist?: boolean;
  metrics?: Metric[];
  annotations?: readonly Annotation[];
}

const PLOT_FIELDS = Object.keys(PLOT_DEFAULTS) as (keyof typeof PLOT_DEFAULTS)[];
const TRACE_FIELDS = Object.keys(TRACE_DEFAULTS) as (keyof typeof TRACE_DEFAULTS)[];
const AXIS_FIELDS = ['name', 'orientation', 'autoScale', 'logScale', 'visible'] as const;

/** The query's traces: PV curves with a name, in order (query.ts skips the rest). */
export function queryTraces<T extends { kind?: string; pvName: string }>(
  traces: readonly T[]
): T[] {
  return traces.filter((t) => t.kind !== 'formula' && t.pvName.trim() !== '');
}

function isDefaultAxisList(axes: readonly Axis[] | undefined): boolean {
  if (axes === undefined || axes.length === 0) return true;
  if (axes.length !== 1) return false;
  return Object.keys(axisConfig(axes[0], 0)).length === 0;
}

function axisConfig(axis: Axis, index: number): AxisConfig {
  const out: AxisConfig = {};
  const defaults = axisDefaults(index);
  for (const field of AXIS_FIELDS) {
    if (axis[field] !== undefined && axis[field] !== defaults[field]) {
      (out as Record<string, unknown>)[field] = axis[field];
    }
  }
  // A manual range is only meaningful with auto-scale off, but the bounds are
  // kept either way: Trace keeps them when auto-scale is toggled back on.
  if (typeof axis.min === 'number' && Number.isFinite(axis.min)) out.min = axis.min;
  if (typeof axis.max === 'number' && Number.isFinite(axis.max)) out.max = axis.max;
  if (axis.units) out.units = axis.units;
  if (axis.unitLabel) out.unitLabel = axis.unitLabel;
  // Stored only off its default (shown), like the other optional keys.
  if (axis.showRuler === false) out.showRuler = false;
  return out;
}

type SourceTrace = PlotConfigSource['traces'][number];
/** The colour a curve writes, or undefined when it is read back without one. */
type WireColour = (trace: SourceTrace, index: number) => string | undefined;

function traceConfig(
  trace: SourceTrace,
  index: number,
  axes: readonly Axis[] | undefined,
  wireColour: WireColour,
  defaults: Pick<PVTrace, keyof typeof TRACE_DEFAULTS> = TRACE_DEFAULTS
): TraceConfig {
  const out: TraceConfig = {};
  if (axes && axes.length > 0 && trace.axisId !== undefined) {
    const at = axes.findIndex((a) => a.id === trace.axisId);
    if (at > 0) out.axis = at;
  }
  const color = wireColour(trace, index);
  if (color !== undefined) out.color = color;
  for (const field of TRACE_FIELDS) {
    const value = trace[field];
    if (value !== undefined && value !== defaults[field]) {
      (out as Record<string, unknown>)[field] = value;
    }
  }
  if (trace.showArchiveBand === false) out.showArchiveBand = false;
  if (trace.showExtensionLine === false) out.showExtensionLine = false;
  if (trace.alarmColoring === true) out.alarmColoring = true;
  if (trace.optimizedDataBins !== undefined) out.optimizedDataBins = trace.optimizedDataBins;
  if (trace.archiver !== undefined) out.archiver = trace.archiver;
  if (trace.description) out.description = trace.description;
  return out;
}

// The curves a query has, in their order: all but the unnamed PV curves.
function writtenCurves({ traces }: PlotConfigSource): SourceTrace[] {
  return traces.filter((t) => t.kind === 'formula' || t.pvName.trim() !== '');
}

/**
 * Which curve colours `plot` writes, and as what. On a plot that also draws
 * curves in the colours `recorded`: those that are not read back when they are
 * left out, whatever the palette. On any other:
 *
 *   - no palette stated (automatic): `automaticWireColour`, so an automatic
 *     colour is left out at its own index and written theme-independent at
 *     another slot, and what is written does not change with the host's theme
 *     or the colour mode;
 *   - the default stated: a colour equal to the built-in default's at its
 *     index is left out;
 *   - any other palette: every colour, so a reader without the palette key
 *     still draws them.
 */
function wireColourOf(plot: PlotConfigSource, recorded: readonly string[]): WireColour {
  const paletteId = storedPaletteId(plot.palette);
  if (recorded.length > 0) {
    const curves = writtenCurves(plot);
    const colours = curves.map(({ color }) => color);
    const automatic = automaticCurves(colours, paletteOf(plot), recorded);
    const leftOut = new Set(curves.filter((_, i) => automatic[i]));
    return (trace) => {
      if (trace.color === undefined || leftOut.has(trace)) return undefined;
      return paletteId === undefined ? themelessColour(trace.color) : trace.color;
    };
  }
  const builtIn = getPalette(DEFAULT_PALETTE_ID);
  return ({ color }, index) => {
    if (color === undefined) return undefined;
    if (paletteId === undefined) return automaticWireColour(color, index);
    if (paletteId !== DEFAULT_PALETTE_ID) return color;
    return color === colorForIndex(builtIn, index) ? undefined : color;
  };
}

/**
 * The config of `plot`, or undefined when everything is as Trace opens it.
 * Colors are judged against the plot's own palette (`plot.palette`, else the
 * automatic one, see `wireColourOf`); `_legacyPalette` is ignored and only
 * kept for older call sites.
 */
export function plotConfigOf(
  plot: PlotConfigSource,
  _legacyPalette?: Palette
): PlotConfig | undefined {
  void _legacyPalette;
  return plotConfigAt(plot, 0);
}

/**
 * `plotConfigOf` for the plot at `index`, whose title is left out when it is
 * the one of that place, and which also draws curves in the colours `recorded`.
 */
export function plotConfigAt(
  plot: PlotConfigSource,
  index: number,
  recorded: readonly string[] = []
): PlotConfig | undefined {
  const paletteId = storedPaletteId(plot.palette);
  const wireColour = wireColourOf(plot, recorded);
  const config: PlotConfig = { v: PLOT_CONFIG_VERSION };
  for (const field of PLOT_FIELDS) {
    const value = plot[field];
    const opensWith = field === 'title' ? plotTitle(index) : PLOT_DEFAULTS[field];
    if (value !== undefined && value !== opensWith) {
      (config as unknown as Record<string, unknown>)[field] = value;
    }
  }
  // A plot read from `showLegend` alone states no placement and writes that
  // key back alone (the loop above).
  if (plot.legendPlacement === 'side' && plot.showLegend !== false) config.legend = 'side';
  if (plot.legendPlacement === 'off' && plot.showLegend === false) config.legend = 'off';
  if (plot.rulers === 'focus') config.rulers = 'focus';
  if (plot.colorRulers === true) config.colorRulers = true;
  if (plot.tidyRulers === true) config.tidyRulers = true;
  if (plot.showLegendValue === true) config.showLegendValue = true;
  if (plot.pinDataWindow === true) config.pinDataWindow = true;
  if (plot.dockReadout === true) config.dockReadout = true;
  if (plot.showStatusLine === false) config.showStatusLine = false;
  if (plot.showTooltip === false) config.showTooltip = false;
  if (plot.showDrawingTools === false) config.showDrawingTools = false;
  if (plot.dragMode !== undefined && plot.dragMode !== TRACE_DEFAULT_DRAG) {
    config.dragMode = plot.dragMode;
  }
  if (plot.showStats === true) config.showStats = true;
  if (plot.showDist === true) config.showDist = true;
  const metrics = storedMetrics(plotMetrics(plot));
  if (metrics !== undefined) config.metrics = encodeMetricTokens(TRACE_METRICS, metrics);
  if (plot.archiver !== undefined) config.archiver = plot.archiver;
  if (paletteId !== undefined) config.palette = paletteId;
  if (!isDefaultAxisList(plot.axes)) {
    config.axes = (plot.axes ?? []).map((a, i) => axisConfig(a, i));
  }
  const traces = queryTraces(plot.traces).map((t, i) =>
    traceConfig(t, i, isDefaultAxisList(plot.axes) ? undefined : plot.axes, wireColour)
  );
  while (traces.length > 0 && Object.keys(traces[traces.length - 1]).length === 0) traces.pop();
  if (traces.length > 0) config.traces = traces;
  const drawings = encodeDrawings(plot, queryTraces(plot.traces), { catalog: BUILTIN_CATALOG });
  if (drawings !== undefined) config.drawings = drawings;
  return Object.keys(config).length === 1 ? undefined : config;
}

/** The switches of a plot and what each is when a config leaves it out. */
const PLOT_SWITCHES = {
  showLegend: true,
  colorRulers: false,
  tidyRulers: false,
  showLegendValue: false,
  pinDataWindow: false,
  dockReadout: false,
  showStatusLine: true,
  showTooltip: true,
  showDrawingTools: true,
  showXGridlines: true,
  showYGridlines: true,
  showCrosshair: true,
  showStats: false,
  showDist: false,
} satisfies Partial<PlotConfig>;

/**
 * The same config with the plot's switches and the scale of every axis written
 * also where they are at their defaults. It opens the same plot.
 */
export function withDefaultsStated(config: PlotConfig): PlotConfig {
  const axes = config.axes ?? [{}];
  return {
    ...PLOT_SWITCHES,
    ...config,
    axes: axes.map((axis) => ({ autoScale: true, logScale: false, ...axis })),
  };
}

/** The formula curves of the plot at `index`, as the query writes them (see `plotConfigAt`). */
export function formulaConfigs(
  plot: PlotConfigSource,
  index: number,
  recorded: readonly string[] = []
): FormulaConfig[] {
  // Places are counted as the query has them.
  const curves = writtenCurves(plot);
  const named = queryTraces(plot.traces);
  const lastPv = named.length === 0 ? -1 : curves.lastIndexOf(named[named.length - 1]);
  const axes = isDefaultAxisList(plot.axes) ? undefined : plot.axes;
  const wireColour = wireColourOf(plot, recorded);
  const opensWith = newFormula('', '', '');
  return curves.flatMap((t, at) => {
    if (t.kind !== 'formula') return [];
    const inputs: Record<string, string> = {};
    for (const [variable, id] of Object.entries(t.bindings ?? {})) {
      const input = named.find((c) => c.id === id);
      if (input !== undefined) inputs[variable] = input.pvName;
    }
    return [
      {
        plot: index,
        ...(at < lastPv ? { at } : {}),
        expression: t.expression ?? '',
        inputs,
        ...traceConfig(t, at, axes, wireColour, opensWith),
      },
    ];
  });
}

/** The plot keys the shrunk config keeps beside the axes: a few bytes that decide how the axes read. */
const LAYOUT_KEYS = ['rulers', 'legend', 'colorRulers', 'tidyRulers'] as const;

/** `curve` without its description. */
export function withoutDescription<T extends TraceConfig>(curve: T): T {
  const rest = { ...curve };
  delete rest.description;
  return rest;
}

/**
 * The same config without the curve descriptions, the first thing a query
 * gives up when it does not fit; undefined when it carries none.
 */
export function withoutDescriptions(config: PlotConfig): PlotConfig | undefined {
  if (!config.traces?.some((t) => t.description !== undefined)) return undefined;
  const traces = config.traces.map(withoutDescription);
  while (traces.length > 0 && Object.keys(traces[traces.length - 1]).length === 0) traces.pop();
  const out = { ...config, traces };
  if (traces.length === 0) delete (out as PlotConfig).traces;
  return out;
}

/**
 * The same config with only the axes, each trace's axis, and how the rulers
 * and the legend are laid out: what a query keeps when the whole config does
 * not fit beside the PVs. Undefined when the config has none of them.
 */
export function axesOnly(config: PlotConfig): PlotConfig | undefined {
  const out: PlotConfig = { v: config.v };
  for (const key of LAYOUT_KEYS) {
    if (config[key] !== undefined) (out as unknown as Record<string, unknown>)[key] = config[key];
  }
  // The older readers' key rides with the placement it restates.
  if (out.legend !== undefined && config.showLegend !== undefined) {
    out.showLegend = config.showLegend;
  }
  if (config.axes === undefined) return Object.keys(out).length === 1 ? undefined : out;
  out.axes = config.axes;
  // The palette is a few bytes and keeps untouched curves in their colors.
  if (config.palette !== undefined) out.palette = config.palette;
  const traces = (config.traces ?? []).map((t) => (t.axis === undefined ? {} : { axis: t.axis }));
  while (traces.length > 0 && Object.keys(traces[traces.length - 1]).length === 0) traces.pop();
  if (traces.length > 0) out.traces = traces;
  return out;
}

// ── Parsing ──────────────────────────────────────────────────────────────────

const MAX_TEXT = 200;
// useAutoScrollTimers' MIN_REFRESH_S/MAX_REFRESH_S. Not imported: that module
// installs the host bridge, and this one stays free of side effects.
const MIN_REFRESH_S = 1;
const MAX_REFRESH_S = 60;
const ORIENTATIONS = ['left', 'right'];
const LINE_TYPES = ['direct', 'step'];
const LINE_STYLES = ['none', 'solid', 'dashed', 'dotted', 'dashDot', 'dashDotDot'];
const SYMBOL_SHAPES = [
  'none',
  'circle',
  'square',
  'triangle',
  'star',
  'pentagon',
  'hexagon',
  'x',
  'diamond',
  'plus',
];
const GRID_STYLES = ['solid', 'dashed', 'dotted'];
const LEGEND_PLACEMENTS = ['side', 'bottom', 'off'];
const RULER_MODES = ['all', 'focus'];
const MAX_AXES = 16;

type Check = (v: unknown) => boolean;

const text: Check = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
const bool: Check = (v) => typeof v === 'boolean';
const finite: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const oneOf =
  (values: readonly string[]): Check =>
  (v) =>
    typeof v === 'string' && values.includes(v);
const between =
  (lo: number, hi: number): Check =>
  (v) =>
    typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const intBetween =
  (lo: number, hi: number): Check =>
  (v) =>
    Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

const PLOT_CHECKS: Record<string, Check> = {
  title: text,
  showLegend: bool,
  legend: oneOf(LEGEND_PLACEMENTS),
  rulers: oneOf(RULER_MODES),
  colorRulers: bool,
  tidyRulers: bool,
  showLegendValue: bool,
  pinDataWindow: bool,
  dockReadout: bool,
  showStatusLine: bool,
  showTooltip: bool,
  showDrawingTools: bool,
  dragMode: oneOf(DRAG_MODES),
  showXGridlines: bool,
  showYGridlines: bool,
  showCrosshair: bool,
  gridStyle: oneOf(GRID_STYLES),
  gridOpacity: between(0, 1),
  tickFontSize: between(6, 48),
  refreshIntervalS: between(MIN_REFRESH_S, MAX_REFRESH_S),
  archiver: text,
  palette: isPaletteId,
  showStats: bool,
  showDist: bool,
  metrics: (v) =>
    Array.isArray(v) &&
    v.length <= MAX_METRICS &&
    v.every((t) => typeof t === 'string' && t.length <= MAX_TEXT),
  // Shape only: the tuples and the MAX_DRAWINGS cap are the decoder's.
  drawings: (v) => Array.isArray(v),
};

const AXIS_CHECKS: Record<string, Check> = {
  name: text,
  orientation: oneOf(ORIENTATIONS),
  min: finite,
  max: finite,
  autoScale: bool,
  logScale: bool,
  visible: bool,
  showRuler: bool,
  units: text,
  unitLabel: text,
};

const TRACE_CHECKS: Record<string, Check> = {
  axis: intBetween(0, MAX_AXES - 1),
  color: isColorLiteral,
  displayName: text,
  description: text,
  visible: bool,
  useLive: bool,
  useArchive: bool,
  showArchiveBand: bool,
  optimizedDataBins: intBetween(1, 100_000),
  archiver: text,
  lineWidth: between(0.5, 20),
  lineType: oneOf(LINE_TYPES),
  lineStyle: oneOf(LINE_STYLES),
  showExtensionLine: bool,
  alarmColoring: bool,
  showSymbol: bool,
  symbolShape: oneOf(SYMBOL_SHAPES),
  symbolSize: between(1, 50),
};

/**
 * Whether `value` is a valid `plot=` value of plot field `key`: the link's own
 * check, which the site defaults (src/site) apply to the keys they share.
 */
export function isPlotFieldValue(key: keyof PlotConfig, value: unknown): boolean {
  const check = PLOT_CHECKS[key];
  return check !== undefined && check(value);
}

/** Whether `value` is a valid `plot=` value of trace field `key` (as {@link isPlotFieldValue}). */
export function isTraceFieldValue(key: keyof TraceConfig, value: unknown): boolean {
  const check = TRACE_CHECKS[key];
  return check !== undefined && check(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Copy the fields of `raw` that pass their check; name the rest in `dropped`.
function pick<T>(
  raw: Record<string, unknown>,
  checks: Record<string, Check>,
  where: string,
  dropped: string[]
): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const check = checks[key];
    if (check === undefined) continue; // unknown keys: a newer writer's extras
    if (check(value)) out[key] = value;
    else dropped.push(`${where}${key}`);
  }
  return out as T;
}

/**
 * Read a `plot` value (JSON). Null, with one warning, when it is unreadable,
 * not an object or from a newer version; invalid fields are dropped with one
 * warning naming them.
 */
export function parsePlotConfig(raw: string): PlotConfig | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    console.warn('Trace query has an unreadable plot config; ignoring it.');
    return null;
  }
  return readPlotConfig(data, 'plot config');
}

/** Read a plot config, already parsed from JSON; `what` names it in the warnings. */
export function readPlotConfig(data: unknown, what: string): PlotConfig | null {
  if (!isRecord(data) || data.v !== PLOT_CONFIG_VERSION) {
    console.warn(
      `Trace query has a ${what} Trace does not understand (version ${JSON.stringify(
        isRecord(data) ? data.v : undefined
      )}); ignoring it.`
    );
    return null;
  }

  const dropped: string[] = [];
  const config: PlotConfig = {
    v: PLOT_CONFIG_VERSION,
    ...pick<Omit<PlotConfig, 'v'>>(data, PLOT_CHECKS, '', dropped),
  };
  if (data.axes !== undefined) {
    if (Array.isArray(data.axes) && data.axes.length > 0 && data.axes.length <= MAX_AXES) {
      config.axes = data.axes.map((a, i) =>
        isRecord(a) ? pick<AxisConfig>(a, AXIS_CHECKS, `axes[${i}].`, dropped) : {}
      );
    } else {
      dropped.push('axes');
    }
  }
  if (data.traces !== undefined) {
    if (Array.isArray(data.traces)) {
      const axisCount = config.axes?.length ?? 1;
      config.traces = data.traces.map((t, i) => {
        if (!isRecord(t)) return {};
        const entry = pick<TraceConfig>(t, TRACE_CHECKS, `traces[${i}].`, dropped);
        if (entry.axis !== undefined && entry.axis >= axisCount) {
          dropped.push(`traces[${i}].axis`);
          delete entry.axis;
        }
        return entry;
      });
    } else {
      dropped.push('traces');
    }
  }
  if (dropped.length > 0) {
    console.warn(`Trace query ${what}: ignoring invalid ${dropped.join(', ')}.`);
  }
  return config;
}

const FORMULA_CHECKS: Record<string, Check> = {
  plot: (v) => Number.isInteger(v) && (v as number) >= 0,
  at: (v) => Number.isInteger(v) && (v as number) >= 0,
  expression: (v) => typeof v === 'string',
  inputs: (v) => isRecord(v) && Object.values(v).every((pv) => typeof pv === 'string'),
  ...TRACE_CHECKS,
};

/**
 * Read the `formulas` list of a query with `plotCount` plots. A formula
 * without an expression, or on a plot the query does not have, is dropped; one
 * warning names everything that was.
 */
export function readFormulaConfigs(data: unknown, plotCount: number): FormulaConfig[] {
  const dropped: string[] = [];
  const out: FormulaConfig[] = [];
  if (!Array.isArray(data)) dropped.push('formulas');
  else {
    data.forEach((raw, i) => {
      const read = isRecord(raw)
        ? pick<Partial<FormulaConfig>>(raw, FORMULA_CHECKS, `formulas[${i}].`, dropped)
        : {};
      const { plot = 0, expression, inputs = {} } = read;
      const misplaced = isRecord(raw) && 'plot' in raw && read.plot === undefined;
      if (expression === undefined || misplaced || plot >= plotCount)
        dropped.push(`formulas[${i}]`);
      else out.push({ ...read, plot, expression, inputs });
    });
  }
  if (dropped.length > 0) {
    console.warn(`Trace query plots: ignoring invalid ${dropped.join(', ')}.`);
  }
  return out;
}

// ── Applying a config ────────────────────────────────────────────────────────

/**
 * `plot` (as Trace opens it: one default axis, palette colors) with `config`
 * applied. The config's drawing tuples are decoded here, against the rebuilt
 * axes and traces and the catalog in `options` (Trace's built-ins by default).
 * `options.axisId` names the axes the config states.
 */
export function applyPlotConfig(
  plot: Plot,
  config: PlotConfig,
  options: { catalog?: Catalog; axisId?: (index: number) => string } = {}
): Plot {
  const {
    v: _v,
    axes: axisConfigs,
    traces: traceConfigs,
    palette,
    metrics: metricTokens,
    drawings,
    legend,
    showLegend,
    ...fields
  } = config;
  void _v;
  const axes: Axis[] =
    axisConfigs === undefined
      ? plot.axes
      : axisConfigs.map((a, i) => {
          const axis: Axis = { id: (options.axisId ?? axisId)(i), ...axisDefaults(i), ...a };
          return axis;
        });
  const traces = plot.traces.map((trace, i) => {
    const entry = traceConfigs?.[i];
    if (entry === undefined) return { ...trace, axisId: axes[0].id };
    const { axis, ...look } = entry;
    return { ...trace, ...look, axisId: axes[axis ?? 0]?.id ?? axes[0].id };
  });
  let out: Plot = { ...plot, ...fields, axes, traces };
  // `legend` wins over the older `showLegend`, which alone states no placement.
  if (legend !== undefined) out = withLegendPlacement(out, legend);
  else if (showLegend !== undefined) {
    out = withLegendPlacement(out, showLegend ? 'bottom' : 'off', false);
  }
  // Stored only off their defaults: "focus", and the two flags when on.
  if (out.rulers !== 'focus') delete out.rulers;
  if (out.colorRulers !== true) delete out.colorRulers;
  if (out.tidyRulers !== true) delete out.tidyRulers;
  for (const trace of out.traces) if (trace.description === '') delete trace.description;
  // The drag mode is stored only off Trace's default.
  if (out.dragMode === TRACE_DEFAULT_DRAG) delete out.dragMode;
  // Drawing tools are stored only off.
  if (out.showDrawingTools !== false) delete out.showDrawingTools;
  // The docked readout is stored only on.
  if (out.dockReadout !== true) delete out.dockReadout;
  // Raw tuples never reach the Plot: decoded against the rebuilt axes and traces.
  if (drawings !== undefined) {
    out = withAnnotations(
      out,
      decodeDrawings(drawings, out, queryTraces(out.traces), {
        catalog: options.catalog ?? BUILTIN_CATALOG,
        xAxis: TIME_X_AXIS,
      })
    );
  }
  // A metric list is stored only off the default; a token that
  // cannot be read is dropped.
  if (metricTokens !== undefined) {
    const stored = storedMetrics(decodeMetricTokens(TRACE_METRICS, metricTokens));
    if (stored === undefined) delete out.metrics;
    else out.metrics = stored;
  }
  // No palette stated is the automatic one; a stated default stays stated.
  const stored = storedPaletteId(palette ?? plot.palette);
  if (stored === undefined) delete out.palette;
  else out.palette = stored;
  // Under the automatic palette a colour the config states may be an automatic
  // one at another slot: it follows the automatic palette in force.
  return withAutomaticColours(out);
}

/**
 * `plot`, with its PV curves, with the formula curves of `formulas` in their
 * places; `idOf` names each. An input that is no PV of the plot stays unbound,
 * with one warning.
 */
export function withFormulas(
  plot: Plot,
  formulas: readonly FormulaConfig[],
  idOf: (formula: FormulaConfig) => string
): Plot {
  if (formulas.length === 0) return plot;
  const traces = [...plot.traces];
  const named = queryTraces(plot.traces);
  const unbound: string[] = [];
  const last = Number.MAX_SAFE_INTEGER;
  // In the order of their places, so each lands at its own.
  for (const formula of [...formulas].sort((a, b) => (a.at ?? last) - (b.at ?? last))) {
    const { plot: _plot, at: place, expression, inputs, axis, ...look } = formula;
    void _plot;
    const at = Math.min(place ?? last, traces.length);
    const bindings: Record<string, string> = {};
    for (const [variable, pv] of Object.entries(inputs)) {
      const input = named.find((t) => t.pvName === pv);
      if (input === undefined) unbound.push(`${variable}=${pv}`);
      else bindings[variable] = input.id;
    }
    traces.splice(at, 0, {
      ...newFormula(
        idOf(formula),
        (plot.axes[axis ?? 0] ?? plot.axes[0]).id,
        colorForIndex(paletteOf(plot), at)
      ),
      ...look,
      expression,
      bindings,
    });
  }
  if (unbound.length > 0) {
    console.warn(`Trace query plots: no curve on the plot for ${unbound.join(', ')}.`);
  }
  return withAutomaticColours({ ...plot, traces });
}
