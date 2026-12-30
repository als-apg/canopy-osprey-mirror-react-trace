// Correlation's measure provider: the rows of a measure
// drawing's card over the frame on screen. The rows cover only the measured
// box: Δx and Δy of the two corners, the slope Δy/Δx of the drawn diagonal,
// and the number of the owning Y's points inside the box with their mean and
// sample σ of y. The owning Y is the drawing's `axisId` (a Y PV).
//
// On a page opened from a record the drawing also stands on the recorded sets
// of that PV that are drawn. The card then has a line of numbers for each set,
// and those of a recorded one say that they are from the kept points.
//
// What is on screen reaches the provider only through a getter: the host
// config is never keyed on the frame, and the card re-reads on each `frames`
// bump. Pure apart from that getter.

import type { DrawingTextContext, MeasureProvider } from '../../annotations/catalog/types';
import { axisUnit, READOUT_DASH, term, terms } from '../../annotations/catalog/format';
import { CORRELATION_CATALOG } from '../../annotations/catalog';
import { xSourceChangedIn, type Annotation } from '../../annotations/model';
import type { RecordedCurve } from '../../record/recordedCurves';
import { cellsOf, visibleYs, type CorrelationAxisInput } from './plotOption';
import { columnStats, yColumns, type FrameLike } from './stats';

/** The points of one set inside the measured box. */
interface BoxStats {
  /** Null when there is no such set. */
  n: number | null;
  mean: number | null;
  std: number | null;
}

/** What the card reads about the points inside the measured box. */
export interface CorrelationMeasureReadout extends BoxStats {
  dx: number;
  dy: number;
  /** Δy / Δx of the drawn diagonal; null when Δx is 0 or not finite. */
  slope: number | null;
}

/** The [lo, hi] of two numbers. */
function span(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [b, a];
}

function finite(v: number | null | undefined): number | null {
  return v === null || v === undefined || !Number.isFinite(v) ? null : v;
}

const NO_SET: BoxStats = { n: null, mean: null, std: null };

/** The points of one set inside the box of `a`. */
function boxStats(
  { points: [p0, p1 = p0] }: Annotation,
  xCells: readonly (number | null)[],
  yCells: readonly (number | null)[]
): BoxStats {
  if (p0 === undefined || p1 === undefined) return NO_SET;
  const [xlo, xhi] = span(p0.t, p1.t);
  const [ylo, yhi] = span(p0.v, p1.v);
  const inside: number[] = [];
  const len = Math.min(xCells.length, yCells.length);
  for (let i = 0; i < len; i++) {
    const x = xCells[i];
    const y = yCells[i];
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < xlo || x > xhi || y < ylo || y > yhi) continue;
    inside.push(y);
  }
  return columnStats(inside);
}

/** The readout of measure drawing `a` over `frame`. Pure. */
export function correlationMeasureReadout(
  a: Annotation,
  frame: FrameLike | null
): CorrelationMeasureReadout {
  const p0 = a.points[0];
  const p1 = a.points[1] ?? p0;
  const dx = (p1?.t ?? Number.NaN) - (p0?.t ?? Number.NaN);
  const dy = (p1?.v ?? Number.NaN) - (p0?.v ?? Number.NaN);
  const slope = Number.isFinite(dx) && Number.isFinite(dy) && dx !== 0 ? dy / dx : null;
  const base = { dx, dy, slope };

  const column =
    frame === null
      ? undefined
      : yColumns(frame.columnPvs).find((c) => frame.columnPvs[c] === a.axisId);
  if (frame === null || column === undefined) return { ...base, ...NO_SET };
  const { columns } = frame.table;
  return { ...base, ...boxStats(a, columns.x ?? [], columns[column] ?? []) };
}

/** `n = …  ȳ = …  σ = …`. */
function statsLine({ n, mean, std }: BoxStats, unit?: string): string {
  return terms(
    n === null ? `n = ${READOUT_DASH}` : `n = ${n}`,
    term('ȳ', mean, unit),
    term('σ', std, unit)
  );
}

/**
 * The readout's lines, as a figure prints them: `Δx = …  Δy = …  Δy/Δx = …`,
 * then `n = …  ȳ = …  σ = …`; `unit` (the owning Y's unit text) follows Δy,
 * the mean and σ.
 */
export function correlationMeasureLines(r: CorrelationMeasureReadout, unit?: string): string[] {
  return [
    terms(term('Δx', finite(r.dx)), term('Δy', finite(r.dy), unit), term('Δy/Δx', r.slope)),
    statsLine(r, unit),
  ];
}

/**
 * The sets `a` is drawn on: whether the live points of its Y are one, and the
 * recorded ones. A set against another X than `a` was placed on is none.
 */
function drawnSetsOf(a: Annotation, layout: CorrelationAxisInput) {
  const { columns, pvs, recorded, channels, axisOf, densityIndex } = visibleYs(layout);
  const drawn = pvs.flatMap((_, i) => {
    const shown = layout.view !== 'density' || i === densityIndex;
    const x =
      i < columns.length ? layout.frame?.columnPvs.x : recorded[i - columns.length].xChannel?.name;
    const sameX = x === undefined || !xSourceChangedIn(CORRELATION_CATALOG, a, x);
    return shown && sameX && channels[axisOf[i]] === a.axisId ? [i] : [];
  });
  return {
    live: drawn.some((i) => i < columns.length),
    recorded: drawn.flatMap((i): RecordedCurve[] =>
      i < columns.length ? [] : [recorded[i - columns.length]]
    ),
  };
}

/**
 * Correlation's {@link MeasureProvider}: reads what is on screen through
 * `getLayout` at call time, never closing over a frame. Each recorded set of
 * the drawing's Y has its line; the set is named where there are several.
 */
export function createCorrelationMeasure(getLayout: () => CorrelationAxisInput): MeasureProvider {
  return {
    card(a: Annotation, ctx: DrawingTextContext): string[] {
      const layout = getLayout();
      const unit = axisUnit(ctx.axis);
      const lines = correlationMeasureLines(correlationMeasureReadout(a, layout.frame), unit);
      const { live, recorded } = drawnSetsOf(a, layout);
      if (recorded.length === 0) return lines;
      const kept = recorded.map((curve) => {
        const { xCells, yCells } = cellsOf(curve);
        const of = recorded.length > 1 ? ` of ${curve.label}` : '';
        return `${statsLine(boxStats(a, xCells, yCells), unit)}, from kept points${of}`;
      });
      return [...(live ? lines : lines.slice(0, 1)), ...kept];
    },
  };
}
