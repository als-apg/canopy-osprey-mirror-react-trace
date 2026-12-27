// The Waveform link format; the grammar is documented in docs/waveform.md (Link format).
//
// The complete query of a page opened from a record. Every setting is written,
// also at its default, because a missing key means the default and never the
// record's value. What the record holds and the link cannot carry is named:
// `snap=1` the snapshot, `held=1` the frozen shot, `keep=` the keys whose
// value is too long. Each is written only while the page still shows what the
// record holds. After an edit the new value is written as far as it fits, as in
// an ordinary link, and the rest is told in `lost`.

import { encodeMetricTokens, metricsAreDefault } from '../../../statistics/model';
import { WAVEFORM_METRICS } from '../metrics';
import { WAVEFORM_CATALOG } from '../../../annotations/catalog';
import { encodeJsonParam } from '../../../annotations/config';
import { encodeContextDrawings, fitContextDrawings } from '../../../annotations/contextLink';
import type { ShedSnapshot } from '../../../annotations/host/shedStore';
import type { Annotation } from '../../../annotations/model';
import { normalizeWaveformState, own, sameValue } from './normalize';
import { encodeComponent, hideParts, metricParts, plotParts, settingParts } from './serialize';
import {
  KEEP_KEYS,
  MAX_QUERY_BYTES,
  type WaveformKeepKey,
  type WaveformRecordQuery,
  type WaveformSerializeOptions,
  type WaveformState,
  type WaveformStyle,
  type WaveformView,
} from './state';
import { byteLength, codecOptions } from './wire';

/** The own style of a snapshot or rolling reference. */
function referenceStyle(state: WaveformState): WaveformStyle | undefined {
  const ref = state.reference;
  return ref === null || ref.kind === 'pv' ? undefined : ref.style;
}

function sameSnapshot(a: WaveformState['reference'], b: WaveformState['reference']): boolean {
  return (
    a?.kind === 'snapshot' && b?.kind === 'snapshot' && a.frames === b.frames && a.time === b.time
  );
}

function sameShot(a: WaveformView['held'], b: WaveformView['held']): boolean {
  return a !== null && b !== null && a.live === b.live && a.time === b.time;
}

// A drawing read from a link has a new id.
function withoutIds(drawings: readonly Annotation[]): object[] {
  return drawings.map((a) => ({ ...a, id: undefined }));
}

function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * The complete query of `view` on a page opened from `record`, which is the
 * object {@link parseWaveformRecordQuery} reads it with. The query plus
 * `opts.reserve`, the page keys, is within the limit: values that equal the
 * record's go into `keep` first, the longest first and the Live PVs last; then
 * edited values are shed in the order of `serializeWaveformQueryWithShed`.
 */
export function serializeWaveformRecordQuery(
  view: WaveformView,
  record: WaveformView,
  opts: WaveformSerializeOptions = {}
): WaveformRecordQuery {
  const catalog = opts.catalog ?? WAVEFORM_CATALOG;
  const reserve = Math.max(0, opts.reserve ?? 0);
  const state = normalizeWaveformState(view.state, catalog);
  const from = normalizeWaveformState(record.state, catalog);
  const ref = state.reference;
  const snap = sameSnapshot(ref, from.reference);
  const newSnapshot = ref?.kind === 'snapshot' && !snap;
  const held = sameShot(view.held, record.held);

  const settings = settingParts(state, { snap });
  const tail = [...(held ? ['held=1'] : []), `dhide=${view.drawingsHidden ? '0' : ''}`];
  const tokens = state.metrics.length === 0 ? ['m='] : metricParts(state);
  const codec = codecOptions(state, snap);
  const whole = encodeContextDrawings(state.drawings, catalog, codec);
  const wholeAnn = whole.value === undefined ? undefined : encodeJsonParam(whole.value);

  let pvs = state.pvs;
  let labels = true;
  let styles = true;
  let ann = wholeAnn;
  const keep = new Set<WaveformKeepKey>();

  const curvesOf = (live: string[]) => (ref?.kind === 'pv' ? [...live, ref.pv] : live);
  // In the order of `plot`: the curves, then the reference's own style.
  const stylesOf = (curves: string[]): (WaveformStyle | undefined)[] => [
    ...curves.map((pv) => own(state.styles, pv)),
    ...(newSnapshot ? [] : [referenceStyle(state)]),
  ];

  // The query's text by key, for the Live PVs, labels and styles still written.
  const parts = (key: WaveformKeepKey): string[] => {
    const curves = curvesOf(pvs);
    switch (key) {
      case 'pv':
        return pvs.map((pv) => `pv=${encodeComponent(pv)}`);
      case 'hide':
        return hideParts(state, curves);
      case 'xl':
        return !labels || state.xLabel === undefined ? [] : [`xl=${encodeComponent(state.xLabel)}`];
      case 'm':
        return styles ? tokens : [];
      case 'plot':
        return styles ? plotParts(stylesOf(curves), labels) : [];
      case 'ann':
        return ann === undefined ? [] : [`ann=${ann}`];
    }
  };
  const written = (key: WaveformKeepKey) => (keep.has(key) ? [] : parts(key));
  const query = (): string =>
    [
      ...written('pv'),
      ...settings,
      ...written('hide'),
      ...written('xl'),
      ...written('m'),
      ...written('plot'),
      ...written('ann'),
      ...tail,
      ...(keep.size > 0 ? [`keep=${KEEP_KEYS.filter((key) => keep.has(key)).join(',')}`] : []),
    ].join('&');
  const fits = () => byteLength(query()) + reserve <= MAX_QUERY_BYTES;

  // Whether the record has the value the page shows.
  const curves = curvesOf(state.pvs);
  const tokensOf = (s: WaveformState) => encodeMetricTokens(WAVEFORM_METRICS, s.metrics);
  const unchanged: Record<WaveformKeepKey, boolean> = {
    pv: sameValue(state.pvs, from.pvs),
    hide: curves.every((pv) => own(state.hidden, pv) === own(from.hidden, pv)),
    xl: state.xLabel === from.xLabel,
    m: sameValue(tokensOf(state), tokensOf(from)),
    plot:
      curves.every((pv) => sameValue(own(state.styles, pv), own(from.styles, pv))) &&
      (ref === null ||
        ref.kind === 'pv' ||
        newSnapshot ||
        sameValue(referenceStyle(state), referenceStyle(from))),
    ann: sameValue(withoutIds(state.drawings), withoutIds(from.drawings)),
  };

  // Drawings the link cannot write come from the record too.
  if (unchanged.ann && whole.dropped > 0) keep.add('ann');
  const size = (key: WaveformKeepKey) => (key === 'pv' ? 0 : byteLength(parts(key).join('&')));
  const candidates = KEEP_KEYS.filter((key) => unchanged[key] && parts(key).length > 0);
  for (const key of candidates.sort((a, b) => size(b) - size(a))) {
    if (fits()) break;
    keep.add(key);
  }

  // Edited values over the limit: labels, styles and metrics, drawings, Live PVs.
  let shed: ShedSnapshot = { dropped: keep.has('ann') ? 0 : whole.dropped, trimmed: 0 };
  if (!fits()) labels = false;
  if (!fits()) styles = false;
  if (!fits() && !keep.has('ann') && ann !== undefined) {
    const fit = fitContextDrawings(state.drawings, catalog, {
      ...codec,
      queryWith: (value) => {
        ann = value;
        return query();
      },
      reserve,
    });
    ann = fit.ann;
    shed = fit.shed;
  }
  while (!fits() && !keep.has('pv') && pvs.length > 0) pvs = pvs.slice(0, -1);

  const lost: string[] = [];
  if (newSnapshot) lost.push(`the new snapshot${state.delta ? ' and its subtraction' : ''}`);
  if (view.held !== null && !held) lost.push('the new frozen shot');
  const looks = keep.has('plot') ? [] : stylesOf(curves);
  const texts = [...looks.map((style) => style?.label), keep.has('xl') ? undefined : state.xLabel];
  if (!labels && texts.some((text) => text !== undefined)) lost.push('the labels');
  if (!styles && plotParts(looks, false).length > 0) lost.push('the curve styles');
  if (!styles && !keep.has('m') && !metricsAreDefault(WAVEFORM_METRICS, state.metrics)) {
    lost.push('the statistics metrics');
  }
  if (shed.trimmed > 0) lost.push(`the full text of ${counted(shed.trimmed, 'note')}`);
  if (shed.dropped > 0) lost.push(counted(shed.dropped, 'drawing'));
  if (pvs.length < state.pvs.length) {
    lost.push(counted(state.pvs.length - pvs.length, 'live curve'));
  }

  const linkable =
    keep.size === 0 &&
    lost.length === 0 &&
    ref?.kind !== 'snapshot' &&
    referenceStyle(state) === undefined &&
    view.held === null &&
    !view.drawingsHidden;
  return { query: query(), shed, lost, linkable };
}
