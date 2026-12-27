// Waveform's part of a record: what the view shows at one moment, built from
// the state, the model and the frames the chart was drawn from.
//
// The curves are the chart's own series (`drawnSeries`, `pointsOf`), so a
// record holds the points that were drawn, after the subtraction and the
// decimation. Beside each point it holds the reference and, where the ±kσ band
// is drawn, σ, both read from the full-resolution reference at the element the
// point came from. All points handed to the chart count as drawn: a manual X
// or Y range hides some of them, and widening the range shows them again.
//
// Every Live curve is listed. One the chart does not draw (hidden, refused,
// disconnected, no frame yet) has no data. A trail, the frozen shot and the
// line of a snapshot or a rolling mean belong to their Live curve; the line of
// a PV reference belongs to none.
//
// A reference is subtracted, and stands beside the points, only when it has as
// many elements as the curve and no other unit. Otherwise the curve states it
// without values.
//
// What the view itself has from a record (`recorded`) goes back as it came:
// the curves, their statistics, and where a snapshot was first logged.

import { evaluateMetrics, cellText, shownRows } from '../../../statistics/evaluate';
import type { ChartDrawingTheme } from '../../../annotationTheme';
import {
  freeCurveId,
  writeCurves,
  type RecordedView,
  type WritableCurve,
} from '../../../record/recordedCurves';
import type {
  ToolRecord,
  ToolRecordChannel,
  ToolRecordReference,
  ToolRecordStatistic,
  ToolRecordTime,
  ToolRecordTool,
} from '../../../record/types';
import { autoYColor } from '../../shared/colors';
import { pngBlob } from '../../contextMenu';
import type { ChartImage } from '../../shared/chartImage';
import { waveformPngSource } from '../export';
import type { HeldShot } from '../menu';
import { WAVEFORM_METRICS, waveformStatFrame, waveformUnitOf } from '../metrics';
import type { WaveformModel } from '../model';
import type { WaveformAxisScale, WaveformState } from '../query';
import { own } from '../query/normalize';
import { referenceFor } from '../reference';
import {
  REF_ID,
  bandId,
  columns,
  drawnSeries,
  heldId,
  liveId,
  pointsOf,
  refId,
  renderedXSource,
  trailId,
  type Drawn,
} from '../series';
import type { FrameTime, WaveformChannelInfo, WaveformFrames } from '../WaveformController';
import { WAVEFORM_SETTINGS_VERSION, waveformSettings } from './settings';

/** The fields of a record the tool gives; the host adds the others. */
export type WaveformPart = Pick<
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
export interface WaveformShown {
  mode: ToolRecord['mode'];
  state: WaveformState;
  model: WaveformModel;
  frames: WaveformFrames;
  held: HeldShot | null;
  drawingsHidden: boolean;
  theme: ChartDrawingTheme;
  /** Device pixels per CSS pixel. */
  pixelRatio: number;
  /** What is known of a channel. */
  channelInfo: (pv: string) => WaveformChannelInfo;
  /** What the view has from a record, with the statistics shown for its curves. */
  recorded?: RecordedView & { statistics: readonly ToolRecordStatistic[] };
}

/** A curve's `look` in a record of this tool. A curve without data has only `color` and `axis`. */
export interface WaveformLook
  extends
    Pick<Drawn, 'color' | 'axis'>,
    Partial<Pick<Drawn, 'lineType' | 'width' | 'lineStyle' | 'opacity' | 'band'>> {
  /** What `x` is: `index` or `src:<pv>`, as in a drawing's `xRef`, and the axis title. */
  x?: { source: string; label: string };
}

const TOO_LARGE =
  'This view cannot be logged: its settings and the list of its curves are larger than a record may be.';
const NO_PICTURE = 'The picture of this view could not be made.';

const PIXEL_RATIO = 2;

const iso = (ms: number): string => new Date(ms).toISOString();

function timeOf({ from, to }: FrameTime): ToolRecordTime {
  return from === to ? { at: iso(to) } : { from: iso(from), to: iso(to) };
}

/** `2026-12-21 17:02:29 UTC` */
const utcText = (ms: number): string => `${iso(ms).slice(0, 19).replace('T', ' ')} UTC`;

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** `values` at the elements `at`; NaN where the point has none. */
function valuesAt(values: Float64Array, at: Float64Array): Float64Array {
  return at.map((element) => (Number.isNaN(element) ? NaN : (values[element] ?? NaN)));
}

interface StatedReference {
  reference: ToolRecordReference;
  /** Its full-resolution values; null without data. */
  values: Float64Array | null;
  spread: Float64Array | null;
}

/** What the Live curve `pv` is compared with, or null. */
function referenceOf(shown: WaveformShown, pv: string): StatedReference | null {
  const { state, frames, recorded } = shown;
  const ref = state.reference;
  if (ref === null) return null;
  const { values = null, spread = null } = referenceFor(state, frames, pv) ?? {};
  const stated = { channel: null, seconds: null, recorded: null, length: values?.length ?? null };
  switch (ref.kind) {
    case 'pv': {
      const at = frames.referenceTime;
      const time = at === null ? null : { at: iso(at) };
      return { reference: { ...stated, kind: 'channel', channel: ref.pv, time }, values, spread };
    }
    case 'rolling': {
      const covered = frames.rollingTimes?.[pv];
      if (values === null || covered === undefined) return null;
      const { seconds } = ref;
      const time = timeOf(covered);
      return { reference: { ...stated, kind: 'rolling', seconds, time }, values, spread };
    }
    case 'snapshot': {
      if (values === null) return null;
      const at = iso(ref.time);
      const first = recorded?.snapshots.find(
        ({ channel, reference: { time } }) =>
          channel === pv && time !== null && 'at' in time && time.at === at
      );
      const reference: ToolRecordReference = first?.reference ?? {
        ...stated,
        kind: 'snapshot',
        seconds: ref.rolling ?? null,
        time: { at },
      };
      return { reference, values, spread };
    }
  }
}

/**
 * The channels of the recorded curves, in the roles they had. The record does
 * not say whether they are connected now, nor the unit of an X source or of a
 * reference that has no line of its own.
 */
function recordedChannels({ recorded }: WaveformShown): ToolRecordChannel[] {
  return (recorded?.curves ?? []).flatMap(({ role, parent, channel, units, reference, look }) => {
    const x = (look as Partial<WaveformLook>).x?.source.match(/^src:(.+)$/)?.[1];
    const line = role === 'reference' && parent === null;
    const named = [
      { name: channel, role: line ? 'reference' : 'curve', units },
      { name: reference?.channel, role: 'reference', units: null },
      { name: x, role: 'axis', units: null },
    ] as const;
    return named.flatMap(({ name, ...rest }) => (name ? [{ name, connected: null, ...rest }] : []));
  });
}

function channelsOf(shown: WaveformShown): ToolRecordChannel[] {
  const { state, channelInfo } = shown;
  const ref = state.reference;
  const listed = (role: ToolRecordChannel['role'], names: string[]): ToolRecordChannel[] =>
    names.map((name) => ({ name, role, ...channelInfo(name) }));
  const out = [
    ...listed('curve', state.pvs),
    ...listed('reference', ref?.kind === 'pv' ? [ref.pv] : []),
    ...listed('axis', state.xs === '' ? [] : [state.xs]),
  ];
  for (const channel of recordedChannels(shown)) {
    const known = out.find(({ name, role }) => name === channel.name && role === channel.role);
    if (known === undefined) out.push({ ...channel });
    // Not listened to: only the record knows its unit.
    else if (known.connected === null) known.units ??= channel.units;
  }
  return out;
}

/** The unit rule of the chart: nothing is subtracted between two different units. */
function sameUnits({ channelInfo }: WaveformShown, a: string, b: string | null): boolean {
  if (b === null) return true;
  const [ua, ub] = [channelInfo(a).units, channelInfo(b).units];
  return !ua || !ub || ua === ub;
}

/** What tells the curves of one view apart. */
type Named = Pick<WritableCurve, 'id' | 'role' | 'parent' | 'label' | 'time'> & {
  channel: string;
};

/**
 * The view's curves: the recorded ones, then each Live curve with its trails,
 * its frozen shot and the line of its reference, then the PV reference's line.
 */
function curvesOf(shown: WaveformShown): WritableCurve[] {
  const { state, model, held, theme, pixelRatio, channelInfo } = shown;
  const frames = held === null ? shown.frames : { ...shown.frames, held: held.live };
  const input = { state, model, frames, theme, pixelRatio, widthPx: Number.POSITIVE_INFINITY };
  const drawn = drawnSeries(input);
  const series = new Map(drawn.map((d) => [d.id, d]));
  const points = pointsOf(drawn, columns(input, drawn));
  const x = { source: renderedXSource(model, frames), label: model.xAxis.label };
  const out: WritableCurve[] = [...(shown.recorded?.curves ?? [])];

  // Curves drawn at the same elements share one column of one reference.
  const read = new Map<Float64Array, Map<Float64Array, Float64Array>>();
  const columnAt = (values: Float64Array, elements: Float64Array): Float64Array => {
    const done = read.get(values) ?? new Map<Float64Array, Float64Array>();
    const column = done.get(elements) ?? valuesAt(values, elements);
    read.set(values, done.set(elements, column));
    return column;
  };

  // `named.id` is the id of its series; returns its id in the record.
  const add = (
    named: Named,
    rest: Pick<WritableCurve, 'counts' | 'subtracted' | 'columns' | 'recorded'> & {
      look: WaveformLook;
      reference: ToolRecordReference | null;
    }
  ): string => {
    const id = freeCurveId(named.id, out);
    out.push({
      ...named,
      ...rest,
      id,
      plot: 0,
      xChannel: null,
      expression: null,
      inputs: null,
      units: channelInfo(named.channel).units,
      archivedUntil: null,
      shift: 0,
      look: { ...rest.look },
    });
    return id;
  };

  /** Add a curve as its series is drawn; null when it has no point on the chart. */
  const addDrawn = (
    named: Named,
    against: StatedReference | null,
    recorded: WritableCurve['recorded'] = null
  ): string | null => {
    const d = series.get(named.id);
    const p = points.get(named.id);
    if (d === undefined || p === undefined || p.y.length === 0 || named.time === null) return null;
    const { color, axis, lineType, width, lineStyle, opacity, band } = d;
    const fits =
      against !== null &&
      against.reference.length === d.values.length &&
      sameUnits(shown, named.channel, against.reference.channel);
    const values = fits ? against.values : null;
    const spread = fits && series.has(bandId(named.channel, 'lo')) ? against.spread : null;
    return add(named, {
      counts: { source: d.values.length, drawn: p.y.length },
      subtracted: values !== null && model.delta.on,
      reference: against?.reference ?? null,
      recorded,
      look: { color, axis, lineType, width, lineStyle, opacity, band, x },
      columns: {
        i: p.i,
        ...(p.x === null ? {} : { x: p.x }),
        y: p.y,
        ...(values === null ? {} : { ref: columnAt(values, p.i) }),
        ...(spread === null ? {} : { sigma: columnAt(spread, p.i) }),
      },
    });
  };

  model.live.forEach(({ pv: channel, axis }, index) => {
    const style = own(state.styles, channel);
    const label = style?.label || channel;
    const frame = shown.frames.live[channel];
    const against = referenceOf(shown, channel);
    const live: Named = {
      id: liveId(channel),
      role: 'curve',
      parent: null,
      label,
      channel,
      time: frame === undefined ? null : timeOf(frame.time),
    };
    const parent =
      addDrawn(live, against) ??
      add(
        { ...live, time: null },
        {
          counts: { source: null, drawn: 0 },
          subtracted: false,
          reference: against?.reference ?? null,
          recorded: null,
          look: { color: style?.color ?? autoYColor(index), axis },
          columns: null,
        }
      );
    const ofLive = { parent, label, channel };
    const newestFirst = [...(frame?.trailTimes ?? [])].reverse();
    newestFirst.forEach((ms, k) =>
      addDrawn(
        { ...ofLive, id: trailId(channel, k + 1), role: 'trail', time: { at: iso(ms) } },
        against
      )
    );
    if (held !== null) {
      const time = { at: iso(held.time) };
      addDrawn(
        { ...ofLive, id: heldId(channel), role: 'held', label: `${label}, held`, time },
        against
      );
    }
    const line = series.get(refId(channel));
    if (line !== undefined && against !== null) {
      const { time, recorded } = against.reference;
      addDrawn(
        { ...ofLive, id: line.id, role: 'reference', label: line.name, time },
        null,
        recorded
      );
    }
  });

  const line = series.get(REF_ID);
  const { referenceTime } = shown.frames;
  if (line?.pv && referenceTime !== null) {
    const { id, name: label, pv: channel } = line;
    const time = { at: iso(referenceTime) };
    addDrawn({ id, role: 'reference', parent: null, label, channel, time }, null);
  }
  return out;
}

function statisticsOf(
  { state, model, frames, recorded }: WaveformShown,
  curves: readonly WritableCurve[]
): ToolRecordStatistic[] {
  if (!state.stats) return [];
  const metrics = state.metrics.filter((metric) => metric.on);
  const frame = waveformStatFrame(state, model, frames);
  const rows = shownRows(evaluateMetrics(WAVEFORM_METRICS, frame, metrics));
  const live = curves.filter((c) => c.role === 'curve' && c.recorded === null);
  const ids = new Map(live.map((c) => [c.channel, c.id]));
  return [
    ...(recorded?.statistics ?? []),
    ...rows.flatMap((row) =>
      metrics.map((metric): ToolRecordStatistic => {
        const { value } = row.cells[metric.id];
        const finite = value !== null && Number.isFinite(value) ? value : null;
        return {
          curve: ids.get(row.id)!,
          metric: metric.label,
          text: cellText(metric, value, waveformUnitOf(model, metric.unit, row.id)),
          value: finite,
          basis: 'capture',
        };
      })
    ),
  ];
}

function rangeText(name: string, scale: WaveformAxisScale | undefined): string[] {
  const fixed = scale?.auto === false && (scale.min !== undefined || scale.max !== undefined);
  return [
    ...(fixed ? [`${name} range: ${scale.min ?? 'auto'} to ${scale.max ?? 'auto'}`] : []),
    ...(scale?.log === true ? [`${name} axis: logarithmic`] : []),
  ];
}

function summaryOf(shown: WaveformShown): string[] {
  const { state, model, frames, drawingsHidden } = shown;
  const ref = state.reference;
  const out: string[] = [];
  if (ref !== null) {
    const rolling = (seconds: number) => `rolling mean over ${seconds} s`;
    const text =
      ref.kind === 'pv'
        ? ref.pv
        : ref.kind === 'rolling'
          ? rolling(ref.seconds)
          : `snapshot of ${utcText(ref.time)}` +
            (ref.rolling === undefined ? '' : `, ${rolling(ref.rolling)}`);
    out.push(`Reference: ${text}, ${model.delta.on ? 'subtracted' : 'not subtracted'}`);
  }
  out.push(`X axis: ${renderedXSource(model, frames) === 'index' ? 'element' : state.xs}`);
  if (state.elems !== null) {
    const { first = 0, last } = state.elems;
    out.push(`Elements: ${first} to ${last ?? 'the last'}`);
  }
  if (state.avg > 1) out.push(`Average: ${state.avg} frames`);
  if (state.persist > 1) out.push(`Trails: ${state.persist - 1}`);
  out.push(...rangeText('X', state.xScale), ...rangeText('Y', state.yScale));
  if (model.unit2 !== null) out.push(...rangeText('Right Y', state.y2Scale));
  const hidden = Object.keys(state.hidden);
  if (hidden.length > 0) out.push(`Hidden: ${hidden.join(', ')}`);
  if (drawingsHidden && state.drawings.length > 0) out.push('Drawings: hidden');
  return out;
}

/** Waveform's part of the record, at most `maxBytes` of compact UTF-8 JSON. */
export function waveformPart(shown: WaveformShown, maxBytes: number): WaveformPart {
  const { mode, state, drawingsHidden } = shown;
  const curves = curvesOf(shown);
  const points = curves.reduce((n, { columns: c }) => n + (c?.y.length ?? 0), 0);
  const part: WaveformPart = {
    tool: {
      id: 'waveform',
      settingsVersion: WAVEFORM_SETTINGS_VERSION,
      settings: { ...waveformSettings(state, drawingsHidden) },
    },
    mode,
    summary: summaryOf(shown),
    channels: channelsOf(shown),
    curves: [],
    columns: {},
    statistics: statisticsOf(shown, curves),
    fits: [],
    stripCharts: state.stats && state.metrics.some((metric) => metric.strip),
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

/** The chart as it is, with its drawings unless hidden, as Export PNG gives it. */
export async function waveformPicture(
  chart: ChartImage,
  backgroundColor: string,
  drawingsHidden: boolean
): Promise<Blob> {
  const png = waveformPngSource(chart, drawingsHidden);
  const url = png.getDataURL({ type: 'png', pixelRatio: PIXEL_RATIO, backgroundColor });
  const image = await pngBlob(Promise.resolve(url));
  if (image === null) throw new Error(NO_PICTURE);
  return image;
}
