// The query of a page opened from a record: complete, read by one rule.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation } from '../../annotations/model';
import { defaultMetrics } from '../../statistics/model';
import { addPv, apply, removePv } from './edit';
import { CORRELATION_METRICS } from './metrics';
import {
  defaultCorrelationState,
  MAX_QUERY_BYTES,
  normalizeCorrelationState,
  parseCorrelationQuery,
  parseCorrelationRecordQuery,
  recordedSet,
  recordedSetId,
  serializeCorrelationQuery,
  serializeCorrelationRecordQuery,
  type CorrelationRecord,
  type CorrelationShown,
  type CorrelationState,
} from './query';

const X = 'SIM:X';
const A = 'SIM:Y:A';
const B = 'SIM:Y:B';
const T = 'SIM:TRIG';

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const bytes = (q: string) => new TextEncoder().encode(q).length;
const keepOf = (q: string) => new URLSearchParams(q).get('keep')?.split(',') ?? [];

function note(i: number, text: string, more: Partial<Annotation> = {}): Annotation {
  return {
    id: `annotation-${i}`,
    kind: 'note',
    points: [{ t: i, v: i / 3 }],
    axisId: A,
    color: '#123456',
    width: 1.5,
    text,
    ...more,
  };
}

// Every setting away from its default.
function everything(): CorrelationState {
  return normalizeCorrelationState({
    x: X,
    ys: [A, B],
    trigger: { mode: 'pv', pv: T },
    n: 250,
    lookback: '2h',
    view: 'density',
    axes: 'split',
    dy: B,
    labels: { [X]: 'position', [A]: 'first', [B]: '' },
    colors: { [A]: '#ff8800' },
    hidden: { [B]: true },
    markers: { [A]: { shape: 'diamond', size: 12, opacity: 0.25 }, [B]: { opacity: 0.5 } },
    fit: false,
    readout: true,
    dist: true,
    legend: false,
    grid: false,
    crosshair: true,
    fade: true,
    tooltip: false,
    drag: 'pan',
    drawingTools: false,
    fire: 'falling',
    xScale: { auto: false, min: -2.5, max: 1e-3, log: true },
    yScale: { auto: false, min: 10, max: 2e21, log: true },
    metrics: [
      ...defaultMetrics(CORRELATION_METRICS).slice(0, 2),
      { id: 'c1', label: 'noise', expr: 'std(y) / mean(y)', unit: '', on: true, strip: true },
    ],
    drawings: [note(0, 'kick'), note(1, 'removed Y', { axisId: 'SIM:Y:GONE' })],
  });
}

function shownOf(state: CorrelationState, drawingsHidden = false): CorrelationShown {
  return { state: normalizeCorrelationState(state), drawingsHidden };
}

function recordOf(state: CorrelationState, sets: string[] = [A, B]): CorrelationRecord {
  return { ...shownOf(state), sets };
}

// What the page shows after it wrote its query and loaded again.
function reload(shown: CorrelationShown, record: CorrelationRecord): CorrelationShown {
  return parseCorrelationRecordQuery(serializeCorrelationRecordQuery(shown, record).query, record);
}

// Drawing ids are not written.
function comparable({ state, drawingsHidden }: CorrelationShown): unknown {
  return {
    drawingsHidden,
    state: { ...state, drawings: state.drawings.map((a) => ({ ...a, id: '' })) },
  };
}

function expectSameAfterReload(shown: CorrelationShown, record: CorrelationRecord): void {
  expect(comparable(reload(shown, record))).toEqual(comparable(shown));
  expect(warn).not.toHaveBeenCalled();
}

const all = everything();
const defaults = defaultCorrelationState();

describe('the complete query', () => {
  it('writes every setting of a default view', () => {
    const { query, lost } = serializeCorrelationRecordQuery(shownOf(defaults), recordOf(all));
    expect(query.replace(/&m=[^&]*/g, '')).toBe(
      'dt=1&n=1000&lookback=1h&view=scatter&axes=shared' +
        '&fit=1&readout=0&dist=0&legend=1&grid=1&cross=0&fade=0&tip=1&drag=zoom&rail=1' +
        '&xauto=1&xlog=0&yauto=1&ylog=0&dhide='
    );
    expect(new URLSearchParams(query).getAll('m')).toHaveLength(
      defaultMetrics(CORRELATION_METRICS).length
    );
    expect(lost).toEqual([]);
  });

  const keys = Object.keys(all) as (keyof CorrelationState)[];

  it('covers every setting', () => {
    expect(keys).toEqual(expect.arrayContaining(Object.keys(defaults)));
    for (const key of keys) expect(all[key], key).not.toEqual(defaults[key]);
  });

  it.each(keys)('%s set to its default and back survives a reload', (key) => {
    const atDefault = shownOf({ ...all, [key]: defaults[key] });
    expect(atDefault.state[key]).toEqual(defaults[key]);
    expectSameAfterReload(atDefault, recordOf(all));
    expectSameAfterReload(shownOf(all), recordOf(all));
    // And the other way round: a record with the default, the setting changed.
    expectSameAfterReload(shownOf(all), recordOf(atDefault.state));
  });

  it('its hidden drawings survive a reload, and drawings shown again stay shown', () => {
    const record = recordOf(all);
    expect(serializeCorrelationRecordQuery(shownOf(all, true), record).query).toContain('&dhide=0');
    expectSameAfterReload(shownOf(all, true), record);
    expectSameAfterReload(shownOf(all), { ...record, drawingsHidden: true });
  });

  it('keeps an empty metrics list apart from the default one', () => {
    expectSameAfterReload(shownOf({ ...all, metrics: [] }), recordOf(all));
    expectSameAfterReload(shownOf({ ...defaults, metrics: [] }), recordOf(defaults));
  });

  it('an ordinary page writes none of it', () => {
    const state = { ...defaults, x: X, ys: [A] };
    expect(serializeCorrelationQuery(state)).toBe(
      `x=${X}&y=${A}&dt=1&n=1000&lookback=1h&view=scatter`
    );
  });
});

describe('reading', () => {
  it('gives a missing key its default although the record says otherwise', () => {
    const record = { ...recordOf(all), drawingsHidden: true };
    expect(parseCorrelationRecordQuery(`y=${A}`, record)).toEqual(
      shownOf({ ...defaults, ys: [A] })
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('a query with one added Y leaves every other setting as it was', () => {
    const state = normalizeCorrelationState({ ...all, ys: [], dy: '' });
    const record = recordOf(state);
    const { query } = serializeCorrelationRecordQuery(shownOf(state), record);
    const back = parseCorrelationRecordQuery(`${query}&y=${A}`, record);
    expect(back.state).toMatchObject({ fit: false, axes: 'split', lookback: '2h', x: X });
    expect(comparable(back)).toEqual(comparable(shownOf({ ...state, ys: [A] })));
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes only the kept keys from the record', () => {
    const query = `x=${X}&y=${B}&y=${A}&keep=ann,m,hide,xl,l2,c2,m1`;
    const { state } = parseCorrelationRecordQuery(query, recordOf(all));
    expect(state).toEqual({
      ...defaults,
      x: X,
      ys: [B, A],
      labels: { [X]: 'position', [A]: 'first' },
      colors: { [A]: '#ff8800' },
      markers: { [B]: { opacity: 0.5 } },
      hidden: { [B]: true },
      metrics: all.metrics,
      drawings: all.drawings,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes kept channels from the record', () => {
    const { state } = parseCorrelationRecordQuery('fire=rising&keep=y,x,trig', recordOf(all));
    expect(state).toEqual({
      ...defaults,
      x: X,
      ys: [A, B],
      trigger: { mode: 'pv', pv: T },
      fire: 'rising',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads a value that is both written and kept as written, and says so', () => {
    const query = `y=${A}&y=${B}&hide=1&keep=hide,n`;
    const { state } = parseCorrelationRecordQuery(query, recordOf(all));
    expect(state.hidden).toEqual({ [A]: true });
    expect(state.n).toBe(defaults.n);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain('keep');
  });

  it('reads a timer written beside a kept trigger PV', () => {
    const { state } = parseCorrelationRecordQuery('dt=2&keep=trig', recordOf(all));
    expect(state.trigger).toEqual({ mode: 'timer', dtS: 2 });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain('keep');
  });

  it('reports a kept key of a Y that is not there, and a plot that is not there', () => {
    const read = parseCorrelationRecordQuery(`y=${A}&keep=l2&dhide=1`, recordOf(all));
    expect(read).toEqual(shownOf({ ...defaults, ys: [A] }));
    expect(warn.mock.calls[0][0]).toMatch(/keep l2, dhide/);
  });

  it('the additional keys mean nothing on an ordinary page', () => {
    expect(parseCorrelationQuery(`y=${A}&dhide=0&keep=ann,l1`)).toEqual({ ...defaults, ys: [A] });
    expect(warn).not.toHaveBeenCalled();
    expect(parseCorrelationQuery(`y=${A}&dy=${recordedSet(B)}`).dy).toBe('');
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('the density view of a recorded set', () => {
  const density = { ...defaults, x: X, view: 'density' as const };
  const shown = shownOf({ ...density, dy: recordedSet(B) });
  const record = recordOf(shown.state);

  it('survives a reload without any live Y', () => {
    const { query } = serializeCorrelationRecordQuery(shown, record);
    expect(new URLSearchParams(query).getAll('y')).toEqual([]);
    expect(recordedSetId(reload(shown, record).state.dy)).toBe(B);
    expectSameAfterReload(shown, record);
  });

  it('stays on it when the live Y of the same channel is added to the query', () => {
    const { query } = serializeCorrelationRecordQuery(shown, record);
    const { state } = parseCorrelationRecordQuery(`${query}&y=${B}`, record);
    expect(state).toEqual({ ...shown.state, ys: [B] });
    // And the live one is as good a choice, told apart from it.
    expectSameAfterReload(shownOf({ ...state, dy: B }), record);
    expectSameAfterReload(shownOf(state), record);
  });

  it('is named by its curve id alone while no Y has that name', () => {
    const read = (query: string) => parseCorrelationRecordQuery(query, record).state.dy;
    expect(read(`x=${X}&y=${A}&view=density&dy=${B}`)).toBe(recordedSet(B));
    expect(read(`x=${X}&y=${B}&view=density&dy=${B}`)).toBe(B);
    expect(warn).not.toHaveBeenCalled();
  });

  it('holds through edits', () => {
    const added = addPv(shown.state, 'y', B).state;
    expect(added.dy).toBe(recordedSet(B));
    expect(removePv(added, 'y', B).dy).toBe(recordedSet(B));
    expect(apply(added, (s) => ({ ...s, fit: false })).dy).toBe(recordedSet(B));
    // A live Y still goes with its removal.
    expect(removePv({ ...added, dy: B }, 'y', B).dy).toBe('');
  });

  it('falls back to the default for a set the record does not have, and says so', () => {
    for (const dy of ['SIM:NONE', recordedSet('SIM:NONE'), 'recorded:']) {
      warn.mockClear();
      expect(parseCorrelationRecordQuery(`x=${X}&dy=${dy}`, record).state.dy).toBe('');
      expect(warn.mock.calls[0][0]).toContain('dy');
    }
  });
});

describe('over the limit', () => {
  const many = Array.from({ length: 40 }, (_, i) => note(i, `${i}:${'n'.repeat(120)}`));
  const long = shownOf({ ...all, drawings: many });
  const record = recordOf(long.state);

  it('names the key that does not fit in keep, and restores the whole view', () => {
    const { query, lost, shed } = serializeCorrelationRecordQuery(long, record, { reserve: 40 });
    expect(keepOf(query)).toEqual(['ann']);
    expect(query).not.toContain('ann={');
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES - 40);
    expect(lost).toEqual([]);
    expect(shed).toEqual({ dropped: 0, trimmed: 0 });
    expectSameAfterReload(long, record);
  });

  it('restores a setting switched to its default beside a kept key', () => {
    expectSameAfterReload(
      shownOf({ ...long.state, fit: true, yScale: undefined, lookback: '1h' }),
      record
    );
  });

  it('leaves room for the page keys, also without drawings', () => {
    const labels = { [A]: '\u00e4'.repeat(80) };
    const { state } = shownOf({ ...all, drawings: [], labels });
    const plain = bytes(serializeCorrelationRecordQuery(shownOf(state), recordOf(state)).query);
    const reserve = MAX_QUERY_BYTES - plain + 1;
    const { query } = serializeCorrelationRecordQuery(shownOf(state), recordOf(state), { reserve });
    expect(keepOf(query)).toEqual(['l1']);
    expect(bytes(query) + reserve).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(parseCorrelationRecordQuery(query, recordOf(state)).state).toEqual(state);
  });

  it('never replaces an edited drawing by the one of the record', () => {
    const drawings = many.map((a, i) => (i === 0 ? { ...a, text: 'edited' } : a));
    const { query, lost, shed } = serializeCorrelationRecordQuery(
      shownOf({ ...long.state, drawings }),
      record
    );
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(keepOf(query)).not.toContain('ann');
    expect(shed.trimmed + shed.dropped).toBeGreaterThan(0);
    expect(lost.length).toBeGreaterThan(0);
    const back = parseCorrelationRecordQuery(query, record).state.drawings;
    expect(back).toHaveLength(many.length - shed.dropped);
    expect(back.map((a) => a.text)).not.toContain(many[0].text);
  });

  it('a deleted drawing stays deleted', () => {
    expectSameAfterReload(shownOf({ ...long.state, drawings: many.slice(0, 1) }), record);
  });

  it('writes an edited value whole when keeping the others makes room', () => {
    const edited = { ...long.state, labels: { [A]: 'edited' } };
    const { query, lost } = serializeCorrelationRecordQuery(shownOf(edited), record);
    expect(keepOf(query)).toEqual(['ann']);
    expect(lost).toEqual([]);
    expectSameAfterReload(shownOf(edited), record);
  });

  const eight = (length: number) =>
    Array.from({ length: 8 }, (_, i) => `SIM:${'X'.repeat(length)}:${i}`);

  it('says which edited values a reload loses, and does not bring back the old ones', () => {
    const ys = eight(100);
    const labelled = (label: string) => Object.fromEntries(ys.map((y) => [y, label]));
    const state = { ...defaults, x: X, ys, labels: labelled('recorded') };
    const from = recordOf(state);
    const shown = shownOf({ ...state, labels: labelled('\u20ac'.repeat(80)) });
    const { query, lost } = serializeCorrelationRecordQuery(shown, from);
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    const back = parseCorrelationRecordQuery(query, from).state;
    expect(back.ys).toEqual(ys);
    const left = Object.values(back.labels);
    expect(left).not.toContain('recorded');
    expect(lost).toEqual([`${8 - left.length} labels`]);
  });

  it('drops live Ys last, and counts them', () => {
    const ys = eight(700);
    const from = recordOf(defaults);
    const shown = shownOf({ ...defaults, x: X, ys });
    const { query, lost } = serializeCorrelationRecordQuery(shown, from);
    const back = parseCorrelationRecordQuery(query, from).state.ys;
    expect(back).toEqual(ys.slice(0, back.length));
    expect(lost).toEqual([`${8 - back.length} live curves`]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('names no kept key of a live Y it drops', () => {
    const ys = eight(700);
    const colors = Object.fromEntries(ys.map((y) => [y, '#010203']));
    const from = recordOf({ ...defaults, x: X, ys, colors });
    const shown = shownOf({ ...from.state, ys: [...ys].reverse() });
    const { query, lost } = serializeCorrelationRecordQuery(shown, from);
    const back = parseCorrelationRecordQuery(query, from).state;
    expect(back.ys.length).toBeLessThan(8);
    expect(Object.keys(back.colors)).toEqual(back.ys);
    expect(lost).toEqual([`${8 - back.ys.length} live curves`]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('says that all is lost when a name alone is over the limit', () => {
    const from = recordOf(all);
    const x = `SIM:${'X'.repeat(MAX_QUERY_BYTES)}`;
    const { query, lost, linkable } = serializeCorrelationRecordQuery(shownOf({ ...all, x }), from);
    expect(lost).toEqual(['every setting and live curve']);
    expect(linkable).toBe(false);
    expect(parseCorrelationRecordQuery(query, from).state).toEqual(defaults);
  });

  it('keeps long channels when they are the record\u2019s', () => {
    const long = `SIM:${'T'.repeat(3000)}`;
    const state = { ...defaults, x: `SIM:${'X'.repeat(3000)}`, ys: eight(700) };
    const shown = shownOf({ ...state, trigger: { mode: 'pv', pv: long }, fire: 'rising' });
    const { query } = serializeCorrelationRecordQuery(shown, recordOf(shown.state));
    expect(keepOf(query)).toEqual(expect.arrayContaining(['y', 'x']));
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expectSameAfterReload(shown, recordOf(shown.state));
  });
});

describe('linkable', () => {
  const linkable = (shown: CorrelationShown, record = recordOf(all)) =>
    serializeCorrelationRecordQuery(shown, record).linkable;

  it('is true when an ordinary page with the query shows the same view', () => {
    for (const shown of [shownOf(all), shownOf(defaults), shownOf({ ...all, metrics: [] })]) {
      expect(linkable(shown)).toBe(true);
      const { query } = serializeCorrelationRecordQuery(shown, recordOf(all));
      expect(comparable(shownOf(parseCorrelationQuery(query)))).toEqual(comparable(shown));
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('is false when the view holds what an ordinary link cannot state', () => {
    expect(linkable(shownOf(all, true))).toBe(false);
    expect(linkable(shownOf({ ...all, dy: recordedSet(B) }))).toBe(false);
  });

  it('is false when a key is kept or a value shed', () => {
    const drawings = Array.from({ length: 40 }, (_, i) => note(i, 'n'.repeat(120)));
    const long = shownOf({ ...all, drawings });
    expect(linkable(long, recordOf(long.state))).toBe(false);
    expect(linkable(long)).toBe(false);
  });
});
