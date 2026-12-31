// Opening Correlation from a record: what the page shows of it, beside what it
// collects live.
//
// A recorded view has every set of the record and no live Y; a live view has
// the settings with their Ys, and from the record only the sets that were
// recorded before. Both keep every other setting. The first opening shows that.
// After it the page's own query is the complete state (../query.ts), and the
// record gives only what the query leaves to it.
//
// The sets of a record have the Clear cut taken off already. A live view gets
// it back, for as long as it collects what was cleared: the same PVs over the
// same lookback, which still reaches back to it.
//
// A Y that was hidden stays hidden: its set says so itself (`look.hidden`),
// because a recorded view, logged again, has no live Y whose setting says it.
//
// A page opened from a record connects when it first collects, so a recorded
// view needs no service.

import { parseSpanMs } from '../../../api/time';
import { isEmbedded } from '../../../embed/embedded';
import { PAGE_KEYS } from '../../../embed/pageKeys';
import type { OpenRequest } from '../../../record/messages';
import { recordedCurves, type RecordedCurve } from '../../../record/recordedCurves';
import type { ToolRecord, ToolRecordCurve, ToolRecordFit } from '../../../record/types';
import { BENCH_KEY } from '../../shared/renderMark';
import type { MetaPVService } from '../../shared/pvTracker';
import type { HealthPVSource } from '../health';
import type { StoredStatistics } from '../metrics';
import type { CorrelationLook } from '../plotOption';
import {
  CORRELATION_AXES,
  defaultCorrelationState,
  densityY,
  MAX_N,
  MIN_DT_S,
  normalizeCorrelationState,
  parseCorrelationRecordQuery,
  recordedSet,
  recordedSetId,
  type CorrelationRecord,
  type CorrelationShown,
  type CorrelationState,
} from '../query';
import type { FrameLike } from '../stats';
import type { CorrelationRecordPage } from '../stateOut';
import type { FormulaEngineFactory } from '../useTable';
import type { CorrelationSettings } from './settings';

/** A page opened from a record; one object for its life. */
export interface OpenedCorrelation {
  show: OpenRequest['show'];
  /** What the record holds, as the query is read and written against it. */
  record: CorrelationRecord;
  /** What the page opens with. */
  view: CorrelationShown;
  /** Every set from the record. */
  curves: readonly RecordedCurve[];
  /** Those of `curves` the plot draws (`isDrawn`). */
  drawn: readonly RecordedCurve[];
  /** The lines the record holds of `curves`. */
  fits: readonly ToolRecordFit[];
  stored: StoredStatistics;
  /** The Clear cut of the settings, in a live view. */
  cut: number | null;
}

/** Whether the plot draws a recorded set: not when its Y was hidden when logged. */
export const isDrawn = ({ look }: RecordedCurve): boolean =>
  (look as CorrelationLook).hidden !== true;

const NOT_A_CORRELATION = 'This record does not hold a Correlation view.';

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

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInstant = (value: unknown): boolean =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
const isNumber = (value: unknown): value is number => Number.isFinite(value);

const damaged = (what: string) => new Error(`This record is damaged: ${what}.`);

/** The settings of the record; throws one sentence when a view cannot be made of them. */
function readSettings(settings: unknown): CorrelationSettings {
  const read = {
    ...defaultCorrelationState(),
    drawingsHidden: false,
    cut: null,
    ...(isObject(settings) ? settings : {}),
  } as CorrelationSettings;
  const { x, ys, trigger, n, lookback, view, axes, dy, cut } = read;
  const ok =
    isObject(settings) &&
    typeof x === 'string' &&
    Array.isArray(ys) &&
    ys.every((y) => typeof y === 'string') &&
    isObject(trigger) &&
    (trigger.mode === 'pv'
      ? typeof trigger.pv === 'string'
      : trigger.mode === 'timer' && isNumber(trigger.dtS) && trigger.dtS >= MIN_DT_S) &&
    Number.isInteger(n) &&
    n >= 1 &&
    n <= MAX_N &&
    typeof lookback === 'string' &&
    parseSpanMs(lookback) !== null &&
    (view === 'scatter' || view === 'density') &&
    CORRELATION_AXES.includes(axes) &&
    typeof dy === 'string' &&
    [read.labels, read.colors, read.hidden, read.markers].every(isObject) &&
    Array.isArray(read.metrics) &&
    Array.isArray(read.drawings) &&
    (cut === null || isNumber(cut));
  if (!ok) throw damaged('its settings cannot be read');
  return read;
}

/** Whether `columns` has an X, a time and a Y of equal length for each point of `curve`. */
function hasPoints({ data }: ToolRecordCurve, columns: ToolRecord['columns']): boolean {
  if (data === null) return true;
  const used = [data?.x, data?.t, data?.y].map((id) =>
    typeof id === 'string' && Object.hasOwn(columns, id) ? columns[id] : undefined
  );
  return used.every((column) => Array.isArray(column) && column.length === used[0]?.length);
}

/** Throws one sentence when a part of the record this page reads does not have its form. */
function checkRecord({ capturedAt, curves, columns, statistics, fits }: ToolRecord): void {
  if (!isInstant(capturedAt)) throw damaged('it does not say when it was made');
  if (![curves, statistics, fits].every(Array.isArray) || !isObject(columns)) {
    throw damaged('it has no data');
  }
  for (const curve of curves) {
    if (!isObject(curve) || typeof curve.id !== 'string') throw damaged('a curve has no id');
    const { id, label, look, counts, time } = curve;
    const instants = time === null ? [] : 'at' in time ? [time.at] : [time.from, time.to];
    if (typeof label !== 'string' || !isObject(look) || !isObject(counts)) {
      throw damaged(`curve ${id} does not say how it is drawn`);
    }
    if (!instants.every(isInstant)) throw damaged(`curve ${id} has a time that cannot be read`);
    if (!hasPoints(curve, columns)) throw damaged(`the points of curve ${id} cannot be read`);
  }
}

/** The set the density view showed, by its curve id; undefined when the view had none. */
function densitySet(
  state: CorrelationState,
  curves: readonly ToolRecordCurve[]
): string | undefined {
  const chosen = densityY(state);
  const recorded = recordedSetId(chosen);
  if (recorded !== null && curves.some(({ id }) => id === recorded)) return recorded;
  // A Y without a source was not in the table.
  const inTable = curves.filter((c) => c.recorded === null && c.counts.source !== null);
  const shown = inTable.length > 0 ? inTable : curves;
  return (shown.find((c) => c.channel === chosen) ?? shown[0])?.id;
}

/**
 * What the page shows of the record the host sent, given the page's own
 * `search`. Throws one sentence for the operator when the record is not one
 * this tool opens.
 */
export function openCorrelation(
  { show, source, record: sent }: OpenRequest,
  search: string
): OpenedCorrelation {
  const record = sent as ToolRecord;
  if (record.kind !== 'tool' || record.tool?.id !== 'correlation') {
    throw new Error(NOT_A_CORRELATION);
  }
  // Only settings of a known version come here (`supportedTool`).
  const settings = readSettings(record.tool.settings);
  checkRecord(record);

  const state = normalizeCorrelationState(settings);
  const isHidden = ({ channel, look, recorded }: ToolRecordCurve) =>
    recorded === null
      ? channel !== null && Object.hasOwn(state.hidden, channel)
      : (look as CorrelationLook).hidden === true;
  const hidden = new Set(record.curves.filter(isHidden).map(({ id }) => id));
  const curves = recordedCurves(record, source, show).curves.map((curve) =>
    hidden.has(curve.id) ? { ...curve, look: { ...curve.look, hidden: true } } : curve
  );
  const drawn = curves.filter(isDrawn);

  let shown = state;
  if (show === 'recorded') {
    const set = densitySet(
      state,
      record.curves.filter(({ id }) => !hidden.has(id))
    );
    // The X that was drawn: a paused view can have another one chosen already.
    const measured = record.curves.find((c) => c.recorded === null)?.xChannel?.name;
    shown = normalizeCorrelationState({
      ...state,
      x: measured ?? state.x,
      ys: [],
      dy: set === undefined ? '' : recordedSet(set),
    });
  }
  const held: CorrelationRecord = {
    state: shown,
    drawingsHidden: settings.drawingsHidden === true,
    sets: drawn.map(({ id }) => id),
  };
  const query = ownQuery(search);
  const ids = new Set(curves.map(({ id }) => id));
  return {
    show,
    record: held,
    view: query === '' ? held : parseCorrelationRecordQuery(query, held),
    curves,
    drawn,
    fits: record.fits.filter((f) => ids.has(f.curve)),
    stored: { statistics: record.statistics, metrics: state.metrics },
    cut: show === 'live' && reaches(settings) ? settings.cut : null,
  };
}

/** Whether the lookback, up to now, has rows the Clear cut takes off; `cut` is in ns. */
function reaches({ cut, lookback }: CorrelationSettings): boolean {
  const span = parseSpanMs(lookback);
  return cut !== null && span !== null && cut / 1e6 > Date.now() - span;
}

/** What a Clear holds for: the PVs of the table and its lookback. */
const clearedOf = ({ x, ys, trigger, lookback }: CorrelationState): string =>
  JSON.stringify([x, ys, trigger.mode === 'pv' ? trigger.pv : null, lookback]);

/** The Clear cut a page with `state` opens with. */
export function openCut(
  { cut, record }: OpenedCorrelation,
  state: CorrelationState
): number | null {
  return clearedOf(state) === clearedOf(record.state) ? cut : null;
}

/** The page as its query is written, for the answer to the host and every later report. */
export function recordPage(
  { record, curves }: OpenedCorrelation,
  cut: number | null,
  drawingsHidden: boolean
): CorrelationRecordPage {
  return { record, drawingsHidden, unstated: curves.length > 0 || cut !== null };
}

/** `2026-12-21 17:02:29 UTC`, or with ` to ` and the end; its date is left out when it is the same. */
function periodText(from: number, to: number): string {
  const [a, b] = [from, to].map((ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' '));
  if (a === b) return `${a} UTC`;
  return `${a} to ${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b} UTC`;
}

/**
 * What the page says of the data it has from records: the time of the sets,
 * apart for each record they were first logged in. Null when everything it
 * shows is live.
 */
export function recordMark({ show, drawn }: OpenedCorrelation): string | null {
  const periods = new Map<string, number[]>();
  for (const { time, recorded } of drawn) {
    if (time === null) continue;
    const covered = 'at' in time ? [time.at] : [time.from, time.to];
    const known = periods.get(recorded.source) ?? [];
    periods.set(recorded.source, [...known, ...covered.map((t) => Date.parse(t))]);
  }
  const data = [...periods.values()].map((ms) => periodText(Math.min(...ms), Math.max(...ms)));
  if (data.length > 0) return `Recorded data: ${data.join('; ')}`;
  return show === 'recorded' ? 'Recorded view without data' : null;
}

/** The unit of each channel of `curves`, as the record has it. */
export function recordedUnits(curves: readonly RecordedCurve[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const { channel, units, xChannel } of curves) {
    if (xChannel?.units) out.set(xChannel.name, xChannel.units);
    if (channel !== null && units !== null) out.set(channel, units);
  }
  return out;
}

/** The newest row of `curves` as a frame, which an export without live rows is named for. */
export function newestRecorded(curves: readonly RecordedCurve[]): FrameLike | null {
  const times = curves.flatMap(({ columns }) => Array.from(columns?.t ?? []).slice(-1));
  const known = times.filter(isNumber);
  if (known.length === 0) return null;
  const tsNs = [Math.max(...known) * 1e6];
  return { table: { tsNs, columns: {}, inputs: {}, totalRows: 1 }, columnPvs: {} };
}

/** Calls `connect` before the first of the calls made through it, and once. */
function connecting(connect: () => void) {
  let connected = false;
  return <T>(call: () => T): T => {
    if (!connected) {
      connected = true;
      connect();
    }
    return call();
  };
}

/** What the page reads of its Hare service. */
type PageHare = MetaPVService & HealthPVSource;

/** `hare`, handed over unconnected, connected when a channel is first listened to. */
export function hareOnUse(hare: PageHare & { connect(): void }): PageHare {
  const connected = connecting(() => hare.connect());
  return {
    subscribe: (pv, listener) => connected(() => hare.subscribe(pv, listener)),
    getMeta: (pv) => hare.getMeta(pv),
    getSnapshot: (pv) => hare.getSnapshot(pv),
    get status() {
      return hare.status;
    },
  };
}

/** The services `create` makes, each connected with its first subscription. */
export function engineOnUse(create: FormulaEngineFactory): FormulaEngineFactory {
  return (options) => {
    const engine = create(options);
    const connected = connecting(() => engine.connect());
    return {
      get status() {
        return engine.status;
      },
      // The first subscription connects.
      connect: () => {},
      dispose: () => engine.dispose(),
      subscribe: (spec, opts) => connected(() => engine.subscribe(spec, opts)),
    };
  };
}
