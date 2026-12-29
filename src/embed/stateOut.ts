// Trace's state, reported back to the embedding host (the CANOPY workspace),
// through the tools' shared publisher (tools/shared/publishQuery.ts).
//
// When the operator changes the PVs, formula curves, x-axis range or display
// configuration (axes, trace looks, plot options, drawings: plotConfig.ts) of
// any plot, Trace waits for the edits to settle, then writes the new state into
// its own URL (in place, so a tile reload reopens it) and posts it to the host,
// which keeps it with the workspace tab. The state is the query grammar of
// query.ts. The opening state is not reported: the host already holds it.
//
// A page opened from a record reports its complete state instead, also the
// opening one, and the hook returns the report: the page shows what a reload
// will lose. That is not worked out from the steps the writer took: the query
// is read back, and what comes back different is lost. The recorded curves are
// found by the place of their plot and axis in the record, so those are
// compared too.
//
// The query is worked out on every change, but what the writer had to leave out
// is printed once, for the query that is posted.
//
// Only while embedded: standalone Trace leaves its URL alone.

import { useEffect, useMemo, useRef } from 'react';
import { BUILTIN_CATALOG } from '../annotations/catalog';
import { encodeDrawings } from '../annotations/config';
import { NO_SHED } from '../annotations/host/shedStore';
import { automaticPalette, withAutomaticColours } from '../palettes';
import { linkPlotConfig } from '../tools/trace/defaults';
import {
  STATE_OUT_DEBOUNCE_MS,
  usePublishedQuery,
  type RecordReport,
} from '../tools/shared/publishQuery';
import type { Plot } from '../types';
import { isEmbedded } from './embedded';
import {
  buildInitialPlots,
  openTraceRecordQuery,
  type TracePageState,
  type TraceRecordView,
  type TraceView,
} from './initialPlots';
import {
  formulaConfigs,
  plotConfigAt,
  queryTraces,
  type FormulaConfig,
  type PlotConfigSource,
} from './plotConfig';
import {
  KEEP_KEYS,
  serializeTraceQuery,
  serializeTraceRecordQuery,
  utcRange,
  type QueryWarn,
  type TraceKeepKey,
  type TraceQueryPlot,
  type TraceQueryPlots,
  type TraceQueryXAxis,
} from './query';

export { STATE_OUT_DEBOUNCE_MS } from '../tools/shared/publishQuery';

// A plot as Trace holds it; fields the config reads may be absent (defaults).
export interface StateOutPlot extends PlotConfigSource {
  xAxis: TraceQueryXAxis;
}

/** What a page opened from a record shows beside its plots. */
export interface TraceRecordPage extends TracePageState {
  /** What the record holds: one object for the life of the page. */
  record: TraceRecordView;
  /** Whether the page has recorded curves, or the time axis of a recorded view. */
  recorded: boolean;
}

// Per plot, in their order, the colours of the recorded curves drawn in it.
type RecordedColours = TraceRecordView['recordedColors'];

function queryPlot(
  plot: StateOutPlot,
  index: number,
  recorded: RecordedColours = []
): TraceQueryPlot {
  const config = plotConfigAt(plot, index, recorded[index]);
  return {
    pvs: queryTraces(plot.traces).map((t) => t.pvName),
    xAxis: plot.xAxis,
    ...(config === undefined ? {} : { plot: config }),
  };
}

function queryPlots(
  plots: readonly StateOutPlot[],
  recorded: RecordedColours = []
): TraceQueryPlots {
  return {
    plots: plots.slice(1).map((plot, i) => queryPlot(plot, i + 1, recorded)),
    formulas: plots.flatMap((plot, i) => formulaConfigs(plot, i, recorded[i])),
  };
}

// The first plot at the baseline while this site's new plots are not reports
// the empty config (`linkPlotConfig`).
function pageQuery(plots: readonly StateOutPlot[], warn: QueryWarn): string {
  const [first] = plots;
  if (first === undefined) return '';
  const config = linkPlotConfig(first);
  return serializeTraceQuery(first.traces, first.xAxis, config, queryPlots(plots), warn);
}

// ── A page opened from a record ──────────────────────────────────────────────

// What a plot shows, in a form that compares as text: ids by place, except of a
// curve that only the record has. `still` is whether its time axis holds without a window.
interface Shown {
  range: TraceQueryXAxis;
  pvs: string[];
  formulas: FormulaConfig[];
  settings: object;
  looks: object[];
  drawings: unknown[];
  background: string | null;
  still: boolean;
  /** Per PV what no key states of it. */
  samples: unknown[];
}

function shownPlot(
  plot: Plot,
  index: number,
  windowed: boolean,
  recorded: readonly string[] | undefined
): Shown {
  const { annotations = [], ...bare } = plot;
  const { v: _v, traces = [], ...settings } = plotConfigAt(bare, index, recorded) ?? { v: 0 };
  void _v;
  const named = queryTraces(plot.traces);
  const ids = new Set(plot.traces.map((t) => t.id));
  // One at a time: the writer takes no more than MAX_DRAWINGS.
  const drawings = annotations.map((a) => [
    encodeDrawings({ axes: plot.axes, annotations: [a] }, plot.traces, {
      catalog: BUILTIN_CATALOG,
    }),
    a.traceId === undefined || ids.has(a.traceId) ? null : a.traceId,
  ]);
  return {
    range: utcRange(plot.xAxis),
    pvs: named.map((t) => t.pvName),
    formulas: formulaConfigs(plot, index, recorded),
    settings,
    looks: named.map((_, i) => traces[i] ?? {}),
    drawings,
    background: plot.backgroundColor ?? null,
    still: plot.autoScroll === false && !windowed,
    samples: named.map((t) => [t.breakOnGaps === true, t.liveRetentionMs ?? null]),
  };
}

function shownView(
  { plots, viewWindowByPlot }: Pick<TraceView, 'plots' | 'viewWindowByPlot'>,
  recorded: RecordedColours
) {
  return plots.map((p, i) => shownPlot(p, i, viewWindowByPlot.has(p.id), recorded[i]));
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The part of a view that `key` states. */
function keyPart(key: TraceKeepKey, shown: readonly Shown[]): unknown {
  const [first, ...others] = shown;
  switch (key) {
    case 'pv':
      return first.pvs;
    case 'plot': {
      // The looks go by place, so a curve added at the end with none changes nothing.
      const looks = first.looks.map((look) => JSON.stringify(look));
      while (looks.at(-1) === '{}') looks.pop();
      return [first.settings, looks, first.drawings];
    }
    case 'plots':
      return [
        first.formulas,
        others.map((p) => [p.range, p.pvs, p.formulas, p.settings, p.looks, p.drawings]),
      ];
  }
}

function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** What `view` shows and `back` does not, in words. */
function lostParts(view: readonly Shown[], back: readonly Shown[]): string[] {
  const pairs = view.slice(0, back.length).map((plot, i) => [plot, back[i]] as const);
  const missing = (key: 'pvs' | 'formulas' | 'drawings') =>
    pairs.reduce((n, [a, b]) => n + Math.max(0, a[key].length - b[key].length), 0);
  // Of the curves that come back.
  const differs = (...keys: ('formulas' | 'looks' | 'samples')[]) =>
    pairs.some(([a, b]) => keys.some((key) => !same(a[key].slice(0, b[key].length), b[key])));
  const lost: string[] = [];
  const count = (n: number, noun: string) => {
    if (n > 0) lost.push(counted(n, noun));
  };
  count(view.length - back.length, 'plot');
  count(missing('pvs'), 'live curve');
  count(missing('formulas'), 'formula curve');
  count(missing('drawings'), 'drawing');
  if (
    pairs.some(([a, b]) => a.drawings.length === b.drawings.length && !same(a.drawings, b.drawings))
  ) {
    lost.push('the curve a drawing is attached to');
  }
  if (pairs.some(([a, b]) => !same(a.range, b.range))) lost.push('the time range');
  if (pairs.some(([a, b]) => a.still !== b.still)) lost.push('the paused time axis');
  if (pairs.some(([a, b]) => !same([a.settings, a.background], [b.settings, b.background]))) {
    lost.push('plot settings');
  }
  if (differs('formulas', 'looks', 'samples')) lost.push('curve settings');
  return lost;
}

/**
 * Whether a plot or an axis of the record is in another place in `view` than in
 * `back`: its recorded curves are then drawn elsewhere after a reload.
 */
function movesRecorded(
  view: readonly Plot[],
  back: readonly Plot[],
  record: readonly Plot[]
): boolean {
  const moved = (now: readonly { id: string }[], then: readonly { id: string }[], known: number) =>
    now.slice(0, known).some(({ id }, i) => then[i] !== undefined && then[i].id !== id);
  return (
    moved(view, back, record.length) ||
    view.some((p, i) => {
      const [then, from] = [back[i], record[i]];
      return then?.id === p.id && moved(p.axes, then.axes, from?.axes.length ?? 0);
    })
  );
}

/**
 * `record` with its automatic colours brought to the palette in force, as the
 * page does with its own curves when the host's theme changes.
 */
function underTheme(record: TraceRecordView): TraceRecordView {
  const automatic = automaticPalette();
  const plots = record.plots.map((p, i) =>
    withAutomaticColours(p, automatic, record.automatic, record.recordedColors[i])
  );
  return { ...record, plots, automatic };
}

/**
 * The report of a page opened from a record: also the tool's answer to the
 * open request. `warn` gets what the query leaves out.
 */
export function traceRecordReport(
  plots: readonly Plot[],
  { record: opened, recorded, ...page }: TraceRecordPage,
  warn?: QueryWarn
): RecordReport {
  const { viewMode, activePlotId, viewWindowByPlot, annotationsHidden } = page;
  const record = underTheme(opened);
  // By place: after a reload the recorded curves are in the plots of the record's places.
  const { recordedColors } = record;
  const view = shownView({ plots, viewWindowByPlot }, recordedColors);
  const from = shownView(record, recordedColors);
  const unchanged = KEEP_KEYS.filter((key) => same(keyPart(key, view), keyPart(key, from)));

  const windows = new Map(
    plots.flatMap((p, i) => {
      const window = viewWindowByPlot.get(p.id);
      return window === undefined ? [] : [[i, window] as const];
    })
  );
  const state = {
    ...queryPlot(plots[0], 0, recordedColors),
    ...queryPlots(plots, recordedColors),
    viewMode,
    activePlot: Math.max(
      0,
      plots.findIndex((p) => p.id === activePlotId)
    ),
    windows,
    drawingsHidden: new Set(plots.flatMap((p, i) => (annotationsHidden.has(p.id) ? [i] : []))),
  };
  const written = (keep: readonly TraceKeepKey[]) => {
    const texts: string[] = [];
    const all = { ...state, keep: new Set(keep) };
    const query = serializeTraceRecordQuery(all, new Set(unchanged), (text) => texts.push(text));
    const opened = openTraceRecordQuery(query, record);
    return { query, texts, reopened: opened.plots, back: shownView(opened, recordedColors) };
  };
  let { query, texts, reopened, back } = written([]);
  // A value that fits and yet does not come back cannot be written.
  const unwritable = unchanged.filter((key) => !same(keyPart(key, back), keyPart(key, view)));
  if (unwritable.length > 0) ({ query, texts, reopened, back } = written(unwritable));
  texts.forEach(warn ?? ((text) => console.warn(text)));

  const lost = lostParts(view, back);
  if (recorded && movesRecorded(plots, reopened, record.plots)) {
    lost.push('the place of the recorded curves');
  }
  const ordinary = new URLSearchParams(query).has('plot')
    ? shownView({ plots: buildInitialPlots(query), viewWindowByPlot: new Map() }, [])
    : null;
  return {
    query,
    live: view.some((p) => p.pvs.length + p.formulas.length > 0),
    linkable:
      !recorded &&
      ordinary !== null &&
      same(ordinary, view) &&
      viewMode === 'tabs' &&
      state.activePlot === 0 &&
      windows.size === 0 &&
      state.drawingsHidden.size === 0,
    lost,
  };
}

/** Print `texts` once `query` is posted; the opening one of an ordinary page is not. */
function usePostedWarnings(query: string, texts: readonly string[], posted: boolean): void {
  const printed = useRef(posted ? null : query);
  useEffect(() => {
    if (!isEmbedded() || printed.current === query) return;
    const timer = window.setTimeout(() => {
      printed.current = query;
      for (const text of texts) console.warn(text);
    }, STATE_OUT_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, texts]);
}

/**
 * Report every plot to the host, 500 ms after the last change. On a page
 * opened from a record, `opened` is given once the record is shown, and the
 * report is returned.
 */
export function useTraceStateOut(plots: readonly StateOutPlot[]): null;
export function useTraceStateOut(
  plots: readonly Plot[],
  opened: TraceRecordPage | undefined
): RecordReport | null;
export function useTraceStateOut(
  plots: readonly StateOutPlot[],
  opened?: TraceRecordPage
): RecordReport | null {
  const { record, recorded, viewMode, activePlotId, viewWindowByPlot, annotationsHidden } =
    opened ?? {};
  const { report, query, texts } = useMemo(() => {
    const texts: string[] = [];
    const warn: QueryWarn = (text) => texts.push(text);
    if (
      record === undefined ||
      recorded === undefined ||
      viewMode === undefined ||
      activePlotId === undefined ||
      viewWindowByPlot === undefined ||
      annotationsHidden === undefined
    ) {
      return { report: null, query: isEmbedded() ? pageQuery(plots, warn) : '', texts };
    }
    const page = { record, recorded, viewMode, activePlotId, viewWindowByPlot, annotationsHidden };
    const report = traceRecordReport(plots as readonly Plot[], page, warn);
    return { report, query: report.query, texts };
  }, [plots, record, recorded, viewMode, activePlotId, viewWindowByPlot, annotationsHidden]);
  usePublishedQuery(query, NO_SHED, undefined, report?.live);
  usePostedWarnings(query, texts, report !== null);
  return report;
}
