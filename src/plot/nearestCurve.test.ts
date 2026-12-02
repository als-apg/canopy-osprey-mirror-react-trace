// Pins the curve search behind Trace's click-to-focus: pixel distance to the
// line as drawn (direct or stepped, broken at gaps, with the now-extension),
// not to the samples.
import { describe, expect, it } from 'vitest';
import {
  CURVE_RADIUS_PX,
  nearestCurve,
  type CurveProjection,
  type CurveSeries,
} from './nearestCurve';

// x px = t, y px = 200 - v on axes 'y1' and 'y2'; the grid is 0..1000 wide.
const grid: CurveProjection = {
  tToX: (t) => t,
  xToT: (x) => x,
  vToY: (v, axisId) => (axisId === 'y1' || axisId === 'y2' ? 200 - v : NaN),
  gridRect: { left: 0, top: 0, width: 1000, height: 200 },
};

const flat = (id: string, v: number, extra: Partial<CurveSeries> = {}): CurveSeries => ({
  id,
  axisId: 'y1',
  points: [
    [100, v],
    [900, v],
  ],
  ...extra,
});

describe('nearestCurve', () => {
  it('defaults to a 10 px radius', () => {
    expect(CURVE_RADIUS_PX).toBe(10);
  });

  it('finds a line far from both of its samples', () => {
    // The samples are 400 px either side of the click.
    expect(nearestCurve([flat('a', 100)], grid, 500, 100)).toBe('a');
    expect(nearestCurve([flat('a', 100)], grid, 500, 104)).toBe('a');
  });

  it('includes a line exactly at the radius and misses one beyond', () => {
    expect(nearestCurve([flat('a', 100)], grid, 500, 110)).toBe('a');
    expect(nearestCurve([flat('a', 100)], grid, 500, 111)).toBeNull();
  });

  it('picks the nearer of two lines a few pixels apart, on any axis', () => {
    const series = [flat('a', 100), flat('b', 94, { axisId: 'y2' })];
    // a runs along y = 100, b along y = 106.
    expect(nearestCurve(series, grid, 500, 102)).toBe('a');
    expect(nearestCurve(series, grid, 500, 104)).toBe('b');
  });

  it('keeps the earlier series on a tie', () => {
    expect(nearestCurve([flat('a', 100), flat('b', 94)], grid, 500, 103)).toBe('a');
  });

  it('measures a direct line along its slope', () => {
    const slope: CurveSeries = {
      id: 's',
      axisId: 'y1',
      points: [
        [100, 0],
        [300, 200],
      ],
    };
    // The line passes through (200, 100); 5 px beside it is ~3.5 px away.
    expect(nearestCurve([slope], grid, 205, 100)).toBe('s');
    expect(nearestCurve([slope], grid, 230, 100)).toBeNull();
  });

  it('measures a step as it is drawn: level, then the riser at the next sample', () => {
    const step: CurveSeries = {
      id: 's',
      axisId: 'y1',
      step: true,
      points: [
        [100, 50],
        [500, 150],
        [900, 150],
      ],
    };
    // Level at v = 50 (y = 150) until t = 500; the direct line would be at y = 100 here.
    expect(nearestCurve([step], grid, 300, 150)).toBe('s');
    expect(nearestCurve([step], grid, 300, 100)).toBeNull();
    // The riser at t = 500, between the two levels.
    expect(nearestCurve([step], grid, 503, 100)).toBe('s');
    expect(nearestCurve([{ ...step, step: false }], grid, 300, 100)).toBe('s');
  });

  it('breaks the line at a gap; a step holds its value up to it', () => {
    const points: CurveSeries['points'] = [
      [100, 100],
      [400, null],
      [600, 100],
      [900, 100],
    ];
    const direct: CurveSeries = { id: 'd', axisId: 'y1', points };
    expect(nearestCurve([direct], grid, 300, 100)).toBeNull();
    expect(nearestCurve([direct], grid, 500, 100)).toBeNull();
    expect(nearestCurve([direct], grid, 750, 100)).toBe('d');
    const step: CurveSeries = { ...direct, id: 's', step: true };
    expect(nearestCurve([step], grid, 300, 100)).toBe('s');
    expect(nearestCurve([step], grid, 500, 100)).toBeNull();
  });

  it('counts only the samples of a curve drawn without a line', () => {
    const dots = flat('a', 100, { line: false });
    expect(nearestCurve([dots], grid, 500, 100)).toBeNull();
    expect(nearestCurve([dots], grid, 104, 103)).toBe('a');
  });

  it('follows the now-extension to the right edge of the grid', () => {
    const live = flat('a', 100, { extension: [900, 100] });
    expect(nearestCurve([live], grid, 990, 102)).toBe('a');
    expect(nearestCurve([flat('a', 100)], grid, 990, 102)).toBeNull();
  });

  it('skips a curve whose axis is not on the grid', () => {
    expect(nearestCurve([flat('a', 100, { axisId: 'other' })], grid, 500, 100)).toBeNull();
  });

  it('finds a segment inside a long curve without projecting all of it', () => {
    let projected = 0;
    const counting: CurveProjection = {
      ...grid,
      tToX: (t) => {
        projected++;
        return t / 100;
      },
      xToT: (x) => x * 100,
    };
    const points: CurveSeries['points'] = Array.from({ length: 100_000 }, (_, i) => [i, 100]);
    expect(nearestCurve([{ id: 'a', axisId: 'y1', points }], counting, 500, 103)).toBe('a');
    // 20 px of 100 samples each, plus a neighbour either side.
    expect(projected).toBeLessThan(2100);
  });
});
