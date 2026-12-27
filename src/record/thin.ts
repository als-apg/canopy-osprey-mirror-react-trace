// The thinning of a record's curves to a byte budget. A record keeps a curve
// at points the tool drew, and this module decides which of them. It drops
// whole points only: a kept point has every column of its curve, with the
// values and the position it was drawn with.
//
// When all curves fit, all are kept as they came. Otherwise every curve is cut
// into buckets, as many as its number of points times one factor, the largest
// that fits the budget and the same for all curves. It keeps
//   - of each bucket the points with the smallest and the largest y, ref, lo
//     and hi, and of the curve with the subtraction switched,
//   - its first and last point,
//   - both sides of every edge of a gap in one of those curves.
// Where the budget cannot hold the edges of every gap, a gap between two kept
// values keeps one point without a value. So no line is ever drawn across a gap.

/** What a column of a curve holds; the names are the record's. */
export type ColumnUse = 'i' | 'x' | 't' | 'y' | 'ref' | 'sigma' | 'lo' | 'hi';

/** One curve at the points the tool drew. */
export interface DrawnCurve {
  /**
   * Columns of equal length. A value that is not finite, or null, is a gap.
   * Curves that share a column pass the same array.
   */
  columns: { y: ArrayLike<number | null> } & Partial<Record<ColumnUse, ArrayLike<number | null>>>;
  /** Whether `y` has the reference subtracted. */
  subtracted: boolean;
}

export interface ThinnedCurves {
  /** The record's `columns`. */
  columns: Record<string, (number | null)[]>;
  /** For each curve, in the order given, its `data` and the points it kept. */
  curves: { data: Partial<Record<ColumnUse, string>>; kept: number }[];
  /** The points dropped from all curves together. */
  dropped: number;
}

/** A curve prepared for the search. */
interface Source {
  length: number;
  columns: [ColumnUse, ArrayLike<number | null>][];
  /** What is drawn from the curve: each keeps its extremes and its gaps. */
  tracks: Float64Array[];
}

const DRAWN_USES = ['y', 'ref', 'lo', 'hi'] as const;

/**
 * The search for the factor doubles it from here until the budget is exceeded,
 * so that no text much longer than the budget is built, then halves the step.
 */
const FIRST_FACTOR = 2 ** -16;
const HALVINGS = 8;

const finite = (v: number | null): number | null => (v !== null && Number.isFinite(v) ? v : null);

function sourceOf({ columns, subtracted }: DrawnCurve): Source {
  const { length } = columns.y;
  const used = (Object.keys(columns) as ColumnUse[]).flatMap((use) => {
    const values = columns[use];
    return values === undefined ? [] : [[use, values] as [ColumnUse, ArrayLike<number | null>]];
  });
  if (used.some(([, values]) => values.length !== length)) {
    throw new Error('The columns of a curve must have equal length');
  }
  const track = (at: (k: number) => number | null) =>
    Float64Array.from({ length }, (_, k) => at(k) ?? NaN);
  const tracks = DRAWN_USES.flatMap((use) => {
    const values = columns[use];
    return values === undefined ? [] : [track((k) => values[k])];
  });
  if (columns.ref !== undefined) {
    const [y, ref] = tracks;
    tracks.push(track((k) => (subtracted ? y[k] + ref[k] : y[k] - ref[k])));
  }
  return { length, columns: used, tracks };
}

/** Mark the smallest and the largest value of each bucket. */
function markExtremes(track: Float64Array, buckets: number, keep: Uint8Array): void {
  for (let b = 0; b < buckets; b++) {
    const to = Math.floor(((b + 1) * track.length) / buckets);
    let min = -1;
    let max = -1;
    for (let k = Math.floor((b * track.length) / buckets); k < to; k++) {
      const v = track[k];
      if (!Number.isFinite(v)) continue;
      if (min < 0 || v < track[min]) min = k;
      if (max < 0 || v > track[max]) max = k;
    }
    if (min >= 0) keep[min] = keep[max] = 1;
  }
}

/** Mark both sides of every edge of every gap. */
function markEveryGap(track: Float64Array, keep: Uint8Array): void {
  for (let k = 1; k < track.length; k++) {
    if (Number.isFinite(track[k - 1]) !== Number.isFinite(track[k])) keep[k - 1] = keep[k] = 1;
  }
}

/**
 * Where two kept values have a gap between them and no kept point tells, mark
 * one of the points without a value: the first, or the last. True when a point
 * was marked.
 */
function markCrossedGaps(track: Float64Array, keep: Uint8Array, which: 'first' | 'last'): boolean {
  let marked = false;
  let value = false; // the last kept point has a value
  let gap = -1; // a dropped point without one, since then
  for (let k = 0; k < track.length; k++) {
    if (!Number.isFinite(track[k])) {
      if (keep[k]) value = false;
      else if (gap < 0 || which === 'last') gap = k;
    } else if (keep[k]) {
      if (value && gap >= 0) {
        keep[gap] = 1;
        marked = true;
      }
      value = true;
      gap = -1;
    }
  }
  return marked;
}

/** The points a curve keeps at `factor`, ascending; all of them at 1. */
function pointsAt(source: Source, factor: number, everyGap: boolean): number[] {
  if (factor === 1) return Array.from({ length: source.length }, (_, k) => k);
  const keep = new Uint8Array(source.length);
  if (source.length > 0) keep[0] = keep[source.length - 1] = 1;
  const buckets = Math.max(1, Math.floor(source.length * factor));
  for (const track of source.tracks) markExtremes(track, buckets, keep);
  if (everyGap) {
    for (const track of source.tracks) markEveryGap(track, keep);
  } else {
    // A point marked for one gap can carry a value next to another gap, so
    // repeat until none is crossed. Marking y's gaps at one end and the others'
    // at the other keeps that to a few points for each pair of kept values.
    let marked = true;
    while (marked) {
      marked = false;
      source.tracks.forEach((track, t) => {
        if (markCrossedGaps(track, keep, t === 0 ? 'first' : 'last')) marked = true;
      });
    }
  }
  const points: number[] = [];
  keep.forEach((kept, k) => {
    if (kept) points.push(k);
  });
  return points;
}

/** The parts of the record, with `points` as the points each curve keeps. */
function written(sources: readonly Source[], points: readonly number[][]): ThinnedCurves {
  const out: ThinnedCurves = { columns: {}, curves: [], dropped: 0 };
  // A column of a whole curve is written once for all whole curves that share it.
  const shared = new Map<ArrayLike<number | null>, string>();
  let next = 0;
  sources.forEach((source, c) => {
    const kept = points[c];
    const whole = kept.length === source.length;
    const data: Partial<Record<ColumnUse, string>> = {};
    for (const [use, values] of source.columns) {
      let id = whole ? shared.get(values) : undefined;
      if (id === undefined) {
        id = `c${next++}`;
        out.columns[id] = kept.map((k) => finite(values[k]));
        if (whole) shared.set(values, id);
      }
      data[use] = id;
    }
    out.curves.push({ data, kept: kept.length });
    out.dropped += source.length - kept.length;
  });
  return out;
}

/** The bytes of `columns` and of every `data`; the text is plain ASCII. */
function sizeOf({ columns, curves }: ThinnedCurves): number {
  return curves.reduce(
    (sum, { data }) => sum + JSON.stringify(data).length,
    JSON.stringify(columns).length
  );
}

/**
 * Thin `curves` until their columns and their `data` objects together take at
 * most `maxBytes` of compact JSON. The caller takes off everything else in the
 * record first, with every point counted as kept, since `kept` only gets
 * shorter. Null when not even the fewest points fit.
 */
export function thinCurves(curves: readonly DrawnCurve[], maxBytes: number): ThinnedCurves | null {
  const sources = curves.map(sourceOf);
  const fitting = (factor: number, everyGap: boolean): ThinnedCurves | null => {
    const out = written(
      sources,
      sources.map((source) => pointsAt(source, factor, everyGap))
    );
    return sizeOf(out) <= maxBytes ? out : null;
  };

  const all = fitting(1, true);
  if (all !== null) return all;
  for (const everyGap of [true, false]) {
    let best = fitting(0, everyGap);
    if (best === null) continue;
    let low = 0;
    let high = FIRST_FACTOR;
    while (high < 1) {
      const out = fitting(high, everyGap);
      if (out === null) break;
      [low, best] = [high, out];
      high *= 2;
    }
    for (let step = 0; step < HALVINGS; step++) {
      const factor = (low + high) / 2;
      const out = fitting(factor, everyGap);
      if (out === null) high = factor;
      else [low, best] = [factor, out];
    }
    return best;
  }
  return null;
}
