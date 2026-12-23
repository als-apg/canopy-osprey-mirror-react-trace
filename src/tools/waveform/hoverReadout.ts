// The Waveform plot's hover read-out: what the tooltip box says at one x.
//
// One header, the x of the element under the cursor, and under it one row per
// curve: the value of its latest frame there, then one row per reference.
// A persistence trail, a frozen shot and the edges of a spread band have no
// row. With persistence 16 and four curves they would be sixty rows under four
// names, and the box would cover the plot it reads.
//
// A value reads as it does in the statistics table: four significant digits
// and the curve's unit (`formatSig`). The header reads like the X axis's tick
// labels, two decimals finer, which is under a pixel of the axis.
//
// The rows come from the option's own columns, at the element ECharts found
// nearest the cursor. A series ECharts leaves out there (a curve shorter than
// the one under the cursor) has no row.

import { format } from 'echarts';
import { isColorLiteral } from '../../annotationTheme';
import { formatSig } from '../../statistics/evaluate';
import { formatTickLabel, niceTickStep, stepDecimals, type TickExtent } from './tickLabels';

/** The decimals the header has beyond the X axis's tick labels. */
const X_EXTRA_DECIMALS = 2;

/** One series that has a row in the read-out. */
export interface ReadoutRow {
  /** The series id (`live:<pv>`, `ref:<pv>`, `ref`). */
  id: string;
  name: string;
  color: string;
  /** The curve's unit; '' when it has none. */
  unit: string;
  /** The series' column as the chart draws it. */
  values: ArrayLike<number>;
}

export interface ReadoutInput {
  /** The rows in reading order. */
  rows: readonly ReadoutRow[];
  /** The x column the rows' columns are drawn against. */
  x: ArrayLike<number>;
  /** The X axis's extent, which sets the header's precision; absent = the value's own digits. */
  xExtent?: TickExtent;
  /** The header's colour. */
  muted: string;
}

/** The header's text for the x `v` on an axis over `extent`. */
export function readoutXText(v: number, extent?: TickExtent): string {
  const span = extent === undefined ? NaN : Math.abs(extent.max - extent.min);
  if (!Number.isFinite(span) || span === 0) return formatTickLabel(v);
  return formatTickLabel(v, Math.min(20, stepDecimals(niceTickStep(span)) + X_EXTRA_DECIMALS));
}

/**
 * The tooltip formatter of an axis-triggered tooltip over `input`. ECharts
 * hands it one entry per series at the cursor's x; only the element index is
 * read from them, the texts are the read-out's own.
 */
export function readoutFormatter(input: ReadoutInput): (params: unknown) => string {
  return (params) => {
    const list: unknown[] = Array.isArray(params) ? params : [params];
    const at = new Map<string, number>();
    for (const p of list) {
      const { seriesId, dataIndex } = (p ?? {}) as { seriesId?: unknown; dataIndex?: unknown };
      if (typeof seriesId === 'string' && typeof dataIndex === 'number')
        at.set(seriesId, dataIndex);
    }
    let header: string | null = null;
    const lines: string[] = [];
    for (const row of input.rows) {
      const i = at.get(row.id);
      if (i === undefined) continue;
      header ??= readoutXText(input.x[i], input.xExtent);
      // The tooltip is HTML: the name is user text, and a colour reaches the
      // style only as a plain colour literal.
      const swatch = isColorLiteral(row.color) ? ` style="color:${row.color}"` : '';
      const value = format.encodeHTML(formatSig(row.values[i], row.unit));
      lines.push(`<span${swatch}>${format.encodeHTML(row.name)}</span>: ${value}`);
    }
    if (header === null) return '';
    return `<div style="font-size:11px"><div style="color:${input.muted};margin-bottom:4px">${header}</div>${lines.join('<br/>')}</div>`;
  };
}
