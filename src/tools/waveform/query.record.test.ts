// The query of a page opened from a record: complete, read by one rule.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation } from '../../annotations/model';
import { defaultMetrics } from '../../statistics/model';
import { WAVEFORM_METRICS } from './metrics';
import {
  defaultWaveformState,
  MAX_QUERY_BYTES,
  normalizeWaveformState,
  parseWaveformQuery,
  parseWaveformRecordQuery,
  serializeWaveformRecordQuery,
  type WaveformReference,
  type WaveformSnapshot,
  type WaveformState,
  type WaveformView,
} from './query';

const A = 'SIM:WAVE:A';
const B = 'SIM:WAVE:B';
const R = 'SIM:WAVE:REF';
const S = 'SIM:WAVE:S';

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
    axisId: 'y',
    color: '#123456',
    width: 1.5,
    text,
    ...more,
  };
}

function snapshot(more: Partial<WaveformSnapshot> = {}): WaveformSnapshot {
  return {
    kind: 'snapshot',
    frames: { [A]: new Float64Array([1, 2, 3]) },
    time: 1_760_000_000_000,
    ...more,
  };
}

function shot(time = 1_760_000_000_000) {
  return { time, live: { [A]: new Float64Array([4, 5, 6]) } };
}

const REFERENCES: Record<string, WaveformReference> = {
  'a channel': { kind: 'pv', pv: R },
  'a rolling mean': { kind: 'rolling', seconds: 90, style: { label: 'mean', color: '#00ff00' } },
  'a snapshot': snapshot({ style: { label: 'golden orbit', width: 2 } }),
};

// Every setting away from its default.
function everything(reference: WaveformReference | null): WaveformState {
  return normalizeWaveformState({
    pvs: [A, B],
    reference,
    xs: S,
    xLabel: 's position',
    xAxis: 'index',
    delta: true,
    persist: 16,
    avg: 64,
    hz: 2,
    elems: { first: 3, last: 40 },
    dec: 1024,
    drawAs: 'band',
    spread: 2,
    legend: false,
    grid: false,
    crosshair: true,
    tooltip: false,
    drag: 'pan',
    drawingTools: false,
    stats: true,
    dist: true,
    metrics: [
      ...defaultMetrics(WAVEFORM_METRICS).slice(0, 3),
      { id: 'c1', label: 'noise', expr: 'std(y - mean(y))', unit: 'y', on: true, strip: true },
    ],
    yScale: { auto: false, min: -2.5, max: 7.25, log: true },
    y2Scale: { auto: false, min: 0.5, max: 12, log: true },
    xScale: { auto: false, min: 4, max: 31.5 },
    hidden: { [B]: true, [R]: true },
    styles: { [A]: { label: 'horizontal', lineType: 'bars' }, [R]: { color: '#00aaff' } },
    drawings: [note(0, 'kick'), note(1, 'difference', { xRef: 'index', delta: true })],
  });
}

function view(state: WaveformState, more: Partial<WaveformView> = {}): WaveformView {
  return { state, held: null, drawingsHidden: false, ...more };
}

// What the page shows after it wrote its query and loaded again.
function reload(shown: WaveformView, record: WaveformView): WaveformView {
  return parseWaveformRecordQuery(serializeWaveformRecordQuery(shown, record).query, record);
}

// Drawing ids are not written.
function comparable({ state: raw, ...rest }: WaveformView): unknown {
  const state = normalizeWaveformState(raw);
  return { ...rest, state: { ...state, drawings: state.drawings.map((a) => ({ ...a, id: '' })) } };
}

function expectSameAfterReload(shown: WaveformView, record: WaveformView): void {
  expect(comparable(reload(shown, record))).toEqual(comparable(shown));
  expect(warn).not.toHaveBeenCalled();
}

describe('the complete query', () => {
  it('writes every setting of a default view', () => {
    const empty = view(defaultWaveformState());
    const { query, lost } = serializeWaveformRecordQuery(empty, empty);
    expect(query.replace(/&m=[^&]*/g, '')).toBe(
      'xaxis=source&delta=0&persist=1&avg=1&hz=10&elems=:&dec=4096&draw=dashed&spread=1' +
        '&legend=1&grid=1&cross=0&tip=1&drag=zoom&rail=1&stats=0&dist=0' +
        '&yauto=1&ylog=0&y2auto=1&y2log=0&xauto=1&dhide='
    );
    expect(new URLSearchParams(query).getAll('m')).toHaveLength(
      defaultMetrics(WAVEFORM_METRICS).length
    );
    expect(lost).toEqual([]);
  });

  describe.each(Object.entries(REFERENCES))('with %s as the reference', (_name, reference) => {
    const all = everything(reference);
    const defaults = defaultWaveformState();
    const keys = (Object.keys({ ...defaults, ...all }) as (keyof WaveformState)[]).filter(
      (key) => key !== 'pvs'
    );

    it('covers every setting', () => {
      for (const key of keys) expect(all[key], key).not.toEqual(defaults[key]);
    });

    it.each(keys)('%s set to its default and back survives a reload', (key) => {
      const record = view(all);
      const off = { ...all, [key]: defaults[key] };
      const atDefault = view(normalizeWaveformState(off));
      expect(atDefault.state[key]).toEqual(defaults[key]);
      expectSameAfterReload(atDefault, record);
      expectSameAfterReload(record, record);
      // And the other way round: a record with the default, the setting changed.
      expectSameAfterReload(record, view({ ...atDefault.state, reference }));
    });

    it.each([false, true])('delta %s is written', (delta) => {
      const record = view(all);
      const { query } = serializeWaveformRecordQuery(view({ ...all, delta }), record);
      expect(new URLSearchParams(query).get('delta')).toBe(delta ? '1' : '0');
    });

    it('its hidden drawings survive a reload', () => {
      const record = view(all);
      const hidden = view(all, { drawingsHidden: true });
      expect(serializeWaveformRecordQuery(hidden, record).query).toContain('&dhide=0');
      expectSameAfterReload(hidden, record);
      expectSameAfterReload(record, hidden);
    });
  });

  it('keeps an empty metrics list apart from the default one', () => {
    const record = view({ ...defaultWaveformState(), pvs: [A] });
    expectSameAfterReload(view({ ...record.state, metrics: [] }), record);
  });

  it('keeps an edited own style of a rolling mean and of a snapshot', () => {
    for (const name of ['a rolling mean', 'a snapshot']) {
      const record = view(everything(REFERENCES[name]));
      const edited = { ...record.state.reference, style: { label: 'yesterday' } };
      expectSameAfterReload(
        view({ ...record.state, reference: edited as WaveformReference }),
        record
      );
    }
  });
});

describe('reading', () => {
  it('gives a missing key its default although the record says otherwise', () => {
    for (const reference of Object.values(REFERENCES)) {
      const record = view(everything(reference), { held: shot(), drawingsHidden: true });
      expect(parseWaveformRecordQuery(`pv=${A}`, record)).toEqual(
        view({ ...defaultWaveformState(), pvs: [A] })
      );
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes only the kept keys from the record', () => {
    const record = view(everything(REFERENCES['a channel']));
    const { state } = parseWaveformRecordQuery(`pv=${A}&keep=ann,m`, record);
    expect(state).toEqual({
      ...defaultWaveformState(),
      pvs: [A],
      metrics: record.state.metrics,
      drawings: record.state.drawings,
    });
  });

  it('reads a value that is both written and kept as written, and says so', () => {
    const record = view(everything(REFERENCES['a channel']));
    const { state } = parseWaveformRecordQuery(`pv=${A}&hide=${A}&keep=hide,persist`, record);
    expect(state.hidden).toEqual({ [A]: true });
    expect(state.persist).toBe(1);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain('keep');
  });

  it('reports snap=1 and held=1 without a snapshot or a shot in the record', () => {
    const record = view(everything(REFERENCES['a channel']));
    const read = parseWaveformRecordQuery(`pv=${A}&snap=1&held=1&dhide=1`, record);
    expect(read).toEqual(view({ ...defaultWaveformState(), pvs: [A] }));
    expect(warn.mock.calls[0][0]).toMatch(/snap, held, dhide/);
  });

  it('lets the snapshot win over another reference, and says so', () => {
    const record = view(everything(REFERENCES['a snapshot']));
    const read = parseWaveformRecordQuery(`pv=${A}&ref=${R}&snap=1`, record);
    expect(read.state.reference?.kind).toBe('snapshot');
    expect(warn.mock.calls[0][0]).toContain('invalid ref');
  });

  it('the additional keys mean nothing on an ordinary page', () => {
    expect(parseWaveformQuery(`pv=${A}&snap=1&held=1&dhide=0&keep=ann`)).toEqual({
      ...defaultWaveformState(),
      pvs: [A],
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('snapshot and frozen shot', () => {
  it('names the ones of the record', () => {
    const record = view(everything(REFERENCES['a snapshot']), { held: shot() });
    const { query, lost } = serializeWaveformRecordQuery(record, record);
    expect(query).toMatch(/&snap=1&.*&held=1&/);
    expect(lost).toEqual([]);
    const back = parseWaveformRecordQuery(query, record);
    expect(back.held).toBe(record.held);
    expect((back.state.reference as WaveformSnapshot).frames).toBe(
      (record.state.reference as WaveformSnapshot).frames
    );
  });

  it('leaves out a new snapshot with its delta, and never brings the old one back', () => {
    const record = view(everything(REFERENCES['a snapshot']));
    const shown = view({ ...record.state, reference: snapshot({ time: 1_760_000_100_000 }) });
    const { query, lost } = serializeWaveformRecordQuery(shown, record);
    expect(query).not.toMatch(/snap=|delta=/);
    expect(lost).toEqual(['the new snapshot and its subtraction']);
    const back = parseWaveformRecordQuery(query, record).state;
    expect(back.reference).toBeNull();
    expect(back.delta).toBe(false);
    expect(back.drawings).toEqual(record.state.drawings);
  });

  it('says that a new frozen shot is lost, and never brings the old one back', () => {
    const record = view(everything(null), { held: shot() });
    const shown = { ...record, held: shot(1_760_000_100_000) };
    const { query, lost } = serializeWaveformRecordQuery(shown, record);
    expect(lost).toEqual(['the new frozen shot']);
    expect(parseWaveformRecordQuery(query, record).held).toBeNull();
  });

  it('a released shot stays released', () => {
    const record = view(everything(null), { held: shot() });
    const { query, lost } = serializeWaveformRecordQuery({ ...record, held: null }, record);
    expect(lost).toEqual([]);
    expect(parseWaveformRecordQuery(query, record).held).toBeNull();
  });
});

describe('over the limit', () => {
  const many = Array.from({ length: 40 }, (_, i) => note(i, `${i}:${'n'.repeat(120)}`));
  const long = view({ ...everything(REFERENCES['a snapshot']), drawings: many });

  it('keeps only what does not fit, and restores the whole view', () => {
    const { query, lost, shed } = serializeWaveformRecordQuery(long, long, { reserve: 40 });
    expect(keepOf(query)).toEqual(['ann']);
    expect(query).not.toContain('ann={');
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES - 40);
    expect(lost).toEqual([]);
    expect(shed).toEqual({ dropped: 0, trimmed: 0 });
    expectSameAfterReload(long, long);
  });

  it('restores a setting switched to its default beside a kept key', () => {
    expectSameAfterReload(
      view({ ...long.state, stats: false, delta: false, yScale: undefined }),
      long
    );
  });

  it('leaves room for the page keys, also without drawings', () => {
    const styles = Object.fromEntries([A, B].map((pv) => [pv, { label: '\u00e4'.repeat(80) }]));
    const record = view({ ...everything(null), drawings: [], styles });
    const plain = bytes(serializeWaveformRecordQuery(record, record).query);
    const reserve = MAX_QUERY_BYTES - plain + 1;
    const { query } = serializeWaveformRecordQuery(record, record, { reserve });
    expect(keepOf(query)).toEqual(['plot']);
    expect(bytes(query) + reserve).toBeLessThanOrEqual(MAX_QUERY_BYTES);
  });

  it('never replaces an edited drawing by the one of the record', () => {
    const drawings = many.map((a, i) => (i === 0 ? { ...a, text: 'edited' } : a));
    const { query, lost, shed } = serializeWaveformRecordQuery(
      view({ ...long.state, drawings }),
      long
    );
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(keepOf(query)).not.toContain('ann');
    expect(shed.trimmed + shed.dropped).toBeGreaterThan(0);
    expect(lost.length).toBeGreaterThan(0);
    const back = parseWaveformRecordQuery(query, long).state.drawings;
    expect(back).toHaveLength(many.length - shed.dropped);
    expect(back.map((a) => a.text)).not.toContain(many[0].text);
    expect(back[0].text === 'edited' || back[0].text === '').toBe(true);
  });

  it('a deleted drawing stays deleted', () => {
    const shown = view({ ...long.state, drawings: many.slice(0, 1) });
    expectSameAfterReload(shown, long);
  });

  it('writes an edited value whole when keeping the others makes room', () => {
    const styles = { ...long.state.styles, [B]: { label: 'edited' } };
    const { query, lost } = serializeWaveformRecordQuery(view({ ...long.state, styles }), long);
    expect(keepOf(query)).toEqual(['ann']);
    expect(lost).toEqual([]);
    expect(parseWaveformRecordQuery(query, long).state.styles).toEqual(styles);
  });

  it('says which edited values a reload loses, and does not bring back the old ones', () => {
    const pvs = Array.from({ length: 8 }, (_, i) => `SIM:${'LONG:'.repeat(20)}${i}`);
    const styled = (label: string) =>
      Object.fromEntries(pvs.map((pv) => [pv, { label, width: 3 }]));
    const record = view({ ...long.state, pvs, styles: styled('recorded'), hidden: {} });
    const shown = view({ ...record.state, styles: styled('\u00e4'.repeat(80)) });
    const { query, lost } = serializeWaveformRecordQuery(shown, record);
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(lost).toContain('the labels');
    const back = parseWaveformRecordQuery(query, record).state;
    expect(back.pvs).toEqual(pvs);
    for (const pv of pvs) expect(back.styles[pv]?.label).toBeUndefined();
  });

  it('drops Live PVs last, and counts them', () => {
    const pvs = Array.from({ length: 8 }, (_, i) => `SIM:${'X'.repeat(700)}:${i}`);
    const record = view(defaultWaveformState());
    const { query, lost } = serializeWaveformRecordQuery(
      view({ ...defaultWaveformState(), pvs }),
      record
    );
    const back = parseWaveformRecordQuery(query, record).state.pvs;
    expect(back).toEqual(pvs.slice(0, back.length));
    expect(lost).toEqual([`${8 - back.length} live curves`]);
  });

  it('keeps the Live PVs when they are the record\u2019s', () => {
    const pvs = Array.from({ length: 8 }, (_, i) => `SIM:${'X'.repeat(700)}:${i}`);
    const record = view({ ...defaultWaveformState(), pvs });
    expect(keepOf(serializeWaveformRecordQuery(record, record).query)).toEqual(['m', 'pv']);
    expectSameAfterReload(record, record);
  });
});

describe('linkable', () => {
  const plain = view({ ...everything(REFERENCES['a channel']), drawings: [note(0, 'kick')] });
  const linkable = (shown: WaveformView, record = plain) =>
    serializeWaveformRecordQuery(shown, record).linkable;

  it('is true when an ordinary page with the query shows the same view', () => {
    const rolling = view({ ...plain.state, reference: { kind: 'rolling', seconds: 90 } });
    for (const shown of [plain, rolling, view({ ...plain.state, metrics: [] })]) {
      expect(linkable(shown)).toBe(true);
      const { query } = serializeWaveformRecordQuery(shown, plain);
      expect(comparable(view(parseWaveformQuery(query)))).toEqual(comparable(shown));
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('is false when the view holds what an ordinary link cannot state', () => {
    expect(linkable(view(everything(REFERENCES['a rolling mean'])))).toBe(false);
    const recorded = view(everything(REFERENCES['a snapshot']));
    expect(linkable(recorded, recorded)).toBe(false);
    expect(linkable(view(plain.state, { held: shot() }))).toBe(false);
    expect(linkable(view(plain.state, { drawingsHidden: true }))).toBe(false);
  });

  it('is false when a key is kept or a value shed', () => {
    const drawings = Array.from({ length: 40 }, (_, i) => note(i, 'n'.repeat(120)));
    const long = view({ ...plain.state, drawings });
    expect(linkable(long, long)).toBe(false);
    expect(linkable(long, plain)).toBe(false);
  });
});
