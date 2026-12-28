// The Data Browser's part of a record: what its plots show at one moment.
//
// A curve has the points its chart is handed: archived samples or bins up to
// the last one, then live ones, cut to the shown window with one neighbour on
// each side, which carries the line to the edge of the plot. A gap and a run
// of INVALID samples are one point without a value; where a channel connected
// again the line starts at a point of its own. Every one of them counts as
// drawn. `lo` and `hi` are the band of the archived bins, while it is drawn.
//
// `t` is the time a value was sampled at. The archive's value held at the
// window start was sampled before it, so the curve's look says from where it is
// drawn (`held`). `time` is the part of the window the values cover.
//
// Every curve that names a channel or a formula is listed. One that is hidden,
// on a hidden axis, or has nothing in the window has no data. A formula keeps
// its expression and the channels behind its variables, and has the points the
// server computed; how many samples it took them from is not known.
//
// What the view itself has from a record (`recorded`) goes back as it came.

import { dataUrlToBlob } from '@slaclab/canopy-charts';
import type { ChartDrawingTheme } from '../../annotationTheme';
import { resolveTimeWindow, type TimeWindowNs } from '../../api/time';
import { drawPlotOffScreen, mountedPlotSize, PLOT_CAPTURE_PIXEL_RATIO } from '../../capturePlot';
import { axisTitle, axisUnitText } from '../../embed/plotConfig';
import { extractFormulaVars, resolveBindings } from '../../formula';
import type { ArchiveSeriesResult } from '../../hooks/useArchiveSeries';
import type { LiveSeriesResult } from '../../hooks/useLiveSeries';
import { composePlots, type CapturedPlot, type PngSource } from '../../io/exportPlotImage';
import {
  TRACE_SETTINGS_VERSION,
  traceSettings,
  type TraceSettingsSource,
} from '../../io/recordSettings';
import { effectiveBackground } from '../../plotBackground';
import {
  freeCurveId,
  writeCurves,
  type RecordedView,
  type WritableCurve,
} from '../../record/recordedCurves';
import type {
  ToolRecord,
  ToolRecordChannel,
  ToolRecordStatistic,
  ToolRecordTime,
  ToolRecordTool,
} from '../../record/types';
import { cellText, evaluateMetrics, shownRows } from '../../statistics/evaluate';
import { lowerBound } from '../../tools/trace/drawing/snap';
import { plotMetrics, TRACE_METRICS, traceStatFrame, traceUnitOf } from '../../tools/trace/metrics';
import { traceLabel } from '../../traceLabel';
import type { Plot, PVTrace } from '../../types';
import { drawnTraces } from '../effectiveRulers';
import type { PlotOptionInput } from '../plotOption';
import {
  extensionAnchor,
  heldFrom,
  traceLineData,
  traceSamples,
  withLiveResumes,
  type LinePoint,
} from '../traceGaps';

/** The fields of a record the tool gives; the host adds the others. */
export type TracePart = Pick<
  ToolRecord,
  | 'mode'
  | 'summary'
  | 'channels'
  | 'curves'
  | 'columns'
  | 'statistics'
  | 'fits'
  | 'stripCharts'
  | 'truncated'
> & { tool: Omit<ToolRecordTool, 'title'> };

/** One plot as it is on view, or as its tab would show it. */
export interface ShownPlot {
  /** What its chart is drawn from; `viewWindow` is the window it shows. */
  chart: PlotOptionInput & { theme: Readonly<ChartDrawingTheme>; viewWindow: TimeWindowNs };
  /** The window its statistics are computed over. */
  statsWindow: TimeWindowNs;
  /** Whether it follows the present time. */
  following: boolean;
  /** Whether it is in a window of its own. */
  detached: boolean;
  /** The time offset in seconds its live curves are drawn with; absent, none. */
  shift?: number;
}

/** What the page shows, all from the render the charts were drawn from. */
export interface TraceShown {
  mode: ToolRecord['mode'];
  /** The page's state; its plots are those of `plots`, in the same order. */
  settings: TraceSettingsSource;
  plots: readonly ShownPlot[];
  /** What the view has from a record, with the statistics shown for its curves. */
  recorded?: RecordedView & { statistics: readonly ToolRecordStatistic[] };
}

/** A curve's `look` in a record of this tool. */
export interface TraceLook extends Pick<
  PVTrace,
  'color' | 'lineType' | 'lineStyle' | 'lineWidth' | 'showSymbol' | 'symbolShape' | 'symbolSize'
> {
  /** The id of its Y axis in the plot. */
  axis: string;
  /** Whether a dashed line goes on from the last value to the end of the window. */
  extension: boolean;
  /** Where the first value is drawn from, when it was sampled before: ISO 8601 UTC. */
  held?: string;
}

const TOO_LARGE =
  'This view cannot be logged: its settings and the list of its curves are larger than a record may be.';
const NO_PICTURE = 'The picture of this view could not be made.';

const NS_PER_MS = 1_000_000;

/** The size of a plot in a window of its own, for a page without a chart on it. */
const DETACHED_SIZE = { width: 960, height: 600 };

const iso = (ms: number): string => new Date(ms).toISOString();

/** `2026-12-21 17:02:29` */
const clock = (ms: number): string => iso(ms).slice(0, 19).replace('T', ' ');

const jsonBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

interface WindowMs {
  from: number;
  to: number;
}

// Rounded: an instant in nanoseconds is no exact number.
const inMs = ({ fromNs, toNs }: TimeWindowNs): WindowMs => ({
  from: Math.round(fromNs / NS_PER_MS),
  to: Math.round(toNs / NS_PER_MS),
});

const periodText = ({ from, to }: WindowMs): string => `${clock(from)} to ${clock(to)} UTC`;

/** The points of `line` in `window` with one neighbour on each side, as the chart cuts them. */
function cut(line: readonly LinePoint[], { from, to }: WindowMs): readonly LinePoint[] {
  return line.slice(
    Math.max(0, lowerBound(line, from, false) - 1),
    Math.min(line.length, lowerBound(line, to, true) + 1)
  );
}

/** Whether something of the curve is seen in the window its points were cut to. */
function isSeen(
  points: readonly LinePoint[],
  { from, to }: WindowMs,
  { lineStyle, lineType }: PVTrace,
  extended: boolean
): boolean {
  if (points.some(([t, y]) => y !== null && t >= from && t <= to)) return true;
  // Else only a line that runs in from a value before the window.
  const [before, next] = points;
  if (lineStyle === 'none' || before === undefined || before[0] > to || before[1] === null) {
    return false;
  }
  return next === undefined ? extended : next[1] !== null || lineType === 'step';
}

/** The part of the window the values cover, or the instant of a value outside it. */
function timeOf(points: readonly LinePoint[], window: WindowMs): ToolRecordTime {
  const values = points.filter(([, y]) => y !== null);
  const last = values[values.length - 1][0];
  const [from, to] = [Math.max(values[0][0], window.from), Math.min(last, window.to)];
  return from < to ? { from: iso(from), to: iso(to) } : { at: iso(sampledAt(values.at(-1)!)) };
}

const sampledAt = (point: LinePoint): number => heldFrom(point) ?? point[0];

/** How many samples the archive and the live channel gave for `points`; null when not known. */
function sourceCount(
  trace: PVTrace,
  points: readonly LinePoint[],
  archive: ArchiveSeriesResult | undefined,
  live: LiveSeriesResult | undefined
): number | null {
  if (trace.kind === 'formula') return null;
  const index = new Map(archive?.mean.map((p, n) => [p as object, n]));
  const known = archive?.mode === 'raw' && archive.decimated !== true;
  const [from, to] = [points[0][0], points[points.length - 1][0]];
  let count = 0;
  for (const sample of traceSamples(trace, archive, live, undefined)) {
    if (sample.time < from || sample.time > to) continue;
    const n = index.get(sample);
    if (n === undefined) count += 1;
    else if (archive?.counts !== undefined) count += archive.counts[n];
    else if (known) count += 1;
    else return null;
  }
  return count;
}

type CurvePoints = Pick<WritableCurve, 'time' | 'archivedUntil' | 'counts' | 'columns'> & {
  look: Partial<TraceLook>;
};

/** The points of `trace` as its chart draws them; null when it shows none. */
function pointsOf({ chart, shift = 0 }: ShownPlot, trace: PVTrace): CurvePoints | null {
  const archive = chart.archiveResults.get(trace.id);
  const live = chart.liveResults.get(trace.id);
  const line = withLiveResumes(
    trace,
    traceLineData(trace, archive, live, chart.formulaResults.get(trace.id)),
    live
  );
  const drawn = inMs(chart.viewWindow);
  const window = { from: drawn.from - shift * 1000, to: drawn.to - shift * 1000 };
  const points = cut(line, window);
  const anchor = extensionAnchor(trace, line, archive, live);
  const extended =
    trace.showExtensionLine !== false &&
    trace.lineStyle !== 'none' &&
    anchor !== undefined &&
    anchor[0] < window.to;
  if (!isSeen(points, window, trace, extended)) return null;

  // The archive's points lead the line, as they are.
  const archived = new Set(
    trace.kind === 'formula' ? [] : traceLineData(trace, archive, undefined, undefined)
  );
  const lastArchived = points.findLast((p) => p[1] !== null && archived.has(p));
  const banded = trace.useArchive && trace.showArchiveBand !== false && archive?.mode === 'binned';
  const band = new Map(banded ? archive.band.map((b) => [b.time, b]) : []);
  const edge = (of: 'min' | 'max') =>
    Float64Array.from(points, (p) =>
      p[1] !== null && archived.has(p) ? (band.get(p[0])?.[of] ?? NaN) : NaN
    );
  const [lo, hi] = [edge('min'), edge('max')];

  const held = heldFrom(points[0]) !== undefined;
  return {
    time: timeOf(points, window),
    archivedUntil: lastArchived === undefined ? null : iso(sampledAt(lastArchived)),
    counts: { source: sourceCount(trace, points, archive, live), drawn: points.length },
    columns: {
      t: Float64Array.from(points, sampledAt),
      y: Float64Array.from(points, ([, y]) => y ?? NaN),
      ...(lo.some(Number.isFinite) ? { lo, hi } : {}),
    },
    look: { extension: extended, ...(held ? { held: iso(points[0][0]) } : {}) },
  };
}

/** The channels behind the variables of a formula, by their name in the expression. */
function inputsOf(trace: PVTrace, plot: Plot): Record<string, string> {
  const channels = resolveBindings(trace, plot.traces);
  const names = extractFormulaVars(trace.expression ?? '').filter((name) => name in channels);
  return Object.fromEntries(names.map((name) => [name, channels[name]]));
}

/** Whether the curve names what it shows: a new one has no channel, or no expression, yet. */
const isNamed = (trace: PVTrace): boolean =>
  trace.kind === 'formula' ? !!trace.expression?.trim() : trace.pvName !== '';

/** The ids in the record of the page's own curves, per plot by the page's ids. */
type CurveIds = Map<string, string>[];

function curvesOf({ plots, recorded }: TraceShown): { curves: WritableCurve[]; ids: CurveIds } {
  const curves: WritableCurve[] = [...(recorded?.curves ?? [])];
  const ids = plots.map((shown, n) => {
    const { plot } = shown.chart;
    const drawn = new Set(drawnTraces(plot));
    const units = new Map(plot.axes.map((axis) => [axis.id, axisUnitText(axis) || null]));
    const own = new Map<string, string>();
    for (const trace of plot.traces.filter(isNamed)) {
      const id = freeCurveId(trace.id, curves);
      own.set(trace.id, id);
      const { color, axisId, lineType, lineStyle, lineWidth } = trace;
      const { showSymbol, symbolShape, symbolSize } = trace;
      const style = { color, lineType, lineStyle, lineWidth, showSymbol, symbolShape, symbolSize };
      const formula = trace.kind === 'formula';
      const { look, ...points } = (drawn.has(trace) ? pointsOf(shown, trace) : null) ?? {
        time: null,
        archivedUntil: null,
        counts: { source: null, drawn: 0 },
        columns: null,
        look: {},
      };
      const full: TraceLook = { ...style, axis: axisId, extension: false, ...look };
      curves.push({
        id,
        plot: n,
        role: 'curve',
        parent: null,
        label: traceLabel(trace, plot.traces),
        channel: formula ? null : trace.pvName,
        xChannel: null,
        expression: formula ? trace.expression!.trim() : null,
        inputs: formula ? inputsOf(trace, plot) : null,
        units: units.get(axisId) ?? null,
        subtracted: false,
        reference: null,
        shift: shown.shift ?? 0,
        look: { ...full },
        recorded: null,
        ...points,
      });
    }
    return own;
  });
  return { curves, ids };
}

/** What a live subscription says of its channel; null where it has not said anything yet. */
function connectionOf(live: LiveSeriesResult | undefined): boolean | null {
  if (live === undefined) return null;
  if (live.connected) return true;
  return live.latest !== null || live.status === 'disconnected' ? false : null;
}

/** The channels of `curves`, with what the live subscriptions of all plots know of them. */
function channelsOf({ plots }: TraceShown, curves: readonly WritableCurve[]): ToolRecordChannel[] {
  const known = new Map<string, Pick<ToolRecordChannel, 'connected' | 'units'>>();
  for (const { chart } of plots) {
    for (const trace of chart.plot.traces) {
      if (trace.kind === 'formula' || !trace.useLive) continue;
      const live = chart.liveResults.get(trace.id);
      const before = known.get(trace.pvName);
      known.set(trace.pvName, {
        connected: before?.connected || (connectionOf(live) ?? before?.connected ?? null),
        units: before?.units ?? (live?.latest?.units || null),
      });
    }
  }
  const out = new Map<string, ToolRecordChannel>();
  const list = (name: string, role: ToolRecordChannel['role'], units: string | null) => {
    const { connected = null, units: stated = null } = known.get(name) ?? {};
    const key = JSON.stringify([role, name]);
    const before = out.get(key);
    if (before !== undefined) before.units ??= units;
    else out.set(key, { name, role, connected, units: stated ?? units });
  };
  for (const { channel, inputs, units, recorded } of curves) {
    // Of a recorded curve only the record knows the unit.
    if (channel !== null) list(channel, 'curve', recorded === null ? null : units);
    for (const name of Object.values(inputs ?? {})) list(name, 'input', null);
  }
  return [...out.values()];
}

function statisticsOf({ plots, recorded }: TraceShown, ids: CurveIds): ToolRecordStatistic[] {
  return [
    ...(recorded?.statistics ?? []),
    ...plots.flatMap(({ chart, statsWindow }, n) => {
      const { plot, archiveResults: archive, liveResults: live, formulaResults: formula } = chart;
      if (plot.showStats !== true) return [];
      const metrics = plotMetrics(plot).filter((metric) => metric.on);
      const frame = traceStatFrame(plot, { archive, live, formula }, statsWindow);
      return shownRows(evaluateMetrics(TRACE_METRICS, frame, metrics)).flatMap((row) => {
        const curve = ids[n].get(row.id);
        if (curve === undefined) return [];
        return metrics.map((metric): ToolRecordStatistic => {
          const { value } = row.cells[metric.id];
          return {
            curve,
            metric: metric.label,
            text: cellText(metric, value, traceUnitOf(plot, row.id, metric.unit)),
            value: value !== null && Number.isFinite(value) ? value : null,
            basis: 'capture',
          };
        });
      });
    }),
  ];
}

function plotSummary({ settings }: TraceShown, { chart, following }: ShownPlot): string[] {
  const { plot } = chart;
  const { timeRange } = plot.xAxis;
  const shown = inMs(chart.viewWindow);
  const moved = settings.viewWindowByPlot.has(plot.id);
  const { window } = resolveTimeWindow(plot.xAxis, settings.axisEndFor(plot.id));
  const out = [
    `Time range: ${timeRange === 'custom' ? periodText(inMs(window)) : `last ${timeRange.replace(/^-/, '')}`}`,
  ];
  if (moved) out.push(`Panned or zoomed to ${periodText(shown)}`);
  else if (timeRange !== 'custom' && !following) out.push(`Stopped at ${clock(shown.to)} UTC`);
  for (const axis of plot.axes.filter((a) => a.visible)) {
    if (!axis.autoScale && (axis.min !== undefined || axis.max !== undefined)) {
      out.push(`${axisTitle(axis)} range: ${axis.min ?? 'auto'} to ${axis.max ?? 'auto'}`);
    }
    if (axis.logScale) out.push(`${axisTitle(axis)} axis: logarithmic`);
  }
  const drawn = new Set(drawnTraces(plot));
  const hidden = plot.traces.filter((t) => isNamed(t) && !drawn.has(t));
  if (hidden.length > 0) {
    out.push(`Hidden: ${hidden.map((t) => traceLabel(t, plot.traces)).join(', ')}`);
  }
  if (settings.annotationsHidden.has(plot.id) && (plot.annotations ?? []).length > 0) {
    out.push('Drawings: hidden');
  }
  return out;
}

function summaryOf(shown: TraceShown): string[] {
  const { plots, settings } = shown;
  if (plots.length === 1) return plotSummary(shown, plots[0]);
  const front = settings.plots.find((p) => p.id === settings.activePlotId);
  const view = settings.viewMode === 'grid' ? 'in a grid' : `in tabs, ${front?.title} in front`;
  return [
    `Plots: ${plots.length}, ${view}`,
    ...plots.flatMap((plot) =>
      plotSummary(shown, plot).map((text) => `${plot.chart.plot.title}: ${text}`)
    ),
  ];
}

/** The Data Browser's part of the record, at most `maxBytes` of compact UTF-8 JSON. */
export function tracePart(shown: TraceShown, maxBytes: number): TracePart {
  const { curves, ids } = curvesOf(shown);
  const points = curves.reduce((n, { columns }) => n + (columns?.y.length ?? 0), 0);
  const part: TracePart = {
    tool: {
      id: 'trace',
      settingsVersion: TRACE_SETTINGS_VERSION,
      settings: { ...traceSettings(shown.settings) },
    },
    mode: shown.mode,
    summary: summaryOf(shown),
    channels: channelsOf(shown, curves),
    curves: [],
    columns: {},
    statistics: statisticsOf(shown, ids),
    fits: [],
    stripCharts: shown.plots.some(
      ({ chart: { plot } }) => plot.showStats === true && plotMetrics(plot).some((m) => m.strip)
    ),
    // The longest it can be, for the bytes left to the curves.
    truncated: { maxBytes, droppedPoints: points },
  };
  const written = writeCurves(curves, maxBytes - jsonBytes(part));
  if (written === null) throw new Error(TOO_LARGE);
  const { dropped, ...columnsAndCurves } = written;
  return {
    ...part,
    ...columnsAndCurves,
    truncated: dropped > 0 ? { maxBytes, droppedPoints: dropped } : null,
  };
}

/**
 * All plots below one another, each with its drawings unless hidden: a chart on
 * the page as it is, any other drawn off screen from `shown`. The charts on the
 * page are read before this returns its promise, so the picture and a part
 * built in the same task are of one frame.
 */
export async function tracePicture(
  shown: TraceShown,
  chartOf: (plotId: string) => PngSource | undefined
): Promise<Blob> {
  const size = mountedPlotSize() ?? DETACHED_SIZE;
  const captured = await Promise.all(
    shown.plots.map(async ({ chart, detached }): Promise<CapturedPlot> => {
      const { id, title, backgroundColor } = chart.plot;
      const dataUrl = await (detached ? undefined : chartOf(id))?.getDataURL({
        type: 'png',
        pixelRatio: PLOT_CAPTURE_PIXEL_RATIO,
        backgroundColor: effectiveBackground(backgroundColor, chart.theme),
      });
      const drawingsHidden = shown.settings.annotationsHidden.has(id);
      const picture = dataUrl || (await drawPlotOffScreen(chart, size, drawingsHidden));
      if (!picture) throw new Error(NO_PICTURE);
      return { id, title, dataUrl: picture };
    })
  );
  if (captured.length === 1) return dataUrlToBlob(captured[0].dataUrl);
  return composePlots(captured, shown.plots[0].chart.theme.bg);
}
