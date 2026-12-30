// The thinning of paired points to a byte budget. Curves that share their X
// and their time are one table, and a row of a table is kept or dropped whole,
// so an X, every Y and the time stay together.
//
// When all rows fit, all are kept as they came. Otherwise a table keeps
//   - its first and last row,
//   - the rows with the smallest and the largest X, and Y of every curve, both
//     of all rows and of those where the curve has a point,
//   - for every fitted line the row farthest above and farthest below it, in the
//     scales the line was fitted in,
//   - then rows evenly spaced in time until the budget is used: the first row
//     of each of a number of equal spans of time, as many spans as fit.
// The first three groups of all tables are taken off the budget first. The
// tables share the rest in proportion to their rows, and what a table does not
// need goes to the others.

import type { ThinnedCurves } from './thin';

type Cells = ArrayLike<number | null>;

/** One Y against its X. */
export interface PairedCurve {
  /**
   * Columns of equal length, the oldest row first. A value that is not finite,
   * or null, is missing. Curves of one table pass the same `x` and `t` arrays.
   */
  columns: { x: Cells; t: Cells; y: Cells };
  /**
   * The fitted line `y = slope * x + intercept`, or null without one. For an
   * axis in `log` the line is in the log10 of its values.
   */
  fit: { slope: number; intercept: number; log?: { x?: boolean; y?: boolean } } | null;
}

interface Table {
  x: Cells;
  t: Cells;
  curves: PairedCurve[];
  /** The rows kept: at first those that always stay. */
  keep: Uint8Array;
  /** The bytes each row adds, with a comma after every value. */
  rowBytes: Float64Array;
}

/** Equal spans of time tried at most; a day in this many is below 0.1 us. */
const MAX_SPANS = 2 ** 40;

const finite = (v: number | null): number | null => (v !== null && Number.isFinite(v) ? v : null);

/** `v` in the scale of an axis: log10 on a log one, null where the axis cannot draw it. */
function inScale(v: number | null, log: boolean | undefined): number | null {
  const known = finite(v);
  return known === null || log !== true ? known : known > 0 ? Math.log10(known) : null;
}

/** Mark the rows with the smallest and the largest value. */
function markExtremes(keep: Uint8Array, at: (k: number) => number | null): void {
  let min = Infinity;
  let max = -Infinity;
  let minRow = -1;
  let maxRow = -1;
  for (let k = 0; k < keep.length; k++) {
    const v = finite(at(k));
    if (v === null) continue;
    if (v < min) [min, minRow] = [v, k];
    if (v > max) [max, maxRow] = [v, k];
  }
  if (minRow >= 0) keep[minRow] = keep[maxRow] = 1;
}

/** The tables of the curves, in the order they first appear. */
function tablesOf(curves: readonly PairedCurve[]): Table[] {
  const tables: Table[] = [];
  for (const curve of curves) {
    const { x, t, y } = curve.columns;
    if (x.length !== t.length || x.length !== y.length) {
      throw new Error('The columns of a curve must have equal length');
    }
    const table = tables.find((other) => other.x === x && other.t === t);
    if (table) table.curves.push(curve);
    else {
      const { length } = x;
      const [keep, rowBytes] = [new Uint8Array(length), new Float64Array(length)];
      tables.push({ x, t, curves: [curve], keep, rowBytes });
    }
  }
  for (const { x, t, curves: ys, keep, rowBytes } of tables) {
    for (const cells of [x, t, ...ys.map((curve) => curve.columns.y)]) {
      for (let k = 0; k < rowBytes.length; k++) rowBytes[k] += `${finite(cells[k])},`.length;
    }
    if (keep.length > 0) keep[0] = keep[keep.length - 1] = 1;
    markExtremes(keep, (k) => x[k]);
    for (const { columns, fit } of ys) {
      const { y } = columns;
      const paired = (k: number) => finite(x[k]) !== null && finite(y[k]) !== null;
      markExtremes(keep, (k) => y[k]);
      markExtremes(keep, (k) => (paired(k) ? x[k] : null));
      markExtremes(keep, (k) => (paired(k) ? y[k] : null));
      if (fit !== null) {
        const { slope, intercept, log } = fit;
        markExtremes(keep, (k) => {
          const [u, v] = [inScale(x[k], log?.x), inScale(y[k], log?.y)];
          return u === null || v === null ? null : v - (intercept + slope * u);
        });
      }
    }
  }
  return tables;
}

/** The bytes of the rows in `keep`. */
const bytesOf = ({ rowBytes }: Table, keep: Uint8Array): number =>
  rowBytes.reduce((sum, bytes, k) => (keep[k] ? sum + bytes : sum), 0);

/** The rows that always stay, and the first row in each of `spans` equal spans of time. */
function withSpans({ t, keep }: Table, spans: number): Uint8Array {
  const out = keep.slice();
  const start = t[0] ?? NaN;
  const length = (t[t.length - 1] ?? NaN) - start;
  let last = -1;
  for (let k = 0; k < out.length; k++) {
    const span = Math.floor((((t[k] ?? NaN) - start) / length) * spans);
    if (span > last) {
      out[k] = 1;
      last = span;
    }
  }
  return out;
}

/** The rows a table keeps within `maxBytes`, which hold those that always stay. */
function fill(table: Table, maxBytes: number): Uint8Array {
  const all = new Uint8Array(table.keep.length).fill(1);
  if (bytesOf(table, all) <= maxBytes) return all;
  let best = table.keep;
  const fits = (spans: number): boolean => {
    const keep = withSpans(table, spans);
    if (bytesOf(table, keep) > maxBytes) return false;
    best = keep;
    return true;
  };
  let low = 0;
  let high = 1;
  while (high < MAX_SPANS && fits(high)) [low, high] = [high, 2 * high];
  while (high - low > 1) {
    const spans = Math.floor((low + high) / 2);
    if (fits(spans)) low = spans;
    else high = spans;
  }
  return best;
}

/** The parts of the record, with the rows each table keeps. */
function written(curves: readonly PairedCurve[], tables: readonly Table[]): ThinnedCurves {
  const out: ThinnedCurves = { columns: {}, curves: [], dropped: 0 };
  let next = 0;
  const data = new Map<PairedCurve, ThinnedCurves['curves'][number]>();
  for (const { x, t, curves: ys, keep } of tables) {
    const write = (cells: Cells): string => {
      const id = `c${next++}`;
      const column: (number | null)[] = [];
      for (let k = 0; k < keep.length; k++) if (keep[k]) column.push(finite(cells[k]));
      out.columns[id] = column;
      return id;
    };
    const shared = { x: write(x), t: write(t) };
    for (const curve of ys) {
      const y = write(curve.columns.y);
      const kept = out.columns[y].length;
      data.set(curve, { data: { ...shared, y }, kept });
      out.dropped += keep.length - kept;
    }
  }
  out.curves = curves.map((curve) => data.get(curve)!);
  return out;
}

/** The bytes of `columns` and of every `data` without the rows; the text is plain ASCII. */
function bytesWithoutRows(curves: readonly PairedCurve[], tables: readonly Table[]): number {
  const empty = written(
    curves,
    tables.map((table) => ({ ...table, keep: new Uint8Array(0) }))
  );
  // A column with rows has no comma after its last value.
  const commas = tables.reduce(
    (sum, { keep, curves: ys }) => (keep.length > 0 ? sum + 2 + ys.length : sum),
    0
  );
  return empty.curves.reduce(
    (sum, { data }) => sum + JSON.stringify(data).length,
    JSON.stringify(empty.columns).length - commas
  );
}

/**
 * Thin paired `curves` until their columns and their `data` objects together
 * take at most `maxBytes` of compact JSON. The caller takes off everything else
 * in the record first, with every point counted as kept. Null when not even the
 * rows that always stay fit.
 */
export function samplePairs(
  curves: readonly PairedCurve[],
  maxBytes: number
): ThinnedCurves | null {
  const tables = tablesOf(curves);
  let left = maxBytes - bytesWithoutRows(curves, tables);
  for (const table of tables) left -= bytesOf(table, table.keep);
  if (left < 0) return null;

  // The table that needs the least for each of its rows comes first, so that
  // what it leaves goes to those that need more.
  const need = ({ keep, rowBytes }: Table) =>
    rowBytes.reduce((sum, bytes, k) => (keep[k] ? sum : sum + bytes), 0) / keep.length;
  const order = tables
    .filter(({ keep }) => keep.length > 0)
    .map((table) => ({ table, need: need(table) }))
    .sort((a, b) => a.need - b.need);
  let rows = order.reduce((sum, { table }) => sum + table.keep.length, 0);
  for (const { table } of order) {
    const always = bytesOf(table, table.keep);
    const share = (left * table.keep.length) / rows;
    rows -= table.keep.length;
    table.keep = fill(table, always + share);
    left -= bytesOf(table, table.keep) - always;
  }
  return written(curves, tables);
}
