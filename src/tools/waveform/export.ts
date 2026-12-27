// Waveform exports. The CSV is the currently published frames
// over the element range, one row per element: `element`, then the X-source
// position when the X source is usable, then one column per drawn curve in
// colour order (Δ values, headed `Δ <name>`, when Δ is on), then the reference
// as its own column. A non-finite value (NaN gap, ±Infinity) and an element
// past the end of a shorter frame are empty cells. The curves of a record
// follow, each in the rows of the elements its points came from; their names say
// when they were recorded. The PNG is the chart's data
// URL with the drawings composed on top: every
// `svg[data-annotation-layer]` overlay in the chart's stage, through the
// multi-overlay composer; with drawings hidden, or no overlay, the chart
// alone, synchronously. File names follow Correlation's pattern,
// `waveform-<iso>.<ext>`; the image source, the download and the header cells
// (neutralised against spreadsheet formulas) come from ../shared.

import type { PngSource } from '../chartElogPost';
import { chartPngSource, downloadHref, type ChartImage } from '../shared/chartImage';
import { csvField } from '../shared/csv';
import { elementSpan } from './frames';
import { freshIndex } from './decimate';
import type { WaveformModel } from './model';
import type { WaveformElementRange, WaveformState } from './query';
import { recordedId, recordedSeries } from './series';

/** One exported column: its header name and its full (un-ranged) frame. */
export interface WaveformExportColumn {
  name: string;
  values: Float64Array;
  /** Set when the curve is drawn as it is although Δ is on: its reference has another length. */
  unsubtracted?: true;
}

/** The points of a recorded curve, as drawn. */
export interface WaveformExportRecorded {
  /** Its label, with the time of its data. */
  name: string;
  /** Whether Δ = curve − reference is drawn. */
  delta: boolean;
  /** The element each point came from; NaN for a gap. */
  elements: ArrayLike<number | null>;
  values: Float64Array;
  /** Where the points are drawn, when that is along an X source. */
  x: { name: string; values: Float64Array } | null;
}

/** What the canvas published, as the export reads it. */
export interface WaveformExport {
  /** Publish time, ms since the epoch; stamps the file name. */
  time: number;
  /** The drawn Live curves in colour order; already Δ when `delta` is on. */
  curves: readonly WaveformExportColumn[];
  /** The reference frame, exported raw as its own column; null for none or hidden. */
  reference: WaveformExportColumn | null;
  /** The X source; its column is written only when usable and published. */
  x: { name: string; values: Float64Array | null; usable: boolean } | null;
  /** Element range; null = all elements. */
  range: WaveformElementRange | null;
  /** Whether the curve columns hold Δ = live − reference. */
  delta: boolean;
  /** The curves of a view opened from a record; absent without any. */
  recorded?: readonly WaveformExportRecorded[];
}

/** The recorded curves the chart draws, without trails, as the export reads them. */
export function recordedExport(
  state: WaveformState,
  model: WaveformModel
): WaveformExportRecorded[] {
  const drawn = new Map(recordedSeries({ state, model }).map((d) => [d.id, d]));
  return (model.recorded ?? []).flatMap(({ curve, at }) => {
    const d = drawn.get(recordedId(curve.id));
    const elements = curve.columns?.i;
    if (d === undefined || d.kind === 'trail' || elements === undefined) return [];
    const { name, values, x } = d;
    const delta = model.delta.on && curve.columns?.ref !== undefined;
    const alongSource = at === 'x' && model.xAxis.mode === 'source';
    return [
      {
        name,
        delta,
        elements,
        values,
        x: alongSource ? { name: model.xAxis.label, values: x } : null,
      },
    ];
  });
}

/** `values` by the element they came from. */
function byElement(
  { elements }: WaveformExportRecorded,
  values: Float64Array
): Map<number, number> {
  const out = new Map<number, number>();
  values.forEach((v, k) => {
    const element = elements[k];
    if (element !== null && Number.isFinite(element)) out.set(element, v);
  });
  return out;
}

const finiteText = (v: number | undefined): string => (Number.isFinite(v) ? String(v) : '');

function rangeLabel(range: WaveformElementRange | null): string {
  if (range === null || (range.first === undefined && range.last === undefined)) return 'all';
  return `${range.first ?? ''}..${range.last ?? ''}`;
}

/** The CSV of the published frames over the element range. */
export function waveformCsv(data: WaveformExport): string {
  const columns: { header: string; at: (element: number) => string }[] = [];
  const push = (header: string, values: Float64Array) =>
    columns.push({ header, at: (i) => finiteText(values[i]) });
  if (data.x !== null && data.x.usable && data.x.values !== null) push(data.x.name, data.x.values);
  for (const { name, values, unsubtracted } of data.curves) {
    push(data.delta && !unsubtracted ? `Δ ${name}` : name, values);
  }
  if (data.reference !== null) push(data.reference.name, data.reference.values);

  // The rows span the drawn frames (the X source alone draws nothing).
  let len = 0;
  for (const c of data.curves) len = Math.max(len, c.values.length);
  if (data.reference !== null) len = Math.max(len, data.reference.values.length);
  const { start, end } = elementSpan(len, data.range);
  const rows = new Set(freshIndex(start, end - start));

  // The points of a record are not cut to the element range: the chart draws them all.
  for (const curve of data.recorded ?? []) {
    const { name, delta, values, x } = curve;
    const add = (header: string, column: Float64Array) => {
      const points = byElement(curve, column);
      for (const element of points.keys()) rows.add(element);
      columns.push({ header, at: (i) => finiteText(points.get(i)) });
    };
    if (x !== null) add(`${x.name}: ${name}`, x.values);
    add(delta ? `Δ ${name}` : name, values);
  }

  const lines = [
    '# canopy waveform export',
    `# delta: ${data.delta ? 'on (live − reference)' : 'off'}`,
    `# elements: ${rangeLabel(data.range)}`,
    ['element', ...columns.map((c) => csvField(c.header))].join(','),
  ];
  for (const i of [...rows].sort((a, b) => a - b)) {
    lines.push([String(i), ...columns.map((c) => c.at(i))].join(','));
  }
  return lines.join('\n') + '\n';
}

/** `waveform-<iso>.<ext>`, the ISO time with `:` and `.` made file-safe. */
export function waveformFileName(time: number, ext: 'csv' | 'png'): string {
  const d = new Date(time);
  const stamp = Number.isNaN(d.getTime()) ? 'empty' : d.toISOString().replace(/[:.]/g, '-');
  return `waveform-${stamp}.${ext}`;
}

/** Download the CSV of the published frames. */
export function downloadWaveformCsv(data: WaveformExport): void {
  const blob = new Blob([waveformCsv(data)], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  downloadHref(url, waveformFileName(data.time, 'csv'));
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const PIXEL_RATIO = 2;

/**
 * The chart as a PNG source for Export PNG and Post to e-log: the chart's
 * data URL with every drawing overlay in its stage composed on top; the chart
 * alone (and synchronously) when `drawingsHidden`, when no overlay is mounted,
 * or when the chart yields no data URL. A failed compose falls back to the chart.
 */
export function waveformPngSource(chart: ChartImage, drawingsHidden: boolean): PngSource {
  return chartPngSource(chart, drawingsHidden);
}

/** Download the chart (with its drawings unless hidden) as a PNG. */
export function downloadWaveformPng(
  chart: ChartImage,
  backgroundColor: string,
  time: number,
  drawingsHidden = false
): void {
  const fileName = waveformFileName(time, 'png');
  const href = waveformPngSource(chart, drawingsHidden).getDataURL({
    type: 'png',
    pixelRatio: PIXEL_RATIO,
    backgroundColor,
  });
  if (typeof href === 'string') downloadHref(href, fileName);
  else void href.then((url) => downloadHref(url, fileName));
}
