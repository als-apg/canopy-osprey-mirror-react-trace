// Recorded curves beside live ones on the time axis of a plot. Two periods can
// only be compared on one axis when one of them is moved, so a curve may be
// drawn with a time offset (its shift): it is seen at its own time plus the
// shift, and its name and the read-out state its own time and the shift.
//
//   - In a recorded view the axis is that of the record. Every recorded curve
//     has the shift it was stored with. The live curves of a plot share one
//     shift, which puts the present where the window ended when it was
//     recorded, and which follows the present; pan, zoom and another range
//     leave it as it is.
//   - In a live view with a relative range the axis is that of the present.
//     The recorded curves are moved so that their period ends where the range
//     ends. Curves of one record are moved together: what happened at the same
//     time is still seen at the same time.
//   - In a live view with a fixed range every recorded curve has the shift it
//     was stored with, and a live curve has none.
//
// Only what the chart is handed is moved. The results of the archive, the live
// channels and the formulas stay at their own times everywhere else, and are
// asked for in the window the curves are drawn from.
//
// A recorded curve is drawn like an archived one: its stored points, gaps and
// band, never asked for or computed again.

import { formatDuration } from '../../annotations/catalog/format';
import { msToNs, windowNsToMs, type TimeWindowMs, type TimeWindowNs } from '../../api/time';
import type { ArchiveSeriesResult } from '../../hooks/useArchiveSeries';
import type { FormulaSeriesResult } from '../../hooks/useFormulaSeries';
import type { LiveSeriesResult } from '../../hooks/useLiveSeries';
import { freeCurveId, type RecordedCurve, type RecordedView } from '../../record/recordedCurves';
import type { ToolRecordStatistic, ToolRecordTime } from '../../record/types';
import { traceLabel } from '../../traceLabel';
import type { Plot, PVTrace } from '../../types';
import { isInvalid, type PlotSample } from '../invalidGaps';
import type { TraceLook } from './build';

/** What a page has of the record it was opened from. */
export interface TraceRecorded {
  show: 'live' | 'recorded';
  view: RecordedView & { statistics: readonly ToolRecordStatistic[] };
  /** The page's plots that are in the record, by their ids. A plot added since has no entry. */
  plots: ReadonlyMap<string, RecordedPlot>;
}

export interface RecordedPlot {
  /** Its number in the record, which the curves name. */
  index: number;
  /** Where the window it showed ended, in epoch ms. */
  endMs: number;
}

/** What is drawn in one plot beside, or instead of, its live curves at their own times. */
export interface PlotOverlay {
  /** Its recorded curves, each with the `shift` it is drawn with. */
  curves: readonly RecordedCurve[];
  /** The shift of its live curves, in seconds as in a record; 0, they are at their own time. */
  shift: number;
  /** The period the live curves are seen over, at their own time. */
  period: TimeWindowMs;
  /** Where the plot's range ends on its axis (epoch ms): no curve is continued past it. */
  endMs: number;
}

/** A plot with the results its curves are drawn from. */
export interface PlotResults {
  plot: Plot;
  archiveResults: ReadonlyMap<string, ArchiveSeriesResult>;
  liveResults: ReadonlyMap<string, LiveSeriesResult>;
  formulaResults: ReadonlyMap<string, FormulaSeriesResult>;
}

/** How a curve differs from one at its own time. */
export interface OverlaidCurve {
  /** Its name without the shift. */
  name: string;
  shiftMs: number;
  /** Where its dashed continuation ends at the latest, in epoch ms on the axis. */
  endMs: number;
  recorded: boolean;
}

/**
 * The same plot as its chart draws it: the recorded curves after its own ones,
 * and every curve on the time axis. A shifted curve's name says so.
 */
export interface OverlaidPlot extends PlotResults {
  /** The recorded and the shifted curves, by the ids of the plot's traces. */
  curves: ReadonlyMap<string, OverlaidCurve>;
}

const NO_CURVES: ReadonlyMap<string, OverlaidCurve> = new Map();

/** `2026-12-21 17:02:29`, in UTC like the names of the recorded curves. */
export const utcText = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function periodText({ from, to }: TimeWindowMs): string {
  const [a, b] = [utcText(from), utcText(to)];
  return `${a} to ${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b} UTC`;
}

/** `shifted by +7 d 3 h`: how much later than at its own time a curve is seen. */
export function shiftText(shiftMs: number): string {
  return `shifted by ${shiftMs < 0 ? '−' : '+'}${formatDuration(shiftMs)}`;
}

/** Where the plot's axis ends in a recorded view; undefined for a plot that shows the present. */
export function recordedEndMs(
  recorded: TraceRecorded | undefined,
  plotId: string
): number | undefined {
  return recorded?.show === 'recorded' ? recorded.plots.get(plotId)?.endMs : undefined;
}

/**
 * The plot as the page's clock and `followingEndMs` read it. In a recorded view
 * its axis holds still but the present its live curves are shifted to goes on,
 * so it counts as one that follows, also with a fixed range or panned.
 */
export function clockPlot(plot: Plot, recorded: TraceRecorded | undefined): Plot {
  if (recordedEndMs(recorded, plot.id) === undefined) return plot;
  const { timeRange } = plot.xAxis;
  const xAxis = timeRange === 'custom' ? { timeRange: '-1h' } : plot.xAxis;
  return { ...plot, xAxis, autoScroll: true };
}

/** `window` at the own time of a curve that is drawn with `shiftMs`. */
export function unshifted({ fromNs, toNs }: TimeWindowNs, shiftMs: number): TimeWindowNs {
  return { fromNs: fromNs - msToNs(shiftMs), toNs: toNs - msToNs(shiftMs) };
}

const endOf = (time: ToolRecordTime): number => Date.parse('at' in time ? time.at : time.to);

/** The shift in ms that ends the period of each record's curves at `endMs`, by record. */
function shiftsTo(endMs: number, curves: readonly RecordedCurve[]): Map<string, number> {
  const ends = new Map<string, number>();
  for (const { time, recorded } of curves) {
    if (time === null) continue;
    ends.set(recorded.source, Math.max(ends.get(recorded.source) ?? -Infinity, endOf(time)));
  }
  return new Map([...ends].map(([source, end]) => [source, Math.round(endMs - end)]));
}

export interface PlotTimes {
  /** Where its range ends on its axis, in epoch ms. */
  endMs: number;
  /** The present as its live curves have it, in epoch ms. */
  presentMs: number;
  /** The window it shows. */
  window: TimeWindowNs;
}

/** The colours of the recorded curves drawn in the plot `plotId`. */
export function recordedColours(recorded: TraceRecorded | undefined, plotId: string): string[] {
  const from = recorded?.plots.get(plotId);
  if (recorded === undefined || from === undefined) return [];
  const curves = recorded.view.curves.filter((c) => c.plot === from.index);
  return curves.map((c) => lookOf(c).color);
}

/** What `plot` shows of the record; undefined when all it draws is live, at its own time. */
export function plotOverlay(
  recorded: TraceRecorded | undefined,
  plot: Plot,
  { endMs, presentMs, window }: PlotTimes
): PlotOverlay | undefined {
  const from = recorded?.plots.get(plot.id);
  if (recorded === undefined || from === undefined) return undefined;
  const stored = recorded.view.curves.filter((c) => c.plot === from.index);
  const inRecord = recorded.show === 'recorded';
  if (stored.length === 0 && !inRecord) return undefined;
  const moves = !inRecord && plot.xAxis.timeRange !== 'custom';
  const shifts = moves ? shiftsTo(endMs, stored) : undefined;
  const shiftMs = inRecord ? Math.round(endMs - presentMs) : 0;
  return {
    curves: stored.map((c) => {
      const moved = shifts?.get(c.recorded.source);
      return moved === undefined ? c : { ...c, shift: moved / 1000 };
    }),
    shift: shiftMs / 1000,
    period: windowNsToMs(unshifted(window, shiftMs)),
    endMs,
  };
}

/** What the page has from the record as it goes into the next one: the plots' numbers and shifts of now. */
export function shownRecorded(
  { view }: TraceRecorded,
  overlays: readonly (PlotOverlay | undefined)[]
): TraceRecorded['view'] {
  const curves = overlays.flatMap((o, plot) => (o?.curves ?? []).map((c) => ({ ...c, plot })));
  const ids = new Set(curves.map((c) => c.id));
  return { ...view, curves, statistics: view.statistics.filter((s) => ids.has(s.curve)) };
}

// ── What the chart is handed ─────────────────────────────────────────────────

/** `make(of)`, made again only for another shift. A result is replaced, never changed. */
function shiftedOnce<T extends object>(make: (of: T, ms: number) => T) {
  const made = new WeakMap<T, { ms: number; result: T }>();
  return (of: T, ms: number): T => {
    let known = made.get(of);
    if (known?.ms !== ms) made.set(of, (known = { ms, result: make(of, ms) }));
    return known.result;
  };
}

const later = <P extends { time: number; heldFrom?: number }>(p: P, ms: number): P => ({
  ...p,
  time: p.time + ms,
  ...(p.heldFrom === undefined ? {} : { heldFrom: p.heldFrom + ms }),
});

const shiftedArchive = shiftedOnce<ArchiveSeriesResult>((of, ms) => ({
  ...of,
  mean: of.mean.map((p) => later(p, ms)),
  band: of.band.map((p) => later(p, ms)),
  ...(of.coverFromNs === undefined ? {} : { coverFromNs: of.coverFromNs + msToNs(ms) }),
  ...(of.coverToNs === undefined ? {} : { coverToNs: of.coverToNs + msToNs(ms) }),
}));

const shiftedLive = shiftedOnce<LiveSeriesResult>((of, ms) => ({
  ...of,
  points: of.points.map((p) => later(p, ms)),
  breaks: of.breaks?.map((t) => t + ms),
  resumes: of.resumes?.map((r) => ({ ...r, after: r.after + ms, time: r.time + ms })),
}));

const shiftedFormula = shiftedOnce<FormulaSeriesResult>((of, ms) => ({
  ...of,
  points: of.points.map(([t, v]): [number, number] => [t + ms, v]),
}));

function shiftedAll<T>(
  results: ReadonlyMap<string, T>,
  ms: number,
  shift: (of: T, ms: number) => T
): ReadonlyMap<string, T> {
  return ms === 0 ? results : new Map([...results].map(([id, of]) => [id, shift(of, ms)]));
}

const lookOf = (curve: RecordedCurve) => curve.look as unknown as TraceLook;

/** The curve's points as an archive's answer, a gap as a sample that is not drawn. */
const recordedResults = new WeakMap<object, ArchiveSeriesResult>();

function resultOf(curve: RecordedCurve): ArchiveSeriesResult {
  const { columns } = curve;
  const known = columns && recordedResults.get(columns);
  if (known) return known;
  const result: ArchiveSeriesResult = { status: 'ready', mode: 'raw', mean: [], band: [] };
  if (columns === null) return result;
  recordedResults.set(columns, result);
  const { t = [], y, lo, hi } = columns;
  const { held } = lookOf(curve);
  for (let i = 0; i < y.length; i++) {
    const sampledAt = Number(t[i]);
    const from = i === 0 && held !== undefined ? { heldFrom: sampledAt } : {};
    const time = i === 0 && held !== undefined ? Date.parse(held) : sampledAt;
    const isGap = y[i] === null || !Number.isFinite(y[i]);
    const severity = isGap ? 'INVALID' : 'NO_ALARM';
    result.mean.push({ time, value: isGap ? NaN : Number(y[i]), severity, ...from });
    const [min, max] = [lo?.[i] ?? NaN, hi?.[i] ?? NaN];
    const banded = Number.isFinite(min) && Number.isFinite(max);
    // A gap breaks the band too; past the last bin there is none.
    if (banded || (isGap && lo !== undefined)) {
      result.band.push({ time, min, max, severity, ...from });
    }
  }
  if (result.band.length > 0) result.mode = 'binned';
  return result;
}

function traceOf(curve: RecordedCurve, id: string, plot: Plot): PVTrace {
  const { axis, extension, ...look } = lookOf(curve);
  const known = plot.axes.some((a) => a.id === axis);
  return {
    color: look.color,
    lineType: look.lineType,
    lineStyle: look.lineStyle,
    lineWidth: look.lineWidth,
    showSymbol: look.showSymbol,
    symbolShape: look.symbolShape,
    symbolSize: look.symbolSize,
    id,
    pvName: curve.channel ?? '',
    displayName: curve.label,
    // A curve that was not drawn in the record is not drawn here.
    visible: curve.columns !== null,
    axisId: known ? axis : (plot.axes[0]?.id ?? axis),
    useArchive: true,
    useLive: false,
    showExtensionLine: extension,
    data: [],
  };
}

function overlay(of: PlotResults, { curves, shift, period, endMs }: PlotOverlay): OverlaidPlot {
  const { plot } = of;
  const shiftMs = Math.round(shift * 1000);
  const shown = new Map<string, OverlaidCurve>();
  const archive = new Map(shiftedAll(of.archiveResults, shiftMs, shiftedArchive));
  const traces = plot.traces.map((trace): PVTrace => {
    if (shiftMs === 0) return trace;
    const name = traceLabel(trace, plot.traces);
    shown.set(trace.id, { name, shiftMs, endMs, recorded: false });
    return { ...trace, displayName: `${name}, ${periodText(period)}, ${shiftText(shiftMs)}` };
  });
  for (const curve of curves) {
    const id = freeCurveId(curve.id, traces);
    const ms = Math.round(curve.shift * 1000);
    const trace = traceOf(curve, id, plot);
    const result = resultOf(curve);
    archive.set(id, ms === 0 ? result : shiftedArchive(result, ms));
    // What the curve did after its record was made is not known.
    const until = Math.min(endMs, Date.parse(curve.recorded.capturedAt) + ms);
    shown.set(id, { name: trace.displayName, shiftMs: ms, endMs: until, recorded: true });
    const displayName = ms === 0 ? trace.displayName : `${trace.displayName}, ${shiftText(ms)}`;
    traces.push({ ...trace, displayName });
  }
  return {
    plot: { ...plot, traces },
    archiveResults: archive,
    liveResults: shiftedAll(of.liveResults, shiftMs, shiftedLive),
    formulaResults: shiftedAll(of.formulaResults, shiftMs, shiftedFormula),
    curves: shown,
  };
}

// The last plot made with each overlay: the chart, its option and its controls
// ask for the same one.
const lastOverlaid = new WeakMap<PlotOverlay, { of: PlotResults; result: OverlaidPlot }>();

/** `of` as its chart draws it with `by`; without an overlay, as it is. */
export function overlaidPlot(of: PlotResults, by: PlotOverlay | undefined): OverlaidPlot {
  const { plot, archiveResults, liveResults, formulaResults } = of;
  if (by === undefined) {
    return { plot, archiveResults, liveResults, formulaResults, curves: NO_CURVES };
  }
  const last = lastOverlaid.get(by);
  if (
    last?.of.plot === plot &&
    last.of.archiveResults === archiveResults &&
    last.of.liveResults === liveResults &&
    last.of.formulaResults === formulaResults
  ) {
    return last.result;
  }
  const result = overlay(of, by);
  lastOverlaid.set(by, {
    of: { plot, archiveResults, liveResults, formulaResults },
    result,
  });
  return result;
}

/** The curves a plot's range controls read: what All shows is what is drawn. */
export function loadedCurves(of: PlotResults, by: PlotOverlay | undefined) {
  const { plot, archiveResults, liveResults, formulaResults } = overlaidPlot(of, by);
  return {
    results: { archive: archiveResults, live: liveResults, formula: formulaResults },
    visibleTraceIds: plot.traces.filter((t) => t.visible).map((t) => t.id),
  };
}

/** `samples` without the gaps of the recorded curves, which are no samples. */
export function withoutRecordedGaps(
  samples: ReadonlyMap<string, readonly PlotSample[]>,
  { curves }: OverlaidPlot
): ReadonlyMap<string, readonly PlotSample[]> {
  if (![...curves.values()].some((c) => c.recorded)) return samples;
  return new Map(
    [...samples].map(([id, of]) => [
      id,
      curves.get(id)?.recorded ? of.filter((p) => !isInvalid(p)) : of,
    ])
  );
}
