// The recorded curves of a view opened from a record: which ones come back,
// where each says it is from, the snapshots a live curve is compared with, and
// the way back into a record.

import { describe, expect, it } from 'vitest';
import {
  freeCurveId,
  recordedCurves,
  writeCurves,
  type RecordedView,
  type WritableCurve,
} from './recordedCurves';
import type { ToolRecord, ToolRecordCurve, ToolRecordReference } from './types';

const X = 'BPM:X';
const Y = 'BPM:Y';
const N = 4096;

const FIRST = {
  source: '1-entry-41',
  target: { label: 'Production', binding: 'prod' },
  valueSource: 'live',
  capturedAt: '2026-12-20T11:20:05.250Z',
} as const;
const OLDER = {
  source: '2-entry-17',
  target: { label: 'Test stand', binding: 'test' },
  valueSource: 'mock',
  capturedAt: '2026-12-19T09:30:00.500Z',
} as const;

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

function curve(fields: Partial<ToolRecordCurve> & { id: string }): ToolRecordCurve {
  return {
    plot: 0,
    role: 'curve',
    parent: null,
    label: X,
    channel: X,
    xChannel: null,
    expression: null,
    inputs: null,
    units: 'mm',
    time: { at: '2026-12-21T17:02:29.900Z' },
    archivedUntil: null,
    counts: { source: 8192, drawn: 100, kept: 3 },
    subtracted: false,
    reference: null,
    shift: 0,
    look: {},
    recorded: null,
    data: { i: 'i', y: 'y' },
    ...fields,
  };
}

function reference(fields: Partial<ToolRecordReference> = {}): ToolRecordReference {
  return {
    kind: 'snapshot',
    channel: null,
    seconds: null,
    time: { at: '2026-12-19T09:28:47.000Z' },
    length: 8192,
    recorded: null,
    ...fields,
  };
}

function record(
  curves: ToolRecordCurve[],
  columns: ToolRecord['columns'] = { i: [0, 5, 9], y: [1, 2, 3], ref: [0.1, 0.2, 0.3] }
): ToolRecord {
  return {
    format: 'canopy-screen-record',
    version: 1,
    kind: 'tool',
    origin: 'window',
    valueSource: 'live',
    target: { label: 'Production', binding: 'prod' },
    capturedAt: '2026-12-21T17:02:30.000Z',
    tool: { id: 'waveform', title: 'Orbit', settingsVersion: 1, settings: {} },
    mode: 'live',
    summary: [],
    channels: [],
    curves,
    columns,
    statistics: [],
    fits: [],
    stripCharts: false,
    truncated: null,
  };
}

const ids = (view: RecordedView) => view.curves.map((c) => c.id);

/** What logging the view of `curves` as a new record gives. */
function logged(curves: readonly WritableCurve[], maxBytes = 1_000_000): ToolRecord {
  const written = writeCurves(curves, maxBytes);
  if (written === null) throw new Error('the budget holds no curves');
  return record(written.curves, written.columns);
}

/** A live curve of N points, as a tool hands it over. */
function live(id: string): WritableCurve {
  return {
    ...curve({ id }),
    counts: { source: 8192, drawn: N },
    columns: {
      i: Float64Array.from({ length: N }, (_, k) => 2 * k),
      y: Float64Array.from({ length: N }, (_, k) => Math.sin(k / 97)),
    },
  };
}

describe('which curves come back', () => {
  const view = record([
    curve({ id: 'x' }),
    curve({ id: 'x.trail', role: 'trail', parent: 'x' }),
    curve({ id: 'x.held', role: 'held', parent: 'x' }),
    curve({ id: 'x.mean', role: 'reference', parent: 'x' }),
    curve({ id: 'old', recorded: FIRST }),
    curve({ id: 'old.trail', role: 'trail', parent: 'old', recorded: FIRST }),
    curve({ id: 'old.ref', role: 'reference', parent: 'old', recorded: OLDER }),
    curve({ id: 'line', role: 'reference', recorded: FIRST }),
    curve({ id: 'empty', time: null, data: null, counts: { source: null, drawn: 0, kept: 0 } }),
  ]);

  it('gives every curve for a recorded view', () => {
    const out = recordedCurves(view, '3-entry-50', 'recorded');
    expect(ids(out)).toEqual(view.curves.map((c) => c.id));
    expect(out.curves.map((c) => c.parent)).toEqual(view.curves.map((c) => c.parent));
    expect(out.curves[8].columns).toBeNull();
  });

  it('gives only frozen shots and curves already recorded for a live view', () => {
    const out = recordedCurves(view, '3-entry-50', 'live');
    expect(ids(out)).toEqual(['x.held', 'old', 'old.trail', 'old.ref', 'line']);
  });

  it('lets go of a parent that did not come back', () => {
    const out = recordedCurves(view, '3-entry-50', 'live');
    expect(out.curves.map((c) => c.parent)).toEqual([null, null, 'old', 'old', null]);
  });

  it('gives the line of a live curve against a snapshot as the snapshot alone', () => {
    const returned = record([
      curve({ id: 'x', reference: reference({ recorded: OLDER }) }),
      curve({ id: 'x.ref', role: 'reference', parent: 'x', recorded: OLDER }),
    ]);
    const out = recordedCurves(returned, '3-entry-50', 'live');
    expect(out.curves).toEqual([]);
    expect(out.snapshots).toHaveLength(1);
  });

  it('leaves the record as it was', () => {
    const before = structuredClone(view);
    recordedCurves(view, '3-entry-50', 'live');
    expect(view).toEqual(before);
  });
});

describe('where a curve is from', () => {
  const HERE = {
    source: '3-entry-50',
    target: { label: 'Production', binding: 'prod' },
    valueSource: 'live',
    capturedAt: '2026-12-21T17:02:30.000Z',
  };

  it('is this record for a curve and a reference measured in it', () => {
    const [x] = recordedCurves(
      record([curve({ id: 'x', reference: reference({ kind: 'rolling', seconds: 60 }) })]),
      '3-entry-50',
      'recorded'
    ).curves;
    expect(x.recorded).toEqual(HERE);
    expect(x.reference?.recorded).toEqual(HERE);
  });

  it('is told apart for a curve and its reference', () => {
    const { curves, snapshots } = recordedCurves(
      record([
        curve({
          id: 'x',
          reference: reference({ recorded: OLDER }),
          data: { i: 'i', y: 'y', ref: 'ref' },
        }),
      ]),
      '3-entry-50',
      'recorded'
    );
    expect(curves[0].recorded).toEqual(HERE);
    expect(curves[0].reference?.recorded).toEqual(OLDER);
    expect(snapshots[0].reference.recorded).toEqual(OLDER);
  });

  it('stays the first record when curve and reference are logged twice', () => {
    const first = record([
      curve({ id: 'x', reference: reference(), data: { i: 'i', y: 'y', ref: 'ref' } }),
    ]);
    const second = logged(recordedCurves(first, '3-entry-50', 'recorded').curves);
    for (const show of ['recorded', 'live'] as const) {
      const { curves, snapshots } = recordedCurves(second, '4-entry-60', show);
      expect(curves[0].recorded).toEqual(HERE);
      expect(curves[0].reference?.recorded).toEqual(HERE);
      expect(curves[0].time).toEqual(first.curves[0].time);
      expect(snapshots[0].reference.recorded).toEqual(HERE);
    }
  });
});

describe('labels', () => {
  const label = (fields: Partial<ToolRecordCurve>) =>
    recordedCurves(record([curve({ id: 'x', ...fields })]), '3-entry-50', 'recorded').curves[0]
      .label;

  it('state the time of the data in UTC', () => {
    expect(label({})).toBe('BPM:X, 2026-12-21 17:02:29 UTC');
  });

  it('state both ends of a period', () => {
    const from = '2026-12-21T15:00:00.000Z';
    expect(label({ time: { from, to: '2026-12-21T15:53:00Z' } })).toBe(
      'BPM:X, 2026-12-21 15:00:00 to 15:53:00 UTC'
    );
    expect(label({ time: { from, to: '2026-12-22T01:00:00Z' } })).toBe(
      'BPM:X, 2026-12-21 15:00:00 to 2026-12-22 01:00:00 UTC'
    );
  });

  it('state no time without data', () => {
    expect(label({ time: null, data: null })).toBe('BPM:X');
  });

  it('do not state it twice when the curve is logged again', () => {
    const again = logged(
      recordedCurves(record([curve({ id: 'x' })]), '3-entry-50', 'recorded').curves
    );
    const [x] = recordedCurves(again, '4-entry-60', 'recorded').curves;
    expect(x.label).toBe('BPM:X, 2026-12-21 17:02:29 UTC');
  });
});

describe('snapshots', () => {
  const snapshots = (curves: ToolRecordCurve[], columns?: ToolRecord['columns']) =>
    recordedCurves(record(curves, columns), '3-entry-50', 'live').snapshots;

  it('hold the kept elements with values and spread', () => {
    const [x, y, ...rest] = snapshots(
      [
        curve({
          id: 'x',
          reference: reference({ seconds: 60 }),
          data: { i: 'i', y: 'y', ref: 'a', sigma: 's' },
        }),
        curve({
          id: 'y',
          channel: Y,
          reference: reference(),
          data: { i: 'i', y: 'y', ref: 'b' },
        }),
      ],
      { i: [0, 5, 9], y: [1, 2, 3], a: [4, 5, 6], b: [7, 8, 9], s: [0.1, 0.2, 0.3] }
    );
    expect(rest).toEqual([]);
    expect(x).toMatchObject({ channel: X, i: [0, 5, 9], ref: [4, 5, 6], sigma: [0.1, 0.2, 0.3] });
    expect(x.reference).toMatchObject({ kind: 'snapshot', seconds: 60, length: 8192 });
    expect(y).toMatchObject({ channel: Y, i: [0, 5, 9], ref: [7, 8, 9], sigma: null });
  });

  it('join the elements of every curve compared with the same one', () => {
    const out = snapshots(
      [
        curve({ id: 'x', reference: reference(), data: { i: 'i', y: 'y', ref: 'a' } }),
        curve({
          id: 'x.held',
          role: 'held',
          parent: 'x',
          reference: reference(),
          data: { i: 'j', y: 'y', ref: 'b' },
        }),
      ],
      { i: [0, 5, 9], j: [0, 3, 9], y: [1, 2, 3], a: [4, 5, 6], b: [4, 7, 6] }
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ i: [0, 3, 5, 9], ref: [4, 7, 5, 6] });
  });

  it('stay apart when taken at different times', () => {
    const at = (time: string) => reference({ time: { at: time } });
    const data = { i: 'i', y: 'y', ref: 'ref' };
    const out = snapshots([
      curve({ id: 'x', reference: at('2026-12-21T17:00:00Z'), data }),
      curve({ id: 'old', recorded: FIRST, reference: at('2026-12-19T09:28:47Z'), data }),
    ]);
    expect(out.map((s) => s.reference.time)).toEqual([
      { at: '2026-12-21T17:00:00Z' },
      { at: '2026-12-19T09:28:47Z' },
    ]);
  });

  it('come from the drawn line when the length differs from the curve', () => {
    const out = snapshots([
      curve({ id: 'x', reference: reference({ length: 10 }) }),
      curve({
        id: 'x.ref',
        role: 'reference',
        parent: 'x',
        data: { i: 'i', y: 'ref' },
      }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ i: [0, 5, 9], ref: [0.1, 0.2, 0.3] });
    expect(out[0].reference.length).toBe(10);
  });

  it('keep a gap of their own, and leave out an element they never had', () => {
    const columns = { i: [0, 5, 9], y: [1, 2, 3], ref: [4, null, 6] };
    const data = { i: 'i', y: 'y', ref: 'ref' };
    const taken = snapshots([curve({ id: 'x', reference: reference(), data })], columns);
    expect(taken[0]).toMatchObject({ i: [0, 5, 9], ref: [4, null, 6] });

    const returned = reference({ recorded: OLDER });
    const whole = snapshots([curve({ id: 'x', reference: returned, data })], columns);
    expect(whole[0]).toMatchObject({ i: [0, 9], ref: [4, 6] });

    const difference = snapshots(
      [curve({ id: 'x', reference: returned, subtracted: true, data })],
      columns
    );
    expect(difference[0]).toMatchObject({ i: [0, 5, 9], ref: [4, null, 6] });
  });

  it('are not made of a channel or a rolling mean', () => {
    const data = { i: 'i', y: 'y', ref: 'ref' };
    const out = snapshots([
      curve({ id: 'x', reference: reference({ kind: 'rolling', seconds: 60 }), data }),
      curve({ id: 'y', channel: Y, reference: reference({ kind: 'channel', channel: X }), data }),
    ]);
    expect(out).toEqual([]);
  });
});

describe('logging again', () => {
  it('copies all but the label, the provenance and the column ids', () => {
    const first = record([
      curve({ id: 'x', look: { color: '#123456' }, shift: 30, recorded: FIRST }),
    ]);
    const again = logged(recordedCurves(first, '3-entry-50', 'recorded').curves);
    const { data } = again.curves[0];
    expect(again.curves[0]).toEqual({
      ...first.curves[0],
      label: 'BPM:X, 2026-12-21 17:02:29 UTC',
      data,
    });
    expect(again.columns[data!.i!]).toEqual([0, 5, 9]);
    expect(again.columns[data!.y]).toEqual([1, 2, 3]);
  });

  it('keeps a curve without data', () => {
    const empty = curve({
      id: 'x',
      time: null,
      data: null,
      counts: { source: null, drawn: 0, kept: 0 },
    });
    const again = logged(recordedCurves(record([empty]), '3-entry-50', 'recorded').curves);
    expect(again.curves[0]).toMatchObject({ data: null, time: null, counts: empty.counts });
    expect(again.columns).toEqual({});
  });

  it('writes a shared column once', () => {
    const first = record([
      curve({ id: 'x' }),
      curve({ id: 'x.trail', role: 'trail', parent: 'x', data: { i: 'i', y: 'ref' } }),
    ]);
    const again = logged(recordedCurves(first, '3-entry-50', 'recorded').curves);
    expect(Object.keys(again.columns)).toHaveLength(3);
    expect(again.curves[0].data!.i).toBe(again.curves[1].data!.i);
  });

  it('keeps a recorded and a live curve of one channel apart', () => {
    const { curves } = recordedCurves(record([curve({ id: X })]), '3-entry-50', 'recorded');
    const id = freeCurveId(X, curves);
    expect(id).not.toBe(X);
    const view = logged([...curves, live(id)]);
    expect(view.curves.map((c) => [c.id, c.channel, c.recorded?.source])).toEqual([
      [X, X, '3-entry-50'],
      [id, X, undefined],
    ]);
    expect(view.columns[view.curves[0].data!.y]).toEqual([1, 2, 3]);
    expect(ids(recordedCurves(view, '4-entry-60', 'live'))).toEqual([X]);
    const both = recordedCurves(view, '4-entry-60', 'recorded').curves;
    expect(both.map((c) => c.recorded.source)).toEqual(['3-entry-50', '4-entry-60']);
  });

  it('names a curve freely when no recorded curve has the name', () => {
    const { curves } = recordedCurves(record([curve({ id: 'x' })]), '3-entry-50', 'recorded');
    expect(freeCurveId('y', curves)).toBe('y');
    expect(freeCurveId('x', [...curves, { id: 'x-2' }])).toBe('x-3');
  });

  it('fits a nearly full record with a live curve, and keeps its first counts', () => {
    const budget = 60_000;
    const size = (r: ToolRecord) => bytes(r.curves) + bytes(r.columns);
    // The label is not ASCII: the budget is in bytes, not in characters.
    const first = logged([{ ...live('x'), label: 'Orbit \u00b5' }], budget);
    const { counts } = first.curves[0];
    expect(size(first)).toBeLessThanOrEqual(budget);
    expect(size(first)).toBeGreaterThan(0.8 * budget);
    expect(counts.drawn).toBe(N);

    const { curves } = recordedCurves(first, '3-entry-50', 'recorded');
    const second = logged([...curves, live('live')], budget);
    expect(size(second)).toBeLessThanOrEqual(budget);
    const [again, added] = second.curves;
    expect(again.counts).toEqual({ source: 8192, drawn: N, kept: expect.any(Number) });
    expect(again.counts.kept).toBeLessThan(counts.kept);
    expect(added.counts.kept).toBeGreaterThan(0);
    for (const c of second.curves) {
      expect(second.columns[c.data!.y]).toHaveLength(c.counts.kept);
    }
    expect(again.time).toEqual(first.curves[0].time);
  });

  it('counts the points dropped now, and gives nothing when the budget is too small', () => {
    const out = writeCurves([live('x')], 20_000)!;
    expect(out.dropped).toBe(N - out.curves[0].counts.kept);
    expect(writeCurves([live('x')], 100)).toBeNull();
  });
});
