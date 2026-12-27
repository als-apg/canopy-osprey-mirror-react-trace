// Opening Waveform from a record: what the page shows of it, beside what runs
// live.
//
// A recorded view has every curve from the record and no live one; a live view
// has the settings with their live curves, and from the record only what was
// not live there: a snapshot, the frozen shot and curves that were recorded
// before. Both keep every other setting. The first opening shows that. After
// it the page's own query is the complete state (query/parse.ts), and the
// record gives only what the query leaves to it.
//
// The snapshot goes back into the state, at the elements the record holds. The
// frozen shot stays a list of recorded curves: the state has a shot of the
// record's time without frames, which stands for them until it is released.

import { BENCH_KEY } from '../../shared/renderMark';
import { isEmbedded } from '../../../embed/embedded';
import { PAGE_KEYS } from '../../../embed/pageKeys';
import type { OpenRequest } from '../../../record/messages';
import {
  recordedCurves,
  type RecordedCurve,
  type RecordedView,
} from '../../../record/recordedCurves';
import type { ToolRecord, ToolRecordTime } from '../../../record/types';
import type { HeldShot } from '../menu';
import type { StoredStatistics } from '../metrics';
import {
  defaultWaveformState,
  normalizeWaveformState,
  parseWaveformRecordQuery,
  type WaveformSnapshot,
  type WaveformState,
  type WaveformView,
} from '../query';
import type { WaveformRecordPage } from '../stateOut';
import { WAVEFORM_SETTINGS_VERSION, type WaveformSettings } from './settings';

/** A page opened from a record; one object for its life. */
export interface OpenedWaveform {
  show: OpenRequest['show'];
  /** What the record holds, as the query is read and written against it. */
  record: WaveformView;
  /** What the page opens with. */
  view: WaveformView;
  /** The curves from the record, with its frozen shot. */
  withShot: RecordedView;
  /** The same without the frozen shot, once it is released or replaced. */
  withoutShot: RecordedView;
  stored: StoredStatistics;
}

const NOT_A_WAVEFORM = 'This record does not hold a Waveform view.';

/** Whether the host opens this page with a record: it draws nothing before that arrives. */
export function isFromRecord(): boolean {
  return isEmbedded() && new URLSearchParams(window.location.search).get('fromrecord') === '1';
}

/** The state's own query: `search` without the keys that configure the page. */
function ownQuery(search: string): string {
  const params = new URLSearchParams(search);
  for (const key of [...PAGE_KEYS, BENCH_KEY]) params.delete(key);
  return params.toString();
}

const instant = (time: ToolRecordTime | null): number | null =>
  time !== null && 'at' in time ? Date.parse(time.at) : null;

/** The snapshot of the settings with its values from the record, NaN where the record has none. */
function returnedSnapshot(
  { snapshots }: RecordedView,
  { kind, time, style, rolling }: Omit<WaveformSnapshot, 'frames' | 'spread'>
): WaveformSnapshot {
  const frames: Record<string, Float64Array> = {};
  const spread: Record<string, Float64Array> = {};
  for (const { channel, reference, i, ref, sigma } of snapshots) {
    if (instant(reference.time) !== time || Object.hasOwn(frames, channel)) continue;
    const length = reference.length ?? (i.at(-1) ?? -1) + 1;
    const whole = (values: readonly (number | null)[]) => {
      const out = new Float64Array(length).fill(NaN);
      i.forEach((element, k) => (out[element] = values[k] ?? NaN));
      return out;
    };
    frames[channel] = whole(ref);
    if (sigma !== null) spread[channel] = whole(sigma);
  }
  return {
    kind,
    time,
    frames,
    ...(Object.keys(spread).length > 0 ? { spread } : {}),
    ...(style !== undefined ? { style } : {}),
    ...(rolling !== undefined ? { rolling } : {}),
  };
}

function stateOf(
  { reference, ...settings }: WaveformSettings,
  recorded: RecordedView
): WaveformState {
  return normalizeWaveformState({
    ...defaultWaveformState(),
    ...settings,
    reference: reference?.kind === 'snapshot' ? returnedSnapshot(recorded, reference) : reference,
  });
}

function shotOf(curves: readonly RecordedCurve[]): HeldShot | null {
  const shot = curves.find((c) => c.role === 'held');
  return shot === undefined ? null : { time: instant(shot.time) ?? 0, live: {} };
}

/**
 * What the page shows of the record the host sent, given the page's own
 * `search`. Throws one sentence for the operator when the record is not one
 * this tool opens.
 */
export function openWaveform(
  { show, source, record: sent }: OpenRequest,
  search: string
): OpenedWaveform {
  const record = sent as ToolRecord;
  if (record.kind !== 'tool' || record.tool?.id !== 'waveform') throw new Error(NOT_A_WAVEFORM);
  const { settingsVersion } = record.tool;
  if (settingsVersion !== WAVEFORM_SETTINGS_VERSION) {
    throw new Error(
      `This Waveform view was recorded with settings of version ${settingsVersion}; ` +
        `this tool opens version ${WAVEFORM_SETTINGS_VERSION}.`
    );
  }
  const settings = record.tool.settings as unknown as WaveformSettings;
  const withShot = recordedCurves(record, source, show);
  const { curves } = withShot;
  const state = stateOf(settings, withShot);
  const view: WaveformView = {
    state: show === 'live' ? state : normalizeWaveformState({ ...state, pvs: [] }),
    held: shotOf(curves),
    drawingsHidden: settings.drawingsHidden,
  };
  const query = ownQuery(search);
  return {
    show,
    record: view,
    view: query === '' ? view : parseWaveformRecordQuery(query, view),
    withShot,
    withoutShot: { ...withShot, curves: curves.filter((c) => c.role !== 'held') },
    stored: { statistics: record.statistics, settings: state },
  };
}

/** The curves from the record while the page holds the shot `held`. */
export function recordedOf(opened: OpenedWaveform, held: HeldShot | null): RecordedView {
  const { record, withShot, withoutShot } = opened;
  return held !== null && held.live === record.held?.live ? withShot : withoutShot;
}

/** The page as its query is written, for the answer to the host and every later report. */
export function recordPage(
  opened: OpenedWaveform,
  held: HeldShot | null,
  drawingsHidden: boolean
): WaveformRecordPage {
  const unstated = recordedOf(opened, held).curves.length > 0;
  return { record: opened.record, held, drawingsHidden, unstated };
}

/** `2026-12-21 17:02:29 UTC`, or with ` to ` and the end; its date is left out when it is the same. */
function periodText(from: number, to: number): string {
  const [a, b] = [from, to].map((ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' '));
  if (a === b) return `${a} UTC`;
  return `${a} to ${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b} UTC`;
}

/**
 * What the page says of the data it has from records: the time of the curves,
 * apart for each record they were first logged in, and of the snapshot. Null
 * when everything it shows is live.
 */
export function recordMark(
  { show, record }: OpenedWaveform,
  { curves }: RecordedView,
  reference: WaveformState['reference']
): string | null {
  const periods = new Map<string, number[]>();
  for (const { time, recorded } of curves) {
    if (time === null) continue;
    const covered = 'at' in time ? [time.at] : [time.from, time.to];
    const known = periods.get(recorded.source) ?? [];
    periods.set(recorded.source, [...known, ...covered.map((t) => Date.parse(t))]);
  }
  const data = [...periods.values()].map((ms) => periodText(Math.min(...ms), Math.max(...ms)));
  const parts: string[] = [];
  if (data.length > 0) parts.push(`Recorded data: ${data.join('; ')}`);
  else if (show === 'recorded') parts.push('Recorded view without data');
  const from = record.state.reference;
  if (
    reference?.kind === 'snapshot' &&
    from?.kind === 'snapshot' &&
    reference.frames === from.frames
  ) {
    parts.push(`Recorded snapshot: ${periodText(reference.time, reference.time)}`);
  }
  return parts.length === 0 ? null : parts.join(' · ');
}
