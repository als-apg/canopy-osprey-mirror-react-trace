// The curve nearest a pixel, measured to the line as drawn rather than to its
// samples: a slow signal drawn as a step has samples hundreds of pixels apart,
// and a click on the level line between two of them is still a click on the
// curve. Trace's click-to-focus uses it. Pure.
import type { GridProjection, SamplePoint } from './geometry';

/** How far (CSS px) from a curve a click still counts as on it. */
export const CURVE_RADIUS_PX = 10;

/** A curve the search may land on. `points` are sorted by x. */
export interface CurveSeries {
  id: string;
  axisId: string;
  points: readonly SamplePoint[];
  /** Drawn as steps: each value holds until the next sample. */
  step?: boolean;
  /** `false`: no line joins the samples (symbols only), so only they count. */
  line?: boolean;
  /** A level line from this point to the grid's right edge (the now-extension). */
  extension?: readonly [x: number, y: number];
}

/** The slice of a grid projection the search needs. */
export type CurveProjection = Pick<GridProjection, 'tToX' | 'xToT' | 'vToY' | 'gridRect'>;

/** Squared distance from (px, py) to the segment (ax, ay)-(bx, by). */
function segmentD2(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const ex = ax + u * dx - px;
  const ey = ay + u * dy - py;
  return ex * ex + ey * ey;
}

/** First index of `points` whose x is `>= x`. */
function firstAtOrAfter(points: readonly SamplePoint[], x: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The id of the series whose drawn line passes nearest the wrapper-local pixel
 * `(x, y)`, within `radiusPx`, or null when none is that close. A gap marker
 * (`null` y) breaks the line; a step holds its value up to the break. Only the
 * samples around `x ± radiusPx` are projected (binary search), so the cost per
 * series is O(log n + slice). Ties keep the earlier series.
 */
export function nearestCurve(
  series: readonly CurveSeries[],
  grid: CurveProjection,
  x: number,
  y: number,
  radiusPx: number = CURVE_RADIUS_PX
): string | null {
  const ta = grid.xToT(x - radiusPx);
  const tb = grid.xToT(x + radiusPx);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  const tLo = Math.min(ta, tb);
  const tHi = Math.max(ta, tb);
  let best: string | null = null;
  let bestD2 = radiusPx * radiusPx;
  const offer = (id: string, d2: number) => {
    // `<=` only for the first candidate, so a tie keeps the earlier series.
    if (Number.isFinite(d2) && (d2 < bestD2 || (best === null && d2 <= bestD2))) {
      bestD2 = d2;
      best = id;
    }
  };
  for (const s of series) {
    const { points } = s;
    // One sample before the slice and one after it, so a segment that only
    // crosses the slice is still measured.
    const from = Math.max(0, firstAtOrAfter(points, tLo) - 1);
    const to = Math.min(points.length, firstAtOrAfter(points, tHi) + 1);
    let prev: { px: number; py: number } | null = null;
    for (let i = from; i < to; i++) {
      const [t, v] = points[i];
      const px = grid.tToX(t);
      if (v === null) {
        // A step holds its last value up to the break.
        if (prev && s.step && s.line !== false) {
          offer(s.id, segmentD2(x, y, prev.px, prev.py, px, prev.py));
        }
        prev = null;
        continue;
      }
      const py = grid.vToY(v, s.axisId);
      if (!Number.isFinite(px) || !Number.isFinite(py)) {
        prev = null;
        continue;
      }
      if (!prev || s.line === false) {
        offer(s.id, segmentD2(x, y, px, py, px, py));
      } else if (s.step) {
        offer(s.id, segmentD2(x, y, prev.px, prev.py, px, prev.py));
        offer(s.id, segmentD2(x, y, px, prev.py, px, py));
      } else {
        offer(s.id, segmentD2(x, y, prev.px, prev.py, px, py));
      }
      prev = { px, py };
    }
    if (s.extension) {
      const ax = grid.tToX(s.extension[0]);
      const ay = grid.vToY(s.extension[1], s.axisId);
      const right = grid.gridRect.left + grid.gridRect.width;
      if (ax < right) offer(s.id, segmentD2(x, y, Math.max(ax, grid.gridRect.left), ay, right, ay));
    }
  }
  return best;
}
