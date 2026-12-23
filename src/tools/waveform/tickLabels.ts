// Tick labels for the Waveform's value axes.
//
// ECharts prints a value axis's regular ticks cleanly, because they are
// multiples of a round step, but it labels an extent it was handed (a set
// min/max, or `dataMin`/`dataMax`) with the extent's raw value: an X axis on
// a host time base ends in `699.9999847891354`, a zoom in `0.9001429396966795`.
// `tickLabelFormatter` prints every label at the precision of the axis's step,
// the step ECharts itself picks for that extent (`niceTickStep`), so the ends
// read like the ticks between them. An end off the ticks' grid by more than
// END_TOLERANCE of a step (a limit of 2.5 between whole ticks) takes one more
// decimal, so its label never names a place the axis does not end at. An end whose
// rounded label names a
// regular tick inside the axis (an end at 5.03e-7 beside the tick 5e-7)
// prints nothing, so the axis never shows one value twice. Where an end's
// label would meet the label of the tick beside it (`300` beside an end at
// `324` on a narrow plot), the tick's label gives way and the end keeps its
// own: the axis option asks ECharts for that (plotOption.ts), which measures
// the labels as drawn.
//
// Values below SMALL_TICK in magnitude print in exponent form (`6e-7` rather
// than `0.0000006`). Every other label reads as ECharts prints it: the
// shortest decimals that state the value, thousands separated by commas.

/** ECharts' default number of steps across a value axis (`splitNumber`). */
const SPLIT_NUMBER = 5;

/** How far, in steps, an end's label may sit from the end it names. */
export const END_TOLERANCE = 0.05;

/** Below this magnitude a label prints in exponent form. */
export const SMALL_TICK = 1e-4;

/** The power of ten of `v`'s leading digit (`v` > 0). */
function exponentOf(v: number): number {
  let e = Math.floor(Math.log10(v));
  // Math.log10 can land just under an exact power of ten.
  if (v / 10 ** e >= 10) e += 1;
  return e;
}

/**
 * The step between the regular ticks ECharts draws on a linear value axis
 * spanning `span`: `nice(span / splitNumber)` with ECharts' rounding (one
 * significant digit of 1, 2, 3 or 5, or the next power of ten).
 */
export function niceTickStep(span: number, splitNumber = SPLIT_NUMBER): number {
  const raw = span / splitNumber;
  const e = exponentOf(raw);
  const f = raw / 10 ** e;
  const nf = f < 1.5 ? 1 : f < 2.5 ? 2 : f < 4 ? 3 : f < 7 ? 5 : 10;
  return nf * 10 ** e;
}

/** The decimals a tick at `step` needs: none at or above 1, else down to the step's digit. */
export function stepDecimals(step: number): number {
  return Math.min(20, Math.max(0, -exponentOf(step)));
}

function withCommas(text: string): string {
  const [whole, fraction] = text.split('.');
  const grouped = whole.replace(/(\d)(?=(\d{3})+$)/g, '$1,');
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

/** One label: `v` rounded to `decimals` when given, small magnitudes in exponent form. */
export function formatTickLabel(v: number, decimals?: number): string {
  if (!Number.isFinite(v)) return String(v);
  const r = decimals === undefined ? v : Number(v.toFixed(decimals));
  if (r === 0) return '0';
  if (Math.abs(r) < SMALL_TICK) {
    // Twelve digits drop float noise; toExponential then keeps only the
    // digits the value has (6e-7, 6.5e-7).
    return Number(r.toPrecision(12)).toExponential();
  }
  // Fixed notation as ECharts prints it; String(r) would turn 1e21 and up
  // into exponent form, which only ever happens past any real axis.
  const text = decimals === undefined ? String(Number(r.toPrecision(15))) : String(r);
  return withCommas(text);
}

/** An axis extent the option sets or knows; absent when ECharts derives it itself. */
export interface TickExtent {
  min: number;
  max: number;
}

/**
 * The label formatter for a linear value axis over `extent`. Without an
 * extent (an auto-scaled axis, whose extent ECharts rounds out to whole
 * steps, so every label is already a tick) labels keep their own digits.
 */
export function tickLabelFormatter(extent?: TickExtent): (v: number) => string {
  const span = extent === undefined ? NaN : Math.abs(extent.max - extent.min);
  if (!Number.isFinite(span) || span === 0) return (v) => formatTickLabel(v);
  const step = niceTickStep(span);
  const decimals = stepDecimals(step);
  const lo = Math.min(extent!.min, extent!.max);
  const hi = Math.max(extent!.min, extent!.max);
  return (v) => {
    if (v === lo || v === hi) {
      // An end that is not on the ticks' grid (a limit of 2.5 between whole
      // ticks) takes one more decimal, which states it to within a twentieth
      // of a step; rounded to the ticks' own decimals it would read 3.
      let d = decimals;
      if (Math.abs(Number(v.toFixed(d)) - v) > END_TOLERANCE * step) d = Math.min(20, d + 1);
      const r = Number(v.toFixed(d));
      const k = r / step;
      // A whole number of steps inside the axis is a tick ECharts draws itself.
      if (r !== v && r >= lo && r <= hi && Math.abs(k - Math.round(k)) < 1e-6) return '';
      return formatTickLabel(v, d);
    }
    return formatTickLabel(v, decimals);
  };
}

/** The smallest and largest finite values of `values`, or undefined when there is none. */
export function finiteExtent(values: ArrayLike<number>): TickExtent | undefined {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min <= max && Number.isFinite(min) && Number.isFinite(max) ? { min, max } : undefined;
}
