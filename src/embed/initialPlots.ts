// The plots Trace opens with. A host page (the CANOPY workspace) names PVs and
// a time range in the URL query (see query.ts); Trace opens one plot whose
// traces show those PVs from the archive and live. A `plot` config in the
// query (plotConfig.ts) restores the axes, the traces' axes and looks, and the
// plot's display options; `plots` adds more plots, each read the same way, and
// the formula curves. Without a query, or with no PVs, Trace opens one empty
// plot with one default axis.
//
// Live retention and background are automatic on open: no trace
// stamps `liveRetentionMs` (the live path derives one range's worth of
// samples, at most LIVE_RETENTION_MAX_MS, and never lowers it), and the plot
// stamps no `backgroundColor` (the theme's default).
//
// Opening palette: the one the `plot` config states; else, when the query
// has no `plot` key at all (a fresh tab), the caller's `freshPalette` (Trace
// passes the legacy per-user key's palette when it names a valid one); else
// none, which is the automatic palette (the host theme's series colours when
// it supplies them, else the default). The traces take their colors from it
// before the config's own colors apply.
//
// A fresh link (a query that names PVs or a range but carries no `plot`
// key, or no query at all) is a new plot: given the site's creation defaults
// (`creation`, src/site), it opens with them, and with their time range when
// it names none. A `plot` key, however sparse, reads every key it leaves out
// at the baseline above, never at the site's values; so does an entry of
// `plots`.
//
// A config-store link (`config=<slug>`) opens a stored workspace instead,
// which TraceApp fetches after mount. It wins over the plot keys: a link with
// both opens on the default plot, then the stored workspace, and the plot keys
// are ignored (`configLinkIgnores` names them for the console).
//
// The ids are fixed (`plot-1`, `y-axis-1`, `trace-N`) so the app's initial
// `activePlotId` and selection are valid without looking at the plots. Trace
// ids count on through every plot.
//
// On a page opened from a record (`openTraceRecordQuery`) the query is the
// complete state, read at the baseline and never at the site's values. From the
// record come the keys the query leaves to it, and what no key states. A curve
// without a stated colour gets one that no recorded curve of its plot has.

import type { Axis, Plot, PVTrace } from '../types';
import { nsToMs, relativeRangeMs, resolveTimeWindow, type TimeWindowNs } from '../api/time';
import {
  colorForIndex,
  curveColours,
  getPalette,
  paletteOf,
  storedPaletteId,
  DEFAULT_PALETTE_ID,
  type Palette,
} from '../palettes';
import { makeId } from '../id';
import { PAGE_KEYS } from './pageKeys';
import {
  parseTraceQuery,
  parseTraceRecordQuery,
  utcRange,
  type TraceQuery,
  type TraceQueryPlot,
  type TraceQueryXAxis,
} from './query';
import {
  applyPlotConfig,
  axisDefaults,
  formulaConfigs,
  newPlot,
  PLOT_DEFAULTS,
  queryTraces,
  TRACE_DEFAULTS,
  withFormulas,
  type FormulaConfig,
} from './plotConfig';
import { withCurveCreation, withPlotCreation, type TraceCreation } from '../tools/trace/creation';
import { configStoreEnabled } from '../api/configStore';
import { freeCurveId } from '../record/recordedCurves';

export const INITIAL_PLOT_ID = 'plot-1';
export const INITIAL_AXIS_ID = 'y-axis-1';

export interface InitialSelection {
  type: 'trace' | 'plot';
  id: string;
  plotId: string;
}

// The plot part of a page query: `location.search` without its page keys.
export function plotQuery(search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  for (const key of PAGE_KEYS) params.delete(key);
  return params.toString();
}

/** The query key of a config-store link. */
export const CONFIG_LINK_KEY = 'config';

function linkSlug(search: string): string | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const slug = params.get(CONFIG_LINK_KEY)?.trim();
  return slug ? slug : null;
}

/**
 * The slug a config-store link names (`config=<slug>`), or null; a blank value
 * names none, and in a build without a config store no link is one.
 */
export function configLinkSlug(search: string): string | null {
  return configStoreEnabled() ? linkSlug(search) : null;
}

/** The slug of a config-store link a build without a config store ignores, or null. */
export function configLinkWithoutStore(search: string): string | null {
  return configStoreEnabled() ? null : linkSlug(search);
}

/**
 * The plot keys a config-store link carries besides its slug, each once, in
 * query order: what the link ignores. [] without a slug.
 */
export function configLinkIgnores(search: string): string[] {
  if (configLinkSlug(search) === null) return [];
  const keys = [...new URLSearchParams(plotQuery(search)).keys()];
  return [...new Set(keys.filter((key) => key !== CONFIG_LINK_KEY))];
}

// The span of the x-axis range: what an automatic live retention derives from,
// up to LIVE_RETENTION_MAX_MS (`resolveLiveRetentionMs`).
export function rangeSpanMs(xAxis: TraceQueryXAxis): number {
  if (xAxis.timeRange !== 'custom') {
    const span = relativeRangeMs(xAxis.timeRange);
    if (span !== null) return span;
  }
  const { window } = resolveTimeWindow(xAxis, Date.now());
  return nsToMs(window.toNs - window.fromNs);
}

function defaultAxis(): Axis {
  return { id: INITIAL_AXIS_ID, ...axisDefaults(0) };
}

type NewId = () => string;

/** `trace-1`, `trace-2`, ... for the traces of every plot. */
function traceIds(): NewId {
  let n = 0;
  return () => `trace-${++n}`;
}

function pvTrace(
  pvName: string,
  index: number,
  palette: Palette,
  axisId: string,
  newId: NewId
): PVTrace {
  return {
    ...TRACE_DEFAULTS,
    id: newId(),
    pvName,
    color: colorForIndex(palette, index),
    axisId,
    data: [],
  };
}

/**
 * The plot at `index` of the page as a query states it, read at the baseline.
 * Its axes have the ids of `from` by their place, the plot in that place of a
 * record: the recorded curves name them.
 */
function statedPlot(
  { pvs, xAxis, plot: config }: TraceQueryPlot,
  id: string,
  index: number,
  newId: NewId,
  from?: Plot
): Plot {
  const recorded = from?.axes ?? [];
  const axisId = (i: number): string =>
    recorded[i]?.id ?? freeCurveId(`${id}-axis-${i + 1}`, recorded);
  const empty = newPlot(id, index);
  empty.axes[0].id = axisId(0);
  const paletteId = storedPaletteId(config?.palette);
  const palette = paletteOf({ palette: paletteId });
  const plot: Plot = {
    ...empty,
    xAxis: { ...xAxis },
    traces: pvs.map((pv, i) => pvTrace(pv, i, palette, empty.axes[0].id, newId)),
  };
  return config === undefined ? plot : applyPlotConfig(plot, config, { axisId });
}

const formulasOf = (formulas: readonly FormulaConfig[] | undefined, index: number) =>
  (formulas ?? []).filter((f) => f.plot === index);

// Build the opening plots from a page query (`location.search`, with or
// without the leading "?"). `freshPalette` is the palette a query with no
// `plot` key opens in, and `creation` the site's defaults such a query opens
// with (none: the baseline). A config-store link opens the default plot.
export function buildInitialPlots(
  search: string,
  freshPalette: Palette = getPalette(DEFAULT_PALETTE_ID),
  creation?: TraceCreation
): Plot[] {
  const query = configLinkSlug(search) === null ? plotQuery(search) : '';
  const params = new URLSearchParams(query);
  const hasPlotKey = params.has('plot');
  const {
    pvs,
    xAxis,
    plot: config,
    plots = [],
    formulas,
  }: TraceQuery = query === '' ? { pvs: [], xAxis: { timeRange: '-1h' } } : parseTraceQuery(query);
  // A fresh tab whose palette is the default states no palette, as a query
  // without one: both follow the automatic palette.
  const freshId = freshPalette.id === DEFAULT_PALETTE_ID ? undefined : freshPalette.id;
  const paletteId = storedPaletteId(config?.palette ?? (hasPlotKey ? undefined : freshId));
  const palette = paletteOf({ palette: paletteId });
  const newId = traceIds();
  let plot: Plot = {
    // The plot and trace defaults are plotConfig.ts's sparse baseline.
    ...PLOT_DEFAULTS,
    id: INITIAL_PLOT_ID,
    xAxis: { ...xAxis },
    autoScroll: true,
    axes: [defaultAxis()],
    traces: pvs.map((pv, i) => pvTrace(pv, i, palette, INITIAL_AXIS_ID, newId)),
    ...(paletteId === undefined ? {} : { palette: paletteId }),
  };
  if (creation !== undefined && !hasPlotKey) {
    plot = withPlotCreation(plot, creation.plot, { timeRange: !params.has('range') });
    plot.traces = plot.traces.map((t) => withCurveCreation(t, creation.trace));
  }
  if (config !== undefined) plot = applyPlotConfig(plot, config);
  const others = plots.map((stated, i) => statedPlot(stated, `plot-${i + 2}`, i + 1, newId));
  return [plot, ...others].map((p, i) => withFormulas(p, formulasOf(formulas, i), newId));
}

/** What the page holds beside its plots, each by plot id. */
export interface TracePageState {
  viewMode: 'tabs' | 'grid';
  activePlotId: string;
  /** The panned or zoomed windows; a plot without an entry shows its range. */
  viewWindowByPlot: ReadonlyMap<string, TimeWindowNs>;
  /** The plots whose drawings are hidden. */
  annotationsHidden: ReadonlySet<string>;
}

/** What a page opened from a record shows, apart from its recorded curves. */
export interface TraceView extends TracePageState {
  plots: readonly Plot[];
}

/** What a record holds, as the query of a page opened from it is written and read. */
export interface TraceRecordView extends TraceView {
  /** Per plot, in their order, the colours of the recorded curves the page draws in it. */
  recordedColors: readonly (readonly string[])[];
  /** The automatic palette in force when the record was opened, which its live curves have. */
  automatic: Palette;
}

function sameRange(a: TraceQueryXAxis, b: TraceQueryXAxis): boolean {
  return JSON.stringify(utcRange(a)) === JSON.stringify(utcRange(b));
}

// `plot` with what no key states, from the plot `from` in its place in the
// record: the background, and per PV how long live samples are kept and whether
// archive gaps break the line. A plot that shows a window holds still; another
// one follows, unless the record holds it still at the same range.
function withUnstated(
  plot: Plot,
  from: Plot | undefined,
  windows: { shown: boolean; recorded: boolean }
): Plot {
  const held = from?.autoScroll === false && !windows.recorded && sameRange(from.xAxis, plot.xAxis);
  const curves = queryTraces(from?.traces ?? []);
  return {
    ...plot,
    ...(from?.backgroundColor === undefined ? {} : { backgroundColor: from.backgroundColor }),
    ...(from?.savedBackground === undefined ? {} : { savedBackground: from.savedBackground }),
    autoScroll: !windows.shown && !held,
    traces: plot.traces.map((t) => {
      const same = t.kind === 'formula' ? undefined : curves.find((c) => c.pvName === t.pvName);
      return {
        ...t,
        ...(same?.breakOnGaps === undefined ? {} : { breakOnGaps: same.breakOnGaps }),
        ...(same?.liveRetentionMs === undefined ? {} : { liveRetentionMs: same.liveRetentionMs }),
      };
    }),
  };
}

// The first plot with the settings, looks and drawings of the record's `from`,
// the curves by their place. The ids are the record's, which its drawings name.
function withRecordConfig(plot: Plot, from: Plot): Plot {
  const looks = queryTraces(from.traces);
  const { traces: _traces, xAxis: _xAxis, autoScroll: _autoScroll, ...settings } = from;
  void [_traces, _xAxis, _autoScroll];
  return {
    ...plot,
    ...settings,
    traces: plot.traces.map((t, i) => {
      if (looks[i] === undefined) {
        return { ...t, axisId: from.axes[0].id, color: colorForIndex(paletteOf(from), i) };
      }
      const look = { ...looks[i], pvName: t.pvName, data: [] };
      // These go by PV (`withUnstated`), not by place.
      delete look.breakOnGaps;
      delete look.liveRetentionMs;
      return look;
    }),
  };
}

/** The ids of the `traces` that state a colour in `looks`, which go by their place. */
function withColour(traces: readonly PVTrace[], looks: readonly { color?: string }[] = []) {
  return traces.filter((_, i) => looks[i]?.color !== undefined).map((t) => t.id);
}

/**
 * `plot`, which also draws curves in the colours `recorded`, with a free colour
 * for each curve not in `stated`. Unchanged when it draws none.
 */
function withFreeColours(
  plot: Plot,
  stated: ReadonlySet<string>,
  recorded: readonly string[]
): Plot {
  if (recorded.length === 0) return plot;
  const own = plot.traces.map((t) => (stated.has(t.id) ? t.color : undefined));
  const colours = curveColours(own, paletteOf(plot), recorded);
  return { ...plot, traces: plot.traces.map((t, i) => ({ ...t, color: colours[i] })) };
}

const formulaText = ({ expression, inputs }: FormulaConfig) => JSON.stringify([expression, inputs]);

/**
 * What a page opened from a record shows, given its query (without the page
 * keys) and what the record holds. A page opened without any query shows the
 * record and does not call this.
 */
export function openTraceRecordQuery(query: string, record: TraceRecordView): TraceView {
  const { keep, ...q } = parseTraceRecordQuery(query);
  const { plots: recorded } = record;
  const first = recorded[0];
  // Not `trace-N`: a curve that only the record has may own that id.
  const newId = () => makeId('trace');
  const colours = (index: number) => record.recordedColors[index] ?? [];
  const plotId = (index: number): string => recorded[index]?.id ?? makeId('plot');

  const pvs = keep.has('pv') ? queryTraces(first.traces).map((t) => t.pvName) : q.pvs;
  const stated = new Set<string>();
  // The formula curve `id`, noting whether it states a colour.
  const idOf = (id: string, { color }: FormulaConfig): string => {
    if (color !== undefined) stated.add(id);
    return id;
  };
  // A formula of the record's first plot keeps its id, which a drawing may name.
  const known = first.traces.filter((t) => t.kind === 'formula');
  // With their colours: which curves are beside them may be another matter now.
  const formulas = formulaConfigs(first, 0).map((f, i) => ({ ...f, color: known[i].color }));
  const ofRecord = formulas.map((f, i) => ({ text: formulaText(f), id: known[i].id }));
  const formulaId = (formula: FormulaConfig): string => {
    const at = ofRecord.findIndex((f) => f.text === formulaText(formula));
    return idOf(at < 0 ? newId() : ofRecord.splice(at, 1)[0].id, formula);
  };

  let opening = statedPlot({ ...q, pvs }, plotId(0), 0, newId, first);
  if (keep.has('plot')) opening = withRecordConfig(opening, first);
  const looks = keep.has('plot') ? queryTraces(first.traces) : q.plot?.traces;
  withColour(opening.traces, looks).forEach((id) => stated.add(id));
  let plots: Plot[];
  if (keep.has('plots')) {
    opening = withFormulas(opening, formulas, formulaId);
    plots = [withFreeColours(opening, stated, colours(0)), ...recorded.slice(1)];
  } else {
    const others = (q.plots ?? []).map((of, i) => {
      const plot = statedPlot(of, plotId(i + 1), i + 1, newId, recorded[i + 1]);
      withColour(plot.traces, of.plot?.traces).forEach((id) => stated.add(id));
      return withFormulas(plot, formulasOf(q.formulas, i + 1), (f) => idOf(newId(), f));
    });
    plots = [withFormulas(opening, formulasOf(q.formulas, 0), formulaId), ...others].map((p, i) =>
      withFreeColours(p, stated, colours(i))
    );
  }

  const named = [q.activePlot, ...q.windows.keys(), ...q.drawingsHidden];
  if (named.some((index) => index >= plots.length)) {
    console.warn(`Trace query names a plot past the ${plots.length} it has; ignoring that.`);
  }
  const viewWindowByPlot = new Map<string, TimeWindowNs>();
  plots.forEach((p, i) => {
    const window = q.windows.get(i);
    if (window !== undefined) viewWindowByPlot.set(p.id, window);
  });
  return {
    plots: plots.map((p, i) =>
      withUnstated(p, recorded[i], {
        shown: viewWindowByPlot.has(p.id),
        recorded: recorded[i] !== undefined && record.viewWindowByPlot.has(recorded[i].id),
      })
    ),
    viewMode: q.viewMode,
    activePlotId: (plots[q.activePlot] ?? plots[0]).id,
    viewWindowByPlot,
    annotationsHidden: new Set(plots.filter((_, i) => q.drawingsHidden.has(i)).map((p) => p.id)),
  };
}

// The opening selection: the first trace, else the plot itself.
export function initialSelection(plots: readonly Plot[]): InitialSelection | null {
  const plot = plots[0];
  if (!plot) return null;
  const first = plot.traces[0];
  return first
    ? { type: 'trace', id: first.id, plotId: plot.id }
    : { type: 'plot', id: plot.id, plotId: plot.id };
}
