// The embed query grammar: how a host page (the CANOPY workspace) tells Trace
// which PVs and time range to open, and how Trace reports its state back.
//
//   pv=<NAME>&pv=<NAME>...&range=<relative span, e.g. -1h>
//   pv=<NAME>...&range=custom&from=<time>[&to=<time>]
//   ...&plot=<JSON>      optional: axes, trace looks, plot options (plotConfig.ts)
//   ...&plots=<JSON>     optional: the plots after the first, and every formula curve
//
// URL-encoded, no leading "?", at most 4 KB. A time is a UTC instant
// (`2026-09-30T17:00:00Z`) or a zone-less wall-time value, as Trace's time
// fields hold it; both are carried verbatim. No `to` means "until now". An
// invalid range costs one console warning and becomes `-1h`. A missing `plot`
// opens Trace's defaults; an unusable one is ignored with one warning.
//
//   plots={"v":1,
//     "plots":[{"range":"-1h","pvs":["B"],"plot":{...}}, ...],
//     "formulas":[{"plot":1,"expression":"{a}*2","inputs":{"a":"B"}, ...}]}
//
// `pv`, `range`, `from`, `to` and `plot` are the first plot. An entry of
// `plots.plots` states the same of one more plot, its `plot` in the form of the
// key of that name without the `v`. A formula (`FormulaConfig`) names its plot,
// counted from 0, and its inputs by the PVs of that plot.
//
// The 4 KB are counted the same way on the way in as on the way out: the
// parser measures the query as the serializer would write it (each value
// re-encoded as `serializeTraceQuery` encodes it), page keys left out. A
// browser's URL (`'` becomes `%27`), `plotQuery` (`:,[]{}` become `%XX`) or
// the page keys in front therefore never push a query the serializer wrote
// over the limit. A query that is over it on arrival (hand-made) opens
// without its drawings when that fits, else without `plots`, else without its
// `plot` config; only when even its PVs and range are over is it ignored
// whole. One warning each.
//
// On a page opened from a record the query is the complete state: a missing
// key has its default, never the record's value, and what no key states (the
// recorded curves) comes from the record. Keys that exist only there:
//
//   view=tabs|grid        active=<plot>        dhide=<plot>,...
//   win=<plot>,<from>,<to>     per plot that shows another window than its range
//   keep=<key>,...             `plot`, `plots`, `pv`: the record has the value
//
// Plots are counted from 0, and `win` is two UTC instants.
//
// This module is the only parser of the grammar; hosts check size and
// decodability only. The functions are pure apart from the warnings.

import { msToNs, relativeRangeMs, resolveTimeWindow, type TimeWindowNs } from '../api/time';
import { encodeJsonParam, encodeJsonText, MAX_DRAWINGS } from '../annotations/config';
import { PAGE_KEYS } from './pageKeys';
import {
  axesOnly,
  parsePlotConfig,
  PLOT_CONFIG_VERSION,
  readFormulaConfigs,
  readPlotConfig,
  withDefaultsStated,
  withoutDescription,
  withoutDescriptions,
  type FormulaConfig,
  type PlotConfig,
} from './plotConfig';

export const MAX_QUERY_BYTES = 4096;

/** The most plots a query opens. */
export const MAX_PLOTS = 32;

const DEFAULT_RANGE = '-1h';

// "YYYY-MM-DDTHH:mm", optional seconds; wall time, or UTC with a "Z".
const RANGE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z?$/;

export interface TraceQueryXAxis {
  timeRange: string;
  timeFrom?: string;
  timeTo?: string;
}

/** What a query states of one plot. */
export interface TraceQueryPlot {
  pvs: string[];
  xAxis: TraceQueryXAxis;
  /** The plot's display configuration; absent means Trace's defaults. */
  plot?: PlotConfig;
}

/** The value of `plots`. */
export interface TraceQueryPlots {
  /** The plots after the first. */
  plots?: TraceQueryPlot[];
  /** The formula curves of every plot. */
  formulas?: FormulaConfig[];
}

/** A query: the first plot, and what `plots` adds. */
export interface TraceQuery extends TraceQueryPlot, TraceQueryPlots {}

/** The keys that may be left to the record (`keep=`): the ones that can be long. */
export const KEEP_KEYS = ['plot', 'plots', 'pv'] as const;
export type TraceKeepKey = (typeof KEEP_KEYS)[number];

/** A query on a page opened from a record. Plots are counted from 0. */
export interface TraceRecordQuery extends TraceQuery {
  viewMode: 'tabs' | 'grid';
  activePlot: number;
  /** The shown windows; a plot without one shows its range. */
  windows: ReadonlyMap<number, TimeWindowNs>;
  /** The plots whose drawings are hidden. */
  drawingsHidden: ReadonlySet<number>;
  /** The keys whose value is the record's. */
  keep: ReadonlySet<TraceKeepKey>;
}

// A PV trace as stored in a plot; formula traces carry kind 'formula'.
export interface TraceQueryTrace {
  kind?: string;
  pvName: string;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

function isBlank(name: string): boolean {
  return name.trim() === '';
}

function defaultXAxis(): TraceQueryXAxis {
  return { timeRange: DEFAULT_RANGE };
}

// Validate a range and keep only the fields it uses; null when invalid.
function normalizeXAxis(xAxis: TraceQueryXAxis): TraceQueryXAxis | null {
  const { timeRange } = xAxis;
  if (timeRange === 'custom') {
    const from = xAxis.timeFrom ?? '';
    const to = xAxis.timeTo ?? '';
    if (!RANGE_TIME.test(from)) return null;
    if (to !== '' && !RANGE_TIME.test(to)) return null;
    const out: TraceQueryXAxis =
      to === '' ? { timeRange, timeFrom: from } : { timeRange, timeFrom: from, timeTo: to };
    if (resolveTimeWindow(out, Date.now()).error !== undefined) return null;
    return out;
  }
  return relativeRangeMs(timeRange) !== null ? { timeRange } : null;
}

function describeRange(xAxis: TraceQueryXAxis): string {
  if (xAxis.timeRange !== 'custom') return JSON.stringify(xAxis.timeRange);
  return `custom from=${JSON.stringify(xAxis.timeFrom ?? '')} to=${JSON.stringify(xAxis.timeTo ?? '')}`;
}

// The keys of a page opened from a record whose value is a list. Its commas are
// written as they are.
const LIST_KEYS: readonly string[] = ['win', 'dhide', 'keep'];

// A value as it is written.
function encodeValue(key: string, value: string): string {
  if (key === 'plot' || key === 'plots') return encodeJsonText(value);
  const encoded = encodeComponent(value);
  return LIST_KEYS.includes(key) ? encoded.replace(/%2C/gi, ',') : encoded;
}

const encodeList = (key: string, items: readonly (string | number)[]): string =>
  `${key}=${encodeValue(key, items.join(','))}`;

// The bytes `params` take as the serializer writes them, the page keys left out.
function writtenBytes(params: URLSearchParams): number {
  const parts: string[] = [];
  for (const [key, value] of params) {
    if (PAGE_KEYS.includes(key)) continue;
    parts.push(`${encodeComponent(key)}=${encodeValue(key, value)}`);
  }
  return byteLength(parts.join('&'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function withoutDrawings<T extends { drawings?: unknown }>(config: T): T {
  const rest = { ...config };
  delete rest.drawings;
  return rest;
}

// The JSON value of `key` without its drawings; null when it has none or is not readable.
function withoutDrawingsJson(key: 'plot' | 'plots', json: string): string | null {
  try {
    const value: unknown = JSON.parse(json);
    if (!isRecord(value)) return null;
    if (key === 'plot') {
      return 'drawings' in value ? JSON.stringify(withoutDrawings(value)) : null;
    }
    if (!Array.isArray(value.plots)) return null;
    let any = false;
    const plots = value.plots.map((entry: unknown) => {
      if (!isRecord(entry) || !isRecord(entry.plot) || !('drawings' in entry.plot)) return entry;
      any = true;
      return { ...entry, plot: withoutDrawings(entry.plot) };
    });
    return any ? JSON.stringify({ ...value, plots }) : null;
  } catch {
    return null;
  }
}

// What a query over the limit is opened without, in the order it is tried.
const CUTS: { without: string; drop: ('plot' | 'plots')[]; bare: ('plot' | 'plots')[] }[] = [
  { without: 'its drawings', drop: [], bare: ['plot'] },
  { without: 'its drawings', drop: [], bare: ['plot', 'plots'] },
  { without: 'its other plots and formulas', drop: ['plots'], bare: [] },
  {
    without: 'its drawings and its other plots and formulas',
    drop: ['plots'],
    bare: ['plot'],
  },
  { without: 'its plot config', drop: ['plot', 'plots'], bare: [] },
];

// `params` cut to fit the limit, with one warning; null when even its PVs and
// range do not fit.
function fitParams(params: URLSearchParams): URLSearchParams | null {
  const size = writtenBytes(params);
  if (size <= MAX_QUERY_BYTES) return params;
  const over = `Trace query is ${size} bytes, over the ${MAX_QUERY_BYTES}-byte limit`;
  for (const { without, drop, bare } of CUTS) {
    const next = new URLSearchParams(params);
    for (const key of drop) next.delete(key);
    for (const key of bare) {
      const json = next.get(key);
      const stripped = json === null ? null : withoutDrawingsJson(key, json);
      if (stripped !== null) next.set(key, stripped);
    }
    if (writtenBytes(next) <= MAX_QUERY_BYTES) {
      console.warn(`${over}; opening it without ${without}.`);
      return next;
    }
  }
  console.warn(`${over}; ignoring it.`);
  return null;
}

// A stated range, or `-1h` with one warning when it is invalid.
function readRange(range: string, from: string | undefined, to: string | undefined) {
  const requested: TraceQueryXAxis =
    range === 'custom' ? { timeRange: range, timeFrom: from, timeTo: to } : { timeRange: range };
  const xAxis = normalizeXAxis(requested);
  if (xAxis !== null) return xAxis;
  console.warn(
    `Trace query has an invalid range (${describeRange(requested)}); using ${DEFAULT_RANGE}.`
  );
  return defaultXAxis();
}

// One entry of `plots.plots`, the plot at `index`; `noNames` gets the index when
// something in it is no PV name.
function readPlotEntry(raw: unknown, index: number, noNames: number[]): TraceQueryPlot {
  const entry = isRecord(raw) ? raw : {};
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
  const pvs = Array.isArray(entry.pvs) ? (entry.pvs as unknown[]) : [];
  const names = pvs.filter((name): name is string => typeof name === 'string' && !isBlank(name));
  const readable = isRecord(raw) && (entry.pvs === undefined || Array.isArray(entry.pvs));
  if (!readable || names.length < pvs.length) noNames.push(index);
  const xAxis =
    entry.range === undefined
      ? defaultXAxis()
      : readRange(text(entry.range) ?? '', text(entry.from), text(entry.to));
  const plot = isRecord(entry.plot)
    ? readPlotConfig({ v: PLOT_CONFIG_VERSION, ...entry.plot }, `config of plot ${index}`)
    : null;
  return { pvs: names, xAxis, ...(plot === null ? {} : { plot }) };
}

function readPlots(json: string): TraceQueryPlots {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    data = undefined;
  }
  if (!isRecord(data) || data.v !== PLOT_CONFIG_VERSION) {
    console.warn('Trace query has plots Trace does not understand; ignoring them.');
    return {};
  }
  const entries: unknown[] = Array.isArray(data.plots) ? data.plots : [];
  const noNames: number[] = [];
  const plots = entries
    .slice(0, MAX_PLOTS - 1)
    .map((entry, i) => readPlotEntry(entry, i + 1, noNames));
  if (entries.length > plots.length) {
    console.warn(`Trace query has ${entries.length + 1} plots; opening the first ${MAX_PLOTS}.`);
  }
  if (noNames.length > 0) {
    console.warn(
      `Trace query plots: ignoring what is not a PV name on plot ${noNames.join(', ')}.`
    );
  }
  const formulas =
    data.formulas === undefined ? [] : readFormulaConfigs(data.formulas, plots.length + 1);
  return {
    ...(plots.length > 0 ? { plots } : {}),
    ...(formulas.length > 0 ? { formulas } : {}),
  };
}

function readParams(params: URLSearchParams): TraceQuery {
  const pvs = params.getAll('pv').filter((name) => !isBlank(name));
  const plotRaw = params.get('plot');
  const plot = plotRaw === null ? null : parsePlotConfig(plotRaw);
  const plots = params.get('plots');
  const range = params.get('range');
  const xAxis =
    range === null
      ? defaultXAxis()
      : readRange(range, params.get('from') ?? undefined, params.get('to') ?? undefined);
  return {
    pvs,
    xAxis,
    ...(plot === null ? {} : { plot }),
    ...(plots === null ? {} : readPlots(plots)),
  };
}

function paramsOf(s: string): URLSearchParams | null {
  return fitParams(new URLSearchParams(s.startsWith('?') ? s.slice(1) : s));
}

// Parse a host query string (with or without a leading "?"). Unknown keys are
// ignored; a missing range is `-1h`. Measured as written, and cut when it is
// over 4 KB (see the header).
export function parseTraceQuery(s: string): TraceQuery {
  const params = paramsOf(s);
  return params === null ? { pvs: [], xAxis: defaultXAxis() } : readParams(params);
}

const COUNT = /^\d{1,3}$/;

/**
 * Parse the query of a page opened from a record: the grammar, and the keys
 * that exist only there. An invalid value is dropped, with one warning.
 */
export function parseTraceRecordQuery(s: string): TraceRecordQuery {
  const params = paramsOf(s) ?? new URLSearchParams();
  const invalid = new Set<string>();
  const values = (key: string): string[] => params.getAll(key);
  const list = (key: string): string[] =>
    values(key).flatMap((value) => value.split(',').filter((part) => part !== ''));

  const keep = new Set<TraceKeepKey>();
  for (const name of list('keep')) {
    // A key that is also written has the written value.
    const key = KEEP_KEYS.find((k) => k === name);
    if (key !== undefined && !params.has(key)) keep.add(key);
    else invalid.add('keep');
  }
  const drawingsHidden = new Set<number>();
  for (const plot of list('dhide')) {
    if (COUNT.test(plot)) drawingsHidden.add(Number(plot));
    else invalid.add('dhide');
  }
  const windows = new Map<number, TimeWindowNs>();
  for (const value of values('win')) {
    const [plot, from, to, ...rest] = value.split(',');
    const instant = (time: string | undefined) =>
      time !== undefined && time.endsWith('Z') && RANGE_TIME.test(time) ? Date.parse(time) : NaN;
    const [fromMs, toMs] = [instant(from), instant(to)];
    if (COUNT.test(plot) && fromMs < toMs && rest.length === 0) {
      windows.set(Number(plot), { fromNs: msToNs(fromMs), toNs: msToNs(toMs) });
    } else invalid.add('win');
  }
  const [view = 'tabs'] = list('view');
  if (view !== 'tabs' && view !== 'grid') invalid.add('view');
  const [active = '0'] = list('active');
  if (!COUNT.test(active)) invalid.add('active');
  if (invalid.size > 0) {
    console.warn(`Trace query has invalid ${[...invalid].join(', ')}; ignoring what is.`);
  }
  return {
    ...readParams(params),
    viewMode: view === 'grid' ? 'grid' : 'tabs',
    activePlot: COUNT.test(active) ? Number(active) : 0,
    windows,
    drawingsHidden,
    keep,
  };
}

// Percent-encode a component, leaving ":" readable (it is legal in a query and
// every PV name has one), so the preset serializes to its literal form.
function encodeComponent(v: string): string {
  return encodeURIComponent(v).replace(/%3A/gi, ':');
}

// A query as it is written: `tail` is its finished parts after the grammar's.
interface Written extends Required<TraceQueryPlots> {
  pvs: string[];
  xAxis: TraceQueryXAxis;
  plot: PlotConfig | undefined;
  tail: readonly string[];
}

// The JSON of `plots`, or undefined when there is nothing beside the first plot's PVs.
function plotsValue({ plots, formulas }: Required<TraceQueryPlots>): object | undefined {
  if (plots.length === 0 && formulas.length === 0) return undefined;
  const entries = plots.map(({ pvs, xAxis, plot }) => {
    const { v: _v, ...config } = plot ?? { v: PLOT_CONFIG_VERSION };
    void _v;
    return {
      range: xAxis.timeRange,
      from: xAxis.timeFrom,
      to: xAxis.timeTo,
      pvs,
      ...(Object.keys(config).length > 0 ? { plot: config } : {}),
    };
  });
  return {
    v: PLOT_CONFIG_VERSION,
    ...(entries.length > 0 ? { plots: entries } : {}),
    ...(formulas.length > 0 ? { formulas } : {}),
  };
}

function encode({ pvs, xAxis, plot, tail, ...more }: Written): string {
  const parts = pvs.map((name) => `pv=${encodeComponent(name)}`);
  parts.push(`range=${encodeComponent(xAxis.timeRange)}`);
  if (xAxis.timeRange === 'custom') {
    parts.push(`from=${encodeComponent(xAxis.timeFrom ?? '')}`);
    if (xAxis.timeTo) parts.push(`to=${encodeComponent(xAxis.timeTo)}`);
  }
  if (plot !== undefined) parts.push(`plot=${encodeJsonParam(plot)}`);
  const plots = plotsValue(more);
  if (plots !== undefined) parts.push(`plots=${encodeJsonParam(plots)}`);
  return [...parts, ...tail].join('&');
}

const fits = (query: string): boolean => byteLength(query) <= MAX_QUERY_BYTES;

// A config with its drawings capped at MAX_DRAWINGS.
function capped(plot: PlotConfig | undefined): PlotConfig | undefined {
  const drawings = plot?.drawings;
  if (plot === undefined || drawings === undefined || drawings.length <= MAX_DRAWINGS) return plot;
  return { ...plot, drawings: drawings.slice(0, MAX_DRAWINGS) };
}

/** Told what a written query leaves out, one sentence each. */
export type QueryWarn = (text: string) => void;

const toConsole: QueryWarn = (text) => console.warn(text);

// The range to write, `-1h` with one warning when it is invalid.
function writtenRange(xAxis: TraceQueryXAxis, warn: QueryWarn): TraceQueryXAxis {
  const range = normalizeXAxis(xAxis);
  if (range !== null) return range;
  warn(`Trace range ${describeRange(xAxis)} is invalid; writing ${DEFAULT_RANGE}.`);
  return defaultXAxis();
}

// `q` written within the limit. Over it the curve descriptions go first, then
// the first plot's trailing drawings, then the other plots' drawings, then the
// other plots with every formula; then the first plot's config shrinks to its
// axes and layout, then goes, then trailing PVs, until it fits. One warning
// per step taken.
function shortened(q: Written, warn: QueryWarn): string {
  const over = `Trace query over ${MAX_QUERY_BYTES} bytes`;
  const write = (change: Partial<Written>) => encode({ ...q, ...change });
  let { plot, plots, formulas } = q;

  const bare = plot === undefined ? undefined : withoutDescriptions(plot);
  const barePlots = plots.map((p) => (p.plot ? withoutDescriptions(p.plot) : undefined));
  const described =
    bare !== undefined ||
    barePlots.some((config) => config !== undefined) ||
    formulas.some((f) => f.description !== undefined);
  if (described && !fits(write({ plot: capped(plot) }))) {
    warn(`${over}; dropped the curve descriptions.`);
    plot = bare ?? plot;
    plots = plots.map((p, i) => ({ ...p, plot: barePlots[i] ?? p.plot }));
    formulas = formulas.map(withoutDescription);
  }

  const drawings = plot?.drawings ?? [];
  const n = drawings.length;
  const most = Math.min(n, MAX_DRAWINGS);
  // The first plot's config with `k` of its drawings.
  const first = (k: number): PlotConfig | undefined => {
    if (plot === undefined || k === n) return plot;
    return k === 0 ? withoutDrawings(plot) : { ...plot, drawings: drawings.slice(0, k) };
  };

  // What else is written, and what a warning says is not.
  const alone = { plots: [], formulas: [] };
  const rest: { more: Required<TraceQueryPlots>; dropped?: string }[] = [
    { more: { plots, formulas } },
  ];
  if (plots.some((p) => p.plot?.drawings !== undefined)) {
    rest.push({
      more: {
        plots: plots.map((p) => (p.plot ? { ...p, plot: withoutDrawings(p.plot) } : p)),
        formulas,
      },
      dropped: 'the drawings of the plots after the first',
    });
  }
  if (plots.length > 0 || formulas.length > 0) {
    rest.push({ more: alone, dropped: 'the plots after the first and the formula curves' });
  }
  let dropped: string | undefined;
  for (const [i, step] of rest.entries()) {
    dropped = step.dropped;
    // Alone, the first plot loses its last drawing with the rest of its config.
    const fewest = i === rest.length - 1 ? Math.min(n, 1) : 0;
    for (let k = most; k >= fewest; k--) {
      const out = write({ ...step.more, plot: first(k) });
      if (!fits(out)) continue;
      if (dropped !== undefined) warn(`${over}; dropped ${dropped}.`);
      if (k < n) warn(`Trace query: kept ${k} of ${n} drawings.`);
      return out;
    }
  }
  if (dropped !== undefined) warn(`${over}; dropped ${dropped}.`);

  if (plot !== undefined) {
    const axes = axesOnly(plot);
    if (axes !== undefined) {
      const out = write({ ...alone, plot: axes });
      if (fits(out)) {
        warn(`${over}; kept only the axes and layout of the plot config.`);
        return out;
      }
    }
    warn(`${over}; dropped the plot config.`);
    const out = write({ ...alone, plot: undefined });
    if (fits(out)) return out;
  }

  let { pvs } = q;
  const pvsAlone = () => write({ ...alone, plot: undefined, pvs });
  while (pvs.length > 0 && !fits(pvsAlone())) pvs = pvs.slice(0, -1);
  warn(`${over}; kept ${pvs.length} of ${q.pvs.length} PVs.`);
  return pvsAlone();
}

// Serialize PV names (or the first plot's traces), its x-axis, and optionally
// its config and what else the query holds into the grammar. Formula traces
// and blank names are skipped (the formulas are in `more`); an invalid range
// is written as `-1h` (one warning). The drawings of a plot are capped at
// MAX_DRAWINGS, and a query over 4 KB is shortened (see `shortened`).
export function serializeTraceQuery(
  traces: readonly (string | TraceQueryTrace)[],
  xAxis: TraceQueryXAxis,
  plot?: PlotConfig,
  { plots = [], formulas = [] }: TraceQueryPlots = {},
  warn: QueryWarn = toConsole
): string {
  const pvs: string[] = [];
  for (const t of traces) {
    if (typeof t !== 'string' && t.kind === 'formula') continue;
    const name = typeof t === 'string' ? t : t.pvName;
    if (!isBlank(name)) pvs.push(name);
  }
  return shortened(
    {
      pvs,
      xAxis: writtenRange(xAxis, warn),
      plot,
      plots: plots.map((p) => ({ ...p, xAxis: writtenRange(p.xAxis, warn) })),
      formulas,
      tail: [],
    },
    warn
  );
}

// `2026-09-30T17:00:00Z`; the milliseconds only when there are any.
function utcText(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** `xAxis` with its times as UTC instants; a text that names no time stays as it is. */
export function utcRange({ timeRange, timeFrom, timeTo }: TraceQueryXAxis): TraceQueryXAxis {
  if (timeRange !== 'custom') return { timeRange };
  const utc = (time: string) => {
    const ms = new Date(time).getTime();
    return Number.isFinite(ms) ? utcText(ms) : time;
  };
  return {
    timeRange,
    ...(timeFrom ? { timeFrom: utc(timeFrom) } : {}),
    ...(timeTo ? { timeTo: utc(timeTo) } : {}),
  };
}

// The keys of the page's own state. A window is in whole milliseconds, rounded
// (an instant in nanoseconds is no exact number), and never empty.
function pageParts({ viewMode, activePlot, windows, drawingsHidden }: TraceRecordQuery): string[] {
  const shown = [...windows].map(([plot, { fromNs, toNs }]) => {
    const from = Math.round(fromNs / 1e6);
    const to = Math.max(Math.round(toNs / 1e6), from + 1);
    return encodeList('win', [plot, utcText(from), utcText(to)]);
  });
  return [
    `view=${viewMode}`,
    `active=${activePlot}`,
    ...shown,
    encodeList(
      'dhide',
      [...drawingsHidden].sort((a, b) => a - b)
    ),
  ];
}

/**
 * The complete query of a page opened from a record: fixed times in UTC, the
 * switches and scales of every plot also at their defaults, and the page's own
 * state. Over the limit it first leaves the defaults out, which changes
 * nothing, then leaves keys of `unchanged` (the ones that have the record's
 * value) to the record, the longest first and the PVs last, and then is
 * shortened as any query.
 */
export function serializeTraceRecordQuery(
  q: TraceRecordQuery,
  unchanged: ReadonlySet<TraceKeepKey>,
  warn: QueryWarn = toConsole
): string {
  const keep = new Set(q.keep);
  const whole: Written = {
    pvs: q.pvs,
    xAxis: writtenRange(utcRange(q.xAxis), warn),
    plot: q.plot ?? { v: PLOT_CONFIG_VERSION },
    plots: (q.plots ?? []).map((p) => ({ ...p, xAxis: writtenRange(utcRange(p.xAxis), warn) })),
    formulas: q.formulas ?? [],
    tail: pageParts(q),
  };
  const stated: Written = {
    ...whole,
    plot: capped(withDefaultsStated(whole.plot ?? { v: PLOT_CONFIG_VERSION })),
    plots: whole.plots.map((p) => ({
      ...p,
      plot: withDefaultsStated(p.plot ?? { v: PLOT_CONFIG_VERSION }),
    })),
  };
  const left = (w: Written): Written => ({
    ...w,
    ...(keep.has('pv') ? { pvs: [] } : {}),
    ...(keep.has('plot') ? { plot: undefined } : {}),
    ...(keep.has('plots') ? { plots: [], formulas: [] } : {}),
    tail:
      keep.size === 0
        ? w.tail
        : [
            ...w.tail,
            encodeList(
              'keep',
              KEEP_KEYS.filter((key) => keep.has(key))
            ),
          ],
  });
  const full = encode(left(stated));
  if (fits(full)) return full;

  const size: Record<TraceKeepKey, number> = {
    plot: encodeJsonParam(whole.plot).length,
    plots: encodeJsonParam(plotsValue(whole) ?? '').length,
    pv: 0,
  };
  for (const key of [...unchanged].sort((a, b) => size[b] - size[a])) {
    const before = encode(left(whole));
    if (fits(before)) break;
    keep.add(key);
    // A value shorter than its name in `keep` stays written.
    if (byteLength(encode(left(whole))) >= byteLength(before)) keep.delete(key);
  }
  return shortened(left(whole), warn);
}
