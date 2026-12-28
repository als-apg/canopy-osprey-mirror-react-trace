// Thinning a record's curves: the byte budget, what a kept point is, the
// samples that survive, the gaps, and the factor all curves share.

import { describe, expect, it } from 'vitest';
import { thinCurves, type ColumnUse, type DrawnCurve, type ThinnedCurves } from './thin';

const N = 4096;

const column = (n: number, at: (i: number) => number): Float64Array =>
  Float64Array.from({ length: n }, (_, i) => at(i));

const ripple = (i: number) => Math.sin(i / 97) + 0.01 * Math.sin(i * 1.7);

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** What the thinned curves add to a record: every column and every `data`. */
const written = (out: ThinnedCurves) =>
  bytes(out.columns) + out.curves.reduce((sum, c) => sum + bytes(c.data), 0);

function thin(curves: readonly DrawnCurve[], maxBytes: number): ThinnedCurves {
  const out = thinCurves(curves, maxBytes);
  if (out === null) throw new Error('the budget holds no curves');
  return out;
}

/** One curve's column by its use. */
function values(out: ThinnedCurves, curve: number, use: ColumnUse): (number | null)[] {
  const id = out.curves[curve].data[use];
  if (id === undefined) throw new Error(`curve ${curve} has no column for ${use}`);
  return out.columns[id];
}

/** A curve with every column, each value unlike any other of its column. */
function fullCurve(n = N): DrawnCurve {
  const y = column(n, ripple);
  const ref = column(n, (i) => Math.cos(i / 61));
  return {
    subtracted: true,
    columns: {
      i: column(n, (i) => 2 * i + 1),
      x: column(n, (i) => 2 * i),
      t: column(n, (i) => 1_700_000_000_000 + i),
      y,
      ref,
      sigma: column(n, (i) => 0.1 + i / 1e6),
      lo: column(n, (i) => ref[i] - 0.3),
      hi: column(n, (i) => ref[i] + 0.3),
    },
  };
}

/** The runs of finite values, as the positions of their first and last point. */
function runs(x: readonly (number | null)[], y: readonly (number | null)[]): number[][] {
  const out: number[][] = [];
  y.forEach((v, k) => {
    if (v === null) return;
    if (k === 0 || y[k - 1] === null) out.push([x[k]!, x[k]!]);
    else out[out.length - 1][1] = x[k]!;
  });
  return out;
}

describe('curves that fit', () => {
  it('are kept as they came', () => {
    const curve = fullCurve(50);
    const out = thin([curve], 1e6);
    expect(out.curves[0].kept).toBe(50);
    expect(out.dropped).toBe(0);
    for (const use of Object.keys(curve.columns) as ColumnUse[]) {
      expect(values(out, 0, use)).toEqual(Array.from(curve.columns[use]!));
    }
  });

  it('are kept whole at exactly their own size', () => {
    const curves = [fullCurve(300), fullCurve(20)];
    const size = written(thin(curves, 1e6));
    expect(thin(curves, size).dropped).toBe(0);
    expect(thin(curves, size - 1).dropped).toBeGreaterThan(0);
  });

  it('write a column they share once', () => {
    const x = column(100, (i) => i / 3);
    const curves: DrawnCurve[] = [
      { subtracted: false, columns: { x, y: column(100, ripple) } },
      { subtracted: false, columns: { x, y: column(100, (i) => -ripple(i)) } },
    ];
    const out = thin(curves, 1e6);
    expect(out.curves[0].data.x).toBe(out.curves[1].data.x);
    expect(Object.keys(out.columns)).toHaveLength(3);
  });

  it('write a value that is not finite as null', () => {
    const out = thin([{ subtracted: false, columns: { y: [1, NaN, Infinity, null, 2] } }], 1e6);
    expect(values(out, 0, 'y')).toEqual([1, null, null, null, 2]);
  });

  it('may have no points, or be none', () => {
    const empty = thin([{ subtracted: false, columns: { y: [] } }], 100);
    expect(empty.curves[0].kept).toBe(0);
    expect(values(empty, 0, 'y')).toEqual([]);
    expect(thin([], 10)).toEqual({ columns: {}, curves: [], dropped: 0 });
  });
});

describe('the budget', () => {
  const x = column(N, (i) => i / 7);
  const sets: [string, DrawnCurve[]][] = [
    ['one full curve', [fullCurve()]],
    ['curves of unlike length', [fullCurve(), fullCurve(700), fullCurve(3)]],
    [
      'twelve curves that share a column',
      Array.from({ length: 12 }, (_, c) => ({
        subtracted: false,
        columns: { x, y: column(N, (i) => ripple(i + 50 * c)) },
      })),
    ],
    [
      'a gap at every second point',
      [{ subtracted: false, columns: { x, y: column(N, (i) => (i % 2 ? NaN : ripple(i))) } }],
    ],
  ];

  it.each(sets)('is never exceeded and is used: %s', (_name, curves) => {
    const whole = written(thin(curves, 1e9));
    for (const share of [0.99, 0.6, 0.3, 0.1]) {
      const maxBytes = Math.floor(whole * share);
      const size = written(thin(curves, maxBytes));
      expect(size).toBeLessThanOrEqual(maxBytes);
      expect(size).toBeGreaterThan(0.7 * maxBytes);
    }
  });

  it('that cannot hold the fewest points gives nothing', () => {
    expect(thinCurves([fullCurve()], 200)).toBeNull();
    expect(thinCurves([fullCurve()], -1)).toBeNull();
  });

  it('gives the same points for the same input', () => {
    expect(thin([fullCurve()], 50_000)).toEqual(thin([fullCurve()], 50_000));
  });
});

describe('a kept point', () => {
  const curve = fullCurve();
  const out = thin([curve], 60_000);

  it('is a drawn point with all its columns', () => {
    const at = values(out, 0, 'i').map((i) => (i! - 1) / 2);
    expect(at.length).toBeLessThan(N);
    expect(at).toEqual([...new Set(at)].sort((a, b) => a - b));
    for (const use of Object.keys(curve.columns) as ColumnUse[]) {
      expect(values(out, 0, use)).toEqual(at.map((k) => curve.columns[use]![k]));
    }
  });

  it('is counted', () => {
    const { kept } = out.curves[0];
    expect(values(out, 0, 'y')).toHaveLength(kept);
    expect(out.dropped).toBe(N - kept);
  });

  it('can be the first or the last one', () => {
    const x = values(out, 0, 'x');
    expect(x[0]).toBe(0);
    expect(x[x.length - 1]).toBe(2 * (N - 1));
  });
});

describe('a spike of one sample survives', () => {
  const at = 2345;
  const spiked = (value: number) => column(N, (i) => (i === at ? value : ripple(i)));
  const x = column(N, (i) => i);
  const TIGHT = 8_000;

  it.each([9, -9])('in the curve (%d)', (spike) => {
    const out = thin([{ subtracted: false, columns: { x, y: spiked(spike) } }], TIGHT);
    expect(values(out, 0, 'y')[values(out, 0, 'x').indexOf(at)]).toBe(spike);
  });

  it.each(['ref', 'lo', 'hi'] as const)('in %s', (use) => {
    const out = thin(
      [{ subtracted: false, columns: { x, y: column(N, ripple), [use]: spiked(9) } }],
      TIGHT
    );
    expect(values(out, 0, use)[values(out, 0, 'x').indexOf(at)]).toBe(9);
  });

  // y and ref each stay inside their own range at the spike; only the curve
  // with the subtraction switched leaves it.
  it.each([
    [true, 1, 1],
    [false, 1, -1],
  ])('in the switched curve (subtracted: %s)', (subtracted, yAt, refAt) => {
    const wave = (i: number) => Math.sin(i / 5);
    const y = column(N, (i) => (i === at ? yAt : wave(i)));
    const ref = column(N, (i) => (i === at ? refAt : subtracted ? -wave(i) : wave(i)));
    const out = thin([{ subtracted, columns: { x, y, ref } }], TIGHT);
    const k = values(out, 0, 'x').indexOf(at);
    expect(k).toBeGreaterThan(0);
    expect([values(out, 0, 'y')[k], values(out, 0, 'ref')[k]]).toEqual([yAt, refAt]);
  });
});

describe('gaps stay gaps', () => {
  const x = column(N, (i) => i);
  const inGap = (i: number) => (i >= 700 && i < 731) || i === 2000 || (i >= 2002 && i < 2500);

  it('with their edges, in every column that is drawn', () => {
    const gappy = column(N, (i) => (inGap(i) ? NaN : ripple(i)));
    const smooth = column(N, ripple);
    const edges = [
      [0, 699],
      [731, 1999],
      [2001, 2001],
      [2500, N - 1],
    ];
    for (const use of ['y', 'ref', 'lo', 'hi'] as const) {
      const out = thin([{ subtracted: false, columns: { x, y: smooth, [use]: gappy } }], 12_000);
      expect(out.dropped).toBeGreaterThan(0);
      expect(runs(values(out, 0, 'x') as number[], values(out, 0, use))).toEqual(edges);
    }
  });

  it('at the ends of a curve', () => {
    const y = column(N, (i) => (i < 40 || i > 4000 ? NaN : ripple(i)));
    const out = thin([{ subtracted: false, columns: { x, y } }], 8_000);
    expect(runs(values(out, 0, 'x'), values(out, 0, 'y'))).toEqual([[40, 4000]]);
    expect(values(out, 0, 'x')[0]).toBe(0);
    expect(values(out, 0, 'x').at(-1)).toBe(N - 1);
  });

  it('when there are more gaps than the budget holds: no line crosses one', () => {
    const y = column(N, (i) => (i % 5 === 3 ? NaN : i === 1000 ? 9 : ripple(i)));
    const out = thin([{ subtracted: false, columns: { x, y } }], 6_000);
    for (const [from, to] of runs(values(out, 0, 'x'), values(out, 0, 'y'))) {
      expect(y.subarray(from, to + 1).every(Number.isFinite)).toBe(true);
    }
    expect(values(out, 0, 'y')).toContain(9);
  });

  it('when the curve and its reference have many gaps at unlike points', () => {
    const curve: DrawnCurve = {
      subtracted: false,
      columns: {
        x,
        y: column(N, (i) => (i % 5 === 3 ? NaN : ripple(i))),
        ref: column(N, (i) => (i % 7 === 2 ? NaN : ripple(i + 900))),
      },
    };
    const out = thin([curve], 9_000);
    for (const use of ['y', 'ref'] as const) {
      const drawn = Array.from(curve.columns[use]!);
      for (const [from, to] of runs(values(out, 0, 'x'), values(out, 0, use))) {
        expect(drawn.slice(from, to + 1).every(Number.isFinite)).toBe(true);
      }
    }
  });
});

it('shrinks all curves by one factor', () => {
  const lengths = [4000, 2000, 1000];
  const curves = lengths.map((n) => ({ subtracted: false, columns: { y: column(n, ripple) } }));
  const shares = thin(curves, 40_000).curves.map((c, k) => c.kept / lengths[k]);
  expect(shares[0]).toBeLessThan(0.5);
  for (const share of shares) expect(Math.abs(share / shares[0] - 1)).toBeLessThan(0.05);
});

it('refuses columns of unlike length', () => {
  expect(() => thinCurves([{ subtracted: false, columns: { y: [1, 2], ref: [1] } }], 1e6)).toThrow(
    'equal length'
  );
});
