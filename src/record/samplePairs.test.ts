// Thinning paired points: the byte budget, whole rows, the rows that always
// survive, the spread of the rest, and the budget several tables share.

import { describe, expect, it } from 'vitest';
import { samplePairs, type PairedCurve } from './samplePairs';
import type { ThinnedCurves } from './thin';

const START = 1_700_000_000_000;

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** What the sample adds to a record: every column and every `data`. */
const written = (out: ThinnedCurves) =>
  bytes(out.columns) + out.curves.reduce((sum, c) => sum + bytes(c.data), 0);

/** Repeatable noise, about normal with a standard deviation of 1. */
function noise(seed: number): () => number {
  let state = seed;
  const uniform = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  return () => Array.from({ length: 12 }, uniform).reduce((a, b) => a + b, -6);
}

const slopeOf = (n: number) => 3 + n;

/** The curves of one table: noisy lines over a noisy X, one row a second. */
function table(rows: number, ys: number, seed = 1): PairedCurve[] {
  const next = noise(seed);
  const x = Array.from({ length: rows }, () => 10 + 2 * next());
  const t = Array.from({ length: rows }, (_, k) => START + 1000 * k);
  return Array.from({ length: ys }, (_, n) => ({
    columns: { x, t, y: x.map((v) => slopeOf(n) * v - 5 + next()) },
    fit: { slope: slopeOf(n), intercept: -5 },
  }));
}

function sample(curves: readonly PairedCurve[], maxBytes: number): ThinnedCurves {
  const out = samplePairs(curves, maxBytes);
  if (out === null) throw new Error('the budget holds no curves');
  return out;
}

const values = (out: ThinnedCurves, curve: number, use: 'x' | 't' | 'y') =>
  out.columns[out.curves[curve].data[use]!];

const numbers = (cells: ArrayLike<number | null>) =>
  Array.from(cells).filter((v): v is number => v !== null && Number.isFinite(v));

const range = (cells: ArrayLike<number | null>) => {
  const all = numbers(cells);
  return [Math.min(...all), Math.max(...all)];
};

function deviation(cells: ArrayLike<number | null>): number {
  const all = numbers(cells);
  const mean = all.reduce((a, b) => a + b, 0) / all.length;
  return Math.sqrt(all.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (all.length - 1));
}

/** Every kept row of a curve is a row of the full data, in the same order. */
function expectWholeRows(out: ThinnedCurves, curve: number, full: PairedCurve): void {
  const { x, t, y } = full.columns;
  const cell = (v: number | null) => (v !== null && Number.isFinite(v) ? v : null);
  let from = 0;
  values(out, curve, 't').forEach((time, k) => {
    const row = Array.from(t).indexOf(time, from);
    expect(row).toBeGreaterThanOrEqual(from);
    expect(values(out, curve, 'x')[k]).toBe(cell(x[row]));
    expect(values(out, curve, 'y')[k]).toBe(cell(y[row]));
    from = row + 1;
  });
}

describe('the budget', () => {
  it('keeps every row when all fit, to the byte', () => {
    const curves = table(500, 2);
    const all = sample(curves, 1e9);
    expect(all.dropped).toBe(0);
    expect(all.curves.map((c) => c.kept)).toEqual([500, 500]);
    expect(values(all, 1, 'y')).toEqual(curves[1].columns.y);
    expect(sample(curves, written(all))).toEqual(all);
    expect(sample(curves, written(all) - 1).dropped).toBeGreaterThan(0);
  });

  it.each([5_000, 40_000, 300_000])('holds and is used, one table in %i bytes', (maxBytes) => {
    const out = sample(table(10_000, 8), maxBytes);
    expect(written(out)).toBeLessThanOrEqual(maxBytes);
    // A row of ten columns takes less than 250 bytes.
    expect(written(out)).toBeGreaterThan(maxBytes - 500);
  });

  it('holds for two tables, shared in proportion to their rows', () => {
    const curves = [...table(8000, 2), ...table(2000, 2, 7)];
    const out = sample(curves, 100_000);
    expect(written(out)).toBeLessThanOrEqual(100_000);
    expect(written(out)).toBeGreaterThan(99_000);
    const [large, , small] = out.curves.map((c) => c.kept);
    expect(large / small).toBeGreaterThan(3.7);
    expect(large / small).toBeLessThan(4.3);
  });

  it.each([
    ['first', false],
    ['last', true],
  ])('gives what a table does not need to the other, with the narrow one %s', (_, last) => {
    const narrow = table(1000, 1);
    const wide = table(1000, 8, 7);
    const all = written(sample(narrow, 1e9));
    const out = sample(last ? [...wide, ...narrow] : [...narrow, ...wide], 3 * all);
    expect(out.curves[last ? 8 : 0].kept).toBe(1000);
    expect(written(out)).toBeLessThanOrEqual(3 * all);
    expect(written(out)).toBeGreaterThan(0.99 * 3 * all);
  });

  it('keeps the ranges of a short table beside a long one', () => {
    const curves = [...table(10_000, 1), ...table(40, 1, 7)];
    const out = sample(curves, 6000);
    expect(range(values(out, 1, 'x'))).toEqual(range(curves[1].columns.x));
    expect(range(values(out, 1, 'y'))).toEqual(range(curves[1].columns.y));
  });

  it('is null when not even the rows that always stay fit', () => {
    expect(samplePairs(table(1000, 2), 200)).toBeNull();
  });

  it('counts the dropped points of every curve', () => {
    const out = sample(table(1000, 3), 20_000);
    expect(out.dropped).toBe(3 * (1000 - out.curves[0].kept));
  });

  it('writes the X and the time of a table once', () => {
    const out = sample([...table(1000, 3), ...table(1000, 1, 7)], 20_000);
    expect(Object.keys(out.columns)).toHaveLength(5 + 3);
    expect(new Set(out.curves.map((c) => c.data.x)).size).toBe(2);
    expect(new Set(out.curves.map((c) => c.data.t)).size).toBe(2);
  });

  it('keeps a table without rows', () => {
    const out = sample([...table(0, 2), ...table(1000, 1)], 5000);
    expect(out.curves.slice(0, 2).map((c) => c.kept)).toEqual([0, 0]);
    expect(values(out, 0, 'x')).toEqual([]);
    expect(out.curves[2].kept).toBeGreaterThan(0);
    expect(written(out)).toBeLessThanOrEqual(5000);
    expect(samplePairs([], 2)).toEqual({ columns: {}, curves: [], dropped: 0 });
  });
});

describe('the kept rows', () => {
  it('are whole rows, in order, with the first and the last', () => {
    const curves = table(5000, 3);
    const out = sample(curves, 30_000);
    curves.forEach((curve, n) => expectWholeRows(out, n, curve));
    const t = values(out, 0, 't');
    expect([t[0], t[t.length - 1]]).toEqual([START, START + 4_999_000]);
  });

  it('have the one farthest from a line on log axes, measured there', () => {
    const next = noise(3);
    const x = Array.from({ length: 5000 }, (_, k) => 10 ** ((k % 500) / 250));
    const y = x.map((v) => 10 * v ** 2 * (1 + 0.05 * next()));
    // Far below the line on the axes, near it in the values themselves.
    const row = x.findIndex((v) => v > 10) + 500;
    y[row] = 30;
    const t = x.map((_, k) => START + 1000 * k);
    const log = { x: true, y: true };
    const out = sample([{ columns: { x, t, y }, fit: { slope: 2, intercept: 1, log } }], 2000);
    expect(out.curves[0].kept).toBeLessThan(100);
    expect(values(out, 0, 't')).toContain(t[row]);
  });

  it('leave the ranges of X and of every Y unchanged', () => {
    const curves = table(10_000, 8);
    const out = sample(curves, 12_000);
    expect(range(values(out, 0, 'x'))).toEqual(range(curves[0].columns.x));
    curves.forEach((curve, n) =>
      expect(range(values(out, n, 'y'))).toEqual(range(curve.columns.y))
    );
  });

  it.each([12, -12])('hold an outlier at %i from the line, inside both ranges', (off) => {
    const [curve] = table(10_000, 1);
    const { x } = curve.columns;
    const row = Array.from(x).findIndex((v, k) => k > 5000 && Math.abs(v! - 10) < 0.01);
    const y = Array.from(curve.columns.y);
    y[row] = slopeOf(0) * x[row]! - 5 + off;
    const full = { ...curve, columns: { ...curve.columns, y } };
    const [low, high] = range(y);
    expect(y[row]).toBeGreaterThan(low);
    expect(y[row]).toBeLessThan(high);
    expect(values(sample([full], 2000), 0, 'y')).toContain(y[row]);
  });

  it('leave the range of the points of a curve unchanged where other values lack a partner', () => {
    const [curve] = table(5000, 1);
    const x = Array.from(curve.columns.x);
    // Unrelated to X, so that no row has the extremes of both.
    const y = Array.from(table(5000, 1, 7)[0].columns.x);
    [x[1000], y[1000]] = [100, null];
    [x[2000], y[2000]] = [null, 900];
    const full = { columns: { ...curve.columns, x, y }, fit: null };
    const points = (xs: ArrayLike<number | null>, ys: ArrayLike<number | null>) => {
      const rows = Array.from(xs, (v, k) => [v, ys[k]]).filter((p) => !p.includes(null));
      return [range(rows.map((p) => p[0])), range(rows.map((p) => p[1]))];
    };
    const out = sample([full], 3000);
    expect(points(values(out, 0, 'x'), values(out, 0, 'y'))).toEqual(points(x, y));
    expect(range(values(out, 0, 'x'))).toEqual(range(x));
    expect(range(values(out, 0, 'y'))).toEqual(range(y));
  });

  it('keep the spread of the data in a large sample', () => {
    const curves = table(10_000, 4);
    const out = sample(curves, 150_000);
    expect(out.curves[0].kept).toBeLessThan(2000);
    const closeTo = (kept: ArrayLike<number | null>, full: ArrayLike<number | null>) =>
      expect(Math.abs(deviation(kept) / deviation(full) - 1)).toBeLessThan(0.05);
    closeTo(values(out, 0, 'x'), curves[0].columns.x);
    curves.forEach((curve, n) => closeTo(values(out, n, 'y'), curve.columns.y));
  });

  it('are spread evenly in time, not by the number of rows', () => {
    const [curve] = table(4000, 1);
    // Half the rows fall in the first tenth of the time.
    const t = Array.from({ length: 4000 }, (_, k) =>
      k < 2000 ? START + 100 * k : START + 200_000 + 900 * (k - 2000)
    );
    const out = sample([{ ...curve, columns: { ...curve.columns, t } }], 20_000);
    const early = values(out, 0, 't').filter((v) => v! < START + 200_000).length;
    expect(early / out.curves[0].kept).toBeGreaterThan(0.07);
    expect(early / out.curves[0].kept).toBeLessThan(0.15);
  });

  it('stay rows where a Y is missing, which is written as null', () => {
    const [full, gappy] = table(4000, 2);
    const y = Array.from(gappy.columns.y, (v, k) => (k % 2 === 0 ? v : k % 4 === 1 ? null : NaN));
    const curves = [full, { ...gappy, columns: { ...gappy.columns, y } }];
    const out = sample(curves, 30_000);
    expect(out.curves[1].kept).toBe(out.curves[0].kept);
    curves.forEach((curve, n) => expectWholeRows(out, n, curve));
    const missing = values(out, 1, 'y').filter((v) => v === null).length;
    expect(missing).toBeGreaterThan(out.curves[1].kept / 4);
    expect(values(out, 0, 'y')).not.toContain(null);
  });

  it('are the same for the same input', () => {
    const run = () => samplePairs([...table(5000, 3), ...table(900, 1, 7)], 40_000);
    expect(run()).toEqual(run());
  });

  it('need no fit and no spread in time', () => {
    const [curve] = table(1000, 1);
    const still = { columns: { ...curve.columns, t: Array(1000).fill(START) }, fit: null };
    const out = sample([still], 3000);
    expect(range(values(out, 0, 'y'))).toEqual(range(curve.columns.y));
    expect(written(out)).toBeLessThanOrEqual(3000);
  });
});

it('refuses columns of unequal length', () => {
  const [curve] = table(10, 1);
  expect(() => samplePairs([{ ...curve, columns: { ...curve.columns, y: [1] } }], 1e6)).toThrow(
    'equal length'
  );
});
