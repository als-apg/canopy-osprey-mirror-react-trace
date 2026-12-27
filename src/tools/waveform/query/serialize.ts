// The Waveform link format; the grammar is documented in docs/waveform.md (Link format).
//
// The serializer: every key is omitted at its default, and an over-long link
// is shed in a fixed order (see `serializeWaveformQueryWithShed`). The complete
// query of a page opened from a record is written in record.ts, from the same
// parts.

import { encodeMetricTokens, metricsAreDefault } from '../../../statistics/model';
import { WAVEFORM_METRICS } from '../metrics';
import { WAVEFORM_CATALOG } from '../../../annotations/catalog';
import { encodeJsonParam } from '../../../annotations/config';
import { encodeContextDrawings, fitContextDrawings } from '../../../annotations/contextLink';
import type { ShedSnapshot } from '../../../annotations/host/shedStore';
import { normalizeWaveformState, own } from './normalize';
import {
  defaultWaveformState,
  MAX_QUERY_BYTES,
  type WaveformSerializeOptions,
  type WaveformShedQuery,
  type WaveformState,
  type WaveformStyle,
} from './state';
import { byteLength, codecOptions, wireFromStyle } from './wire';

// Percent-encode a component, leaving ":" readable (every PV name has one), as
// Trace's and Correlation's serializers do.
export function encodeComponent(v: string): string {
  return encodeURIComponent(v).replace(/%3A/gi, ':');
}

/**
 * The settings, from the reference to the scales, in the order of the link.
 * Each is left out at its default. For a page opened from a record (`record`)
 * each is written at its default too, except the ones whose default is to be
 * absent (a channel, a rolling reference, a scale's limit); `record.snap`
 * says whether the snapshot is the record's. Another snapshot is left out with
 * its `delta`.
 */
export function settingParts(state: WaveformState, record?: { snap: boolean }): string[] {
  const all = record !== undefined;
  const defaults = defaultWaveformState();
  const ref = state.reference;
  const out: string[] = [];
  const set = (key: string, value: string | number, fallback: string | number) => {
    if (all || value !== fallback) out.push(`${key}=${value}`);
  };
  const flag = (key: string, value: boolean, fallback: boolean) =>
    set(key, value ? 1 : 0, fallback ? 1 : 0);
  const limit = (key: string, value: number | undefined) => {
    if (value !== undefined) out.push(`${key}=${value}`);
  };

  if (ref?.kind === 'pv') out.push(`ref=${encodeComponent(ref.pv)}`);
  if (ref?.kind === 'rolling') out.push(`roll=${ref.seconds}`);
  if (record?.snap) out.push('snap=1');
  if (state.xs !== '') out.push(`xs=${encodeComponent(state.xs)}`);
  set('xaxis', state.xAxis, defaults.xAxis);
  if (ref?.kind !== 'snapshot' || record?.snap) flag('delta', state.delta, defaults.delta);
  set('persist', state.persist, defaults.persist);
  set('avg', state.avg, defaults.avg);
  set('hz', state.hz, defaults.hz);
  set('elems', `${state.elems?.first ?? ''}:${state.elems?.last ?? ''}`, ':');
  set('dec', state.dec, defaults.dec);
  set('draw', state.drawAs, defaults.drawAs);
  set('spread', state.spread, defaults.spread);
  flag('legend', state.legend, defaults.legend);
  flag('grid', state.grid, defaults.grid);
  flag('cross', state.crosshair, defaults.crosshair);
  flag('tip', state.tooltip, defaults.tooltip);
  set('drag', state.drag, defaults.drag);
  flag('rail', state.drawingTools !== false, true);
  flag('stats', state.stats, defaults.stats);
  flag('dist', state.dist, defaults.dist);
  flag('yauto', state.yScale?.auto !== false, true);
  limit('ymin', state.yScale?.min);
  limit('ymax', state.yScale?.max);
  flag('ylog', state.yScale?.log === true, false);
  flag('y2auto', state.y2Scale?.auto !== false, true);
  limit('y2min', state.y2Scale?.min);
  limit('y2max', state.y2Scale?.max);
  flag('y2log', state.y2Scale?.log === true, false);
  flag('xauto', state.xScale?.auto !== false, true);
  limit('xmin', state.xScale?.min);
  limit('xmax', state.xScale?.max);
  return out;
}

export function hideParts(state: WaveformState, curves: readonly string[]): string[] {
  return curves
    .filter((pv) => own(state.hidden, pv) === true)
    .map((pv) => `hide=${encodeComponent(pv)}`);
}

export function metricParts(state: WaveformState): string[] {
  return encodeMetricTokens(WAVEFORM_METRICS, state.metrics).map((t) => `m=${encodeComponent(t)}`);
}

/** The `plot` key of the styles in the order of the curves; none when all are automatic. */
export function plotParts(
  styles: readonly (WaveformStyle | undefined)[],
  labels: boolean
): string[] {
  const traces = styles.map((style) => wireFromStyle(style, labels));
  while (traces.length > 0 && Object.keys(traces[traces.length - 1]).length === 0) traces.pop();
  return traces.length === 0 ? [] : [`plot=${encodeComponent(JSON.stringify({ v: 1, traces }))}`];
}

// Serialize a state into the grammar, defaults omitted. The state is put in
// canonical form first, so a value outside its domain is written clamped or
// not at all. A snapshot reference, its style and Δ against it are never
// written. Over 4 KB labels are shed first, then the whole `plot`,
// then trailing Live PVs (never `ref`/`xs`), with one warning. The drawings
// and what of them was shed: see serializeWaveformQueryWithShed.
export function serializeWaveformQuery(
  input: WaveformState,
  opts: WaveformSerializeOptions = {}
): string {
  return serializeWaveformQueryWithShed(input, opts).query;
}

/**
 * The query of `input` and what of its drawings the link could not carry
 *. Shedding order: labels, then the whole `plot` and `m` (as without
 * drawings), then the drawing steps — note text trimmed, then drawings
 * dropped from the end, until the query plus `opts.reserve` fits — then
 * trailing Live PVs; never `ref` or `xs`. A query carrying drawings always
 * fits with the reserve; one without them is exactly the drawing-free link.
 * `shed.dropped` also counts the Δ drawings left out while the reference is a
 * snapshot.
 */
export function serializeWaveformQueryWithShed(
  input: WaveformState,
  opts: WaveformSerializeOptions = {}
): WaveformShedQuery {
  const catalog = opts.catalog ?? WAVEFORM_CATALOG;
  const reserve = Math.max(0, opts.reserve ?? 0);
  const state = normalizeWaveformState(input, catalog);
  const refPv = state.reference?.kind === 'pv' ? state.reference.pv : null;
  const head = settingParts(state);
  // The metric tokens, all or none: the list is written only off the default,
  // and shed with the plot styles.
  const metrics = metricsAreDefault(WAVEFORM_METRICS, state.metrics) ? [] : metricParts(state);

  type Level = 'full' | 'unlabelled' | 'none';
  const encode = (live: string[], level: Level, ann?: string): string => {
    const parts = live.map((pv) => `pv=${encodeComponent(pv)}`);
    parts.push(...head);
    const curves = refPv === null ? live : [...live, refPv];
    parts.push(...hideParts(state, curves));
    if (level === 'full' && state.xLabel !== undefined) {
      parts.push(`xl=${encodeComponent(state.xLabel)}`);
    }
    if (level !== 'none') {
      parts.push(...metrics);
      const styles = curves.map((pv) => own(state.styles, pv));
      parts.push(...plotParts(styles, level === 'full'));
    }
    if (ann !== undefined) parts.push(`ann=${ann}`);
    return parts.join('&');
  };

  // The drawings as written whole. With none written the budget is the plain
  // limit, so a drawing-free link is shed exactly as before drawings existed;
  // with some, it leaves room for the page keys.
  const codec = codecOptions(state);
  const whole = encodeContextDrawings(state.drawings, catalog, codec);
  const annWhole = whole.value === undefined ? undefined : encodeJsonParam(whole.value);
  const budget = annWhole === undefined ? MAX_QUERY_BYTES : MAX_QUERY_BYTES - reserve;
  const wholeShed: ShedSnapshot = { dropped: whole.dropped, trimmed: 0 };

  const full = encode(state.pvs, 'full', annWhole);
  if (byteLength(full) <= budget) return { query: full, shed: wholeShed };

  const unlabelled = encode(state.pvs, 'unlabelled', annWhole);
  if (byteLength(unlabelled) <= budget) {
    console.warn(`Waveform query over ${MAX_QUERY_BYTES} bytes; dropped the curve labels.`);
    return { query: unlabelled, shed: wholeShed };
  }

  // Level none, then the drawing steps: trim note text, drop from the end.
  let shed = wholeShed;
  let out = encode(state.pvs, 'none', annWhole);
  let drawingsWritten = annWhole !== undefined;
  if (annWhole !== undefined && byteLength(out) > budget) {
    const fit = fitContextDrawings(state.drawings, catalog, {
      ...codec,
      queryWith: (ann) => encode(state.pvs, 'none', ann),
      reserve,
    });
    out = fit.query;
    shed = fit.shed;
    drawingsWritten = fit.ann !== undefined;
  }
  const drawingNote =
    shed.dropped > whole.dropped || shed.trimmed > 0
      ? `, shortened ${shed.trimmed} note(s) and left out ${shed.dropped - whole.dropped} drawing(s)`
      : '';
  if (drawingsWritten) {
    console.warn(
      `Waveform query over ${MAX_QUERY_BYTES} bytes; dropped the curve styles${drawingNote}.`
    );
    return { query: out, shed };
  }

  // No drawing fits: trailing Live PVs go, on the plain limit.
  const kept = [...state.pvs];
  out = encode(kept, 'none');
  while (kept.length > 0 && byteLength(out) > MAX_QUERY_BYTES) {
    kept.pop();
    out = encode(kept, 'none');
  }
  console.warn(
    `Waveform query over ${MAX_QUERY_BYTES} bytes; dropped the curve styles${drawingNote} and kept ` +
      `${kept.length} of ${state.pvs.length} Live PVs.`
  );
  return { query: out, shed };
}
