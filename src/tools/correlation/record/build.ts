// Correlation's part of a record: what the view shows at one moment, built from
// the state and the table on screen, which is frozen while paused and has the
// Clear cut taken off.
//
// Every Y is one curve: the Ys of the table, then those of the state that are
// not in it. The curves of a table share its X and its time. A Y the scatter
// does not draw (hidden, refused, without a row that has both X and Y) has no
// data. The density view counts and colours the same rows, so it keeps them
// as the scatter does, for every Y it can be switched to.
//
// Every row on screen counts as drawn: an axis range hides some of them, and
// widening the range shows them again. A row without a value is a gap.
//
// The fit of a Y is the line on its plot. On a log axis that is a line through
// the log10 of the values: the fit's text and the curve's `look.fitLog` say so.
// Fits and statistics are computed from all rows, before any are dropped.
//
// What the view itself has from a record (`recorded`) goes back as it came.

import { chartPngSource, type ChartImage } from '../../shared/chartImage';
import { autoYColor } from '../../shared/colors';
import { pngBlob } from '../../contextMenu';
import { freeCurveId, type WritableCurve } from '../../../record/recordedCurves';
import { samplePairs, type PairedCurve } from '../../../record/samplePairs';
import type {
  ToolRecord,
  ToolRecordChannel,
  ToolRecordCurve,
  ToolRecordFit,
  ToolRecordStatistic,
  ToolRecordTime,
  ToolRecordTool,
} from '../../../record/types';
import { cellText, evaluateMetrics, shownRows } from '../../../statistics/evaluate';
import { yColorMap } from '../colors';
import { CORRELATION_METRICS, fitText } from '../metrics';
import { visibleYs, type CorrelationLook, type CorrelationRecorded } from '../plotOption';
import {
  DEFAULT_MARKER,
  densityY,
  recordedSetId,
  type CorrelationAxisScale,
  type CorrelationState,
} from '../query';
import { correlationStatFrame, pairStats, slopeUnits, yColumns, type FrameLike } from '../stats';
import { CORRELATION_SETTINGS_VERSION, correlationSettings } from './settings';

/** The fields of a record the tool gives; the host adds the others. */
export type CorrelationPart = Pick<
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

/** What the view shows, all from the render the chart was drawn from. */
export interface CorrelationOnScreen {
  mode: ToolRecord['mode'];
  state: CorrelationState;
  /** The frame on screen, after the Clear cut; null while there is none. */
  frame: FrameLike | null;
  /** The Clear cut (`CorrelationFrame.cut`). */
  cut: number | null;
  drawingsHidden: boolean;
  /** The unit the view shows for a PV; '' when unknown. */
  unitsOf: (pv: string) => string;
  /** What is known of a channel. */
  channelInfo: (pv: string) => Pick<ToolRecordChannel, 'connected' | 'units'>;
  /** What the view has from a record, with the statistics shown for its curves. */
  recorded?: CorrelationRecorded & { statistics: readonly ToolRecordStatistic[] };
}

const TOO_LARGE =
  'This view cannot be logged: its settings and the list of its curves are larger than a record may be.';
const NO_PICTURE = 'The picture of this view could not be made.';

const PIXEL_RATIO = 2;

type Cells = readonly (number | null)[];

const isFiniteCell = (v: number | null): v is number => v !== null && Number.isFinite(v);

const iso = (ms: number): string => new Date(ms).toISOString();

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** The PV of the X on screen: the frame's, else the state's; '' for none. */
const xOf = ({ frame, state }: CorrelationOnScreen): string => frame?.columnPvs.x ?? state.x;

/** The sets the scatter draws. */
function scatterSets({ state, frame, recorded }: CorrelationOnScreen) {
  return visibleYs({
    frame,
    view: 'scatter',
    axes: state.axes,
    densityPv: densityY(state),
    hidden: new Set(Object.keys(state.hidden)),
    recorded,
  });
}

/** The PVs of the Ys on screen, then those of the state the frame does not have. */
function ysOf({ state, frame }: CorrelationOnScreen): { pv: string; column: string | null }[] {
  const columnPvs = frame?.columnPvs ?? {};
  const onScreen = yColumns(columnPvs).map((column) => ({ pv: columnPvs[column], column }));
  const known = new Set(onScreen.map(({ pv }) => pv));
  const others = state.ys.filter((pv) => !known.has(pv)).map((pv) => ({ pv, column: null }));
  return [...onScreen, ...others];
}

/**
 * The channels of the recorded curves, in the roles they had. The record does
 * not say whether they are connected now.
 */
function recordedChannels({ recorded }: CorrelationOnScreen): ToolRecordChannel[] {
  return (recorded?.curves ?? []).flatMap(({ channel, xChannel, inputs, units }) => {
    const named = [
      { name: xChannel?.name, role: 'axis', units: xChannel?.units ?? null },
      { name: channel, role: 'curve', units },
      ...Object.values(inputs ?? {}).map((name) => ({ name, role: 'input', units: null }) as const),
    ] as const;
    return named.flatMap(({ name, ...rest }) => (name ? [{ name, connected: null, ...rest }] : []));
  });
}

function channelsOf(onScreen: CorrelationOnScreen): ToolRecordChannel[] {
  const { state, channelInfo } = onScreen;
  const { trigger } = state;
  const listed = (role: ToolRecordChannel['role'], names: string[]): ToolRecordChannel[] =>
    [...new Set(names)]
      .filter((name) => name !== '')
      .map((name) => ({ name, role, ...channelInfo(name) }));
  const out = [
    // A paused view can already have another X chosen than the one it draws.
    ...listed('axis', [xOf(onScreen), state.x]),
    ...listed('trigger', trigger.mode === 'pv' ? [trigger.pv] : []),
    ...listed(
      'curve',
      ysOf(onScreen).map(({ pv }) => pv)
    ),
  ];
  for (const channel of recordedChannels(onScreen)) {
    const known = out.find(({ name, role }) => name === channel.name && role === channel.role);
    if (known === undefined) out.push(channel);
    // Not listened to: only the record knows its unit.
    else if (known.connected === null) known.units ??= channel.units;
  }
  return out;
}

/** The log axes of the plot, as `look.fitLog` states them; undefined for none. */
function fitLogOf({ xScale, yScale }: CorrelationState): CorrelationLook['fitLog'] {
  const [x, y] = [xScale?.log === true, yScale?.log === true];
  return x || y ? { ...(x ? { x } : {}), ...(y ? { y } : {}) } : undefined;
}

/** The line drawn through the points of `curve`, or null where the plot has none. */
function fitOf(
  curve: string,
  x: Cells,
  y: Cells,
  log: CorrelationLook['fitLog']
): ToolRecordFit | null {
  const scaled = (cells: Cells, on: boolean | undefined) =>
    cells.map((v) => (on === true ? (v !== null && v > 0 ? Math.log10(v) : null) : v));
  const { slope, intercept, r2 } = pairStats(scaled(x, log?.x), scaled(y, log?.y));
  if (slope === null || intercept === null) return null;
  return {
    curve,
    text: fitText({ slope, intercept, r2 }, log),
    slope,
    intercept,
    r2,
    basis: 'capture',
  };
}

interface Curves {
  /** The recorded curves, then one for each Y. */
  curves: WritableCurve[];
  fits: ToolRecordFit[];
  /** The id of each Y of the frame, by its column. */
  ids: Map<string, string>;
}

function curvesOf(onScreen: CorrelationOnScreen): Curves {
  const { state, frame, unitsOf, recorded } = onScreen;
  const { columns: visible } = scatterSets(onScreen);
  const colors = yColorMap(state, recorded?.curves);
  const fitLog = fitLogOf(state);
  const xPv = xOf(onScreen);
  const xChannel = xPv === '' ? null : { name: xPv, units: unitsOf(xPv) || null };

  // One X and one time for all Ys: the same arrays, so that their rows stay together.
  const x: Cells = frame?.table.columns.x ?? [];
  const t = (frame?.table.tsNs ?? []).map((ns) => ns / 1e6);
  const [from, to] = [t[0], t[t.length - 1]];
  const time = (): ToolRecordTime =>
    from === to ? { at: iso(to) } : { from: iso(from), to: iso(to) };

  const curves: WritableCurve[] = [...(recorded?.curves ?? [])];
  const fits: ToolRecordFit[] = [...(recorded?.fits ?? [])];
  const ids = new Map<string, string>();
  ysOf(onScreen).forEach(({ pv, column }, index) => {
    const id = freeCurveId(pv, curves);
    if (column !== null) ids.set(column, id);
    const y: Cells = (column === null ? undefined : frame?.table.columns[column]) ?? [];
    const drawn =
      column !== null &&
      visible.includes(column) &&
      y.some((v, k) => isFiniteCell(v) && isFiniteCell(x[k]));
    const fit = drawn && state.fit ? fitOf(id, x, y, fitLog) : null;
    if (fit !== null) fits.push(fit);
    const look: CorrelationLook = {
      color: colors.get(pv) ?? autoYColor(index),
      ...DEFAULT_MARKER,
      ...(Object.hasOwn(state.markers, pv) ? state.markers[pv] : {}),
      ...(fit !== null && fitLog !== undefined ? { fitLog } : {}),
    };
    curves.push({
      id,
      plot: 0,
      role: 'curve',
      parent: null,
      label: (Object.hasOwn(state.labels, pv) && state.labels[pv]) || pv,
      channel: pv,
      xChannel,
      expression: null,
      inputs: null,
      units: unitsOf(pv) || null,
      time: drawn ? time() : null,
      archivedUntil: null,
      counts: {
        source: column === null ? null : (frame?.table.totalRows ?? null),
        drawn: drawn ? t.length : 0,
      },
      subtracted: false,
      reference: null,
      shift: 0,
      look: { ...look },
      recorded: null,
      columns: drawn ? { x, t, y } : null,
    });
  });
  return { curves, fits, ids };
}

function statisticsOf(
  onScreen: CorrelationOnScreen,
  ids: ReadonlyMap<string, string>
): ToolRecordStatistic[] {
  const { state, frame, unitsOf, recorded } = onScreen;
  const out = [...(recorded?.statistics ?? [])];
  if (!state.readout) return out;
  const metrics = state.metrics.filter((metric) => metric.on);
  const table = evaluateMetrics(CORRELATION_METRICS, correlationStatFrame(frame), metrics);
  const xUnits = unitsOf(xOf(onScreen));
  for (const row of shownRows(table)) {
    // A row is a Y: its id is the column, its label the PV.
    const yUnits = unitsOf(row.label);
    const units: Record<string, string> = {
      x: xUnits,
      y: yUnits,
      'y/x': slopeUnits(yUnits, xUnits),
    };
    for (const metric of metrics) {
      const { value } = row.cells[metric.id];
      out.push({
        curve: ids.get(row.id)!,
        metric: metric.label,
        text: cellText(metric, value, units[metric.unit] ?? ''),
        value: isFiniteCell(value) ? value : null,
        basis: 'capture',
      });
    }
  }
  return out;
}

function rangeText(name: string, scale: CorrelationAxisScale | undefined): string[] {
  const fixed = scale?.auto === false && (scale.min !== undefined || scale.max !== undefined);
  return [
    ...(fixed ? [`${name} range: ${scale.min ?? 'auto'} to ${scale.max ?? 'auto'}`] : []),
    ...(scale?.log === true ? [`${name} axis: logarithmic`] : []),
  ];
}

function triggerText({ trigger, fire }: CorrelationState): string {
  if (trigger.mode === 'timer') return `every ${trigger.dtS} s`;
  return `${fire === undefined ? 'every update' : `${fire} edge`} of ${trigger.pv}`;
}

function summaryOf(onScreen: CorrelationOnScreen, curves: readonly WritableCurve[]): string[] {
  const { state, cut, drawingsHidden } = onScreen;
  const out: string[] = [];
  // Without a live Y nothing is collected, and these say nothing of what is shown.
  if (curves.some(({ recorded }) => recorded === null)) {
    out.push(`Lookback: ${state.lookback}, up to ${state.n} rows`);
    out.push(`Trigger: ${triggerText(state)}`);
  }
  if (cut !== null) {
    out.push(
      `Cleared up to ${iso(cut / 1e6)
        .slice(0, 19)
        .replace('T', ' ')} UTC`
    );
  }
  if (state.view === 'density') {
    const { pvs, densityIndex } = scatterSets(onScreen);
    const shown = pvs.length === 0 ? null : pvs[densityIndex];
    const id = shown === null ? null : recordedSetId(shown);
    const name = id === null ? shown : (curves.find((c) => c.id === id)?.label ?? null);
    out.push(name === null ? 'Density' : `Density of ${name}`);
  } else if (state.axes !== 'shared') {
    out.push(state.axes === 'split' ? 'A panel for each Y' : 'A Y axis for each Y');
  }
  if (state.fit) out.push('Fit line for each curve');
  if (state.fade && state.view === 'scatter') out.push('Older points faded');
  out.push(...rangeText('X', state.xScale), ...rangeText('Y', state.yScale));
  const hidden = Object.keys(state.hidden);
  if (hidden.length > 0) out.push(`Hidden: ${hidden.join(', ')}`);
  if (drawingsHidden && state.drawings.length > 0) out.push('Drawings: hidden');
  return out;
}

/** The points of a curve, and its line for the rows farthest from it. */
function pairOf(
  { id, look, columns }: WritableCurve,
  fits: readonly ToolRecordFit[]
): PairedCurve | null {
  if (columns === null) return null;
  const { x, t, y } = columns;
  if (x === undefined || t === undefined) throw new Error(`The curve ${id} has no X or no time`);
  const fit = fits.find(({ curve }) => curve === id);
  // The rows are measured against a line through the values themselves.
  const { slope, intercept } =
    fit === undefined || (look as CorrelationLook).fitLog === undefined
      ? (fit ?? { slope: null, intercept: null })
      : pairStats(Array.from(x), Array.from(y));
  return {
    columns: { x, t, y },
    fit: slope === null || intercept === null ? null : { slope, intercept },
  };
}

interface WrittenPairs {
  /** The record's `curves` and `columns`. */
  curves: ToolRecordCurve[];
  columns: ToolRecord['columns'];
  /** The points dropped to fit, all curves together. */
  dropped: number;
}

/**
 * The curves as a record holds them, `curves` and `columns` together at most
 * `maxBytes` of compact UTF-8 JSON, with whole rows dropped where they do not
 * fit. Null when not even the fewest rows fit.
 */
function writePairs(
  curves: readonly WritableCurve[],
  fits: readonly ToolRecordFit[],
  maxBytes: number
): WrittenPairs | null {
  const written = curves.map(({ columns, counts, ...curve }): ToolRecordCurve => ({
    ...curve,
    counts: { ...counts, kept: columns?.y.length ?? 0 },
    data: null,
  }));
  const pairs = curves.flatMap((curve, n) => {
    const pair = pairOf(curve, fits);
    return pair === null ? [] : [{ n, ...pair }];
  });
  // The sample counts every `data` and the columns; each `data` is a `null` here.
  const rest = jsonBytes(written) - 'null'.length * pairs.length;
  const sample = samplePairs(pairs, maxBytes - rest);
  if (sample === null) return null;
  pairs.forEach(({ n }, k) => {
    const { data, kept } = sample.curves[k];
    written[n].counts.kept = kept;
    written[n].data = data as ToolRecordCurve['data'];
  });
  return { curves: written, columns: sample.columns, dropped: sample.dropped };
}

/** Correlation's part of the record, at most `maxBytes` of compact UTF-8 JSON. */
export function correlationPart(onScreen: CorrelationOnScreen, maxBytes: number): CorrelationPart {
  const { mode, state, cut, drawingsHidden } = onScreen;
  const { curves, fits, ids } = curvesOf(onScreen);
  const points = curves.reduce((n, { columns }) => n + (columns?.y.length ?? 0), 0);
  const part: CorrelationPart = {
    tool: {
      id: 'correlation',
      settingsVersion: CORRELATION_SETTINGS_VERSION,
      settings: { ...correlationSettings(state, drawingsHidden, cut) },
    },
    mode,
    summary: summaryOf(onScreen, curves),
    channels: channelsOf(onScreen),
    curves: [],
    columns: {},
    statistics: statisticsOf(onScreen, ids),
    fits,
    stripCharts: state.readout && state.metrics.some((metric) => metric.strip),
    // The longest it can be, for the bytes left to the curves.
    truncated: { maxBytes, droppedPoints: points },
  };
  const written = writePairs(curves, fits, maxBytes - jsonBytes(part));
  if (written === null) throw new Error(TOO_LARGE);
  const { dropped, ...columnsAndCurves } = written;
  return {
    ...part,
    ...columnsAndCurves,
    truncated: dropped > 0 ? { maxBytes, droppedPoints: dropped } : null,
  };
}

/** The chart as it is, with its drawings unless hidden, as Export PNG gives it. */
export async function correlationPicture(
  chart: ChartImage,
  backgroundColor: string,
  drawingsHidden: boolean
): Promise<Blob> {
  const png = chartPngSource(chart, drawingsHidden);
  const url = png.getDataURL({ type: 'png', pixelRatio: PIXEL_RATIO, backgroundColor });
  const image = await pngBlob(Promise.resolve(url));
  if (image === null) throw new Error(NO_PICTURE);
  return image;
}
