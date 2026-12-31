// Correlation's metric catalog: what the shared statistics library
// (src/statistics) evaluates for each Y. Callers pass `CORRELATION_METRICS` to
// the library's functions (src/statistics/model.ts), as Waveform and Trace
// pass theirs.
//
// Variables: `x`, `y` (this row's Y), `y1..y8` (a Y by position), `t`
// (seconds relative to the newest row, ≤ 0), `n` (row count). A row's
// evaluation sees the rows where X, its Y and every referenced Y are all
// finite, because `x` and `y` are the joint set. Units: the row's Y unit, the
// X unit, Y per X, or none.
//
// Of a set from a record the page has the kept rows only. Its numbers and its
// line are the ones the record holds, which came from all rows, for as long as
// they still say what is asked for. Any other is computed from the kept rows,
// and its `basis` says so.

import type { RecordedCurve } from '../../record/recordedCurves';
import type { ToolRecordFit, ToolRecordStatistic } from '../../record/types';
import { cellText, evaluateMetrics, formatSig } from '../../statistics/evaluate';
import { rowReference } from '../../statistics/expr';
import {
  compileMetric,
  type Metric,
  type MetricCatalog,
  type MetricPreset,
} from '../../statistics/model';
import { autoYColor } from '../shared/colors';
import type { CorrelationLook, CorrelationRecorded } from './plotOption';
import type { CorrelationState } from './query';
import { inScale, pairStats, slopeUnits } from './stats';

export type MetricUnit = '' | 'x' | 'y' | 'y/x';
export const METRIC_UNITS: readonly MetricUnit[] = ['', 'x', 'y', 'y/x'];

/** The built-in metrics, in default column order. */
export const PRESETS: readonly MetricPreset[] = Object.freeze([
  { id: 'n', label: 'n', expr: 'n', unit: '', defaultOn: true },
  { id: 'mean', label: 'mean', expr: 'mean(y)', unit: 'y', defaultOn: true },
  { id: 'std', label: 'std', expr: 'std(y)', unit: 'y', defaultOn: true },
  { id: 'r', label: 'r', expr: 'corr(x, y)', unit: '', range: [-1, 1], defaultOn: true },
  { id: 'slope', label: 'slope', expr: 'slope(x, y)', unit: 'y/x', defaultOn: true },
  { id: 'r2', label: 'R²', expr: 'r2(x, y)', unit: '', range: [0, 1], defaultOn: false },
  { id: 'intercept', label: 'intercept', expr: 'intercept(x, y)', unit: 'y', defaultOn: false },
  { id: 'min', label: 'min', expr: 'min(y)', unit: 'y', defaultOn: false },
  { id: 'max', label: 'max', expr: 'max(y)', unit: 'y', defaultOn: false },
  { id: 'p2p', label: 'p2p', expr: 'ptp(y)', unit: 'y', defaultOn: false },
  { id: 'rms', label: 'rms', expr: 'rms(y)', unit: 'y', defaultOn: false },
  { id: 'xmean', label: 'X mean', expr: 'mean(x)', unit: 'x', defaultOn: false },
  { id: 'xstd', label: 'X std', expr: 'std(x)', unit: 'x', defaultOn: false },
]);

export const CORRELATION_METRICS: MetricCatalog = {
  id: 'correlation',
  vectorVars: ['x', 'y', 't'],
  scalarVars: ['n'],
  jointVars: ['x', 'y'],
  alignedRows: true,
  units: [
    { value: '', label: 'None' },
    { value: 'y', label: 'Y unit' },
    { value: 'x', label: 'X unit' },
    { value: 'y/x', label: 'Y per X' },
  ],
  presets: PRESETS,
  rowNoun: 'Y PV',
  variables: [
    { name: 'x', signature: 'x', description: 'The X PV over the evaluated rows.' },
    { name: 'y', signature: 'y', description: 'The Y PV this readout row is for.' },
    { name: 'y1', signature: 'y1 … y8', description: 'A Y PV by its position in the Y list.' },
    { name: 't', signature: 't', description: 'Seconds relative to the newest row (≤ 0).' },
    { name: 'n', signature: 'n', description: 'The number of evaluated rows.' },
    { name: 'pi', signature: 'pi', description: 'The constant π.' },
    { name: 'e', signature: 'e', description: "Euler's number." },
  ],
  example:
    'Expressions over x and y (this row’s Y), e.g. std(y - mean(y)), max(abs(y)), slope(t, y).',
};

/** The statistics a record holds, and the metrics they were computed for. */
export interface StoredStatistics {
  statistics: readonly ToolRecordStatistic[];
  metrics: readonly Metric[];
}

/** A recorded set's statistics: one per metric that is on, in their order. */
export interface RecordedStatistics {
  /** The curve's id in the record. */
  curve: string;
  label: string;
  color: string;
  cells: ToolRecordStatistic[];
}

/** What a metric computes, however it is called. */
const computes = ({ expr, unit }: Metric): string => JSON.stringify([expr, unit]);

/** The stored number of each metric of `curve`, by what the metric computes. */
function storedOf(curve: string, { statistics, metrics }: StoredStatistics) {
  const left = statistics.filter((s) => s.curve === curve);
  const out = new Map<string, ToolRecordStatistic>();
  for (const metric of metrics) {
    const at = metric.on ? left.findIndex((s) => s.metric === metric.label) : -1;
    if (at >= 0) out.set(computes(metric), left.splice(at, 1)[0]);
  }
  return out;
}

/** Whether a metric reads a Y by its position (`y<k>`). */
function readsOthers({ expr }: Metric): boolean {
  const result = compileMetric(CORRELATION_METRICS, expr);
  return result.ok && result.compiled.vars.some((name) => rowReference(name) !== null);
}

/**
 * The statistics of the recorded sets. A number the record holds is shown as
 * it was, with its `basis`, for a metric with the same expression and unit. Any
 * other is computed from the kept rows; one over a Y by its position is then
 * "–", because a recorded set has none. A set with neither rows nor stored
 * numbers is left out.
 */
export function recordedStatistics(
  curves: readonly RecordedCurve[],
  metrics: readonly Metric[],
  stored: StoredStatistics
): RecordedStatistics[] {
  const on = metrics.filter((m) => m.on);
  return curves.flatMap((curve, k): RecordedStatistics[] => {
    const { id, label, columns, look, units, xChannel } = curve;
    const known = storedOf(id, stored);
    if (columns === null && known.size === 0) return [];

    const { x = [], t = [], y = [] } = columns ?? {};
    const newest = t[t.length - 1] ?? 0;
    const row = {
      id,
      label,
      columns: { x, y, t: Float64Array.from(t, (ms) => ((ms ?? NaN) - newest) / 1000) },
    };
    const [kept] = evaluateMetrics(CORRELATION_METRICS, { rows: [row] }, on).rows;
    const unitOf: Record<string, string> = {
      x: xChannel?.units ?? '',
      y: units ?? '',
      'y/x': slopeUnits(units ?? '', xChannel?.units ?? ''),
    };
    const cells = on.map((metric): ToolRecordStatistic => {
      const before = known.get(computes(metric));
      if (before !== undefined) return { ...before, metric: metric.label };
      const computed = readsOthers(metric) ? null : kept.cells[metric.id].value;
      const value = computed !== null && Number.isFinite(computed) ? computed : null;
      const text = cellText(metric, value, unitOf[metric.unit] ?? '');
      return { curve: id, metric: metric.label, text, value, basis: 'kept' };
    });
    const color = typeof look.color === 'string' ? look.color : autoYColor(k);
    return [{ curve: id, label, color, cells }];
  });
}

/** `y = 115.7 x − 79.49, R² = 0.998`, with `log10(…)` for the values of a log axis. */
export function fitText(
  { slope, intercept, r2 }: { slope: number; intercept: number; r2: number | null },
  log?: CorrelationLook['fitLog']
): string {
  const [x, y] = [log?.x ? 'log10(x)' : 'x', log?.y ? 'log10(y)' : 'y'];
  const number = (v: number) => formatSig(v).replace(/-/g, '−');
  const offset = `${intercept < 0 ? '−' : '+'} ${number(Math.abs(intercept))}`;
  const line = `${y} = ${number(slope)} ${x} ${offset}`;
  return r2 === null ? line : `${line}, R² = ${number(r2)}`;
}

/** The log axes of the plot, as `look.fitLog` states them; undefined for none. */
export function fitLogOf({
  xScale,
  yScale,
}: Pick<CorrelationState, 'xScale' | 'yScale'>): CorrelationLook['fitLog'] {
  const [x, y] = [xScale?.log === true, yScale?.log === true];
  return x || y ? { ...(x ? { x } : {}), ...(y ? { y } : {}) } : undefined;
}

/** The line through the points of `curve` on axes with `log`, or null where there is none. */
export function fitOf(
  curve: string,
  x: ArrayLike<number | null>,
  y: ArrayLike<number | null>,
  log: CorrelationLook['fitLog'],
  basis: ToolRecordFit['basis']
): ToolRecordFit | null {
  const { slope, intercept, r2 } = pairStats(
    inScale(x, log?.x === true),
    inScale(y, log?.y === true)
  );
  if (slope === null || intercept === null) return null;
  return { curve, text: fitText({ slope, intercept, r2 }, log), slope, intercept, r2, basis };
}

/**
 * The recorded sets with their lines, none with `fit` off: the stored one of
 * each set that has one; a set that was logged without a line gets that of its
 * kept rows, on the axes of the plot as a live one. `look.fitLog` of each set
 * is that of the line given here, and absent without one.
 */
export function withFits(
  curves: readonly RecordedCurve[],
  stored: readonly ToolRecordFit[],
  fit: boolean,
  log: CorrelationLook['fitLog']
): CorrelationRecorded {
  const fits: ToolRecordFit[] = [];
  const fitted = curves.map((curve): RecordedCurve => {
    const { id, columns } = curve;
    const { fitLog: storedLog, ...look } = curve.look as CorrelationLook;
    const before = stored.find((f) => f.curve === id);
    const line = !fit
      ? null
      : (before ?? (columns?.x ? fitOf(id, columns.x, columns.y, log, 'kept') : null));
    if (line !== null) fits.push(line);
    const fitLog = line === null ? undefined : line === before ? storedLog : log;
    return { ...curve, look: { ...look, ...(fitLog === undefined ? {} : { fitLog }) } };
  });
  return { curves: fitted, fits };
}
