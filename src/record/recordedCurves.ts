// The recorded curves of a view that was opened from a record: a list of its
// own beside the tool's live curves, the same for every tool. A recorded and a
// live curve of one channel therefore stand side by side.
//
// A recorded view gets every curve of the record. A live view gets the frozen
// shots and the curves that were recorded before; its other curves run live
// again. Both get the snapshots the curves were compared with, because a live
// curve is compared with them again.
//
// Each curve and each reference says in which record it was first logged. The
// list goes back into a record as it is, together with the live curves, through
// `writeCurves`.

import { thinCurves, type ColumnUse, type DrawnCurve } from './thin';
import type {
  ToolRecord,
  ToolRecordCounts,
  ToolRecordCurve,
  ToolRecordCurveData,
  ToolRecordProvenance,
  ToolRecordReference,
  ToolRecordTime,
} from './types';

/** A curve with its points, ready to be written into a record. */
export interface WritableCurve extends Omit<ToolRecordCurve, 'counts' | 'data'> {
  /** Without `kept`, which writing decides. */
  counts: Omit<ToolRecordCounts, 'kept'>;
  /** The points as drawn; `null` without data. Curves that share a column hold the same array. */
  columns: DrawnCurve['columns'] | null;
}

/** A curve that came from a record. Its label states the time of its data. */
export interface RecordedCurve extends WritableCurve {
  recorded: ToolRecordProvenance;
}

/** A snapshot that came from a record, at the elements the record holds of it. */
export interface RecordedSnapshot {
  /** The channel whose curves were compared with it. */
  channel: string;
  /** Its time, its full `length` and where it is from. */
  reference: ToolRecordReference & { recorded: ToolRecordProvenance };
  /** The elements, ascending. */
  i: number[];
  /** Its value at each element; `null` where it has a gap. */
  ref: (number | null)[];
  /** Its spread at each element; `null` when it has none. */
  sigma: (number | null)[] | null;
}

export interface RecordedView {
  /** In the order of the record, with their ids, which `statistics` and `fits` name. */
  curves: RecordedCurve[];
  /** Every snapshot in the record; the tool's settings say which one the view uses. */
  snapshots: RecordedSnapshot[];
}

/** `2026-12-21 17:02:29`, or with ` to ` and the end, whose date is left out when it is the same. */
function timeText(time: ToolRecordTime): string {
  const day = (instant: string) => instant.slice(0, 10);
  const clock = (instant: string) => instant.slice(11, 19);
  if ('at' in time) return `${day(time.at)} ${clock(time.at)}`;
  const { from, to } = time;
  const end = day(from) === day(to) ? clock(to) : `${day(to)} ${clock(to)}`;
  return `${day(from)} ${clock(from)} to ${end}`;
}

/** The label with the time of the data, once however often the curve is logged. */
function labelWithTime(label: string, time: ToolRecordTime | null): string {
  if (time === null) return label;
  const text = timeText(time);
  return label.includes(text) ? label : `${label}, ${text} UTC`;
}

function columnsOf(record: ToolRecord, data: ToolRecordCurveData): DrawnCurve['columns'] {
  const uses = Object.entries(data) as [ColumnUse, string][];
  const columns = Object.fromEntries(uses.map(([use, id]) => [use, record.columns[id]]));
  return { ...columns, y: record.columns[data.y] };
}

/** The ids of the curves a live view gets. A trail or a line comes only with its curve. */
function idsForLive(curves: readonly ToolRecordCurve[]): Set<string> {
  const own = curves.filter((c) => c.parent === null && c.recorded !== null);
  const ids = new Set(own.map((c) => c.id));
  for (const { id, role, parent, recorded } of curves) {
    if (role === 'held' || (recorded !== null && parent !== null && ids.has(parent))) ids.add(id);
  }
  return ids;
}

function snapshotsOf(record: ToolRecord, here: ToolRecordProvenance): RecordedSnapshot[] {
  interface Point {
    ref: number | null;
    sigma: number | null;
  }
  const found = new Map<
    string,
    Pick<RecordedSnapshot, 'channel' | 'reference'> & {
      points: Map<number, Point>;
      spread: boolean;
    }
  >();
  const curves = new Map(record.curves.map((c) => [c.id, c]));

  for (const curve of record.curves) {
    const { channel, data, role, subtracted } = curve;
    // A snapshot drawn as a line of its own is stated by the curve it belongs to.
    const line = role === 'reference';
    const reference = line ? curves.get(curve.parent ?? '')?.reference : curve.reference;
    const values = line ? data?.y : data?.ref;
    if (reference?.kind !== 'snapshot' || channel === null) continue;
    if (data?.i === undefined || values === undefined) continue;

    const recorded = reference.recorded ?? here;
    const key = JSON.stringify([channel, reference.time, recorded]);
    const snapshot = found.get(key) ?? {
      channel,
      reference: { ...reference, recorded },
      points: new Map<number, Point>(),
      spread: false,
    };
    found.set(key, snapshot);

    // Without a value the snapshot has a gap there. Only a whole curve beside a
    // snapshot from an earlier record has points at elements it does not hold.
    const gaps = line || subtracted || (curve.recorded ?? here).source === recorded.source;
    const sigma = data.sigma === undefined ? null : record.columns[data.sigma];
    if (sigma !== null) snapshot.spread = true;
    const ref = record.columns[values];
    record.columns[data.i].forEach((element, k) => {
      if (element === null || (ref[k] === null && !gaps)) return;
      const known = snapshot.points.get(element);
      snapshot.points.set(element, {
        ref: known?.ref ?? ref[k],
        sigma: known?.sigma ?? sigma?.[k] ?? null,
      });
    });
  }

  return [...found.values()].map(({ channel, reference, points, spread }) => {
    const sorted = [...points].sort(([a], [b]) => a - b);
    return {
      channel,
      reference,
      i: sorted.map(([element]) => element),
      ref: sorted.map(([, point]) => point.ref),
      sigma: spread ? sorted.map(([, point]) => point.sigma) : null,
    };
  });
}

/** What a view opened from `record`, the one the host calls `source`, gets of it. */
export function recordedCurves(
  record: ToolRecord,
  source: string,
  show: 'live' | 'recorded'
): RecordedView {
  const { target, valueSource, capturedAt } = record;
  const here: ToolRecordProvenance = { source, target, valueSource, capturedAt };
  const ids = show === 'live' ? idsForLive(record.curves) : new Set(record.curves.map((c) => c.id));

  const curves = record.curves
    .filter((c) => ids.has(c.id))
    .map(({ data, counts, ...curve }): RecordedCurve => ({
      ...curve,
      parent: curve.parent !== null && ids.has(curve.parent) ? curve.parent : null,
      label: labelWithTime(curve.label, curve.time),
      counts: { source: counts.source, drawn: counts.drawn },
      reference: curve.reference && {
        ...curve.reference,
        recorded: curve.reference.recorded ?? here,
      },
      recorded: curve.recorded ?? here,
      columns: data && columnsOf(record, data),
    }));
  return { curves, snapshots: snapshotsOf(record, here) };
}

/** `name` as the id of a new curve, with a number when one of `curves` has it. */
export function freeCurveId(name: string, curves: readonly { id: string }[]): string {
  const taken = new Set(curves.map((c) => c.id));
  let id = name;
  for (let n = 2; taken.has(id); n++) id = `${name}-${n}`;
  return id;
}

export interface WrittenCurves {
  /** The record's `curves` and `columns`. */
  curves: ToolRecordCurve[];
  columns: ToolRecord['columns'];
  /** The points dropped to fit, all curves together. */
  dropped: number;
}

/**
 * Write a view's curves, recorded and live, into a record. `curves` and
 * `columns` together take at most `maxBytes` of compact UTF-8 JSON. All curves
 * are thinned alike, a recorded one again. Null when not even the fewest points
 * fit.
 */
export function writeCurves(
  curves: readonly WritableCurve[],
  maxBytes: number
): WrittenCurves | null {
  const written = curves.map(({ columns, counts, ...curve }): ToolRecordCurve => ({
    ...curve,
    counts: { ...counts, kept: columns?.y.length ?? 0 },
    data: null,
  }));
  const drawn = curves.flatMap(({ columns, subtracted }, n) =>
    columns === null ? [] : [{ n, columns, subtracted }]
  );
  // Thinning counts every `data` and the columns; each `data` is a `null` here.
  const rest =
    new TextEncoder().encode(JSON.stringify(written)).length - 'null'.length * drawn.length;
  const thinned = thinCurves(drawn, maxBytes - rest);
  if (thinned === null) return null;
  drawn.forEach(({ n }, k) => {
    const { data, kept } = thinned.curves[k];
    written[n].counts.kept = kept;
    written[n].data = data as ToolRecordCurveData;
  });
  return { curves: written, columns: thinned.columns, dropped: thinned.dropped };
}
