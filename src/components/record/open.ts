// Opening Trace from a record: what the page shows of it, beside
// what runs live.
//
// A recorded view has every curve from the record and no live one; a live view
// has the settings with their live curves, and from the record only the curves
// that were recorded before. Both keep every other setting. The first opening
// shows that. After it the page's own query is the complete state
// (embed/query.ts), and the record gives only what the query leaves to it.
//
// A live view with a relative range shows the present: a pan or zoom, and the
// hold of the axis that comes with it, belong to the time it was recorded at
// and are dropped. A fixed range is the same period again, so they stay.
//
// A curve that was recorded before is in the record with all its points, but
// its statistics are those of the window the record showed. They are taken only
// when that window showed all of the curve.
//
// Where the recorded curves are drawn is overlay.ts.

import { isEmbedded } from '../../embed/embedded';
import {
  openTraceRecordQuery,
  plotQuery,
  type TraceRecordView,
  type TraceView,
} from '../../embed/initialPlots';
import type { TraceRecordPage } from '../../embed/stateOut';
import { readTraceSettings } from '../../io/recordSettings';
import { automaticPalette, withAutomaticColours, withoutClashes } from '../../palettes';
import type { OpenRequest } from '../../record/messages';
import { recordedCurves, type RecordedCurve } from '../../record/recordedCurves';
import type { ToolRecord } from '../../record/types';
import { plotMetrics, showsAll, type StoredStatistics } from '../../tools/trace/metrics';
import { recordedColours, utcText, type TraceRecorded } from './overlay';

/** A page opened from a record; one object for its life. */
export interface OpenedTrace {
  /** What the record holds, as the query is read and written against it. */
  record: TraceRecordView;
  /** What the page opens with. */
  view: TraceView;
  /** The curves from the record, and the plots they are in. */
  recorded: TraceRecorded;
  stored: StoredStatistics;
}

const NOT_A_TRACE = 'This record does not hold a Trace view.';

/** Whether the host opens this page with a record: it draws nothing before that arrives. */
export function isFromRecord(): boolean {
  return isEmbedded() && new URLSearchParams(window.location.search).get('fromrecord') === '1';
}

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInstant = (value: unknown): boolean =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
const isTextOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/** What is wrong with a curve of a record with these `columns` and `plots` plots; null, nothing. */
function curveDamage(curve: Fields, columns: Fields, plots: number): string | null {
  const { plot, label, channel, parent, units, shift, time, counts, look, recorded, data } = curve;
  if (!Number.isInteger(plot) || Number(plot) < 0 || Number(plot) >= plots) {
    return 'names a plot that is not in it';
  }
  if (typeof label !== 'string') return 'has no label';
  if (![channel, parent, units].every(isTextOrNull)) return 'does not say what it shows';
  if (!Number.isFinite(shift)) return 'has no time offset';
  const instants = !isObject(time) ? [] : 'at' in time ? [time.at] : [time.from, time.to];
  if (time !== null && !(instants.length > 0 && instants.every(isInstant))) {
    return 'has a time that cannot be read';
  }
  if (!isObject(counts)) return 'does not say how many points it has';
  if (
    !isObject(look) ||
    typeof look.color !== 'string' ||
    typeof look.axis !== 'string' ||
    (look.held !== undefined && !isInstant(look.held))
  ) {
    return 'does not say how it is drawn';
  }
  if (
    recorded !== null &&
    !(isObject(recorded) && typeof recorded.source === 'string' && isInstant(recorded.capturedAt))
  ) {
    return 'does not say which record it is from';
  }
  if (data === null) return null;
  if (!isObject(data) || data.t === undefined || data.y === undefined) return 'has no data';
  const used = Object.values(data).map((id) =>
    typeof id === 'string' && Object.hasOwn(columns, id) ? columns[id] : undefined
  );
  if (!used.every(Array.isArray)) return 'names data that is not in it';
  if (used.some((column) => column.length !== used[0].length)) return 'has data of unequal length';
  return null;
}

/**
 * Throws one sentence when a part of the record this page reads, beside the
 * settings with their `plots` plots, does not have the form of a record.
 */
function checkRecord(record: object, plots: number): void {
  const damaged = (what: string) => new Error(`This record is damaged: ${what}.`);
  const { capturedAt, curves, columns, statistics } = record as Fields;
  if (!isInstant(capturedAt)) throw damaged('it does not say when it was made');
  if (!Array.isArray(curves)) throw damaged('it has no list of curves');
  if (!isObject(columns)) throw damaged('it has no data');
  if (!Array.isArray(statistics)) throw damaged('it has no list of statistics');
  const ids = new Set<string>();
  for (const curve of curves as unknown[]) {
    if (!isObject(curve) || typeof curve.id !== 'string') throw damaged('a curve has no id');
    if (ids.has(curve.id)) throw damaged(`two curves have the id ${curve.id}`);
    ids.add(curve.id);
    const wrong = curveDamage(curve, columns, plots);
    if (wrong !== null) throw damaged(`curve ${curve.id} ${wrong}`);
  }
  for (const statistic of statistics as unknown[]) {
    if (
      !isObject(statistic) ||
      ![statistic.curve, statistic.metric, statistic.text].every((t) => typeof t === 'string') ||
      !(statistic.value === null || typeof statistic.value === 'number') ||
      !(statistic.basis === 'capture' || statistic.basis === 'kept')
    ) {
      throw damaged('a statistic cannot be read');
    }
  }
}

/**
 * What the page shows of the record the host sent, given the page's own
 * `search`. Throws one sentence for the operator when the record is not one
 * this tool opens.
 */
export function openTrace(
  { show, source, record: sent }: OpenRequest,
  search: string
): OpenedTrace {
  const record = sent as ToolRecord;
  if (record.kind !== 'tool' || record.tool?.id !== 'trace') throw new Error(NOT_A_TRACE);
  // Only settings of a known version come here (`supportedTool`).
  const { plots, activePlotId, viewMode, plotViews } = readTraceSettings(record.tool.settings);
  checkRecord(record, plots.length);
  const whole = new Set(
    record.curves
      .filter((c) => showsAll(c, plotViews.get(plots[c.plot].id)!.window))
      .map(({ id }) => id)
  );
  // The window of its own that `plot` opens with, besides its range.
  const windows = new Map(
    plots.flatMap(({ id, xAxis }) => {
      const { window, moved } = plotViews.get(id)!;
      const kept = moved && (show === 'recorded' || xAxis.timeRange === 'custom');
      return kept ? [[id, window] as const] : [];
    })
  );
  const recorded: TraceRecorded = {
    show,
    view: { ...recordedCurves(record, source, show), statistics: record.statistics },
    plots: new Map(
      plots.map(({ id }, index) => [
        id,
        { index, endMs: Math.round(plotViews.get(id)!.window.toNs / 1e6) },
      ])
    ),
  };
  const view: TraceView = {
    plots: plots.map((plot) => {
      if (show === 'recorded') return { ...plot, traces: [] };
      const dropped = plotViews.get(plot.id)!.moved && !windows.has(plot.id);
      const live = withAutomaticColours(dropped ? { ...plot, autoScroll: true } : plot);
      return withoutClashes(live, recordedColours(recorded, plot.id));
    }),
    activePlotId,
    viewMode,
    viewWindowByPlot: windows,
    annotationsHidden: new Set(
      plots.filter(({ id }) => plotViews.get(id)!.drawingsHidden).map(({ id }) => id)
    ),
  };
  const held = {
    ...view,
    recordedColors: plots.map(({ id }) => recordedColours(recorded, id)),
    automatic: automaticPalette(),
  };
  const query = plotQuery(search);
  return {
    record: held,
    view: query === '' ? view : openTraceRecordQuery(query, held),
    recorded,
    stored: {
      statistics: record.statistics.filter((s) => whole.has(s.curve)),
      metrics: new Map(record.curves.map(({ id, plot }) => [id, plotMetrics(plots[plot])])),
    },
  };
}

/** The page as its query is written, for the answer to the host and every later report. */
export function recordPage(
  { record, recorded: { show, view } }: OpenedTrace,
  { viewMode, activePlotId, viewWindowByPlot, annotationsHidden }: Omit<TraceView, 'plots'>
): TraceRecordPage {
  const recorded = show === 'recorded' || view.curves.length > 0;
  return { record, recorded, viewMode, activePlotId, viewWindowByPlot, annotationsHidden };
}

/** `2026-12-21 17:02:29 UTC`, or with ` to ` and the end; its date is left out when it is the same. */
function periodText(from: number, to: number): string {
  const [a, b] = [utcText(from), utcText(to)];
  if (a === b) return `${a} UTC`;
  return `${a} to ${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b} UTC`;
}

/**
 * What the page says of the data it has from records: the time of the `curves`
 * it draws, apart for each record they were first logged in. Null when
 * everything it shows is live.
 */
export function recordMark(
  show: TraceRecorded['show'],
  curves: readonly RecordedCurve[]
): string | null {
  const periods = new Map<string, number[]>();
  for (const { time, recorded } of curves) {
    if (time === null) continue;
    const covered = 'at' in time ? [time.at] : [time.from, time.to];
    const known = periods.get(recorded.source) ?? [];
    periods.set(recorded.source, [...known, ...covered.map((t) => Date.parse(t))]);
  }
  const data = [...periods.values()].map((ms) => periodText(Math.min(...ms), Math.max(...ms)));
  if (data.length > 0) return `Recorded data: ${data.join('; ')}`;
  return show === 'recorded' ? 'Recorded view without data' : null;
}
