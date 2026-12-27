// @vitest-environment jsdom
// Waveform opened from a record. Every record here is one the page logged
// itself: a page captures its view for the host, and a second page is opened
// with the answer, through the host's messages on both.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { HareConnectionStatus } from '@slaclab/canopy-client';
import type { ToolRecord, ToolRecordTarget } from '../../../record/types';
import { FakeHare, type FakeValue } from '../../shared/fakeHare.test-util';
import type { WaveformExport } from '../export';
import type { WaveformPart } from './build';

const { options, csv } = vi.hoisted(() => ({
  options: [] as Record<string, unknown>[],
  csv: [] as unknown[],
}));

vi.mock('../../../hooks/useElogConfig', () => ({ useElogConfig: () => null }));
vi.mock('../export', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../export')>()),
  downloadWaveformCsv: (data: unknown) => void csv.push(data),
}));
// A fixed grid and fixed axes, so that the plot's context menu has a place.
vi.mock('echarts', () => {
  const rect = { x: 64, y: 36, width: 552, height: 316 };
  const X = [0, 10];
  const Y = [0, 100];
  return {
    init: () => {
      let alive = true;
      const finished = new Set<() => void>();
      return {
        setOption: (option: Record<string, unknown>) => {
          options.push(option);
          for (const cb of [...finished]) cb();
        },
        resize: () => {},
        dispose: () => {
          alive = false;
        },
        getDataURL: () => 'data:image/png;base64,AAAA',
        on: (event: string, cb: () => void) => {
          if (event === 'finished') finished.add(cb);
        },
        off: (event: string, cb: () => void) => {
          if (event === 'finished') finished.delete(cb);
        },
        isDisposed: () => !alive,
        getWidth: () => 640,
        getHeight: () => 400,
        dispatchAction: () => {},
        convertToPixel: (f: { xAxisIndex?: number }, v: number) =>
          f.xAxisIndex !== undefined
            ? rect.x + ((v - X[0]) / (X[1] - X[0])) * rect.width
            : rect.y + rect.height - ((v - Y[0]) / (Y[1] - Y[0])) * rect.height,
        convertFromPixel: (f: { xAxisIndex?: number }, px: number) =>
          f.xAxisIndex !== undefined
            ? X[0] + ((px - rect.x) / rect.width) * (X[1] - X[0])
            : Y[0] + ((rect.y + rect.height - px) / rect.height) * (Y[1] - Y[0]),
        getModel: () => ({
          getComponent: (type: string) =>
            type === 'grid'
              ? { coordinateSystem: { getRect: () => ({ ...rect }) } }
              : { axis: { scale: { getExtent: () => (type === 'xAxis' ? [...X] : [...Y]) } } },
        }),
      };
    },
  };
});

// The page listens for the host from the moment its modules load.
window.history.replaceState(null, '', '/waveform.html?embedded=true');
const { WaveformApp } = await import('../App');
const { addPv, removePv, setDelta } = await import('../edit');
const { liveId, recordedId, heldId } = await import('../series');
const { initialWaveformState } = await import('../defaults');
const { STATE_OUT_DEBOUNCE_MS } = await import('../../shared/publishQuery');
type WaveformTool = import('../App').WaveformTool;
type WaveformState = import('../query').WaveformState;

const A = 'WF:A';
const B = 'WF:B';
const R = 'WF:R';
const S = 'WF:S';
const T0 = Date.UTC(2026, 11, 21, 17, 2, 29);
const TIME = '2026-12-21 17:02:29 UTC';
const FIRST = '1-20261221-0001';
const SECOND = '2-20261222-0007';
const RING: ToolRecordTarget = { label: 'Ring', binding: 'ring' };
const OTHER: ToolRecordTarget = { label: 'Simulation', binding: 'sim' };

class Hare extends FakeHare {
  status: HareConnectionStatus = 'idle';
}

function wf(values: ArrayLike<number>): FakeValue {
  return { connected: true, valueKind: 'waveform', value: Array.from(values) };
}

type Reply = Record<string, unknown>;
let posted: Reply[] = [];
let ids = 0;

/** Ask the page as its host does; the page's answer. */
async function ask(type: string, fields: object): Promise<Reply> {
  const id = `request-${++ids}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type, version: 1, id, ...fields },
        origin: window.location.origin,
        source: window.parent,
      })
    );
    await vi.waitFor(() => expect(posted.some((m) => m.id === id)).toBe(true));
  });
  return posted.find((m) => m.id === id)!;
}

function page(query: string, clock = T0) {
  cleanup();
  window.history.replaceState(null, '', `/waveform.html?embedded=true&${query}`);
  options.length = 0;
  const hare = new Hare();
  const now = { t: clock };
  let pending: (() => void)[] = [];
  let timers: { cb: () => void }[] = [];
  const handle: { tool?: WaveformTool } = {};
  render(
    <WaveformApp
      hare={hare}
      controllerOptions={{
        now: () => now.t,
        requestFrame: (cb) => pending.push(cb),
        cancelFrame: () => {
          pending = [];
        },
        setTimer: (cb) => {
          const timer = { cb };
          timers.push(timer);
          return timer;
        },
        clearTimer: (timer) => {
          timers = timers.filter((t) => t !== timer);
        },
      }}
      onTool={(tool) => {
        handle.tool = tool;
      }}
    />
  );
  return {
    hare,
    state: () => handle.tool!.getState(),
    edit: (fn: (s: WaveformState) => WaveformState) => act(() => handle.tool!.update(fn)),
    snapshot: () => act(() => void handle.tool!.takeSnapshot()),
    /** One frame per channel, `ms` after the page's start, and one publish. */
    send(frames: Record<string, ArrayLike<number>>, ms = 0) {
      now.t = clock + ms;
      act(() => {
        hare.initial(Object.entries(frames).map(([pv, values]) => [pv, 'mm', wf(values)]));
        for (const cb of pending.splice(0)) cb();
      });
    },
    /** The metadata windows end. */
    expire: () => act(() => timers.splice(0).forEach(({ cb }) => cb())),
    /** Choose `name` in the plot's context menu. */
    menu(name: string) {
      const stage = document.querySelector('.waveform-plot__stage')!;
      fireEvent.contextMenu(stage, { clientX: 300, clientY: 200 });
      fireEvent.click(screen.getByRole('menuitem', { name }));
    },
    async log(target: ToolRecordTarget = RING, at = clock): Promise<ToolRecord> {
      const reply = await ask('canopy:tool-capture', { maxBytes: 1_000_000 });
      expect(reply.error).toBeUndefined();
      const { tool, ...part } = reply.part as WaveformPart;
      const record: ToolRecord = {
        ...part,
        format: 'canopy-screen-record',
        version: 1,
        kind: 'tool',
        origin: 'window',
        valueSource: 'live',
        target,
        capturedAt: new Date(at).toISOString(),
        tool: { ...tool, title: 'Waveform' },
      };
      // As it comes back from a logbook.
      return JSON.parse(JSON.stringify(record)) as ToolRecord;
    },
  };
}

async function open(
  record: ToolRecord,
  show: 'live' | 'recorded',
  { query = '', source = FIRST } = {}
) {
  const p = page(`fromrecord=1&${query}`, T0 + 86_400_000);
  const reply = await ask('canopy:tool-open', { show, source, record });
  return { ...p, reply };
}

const mark = () => screen.queryByTestId('waveform-record-mark')?.textContent ?? null;
const cells = () =>
  [...document.querySelectorAll('[data-testid="waveform-recorded-statistics"] td')].map(
    (td) => td.textContent
  );

/** The values the chart was last given for a series, or null. */
function drawn(id: string): number[] | null {
  const option = options.at(-1);
  if (option === undefined) return null;
  const sources = [option.dataset].flat() as { source: Record<string, Float64Array> }[];
  if (!(option.series as { id: string }[]).some((s) => s.id === id)) return null;
  return Array.from(sources.find(({ source }) => id in source)!.source[id]);
}

const curveOf = (record: ToolRecord, id: string) => record.curves.find((c) => c.id === id)!;
const RECORDED_A = recordedId(liveId(A));

beforeEach(() => {
  posted = [];
  csv.length = 0;
  vi.spyOn(window.parent, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as Reply);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A with a snapshot of 1, 2, 3 subtracted, at 11, 12, 14. */
async function withSnapshot(target = RING): Promise<ToolRecord> {
  const p = page(`pv=${A}`);
  p.send({ [A]: [1, 2, 3] });
  p.snapshot();
  p.edit((s) => setDelta(s, true));
  p.send({ [A]: [11, 12, 14] }, 1000);
  return p.log(target);
}

describe('Show recorded', () => {
  it('draws nothing and listens to nothing before the record arrives', async () => {
    const p = page(`pv=${A}`);
    p.send({ [A]: [1, 2, 3] });
    const record = await p.log();
    const waiting = page(`fromrecord=1&pv=${A}`);
    expect(document.querySelector('main')).toBeNull();
    expect(options).toEqual([]);
    expect(waiting.hare.log).toEqual([]);
    await ask('canopy:tool-open', { show: 'recorded', source: FIRST, record });
    expect(document.querySelector('main')).not.toBeNull();
  });

  it('has no live curve, the stored curve as drawn, and the time of its data', async () => {
    const p = page(`pv=${A}&persist=2`);
    p.send({ [A]: [1, 2, 3] });
    const { reply, state, hare, log } = await open(await p.log(), 'recorded');
    expect(state().pvs).toEqual([]);
    expect(state().persist).toBe(2);
    expect(drawn(RECORDED_A)).toEqual([1, 2, 3]);
    expect(mark()).toBe(`Recorded data: ${TIME}`);
    expect(hare.log).toEqual([]);
    expect(reply).toMatchObject({ live: false, linkable: false });
    expect(reply.query).toContain('persist=2');
    expect(reply.query).toContain('delta=0');
    expect(new URLSearchParams(reply.query as string).has('pv')).toBe(false);
    expect((await log()).mode).toBe('recorded');
  });

  it('listens to the reference and the X source only while it has a live curve', async () => {
    const p = page(`pv=${A}&ref=${R}&xs=${S}&delta=1`);
    p.send({ [A]: [5, 5], [R]: [1, 2], [S]: [10, 20] });
    const { hare, edit, log } = await open(await p.log(), 'recorded');
    expect(drawn(RECORDED_A)).toEqual([4, 3]);
    expect(hare.log).toEqual([]);
    edit((s) => addPv(s, 'live', B).state);
    expect(hare.subscribed()).toEqual([B, R, S]);
    expect((await log()).mode).toBe('recorded');
    edit((s) => removePv(s, B));
    expect(hare.subscribed()).toEqual([]);
  });

  it('says that a reference does not answer only once it listens to it', async () => {
    const SILENT = `${R} sent no metadata or data`;
    const p = page(`pv=${A}&ref=${R}`);
    p.send({ [A]: [5, 5], [R]: [1, 2] });
    const { edit, expire } = await open(await p.log(), 'recorded');
    expire();
    expect(document.body.innerHTML).not.toContain(SILENT);
    edit((s) => addPv(s, 'live', B).state);
    expire();
    expect(document.body.innerHTML).toContain(SILENT);
  });

  it('gives the frame back when the subtraction is switched off', async () => {
    const { edit } = await open(await withSnapshot(), 'recorded');
    expect(drawn(RECORDED_A)).toEqual([10, 10, 11]);
    edit((s) => setDelta(s, false));
    expect(drawn(RECORDED_A)).toEqual([11, 12, 14]);
  });

  it('shows a view without data as that', async () => {
    const { reply } = await open(await page('').log(), 'recorded');
    expect(mark()).toBe('Recorded view without data');
    expect(reply).toMatchObject({ live: false, linkable: true });
  });

  it('keeps hidden drawings hidden', async () => {
    const p = page(`pv=${A}`);
    p.send({ [A]: [1, 2] });
    const record = await p.log();
    record.tool.settings.drawingsHidden = true;
    const { reply, log } = await open(record, 'recorded');
    expect(reply.query).toContain('dhide=0');
    expect((await log()).tool.settings.drawingsHidden).toBe(true);
  });
});

describe('the statistics of recorded curves', () => {
  async function logged() {
    const p = page(`pv=${A}&ref=${R}&delta=1&stats=1&m=mean&m=-max&m=gap%3Dmax(y-y1)`);
    p.send({ [A]: [11, 12, 16], [R]: [1, 2, 3] });
    const record = await p.log();
    // What the full data gave; the kept points give 11.
    record.statistics[0] = { ...record.statistics[0], text: '10.90 mm', value: 10.9 };
    return record;
  }
  const on = (id: string) => (s: WaveformState) => ({
    ...s,
    metrics: s.metrics.map((m) => (m.id === id ? { ...m, on: true } : m)),
  });

  it('are the stored ones, and recomputed ones are said to be from kept points', async () => {
    const { edit } = await open(await logged(), 'recorded');
    expect(cells()).toEqual(['10.90 mm from the capture', '0 from the capture']);
    edit(on('max'));
    expect(cells()[1]).toBe('13.00 mm from kept points');
    // The stored mean is of the difference. A metric across curves has no kept value.
    edit((s) => setDelta(s, false));
    expect(cells()).toEqual([
      '13.00 mm from kept points',
      '16.00 mm from kept points',
      '– from kept points',
    ]);
    edit((s) => setDelta(s, true));
    expect(cells()[0]).toBe('10.90 mm from the capture');
  });

  it('keep every basis and the first entry when the view is logged again, twice', async () => {
    const record = await logged();
    const first = {
      source: FIRST,
      target: RING,
      valueSource: 'live',
      capturedAt: record.capturedAt,
    };
    const once = await open(record, 'recorded');
    once.edit(on('max'));
    const second = await once.log(OTHER, T0 + 86_400_000);
    const twice = await open(second, 'recorded', { source: SECOND });
    expect(cells().slice(0, 2)).toEqual(['10.90 mm from the capture', '13.00 mm from kept points']);
    const third = await twice.log(OTHER);
    for (const again of [second, third]) {
      expect(again.mode).toBe('recorded');
      expect(again.statistics.map((s) => s.basis)).toEqual(['capture', 'kept', 'capture']);
      const [curve] = again.curves;
      expect(curve.recorded).toEqual(first);
      expect(curve.time).toEqual(record.curves[0].time);
      expect(curve.counts).toEqual(record.curves[0].counts);
      expect(curve.reference?.recorded).toEqual(first);
    }
    expect(third.curves).toEqual(second.curves);
  });
});

describe('Reopen live', () => {
  it('runs the settings with their curves and a reference channel, and shows no mark', async () => {
    const p = page(`pv=${A}&ref=${R}&delta=1&avg=2`);
    p.send({ [A]: [5, 5], [R]: [1, 2] });
    const { reply, hare, send, state } = await open(await p.log(), 'live');
    expect(hare.subscribed()).toEqual([A, R]);
    send({ [A]: [9, 9], [R]: [1, 2] });
    expect(drawn(liveId(A))).toEqual([8, 7]);
    expect(drawn(RECORDED_A)).toBeNull();
    expect(mark()).toBeNull();
    expect(reply).toMatchObject({ live: true, linkable: true });
    // An ordinary page with this query alone has the same state.
    expect(initialWaveformState(reply.query as string)).toEqual(state());
  });

  it('collects a rolling mean anew', async () => {
    const p = page(`pv=${A}&roll=30&delta=1`);
    p.send({ [A]: [5, 5] });
    p.send({ [A]: [7, 7] }, 1000);
    const { state, send, log } = await open(await p.log(), 'live');
    expect(state().reference).toEqual({ kind: 'rolling', seconds: 30 });
    send({ [A]: [9, 9] });
    expect(drawn(liveId(A))).toEqual([0, 0]);
    expect((await log()).curves[0].reference?.recorded).toBeNull();
  });

  it('subtracts the snapshot of the record, marked and with its first entry', async () => {
    const record = await withSnapshot();
    const once = await open(record, 'live');
    expect(mark()).toBe(`Recorded snapshot: ${TIME}`);
    expect(once.reply).toMatchObject({ live: true, linkable: false });
    expect(once.reply.query).toContain('snap=1');
    once.send({ [A]: [21, 22, 23] });
    expect(drawn(liveId(A))).toEqual([20, 20, 20]);
    const second = await once.log(OTHER);
    const twice = await open(second, 'live', { source: SECOND });
    twice.send({ [A]: [31, 32, 33] });
    expect(drawn(liveId(A))).toEqual([30, 30, 30]);
    const third = await twice.log(OTHER);
    for (const again of [second, third]) {
      expect(again.mode).toBe('live');
      const curve = curveOf(again, liveId(A));
      expect(curve.recorded).toBeNull();
      expect(curve.reference?.time).toEqual(record.curves[0].reference?.time);
      expect(curve.reference?.recorded).toMatchObject({ source: FIRST, target: RING });
    }
  });

  it('says what a reload loses after a new snapshot, and drops the old mark', async () => {
    const p = await open(await withSnapshot(), 'live');
    expect(screen.queryByTestId('waveform-reload-loss')).toBeNull();
    p.send({ [A]: [21, 22, 23] });
    p.snapshot();
    expect(mark()).toBeNull();
    expect(screen.getByTestId('waveform-reload-loss').textContent).toBe(
      'Lost when this tab reloads: the new snapshot and its subtraction.'
    );
  });
});

describe('the frozen shot of a record', () => {
  const HELD = recordedId(heldId(A));

  async function frozen(): Promise<ToolRecord> {
    const p = page(`pv=${A}`);
    p.send({ [A]: [1, 2, 3] });
    p.menu('Freeze this shot');
    p.send({ [A]: [4, 5, 6] }, 1000);
    return p.log();
  }

  it.each(['live', 'recorded'] as const)('comes back marked (%s), with its entry', async (show) => {
    const p = await open(await frozen(), show);
    expect(drawn(HELD)).toEqual([1, 2, 3]);
    expect(mark()).toContain(TIME.slice(0, 19));
    expect(p.reply.query).toContain('held=1');
    expect(p.reply.linkable).toBe(false);
    const again = await p.log(OTHER);
    expect(curveOf(again, heldId(A)).recorded).toMatchObject({ source: FIRST, target: RING });
  });

  it('is gone once released, also for a reload', async () => {
    const record = await frozen();
    const p = await open(record, 'live');
    p.menu('Release frozen shot');
    expect(drawn(HELD)).toBeNull();
    expect(mark()).toBeNull();
    const reloaded = await open(record, 'live', { query: `pv=${A}&delta=0` });
    expect(drawn(HELD)).toBeNull();
    expect(reloaded.reply.query).not.toContain('held=1');
  });

  it('is replaced by a new one', async () => {
    const p = await open(await frozen(), 'live');
    p.send({ [A]: [7, 8, 9] });
    p.menu('Release frozen shot');
    p.menu('Freeze this shot');
    expect(drawn(HELD)).toBeNull();
    expect(drawn(heldId(A))).toEqual([7, 8, 9]);
  });
});

describe('a query on the page', () => {
  it('is the whole state: a missing key has its default, not the value of the record', async () => {
    const p = page(`pv=${A}&persist=4&stats=1`);
    p.send({ [A]: [1, 2, 3] });
    p.snapshot();
    p.edit((s) => setDelta(s, true));
    const record = await p.log();
    const { state, reply } = await open(record, 'recorded', { query: `pv=${B}` });
    expect(state()).toMatchObject({
      pvs: [B],
      persist: 1,
      stats: false,
      delta: false,
      reference: null,
    });
    expect(reply.live).toBe(true);
    // What no key states still comes from the record.
    expect(drawn(RECORDED_A)).toEqual([1, 2, 3]);
  });

  it.each(['live', 'recorded'] as const)('as reported gives the same view (%s)', async (show) => {
    const record = await withSnapshot();
    const first = await open(record, show);
    const [state, shown, said] = [first.state(), drawn(RECORDED_A), mark()];
    const again = await open(record, show, { query: first.reply.query as string });
    expect(again.state()).toEqual(state);
    expect(drawn(RECORDED_A)).toEqual(shown);
    expect(mark()).toBe(said);
    expect(again.reply).toMatchObject({ ...first.reply, id: again.reply.id });
  });

  it('is reported with `live` when a live curve is added', async () => {
    const p = page(`pv=${A}`);
    p.send({ [A]: [1, 2, 3] });
    const { edit } = await open(await p.log(), 'recorded');
    edit((s) => addPv(s, 'live', B).state);
    await vi.waitFor(
      () => {
        const last = posted.filter((m) => m.type === 'canopy:trace-query').at(-1);
        expect(last?.live).toBe(true);
        expect(new URLSearchParams(last?.query as string).getAll('pv')).toEqual([B]);
      },
      { timeout: STATE_OUT_DEBOUNCE_MS + 1500 }
    );
  });
});

describe('a request the page cannot follow', () => {
  it('names the settings version it does not open, and draws nothing', async () => {
    const record = await page('').log();
    record.tool.settingsVersion = 2;
    const { reply } = await open(record, 'recorded');
    expect(reply.error).toBe(
      'This Waveform view was recorded with settings of version 2; this tool opens version 1.'
    );
    expect(document.querySelector('main')).toBeNull();
  });

  it('refuses the record of another tool, and any record on an ordinary page', async () => {
    const record = await page('').log();
    record.tool.id = 'trace';
    const { reply } = await open(record, 'live');
    expect(reply.error).toBe('This record does not hold a Waveform view.');
    page('');
    const other = await ask('canopy:tool-open', { show: 'live', source: FIRST, record });
    expect(other.error).toBe('This tab was not opened from a record.');
  });
});

describe('a recorded view logged again', () => {
  it('lists the channels of its recorded curves and names their X source', async () => {
    const p = page(`pv=${A}&ref=${R}&xs=${S}`);
    p.send({ [A]: [5, 5], [R]: [1, 2], [S]: [10, 20] });
    const record = await p.log();
    const alone = await open(record, 'recorded');
    const again = await alone.log();
    expect(again.channels).toEqual([
      { name: R, role: 'reference', connected: null, units: 'mm' },
      { name: S, role: 'axis', connected: null, units: null },
      { name: A, role: 'curve', connected: null, units: 'mm' },
    ]);
    expect(again.summary).toEqual(record.summary);
    expect(again.summary).toContain(`X axis: ${S}`);
  });

  it('lists a channel once that is live and recorded, as it is live', async () => {
    const p = page(`pv=${A}`);
    p.send({ [A]: [1, 2, 3] });
    const { edit, send, log } = await open(await p.log(), 'recorded');
    edit((s) => addPv(s, 'live', A).state);
    send({ [A]: [4, 5, 6] });
    const again = await log(OTHER);
    expect(again.channels).toEqual([{ name: A, role: 'curve', connected: true, units: 'mm' }]);
    expect(again.curves.map((c) => c.recorded?.target ?? null)).toEqual([RING, null]);
  });
});

describe('Export CSV', () => {
  const exported = () => {
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));
    return csv.at(-1) as WaveformExport;
  };

  it('has the recorded curves, also without a live one', async () => {
    const p = page(`pv=${A}`);
    p.send({ [A]: [1, 2, 3] });
    await open(await p.log(), 'recorded');
    const { curves, recorded } = exported();
    expect(curves).toEqual([]);
    expect(recorded).toHaveLength(1);
    expect(recorded![0].name).toBe(`${A}, ${TIME}`);
    expect(Array.from(recorded![0].values)).toEqual([1, 2, 3]);
  });

  it('has a curve whose reference has another length as it is drawn, with its statistics', () => {
    const p = page(`pv=${A}&ref=${R}&delta=1&stats=1&m=mean`);
    p.send({ [A]: [1, 2, 3], [R]: [1, 2] });
    expect(exported().curves).toEqual([
      { name: A, values: Float64Array.of(1, 2, 3), unsubtracted: true },
    ]);
    expect(screen.getByTestId(`readout-${A}`).textContent).toContain('2.000 mm');
  });
});

describe('the page entry', () => {
  it('listens for the host before the page starts', async () => {
    window.history.replaceState(null, '', '/waveform.html?embedded=true&fromrecord=1');
    vi.resetModules();
    const listen = vi.spyOn(window, 'addEventListener');
    const startPage = vi.fn();
    vi.doMock('../../../bootstrap', () => ({}));
    vi.doMock('../../../site/load', () => ({ startPage }));
    vi.doMock('../hostCurves', () => ({
      HostCurveSource: class {},
      installHostFrames: () => {},
      withHostCurves: (hare: unknown) => hare,
      isHostCurve: () => false,
    }));
    await import('../main');
    expect(startPage).toHaveBeenCalledOnce();
    // Bootstrap and host frames are left out here, so this is the record listener.
    const records = listen.mock.calls.findIndex(([type]) => type === 'message');
    expect(records).toBeGreaterThanOrEqual(0);
    expect(listen.mock.invocationCallOrder[records]).toBeLessThan(
      startPage.mock.invocationCallOrder[0]
    );
  });
});
