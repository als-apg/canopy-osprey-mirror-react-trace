// @vitest-environment jsdom
// Waveform's part of a record, built from what a real controller published:
// the drawn points with their reference at the element each came from, the
// arrival times, and the lists beside them. The last tests capture from the
// mounted page, where the record and the picture must be of one frame.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import type { HareConnectionStatus } from '@slaclab/canopy-client';
import { drawingThemeFor } from '../../../annotationTheme';
import type { ToolRecordCurve, ToolRecordProvenance } from '../../../record/types';
import type { RecordedCurve } from '../../../record/recordedCurves';
import { FakeHare, type FakeValue } from '../../shared/fakeHare.test-util';
import { setSnapshot } from '../edit';
import type { HeldShot } from '../menu';
import { bandId, liveId, waveformPlotOption, X_COLUMN } from '../plotOption';
import { defaultWaveformState, type WaveformState } from '../query';
import { WaveformController } from '../WaveformController';
import { waveformPart, type WaveformPart, type WaveformShown } from './build';

// The chart's picture is the text of the values it was last given for WF:A.
vi.mock('echarts', () => ({
  init: () => {
    let drawn = 'nothing';
    return {
      setOption: (option: { dataset?: { source?: Record<string, ArrayLike<number>> }[] }) => {
        const column = [option.dataset].flat()[0]?.source?.['live:WF:A'];
        drawn = column === undefined ? 'nothing' : Array.from(column).join(' ');
      },
      getDataURL: () => `data:text/plain,${encodeURIComponent(drawn)}`,
      resize: () => {},
      dispose: () => {},
      on: () => {},
      off: () => {},
      isDisposed: () => false,
      getWidth: () => 640,
      getHeight: () => 400,
    };
  },
}));
vi.mock('../../../hooks/useElogConfig', () => ({ useElogConfig: () => null }));

const { WaveformApp } = await import('../App');
type WaveformTool = import('../App').WaveformTool;

const A = 'WF:A';
const B = 'WF:B';
const R = 'WF:R';
const S = 'WF:S';
const ROOM = 50_000_000;
const T0 = Date.UTC(2026, 11, 21, 16, 5, 12);
const at = (ms: number) => ({ at: new Date(T0 + ms).toISOString() });

type Values = ArrayLike<number | null>;

function wf(values: Values): FakeValue {
  return { connected: true, valueKind: 'waveform', value: Array.from(values) as number[] };
}
const DOWN: FakeValue = { connected: false, valueKind: 'waveform', value: [] };

function view(patch: Partial<WaveformState> = {}) {
  const hare = new FakeHare();
  const clock = { t: T0 };
  let state: WaveformState = { ...defaultWaveformState(), pvs: [A], ...patch };
  let pending: (() => void)[] = [];
  const timers: (() => void)[] = [];
  const ctl = new WaveformController({
    service: hare,
    now: () => clock.t,
    requestFrame: (cb) => pending.push(cb),
    cancelFrame: () => {
      pending = [];
    },
    setTimer: (cb) => timers.push(cb),
    clearTimer: () => {},
  });
  ctl.setState(state);
  const shown = (extra: Partial<WaveformShown> = {}): WaveformShown => ({
    mode: 'live',
    state,
    model: ctl.getModel(),
    frames: ctl.getFrames(),
    held: null,
    drawingsHidden: false,
    theme: drawingThemeFor('dark'),
    pixelRatio: 1,
    channelInfo: (pv) => ctl.channelInfo(pv),
    ...extra,
  });
  return {
    hare,
    ctl,
    shown,
    /** Frames that arrive `ms` after T0, then one publish; no metadata is waited for. */
    send(ms: number, frames: Record<string, Values>, unit: Record<string, string> = {}) {
      clock.t = T0 + ms;
      hare.initial(
        Object.entries(frames).map(([pv, values]) => [pv, unit[pv] ?? 'mm', wf(values)])
      );
      const run = pending;
      pending = [];
      for (const cb of [...run, ...timers.splice(0)]) cb();
    },
    edit(fn: (s: WaveformState) => WaveformState) {
      state = fn(state);
      ctl.setState(state);
    },
    part: (extra?: Partial<WaveformShown>, maxBytes = ROOM) => waveformPart(shown(extra), maxBytes),
  };
}

function curve(part: WaveformPart, id: string): ToolRecordCurve {
  const found = part.curves.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no curve ${id}`);
  return found;
}

type Use = 'i' | 'x' | 'y' | 'ref' | 'sigma';
function column(part: WaveformPart, id: string, use: Use): (number | null)[] {
  const name = curve(part, id).data?.[use];
  if (name === undefined) throw new Error(`${id} has no ${use}`);
  return part.columns[name];
}

/** The columns the chart gets for the same view. */
function charted(shown: WaveformShown): Record<string, Float64Array> {
  const option = waveformPlotOption({ ...shown, widthPx: Number.POSITIVE_INFINITY });
  return ([option.dataset].flat()[0] as { source: Record<string, Float64Array> }).source;
}

const N = 10_000;
const SPIKE = 7321;
const wave = (phase: number, spike = 0) =>
  Float64Array.from({ length: N }, (_, k) => Math.sin(k / 50 + phase) + (k === SPIKE ? spike : 0));

describe('an array above the decimation limit, with a spike', () => {
  const frames = [wave(0), wave(0.1), wave(0.2, 40)];

  function check(v: ReturnType<typeof view>, frame: Float64Array, reference: Float64Array) {
    const shown = v.shown();
    const part = v.part();
    const live = curve(part, liveId(A));
    expect(live.subtracted).toBe(true);
    expect(live.counts).toEqual({ source: N, drawn: 4096, kept: 4096 });
    const y = column(part, live.id, 'y');
    expect(y).toEqual(Array.from(charted(shown)[liveId(A)]));
    expect(column(part, live.id, 'x')).toEqual(Array.from(charted(shown)[X_COLUMN]));
    const i = column(part, live.id, 'i') as number[];
    const ref = column(part, live.id, 'ref') as number[];
    expect(ref).toEqual(i.map((element) => reference[element]));
    i.forEach((element, k) => expect(y[k]! + ref[k]).toBeCloseTo(frame[element], 10));
    expect(i).toContain(SPIKE);
    return { live, part, i };
  }

  it('a rolling mean', () => {
    const v = view({ reference: { kind: 'rolling', seconds: 60 }, delta: true });
    frames.forEach((frame, k) => v.send(1000 * k, { [A]: frame }));
    const { mean, std } = v.ctl.getFrames().rolling![A]!;
    const { live, part, i } = check(v, frames[2], mean);
    expect(live.reference).toEqual({
      kind: 'rolling',
      channel: null,
      seconds: 60,
      time: { from: at(0).at, to: at(2000).at },
      length: N,
      recorded: null,
    });
    expect(column(part, live.id, 'sigma')).toEqual(i.map((element) => std[element]));
    expect(live.time).toEqual(at(2000));
  });

  it('another channel', () => {
    const v = view({ reference: { kind: 'pv', pv: R }, delta: true });
    v.send(0, { [R]: frames[0] });
    v.send(500, { [A]: frames[2] });
    const { live } = check(v, frames[2], frames[0]);
    expect(live.reference).toEqual({
      kind: 'channel',
      channel: R,
      seconds: null,
      time: at(0),
      length: N,
      recorded: null,
    });
    expect(live.data).not.toHaveProperty('sigma');
  });

  it('a snapshot', () => {
    const v = view();
    v.send(0, { [A]: frames[0] });
    v.edit((s) => ({ ...setSnapshot(s, v.ctl.captureSnapshot()!), delta: true }));
    v.send(3000, { [A]: frames[2] });
    const { live } = check(v, frames[2], frames[0]);
    expect(live.reference).toEqual({
      kind: 'snapshot',
      channel: null,
      seconds: null,
      time: at(0),
      length: N,
      recorded: null,
    });
  });

  it('keeps the spike and the pairs when the points are thinned to the budget', () => {
    const v = view({ reference: { kind: 'pv', pv: R }, delta: true });
    v.send(0, { [R]: frames[0], [A]: frames[2] });
    const maxBytes = 60_000;
    const part = v.part({}, maxBytes);
    expect(new TextEncoder().encode(JSON.stringify(part)).length).toBeLessThanOrEqual(maxBytes);
    const { counts } = curve(part, liveId(A));
    expect(counts.kept).toBeLessThan(counts.drawn);
    expect(part.truncated).toEqual({ maxBytes, droppedPoints: 4096 - counts.kept });
    const i = column(part, liveId(A), 'i') as number[];
    expect(i).toContain(SPIKE);
    const ref = column(part, liveId(A), 'ref');
    i.forEach((element, k) => expect(ref[k]).toBe(frames[0][element]));
  });

  it('fails with one sentence when not even the fewest points fit', () => {
    const v = view();
    v.send(0, { [A]: frames[0] });
    expect(() => v.part({}, 500)).toThrow(/^This view cannot be logged: .*\.$/);
  });

  it('counts elements from the start of the array, not of the element range', () => {
    const v = view({ elems: { first: 2000, last: 9999 } });
    v.send(0, { [A]: frames[2] });
    const part = v.part();
    const i = column(part, liveId(A), 'i') as number[];
    expect(Math.min(...i)).toBeGreaterThanOrEqual(2000);
    column(part, liveId(A), 'y').forEach((y, k) => expect(y).toBe(frames[2][i[k]]));
    expect(part.summary).toContain('Elements: 2000 to 9999');
  });

  it('gives a point without a value no element', () => {
    const gap = Array.from(frames[0]) as (number | null)[];
    gap.fill(null, 5000, 5100);
    const v = view();
    v.send(0, { [A]: gap });
    const part = v.part();
    const i = column(part, liveId(A), 'i');
    const y = column(part, liveId(A), 'y');
    expect(y).toContain(null);
    y.forEach((value, k) => expect(i[k] === null).toBe(value === null));
  });
});

describe('the curves of a view', () => {
  const HELD: HeldShot = { time: T0 + 1500, live: { [A]: Float64Array.of(9, 9, 9) } };

  it('gives trails, the frozen shot and the reference line their role, parent and time', () => {
    const v = view({ persist: 3, reference: { kind: 'rolling', seconds: 60 }, spread: 0 });
    v.send(0, { [A]: [1, 2, 3] });
    v.send(1000, { [A]: [2, 3, 4] });
    v.send(2000, { [A]: [3, 4, 5] });
    const part = v.part({ held: HELD });
    const live = liveId(A);
    expect(part.curves.map((c) => [c.id, c.role, c.parent, c.time])).toEqual([
      [live, 'curve', null, at(2000)],
      [`trail:1:${A}`, 'trail', live, at(1000)],
      [`trail:2:${A}`, 'trail', live, at(0)],
      [`held:${A}`, 'held', live, at(1500)],
      [`ref:${A}`, 'reference', live, { from: at(0).at, to: at(2000).at }],
    ]);
    expect(part.curves.map((c) => c.label)).toEqual([A, A, A, `${A}, held`, `${A} (rolling 60 s)`]);
    expect(column(part, `trail:2:${A}`, 'y')).toEqual([1, 2, 3]);
    expect(column(part, `held:${A}`, 'y')).toEqual([9, 9, 9]);
    expect(column(part, `ref:${A}`, 'y')).toEqual([2, 3, 4]);
    expect(curve(part, `ref:${A}`).reference).toBeNull();
    // All at the same elements: one column of them, one of the mean. No band, no sigma.
    expect(new Set(part.curves.map((c) => c.data?.i)).size).toBe(1);
    expect(curve(part, `trail:1:${A}`).data?.ref).toBe(curve(part, live).data?.ref);
    expect(curve(part, live).data).not.toHaveProperty('sigma');
    expect(curve(part, live).data).not.toHaveProperty('x');
  });

  it('gives the line of a PV reference no parent, and the curve its reference unsubtracted', () => {
    const v = view({ reference: { kind: 'pv', pv: R } });
    v.send(0, { [R]: [1, 1, 1] });
    v.send(700, { [A]: [1, 2, 3] });
    const part = v.part();
    expect(curve(part, 'ref')).toMatchObject({
      role: 'reference',
      parent: null,
      channel: R,
      time: at(0),
      reference: null,
    });
    expect(curve(part, liveId(A)).subtracted).toBe(false);
    expect(column(part, liveId(A), 'y')).toEqual([1, 2, 3]);
    expect(column(part, liveId(A), 'ref')).toEqual([1, 1, 1]);
  });

  it('states a reference of another length without values', () => {
    const v = view({ reference: { kind: 'pv', pv: R } });
    v.send(0, { [R]: [1, 1], [A]: [1, 2, 3] });
    const live = curve(v.part(), liveId(A));
    expect(live.reference).toMatchObject({ kind: 'channel', length: 2 });
    expect(live.data).not.toHaveProperty('ref');
    expect(live.subtracted).toBe(false);
  });

  it('states a reference of another unit without values', () => {
    const v = view({ reference: { kind: 'pv', pv: R } });
    v.send(0, { [R]: [1, 1, 1], [A]: [1, 2, 3] }, { [R]: 'A' });
    const live = curve(v.part(), liveId(A));
    expect(live.reference).toMatchObject({ kind: 'channel', length: 3 });
    expect(live.data).not.toHaveProperty('ref');
  });

  it('draws against the X source, and cuts the positions of a shorter curve', () => {
    const v = view({ pvs: [A, B], xs: S });
    v.send(0, { [A]: [1, 2, 3], [B]: [4, 5, 6], [S]: [0.5, 1.5, 4] }, { [S]: 'm' });
    const part = v.part();
    expect(column(part, liveId(A), 'x')).toEqual([0.5, 1.5, 4]);
    expect(column(part, liveId(A), 'i')).toEqual([0, 1, 2]);
    expect(curve(part, liveId(B)).data?.x).toBe(curve(part, liveId(A)).data?.x);
    expect(curve(part, liveId(A)).look).toMatchObject({ x: { source: `src:${S}`, label: 'm' } });

    v.edit((s) => ({ ...s, xAxis: 'index' }));
    v.send(100, { [A]: [1, 2, 3, 4], [B]: [4, 5] });
    const index = v.part();
    expect(column(index, liveId(A), 'i')).toEqual([0, 1, 2, 3]);
    expect(column(index, liveId(B), 'i')).toEqual([0, 1]);
    expect(curve(index, liveId(B)).counts).toEqual({ source: 2, drawn: 2, kept: 2 });
  });

  it('gives an averaged curve the period of its frames', () => {
    const v = view({ avg: 2 });
    v.send(0, { [A]: [1, 1] });
    expect(curve(v.part(), liveId(A)).time).toEqual(at(0));
    v.send(1000, { [A]: [3, 3] });
    v.send(2000, { [A]: [5, 5] });
    const part = v.part();
    expect(column(part, liveId(A), 'y')).toEqual([4, 4]);
    expect(curve(part, liveId(A)).time).toEqual({ from: at(1000).at, to: at(2000).at });
  });

  it('a paused view has the frozen frame, trails and times', () => {
    const v = view({ persist: 2 });
    v.send(0, { [A]: [1, 1] });
    v.send(1000, { [A]: [2, 2] });
    v.ctl.setPaused(true);
    v.send(2000, { [A]: [3, 3] });
    v.send(3000, { [A]: [4, 4] });
    // A reference set under Pause publishes once and leaves the frames as they are.
    v.edit((s) => ({ ...s, reference: { kind: 'rolling', seconds: 60 } }));
    const part = v.part({ mode: 'paused' });
    expect(part.mode).toBe('paused');
    expect(column(part, liveId(A), 'y')).toEqual([2, 2]);
    expect(curve(part, liveId(A)).time).toEqual(at(1000));
    expect(column(part, `trail:1:${A}`, 'y')).toEqual([1, 1]);
    expect(curve(part, `trail:1:${A}`).time).toEqual(at(0));
  });

  it('lists a disconnected channel without data', () => {
    const v = view({ pvs: [A, B], stats: true });
    v.hare.initial([[B, null, DOWN]]);
    v.send(0, { [A]: [1, 2, 3] });
    const part = v.part();
    expect(curve(part, liveId(B))).toMatchObject({
      role: 'curve',
      units: null,
      time: null,
      counts: { source: null, drawn: 0, kept: 0 },
      subtracted: false,
      reference: null,
      data: null,
    });
    expect(part.channels).toEqual([
      { name: A, role: 'curve', connected: true, units: 'mm' },
      { name: B, role: 'curve', connected: false, units: null },
    ]);
    expect(part.statistics.map((s) => s.curve)).not.toContain(liveId(B));
  });

  it('gives an empty view with every field', () => {
    expect(view({ pvs: [] }).part()).toEqual({
      tool: { id: 'waveform', settingsVersion: 1, settings: expect.any(Object) },
      mode: 'live',
      summary: ['X axis: element'],
      channels: [],
      curves: [],
      columns: {},
      statistics: [],
      fits: [],
      stripCharts: false,
      truncated: null,
    });
  });

  it('counts no channel nobody listens to as connected or not', () => {
    const v = view({ pvs: [A, B], hidden: { [B]: true }, reference: { kind: 'pv', pv: A }, xs: S });
    v.send(0, { [A]: [1, 2], [S]: [3, 4] }, { [S]: 'm' });
    expect(v.part().channels).toEqual([
      { name: A, role: 'curve', connected: true, units: 'mm' },
      { name: B, role: 'curve', connected: null, units: null },
      { name: A, role: 'reference', connected: true, units: 'mm' },
      { name: S, role: 'axis', connected: true, units: 'm' },
    ]);
  });
});

describe('the lists beside the curves', () => {
  const metric = (id: string, label: string, expr: string, unit: string, on = true) => ({
    id,
    label,
    expr,
    unit,
    on,
    strip: false,
  });

  it('gives the statistics as on screen', () => {
    const metrics = [
      metric('mean', 'mean', 'mean(y)', 'y'),
      metric('peak', 'peak at', 'at(i, argmax(y))', ''),
      metric('devrms', 'dev rms', 'rms(d)', 'y'),
      metric('max', 'max', 'max(y)', 'y', false),
    ];
    const v = view({ stats: true, metrics, hidden: { [B]: true }, pvs: [A, B] });
    v.send(0, { [A]: [1, 2, 6] });
    const curveId = liveId(A);
    expect(v.part().statistics).toEqual([
      { curve: curveId, metric: 'mean', text: '3.000 mm', value: 3, basis: 'capture' },
      { curve: curveId, metric: 'peak at', text: '2', value: 2, basis: 'capture' },
      { curve: curveId, metric: 'dev rms', text: '–', value: null, basis: 'capture' },
    ]);
    v.edit((s) => ({ ...s, stats: false }));
    expect(v.part().statistics).toEqual([]);
  });

  it('says whether strip charts were on', () => {
    const strip = { ...metric('mean', 'mean', 'mean(y)', 'y', false), strip: true };
    expect(view({ stats: true, metrics: [strip] }).part().stripCharts).toBe(true);
    expect(view({ stats: false, metrics: [strip] }).part().stripCharts).toBe(false);
    expect(view({ stats: true }).part().stripCharts).toBe(false);
  });

  it('says in words what changes the view', () => {
    const v = view({
      reference: { kind: 'rolling', seconds: 60 },
      delta: true,
      xs: S,
      persist: 2,
      avg: 4,
      yScale: { auto: false, min: -1, max: 2 },
      hidden: { [B]: true },
      pvs: [A, B],
    });
    v.send(0, { [A]: [1, 2], [S]: [3, 4] });
    expect(v.part().summary).toEqual([
      'Reference: rolling mean over 60 s, subtracted',
      `X axis: ${S}`,
      'Average: 4 frames',
      'Trails: 1',
      'Y range: -1 to 2',
      `Hidden: ${B}`,
    ]);
    const frames = { [A]: Float64Array.of(1, 1) };
    v.edit((s) => ({
      ...s,
      reference: { kind: 'snapshot', frames, time: T0 },
      delta: false,
      xAxis: 'index',
    }));
    expect(v.part().summary.slice(0, 2)).toEqual([
      'Reference: snapshot of 2026-12-21 16:05:12 UTC, not subtracted',
      'X axis: element',
    ]);
  });
});

describe('a view that holds part of a record', () => {
  const FIRST: ToolRecordProvenance = {
    source: '1-entry-41',
    target: null,
    valueSource: 'live',
    capturedAt: at(-60_000).at,
  };

  it('hands back recorded curves, their statistics and where the snapshot was logged', () => {
    const v = view({ stats: true });
    v.send(0, { [A]: [1, 1, 1] });
    v.edit((s) => setSnapshot(s, v.ctl.captureSnapshot()!));
    v.send(1000, { [A]: [2, 2, 2] });
    const { data, ...drawn } = curve(v.part(), liveId(A));
    expect(data).not.toBeNull();
    const old: RecordedCurve = {
      ...drawn,
      label: 'before',
      recorded: FIRST,
      counts: { source: 8192, drawn: 4096 },
      columns: { i: [0, 5], y: [7, 8] },
    };
    const reference = { ...drawn.reference!, recorded: FIRST };
    const statistic = {
      curve: old.id,
      metric: 'rms',
      text: '7.5',
      value: 7.5,
      basis: 'kept',
    } as const;
    const part = v.part({
      mode: 'recorded',
      recorded: {
        curves: [old],
        snapshots: [{ channel: A, reference, i: [0, 1, 2], ref: [1, 1, 1], sigma: null }],
        statistics: [statistic],
      },
    });
    expect(part.mode).toBe('recorded');
    expect(curve(part, liveId(A))).toMatchObject({
      label: 'before',
      recorded: FIRST,
      counts: { source: 8192, drawn: 4096, kept: 2 },
    });
    // The live curve of the same channel has an id of its own, also in its statistics.
    const live = `${liveId(A)}-2`;
    expect(curve(part, live)).toMatchObject({ recorded: null, reference: { recorded: FIRST } });
    expect(curve(part, `ref:${A}`)).toMatchObject({ parent: live, recorded: FIRST });
    expect(part.statistics[0]).toEqual(statistic);
    expect(part.statistics[1]).toMatchObject({ curve: live, basis: 'capture' });
  });
});

describe('a capture of the page', () => {
  class Hare extends FakeHare {
    status: HareConnectionStatus = 'connected';
  }

  afterEach(cleanup);

  function mount() {
    window.history.replaceState(null, '', `/waveform.html?pv=${A}`);
    const hare = new Hare();
    let pending: (() => void)[] = [];
    let tool: WaveformTool | undefined;
    let t = T0;
    render(
      createElement(WaveformApp, {
        hare,
        controllerOptions: {
          now: () => t++,
          requestFrame: (cb) => pending.push(cb),
          cancelFrame: () => {
            pending = [];
          },
          setTimer: () => 0,
          clearTimer: () => {},
        },
        onTool: (handle) => {
          tool = handle;
        },
      })
    );
    return {
      tool: tool!,
      send(values: number[]) {
        act(() => {
          hare.initial([[A, 'mm', wf(values)]]);
          const run = pending;
          pending = [];
          for (const cb of run) cb();
        });
      },
    };
  }

  it('has the record and the picture of one frame, also when the next one comes at once', async () => {
    const { tool, send } = mount();
    send([1, 2, 3]);
    const answer = tool.capture({ maxBytes: ROOM });
    send([4, 5, 6]);
    const { part, image } = await answer;
    expect(column(part as WaveformPart, liveId(A), 'y')).toEqual([1, 2, 3]);
    expect(await image.text()).toBe('1 2 3');
  });

  it('gives a paused page and a page without a curve a picture too', async () => {
    const { tool, send } = mount();
    const empty = await tool.capture({ maxBytes: ROOM });
    expect(await empty.image.text()).toBe('nothing');
    expect((empty.part as WaveformPart).curves[0].data).toBeNull();
    send([1, 2, 3]);
    act(() => tool.setPaused(true));
    send([4, 5, 6]);
    const { part, image } = await tool.capture({ maxBytes: ROOM });
    expect((part as WaveformPart).mode).toBe('paused');
    expect(await image.text()).toBe('1 2 3');
  });
});

describe('the band', () => {
  it('has sigma beside every point while it is drawn', () => {
    const v = view({ reference: { kind: 'rolling', seconds: 60 }, spread: 2 });
    v.send(0, { [A]: [1, 1] });
    v.send(1000, { [A]: [3, 3] });
    expect(charted(v.shown())).toHaveProperty(bandId(A, 'lo'));
    expect(column(v.part(), liveId(A), 'sigma')).toEqual([Math.SQRT2, Math.SQRT2]);
  });
});
