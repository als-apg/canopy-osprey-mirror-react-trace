// @vitest-environment jsdom
// Correlation opened from a record. Every record here is one the page logged
// itself: a page captures its view for the host, and a second page is opened
// with the answer, through the host's messages on both.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type {
  FormulaEngineSubscribeOptions,
  FormulaSpec,
  HareConnectionStatus,
  TableResultDTO,
} from '@slaclab/canopy-client';
import type { ToolRecord, ToolRecordCurve, ToolRecordTarget } from '../../../record/types';
import { TESTIDS } from '../../../workbench/testids';
import { FakeHare, SCALAR } from '../../shared/fakeHare.test-util';
import type { FormulaEngineTableService } from '../useTable';
import type { CorrelationPart } from './build';

const { options, files } = vi.hoisted(() => ({
  options: [] as Record<string, unknown>[],
  files: [] as string[],
}));

vi.mock('../../../hooks/useElogConfig', () => ({ useElogConfig: () => null }));
vi.mock('../../shared/chartImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/chartImage')>()),
  downloadHref: (_href: string, name: string) => void files.push(name),
}));
vi.mock('echarts-for-react', async () => {
  const { Component } = await import('react');
  class MockECharts extends Component<{ className?: string; option: Record<string, unknown> }> {
    instance = {
      getDataURL: () => 'data:image/png;base64,AAAA',
      getWidth: () => 640,
      getHeight: () => 400,
      isDisposed: () => false,
      dispatchAction: () => {},
      on: () => {},
      off: () => {},
    };
    getEchartsInstance = () => this.instance;
    render() {
      if (this.props.className === 'correlation-plot__chart') options.push(this.props.option);
      return null;
    }
  }
  return { default: MockECharts };
});

// The page listens for the host from the moment its modules load.
window.history.replaceState(null, '', '/correlation.html?embedded=true');
const { installBridge } = await import('../../../embed/bridge');
const { CorrelationApp } = await import('../App');
const { hareOnUse } = await import('./open');
const { CORRELATION_SETTINGS_VERSION } = await import('./settings');
const { SUPPORTED_RECORDS } = await import('../../../record/supported');
const { recordedSet } = await import('../query');
const { STATE_OUT_DEBOUNCE_MS } = await import('../../shared/publishQuery');

const X = 'SIM:X';
const A = 'SIM:A';
const B = 'SIM:B';
const T = 'SIM:TRIGGER';
const T0 = Date.UTC(2026, 11, 21, 16, 10, 0);
const DAY = 86_400_000;
const PERIOD = '2026-12-21 16:10:00 to 16:10:03 UTC';
const FIRST = '1-20261221-0001';
const SECOND = '2-20261222-0007';
const RING: ToolRecordTarget = { label: 'Ring', binding: 'ring' };
const OTHER: ToolRecordTarget = { label: 'Simulation', binding: 'sim' };
const UNITS: Record<string, string> = { [X]: 'A', [A]: 'mm', [B]: 'mm', [T]: '' };
const ROOM = 1_000_000;

class Hare extends FakeHare {
  status: HareConnectionStatus = 'connected';
}

type Reply = Record<string, unknown>;
let posted: Reply[] = [];
let ids = 0;

const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const say = (data: object) =>
  window.dispatchEvent(
    new MessageEvent('message', { data, origin: window.location.origin, source: window.parent })
  );

/** Ask the page as its host does; the page's answer. */
async function ask(type: string, fields: object): Promise<Reply> {
  const id = `request-${++ids}`;
  await act(async () => {
    say({ type, version: 1, id, ...fields });
    await vi.waitFor(() => expect(posted.some((m) => m.id === id)).toBe(true));
  });
  return posted.find((m) => m.id === id)!;
}

const section = (id: 'x' | 'y') =>
  within(document.querySelector<HTMLElement>(`[data-section-id="${id}"]`)!);

function page(query: string, clock = T0) {
  cleanup();
  vi.setSystemTime(clock);
  window.history.replaceState(null, '', `/correlation.html?embedded=true&${query}`);
  options.length = 0;
  const hare = new Hare();
  const calls = { engine: 0 };
  const subs: { spec: FormulaSpec; opts: FormulaEngineSubscribeOptions; open: boolean }[] = [];
  const engine: FormulaEngineTableService = {
    status: 'connected',
    connect: () => void calls.engine++,
    dispose: () => {},
    subscribe: (spec, opts) => {
      const sub = { spec, opts, open: true };
      subs.push(sub);
      return () => {
        sub.open = false;
      };
    },
  };
  const createFormulaEngine = () => engine;
  render(
    <CorrelationApp
      hare={hare}
      createFormulaEngine={createFormulaEngine}
      search={async () => [] as string[]}
    />
  );
  // A tab the host never showed collects nothing.
  act(() => void say({ type: 'canopy:trace-visibility', visible: true }));
  const answer = async () => {
    act(() => hare.initial(hare.subscribed().map((pv) => [pv, UNITS[pv], SCALAR])));
    await settle(400);
  };
  return {
    hare,
    calls,
    open: () => subs.filter((s) => s.open),
    answer,
    /** The channels answer and the table brings `ys` over `x`, a row a second from the clock. */
    async send(x: (number | null)[], ...ys: (number | null)[][]) {
      await answer();
      const name = (k: number) => (ys.length === 1 ? 'y' : `y${k + 1}`);
      const input = { history: 'seeded', status: 'ok', lateAfterFinal: false };
      const table = {
        tsNs: x.map((_, k) => (clock + k * 1000) * 1e6),
        columns: { x, ...Object.fromEntries(ys.map((y, k) => [name(k), y])) },
        inputs: { x: input, ...Object.fromEntries(ys.map((_, k) => [name(k), input])) },
        totalRows: x.length + 100,
      } as unknown as TableResultDTO;
      act(() => subs.at(-1)!.opts.onResult?.({ kind: 'table', table } as never));
      await settle(50);
    },
    async add(pv: string) {
      const field = section('y').getByTestId(TESTIDS.outlineAddInput);
      fireEvent.change(field, { target: { value: pv } });
      fireEvent.keyDown(field, { key: 'Enter' });
      // The name is checked first; then the X is listened to as well.
      await answer();
      await answer();
    },
    async remove(pv: string) {
      fireEvent.click(section('y').getByRole('button', { name: `Remove ${pv}` }));
      await settle(400);
    },
    click: (name: RegExp) =>
      act(() =>
        within(screen.getByTestId(TESTIDS.actionsBar)).getByRole('button', { name }).click()
      ),
    async log(maxBytes = ROOM, target = RING, at = clock): Promise<ToolRecord> {
      const reply = await ask('canopy:tool-capture', { maxBytes });
      expect(reply.error).toBeUndefined();
      const { tool, ...part } = reply.part as CorrelationPart;
      const record: ToolRecord = {
        ...part,
        format: 'canopy-screen-record',
        version: 1,
        kind: 'tool',
        origin: 'window',
        valueSource: 'live',
        target,
        capturedAt: new Date(at).toISOString(),
        tool: { ...tool, title: 'Correlation' },
      };
      // As it comes back from a logbook.
      return JSON.parse(JSON.stringify(record)) as ToolRecord;
    },
  };
}

async function open(
  record: ToolRecord,
  show: 'live' | 'recorded',
  { query = '', source = FIRST, clock = T0 + DAY } = {}
) {
  const p = page(`fromrecord=1&${query}`, clock);
  const reply = await ask('canopy:tool-open', { show, source, record });
  await settle(0);
  return { ...p, reply, query: new URLSearchParams(reply.query as string) };
}

const XS = [0, 1, 2, 3];
const YS = [1, 3, 5, 8];

/** A page with A over X as `XS` and `YS`, logged. */
async function logged(query = '', maxBytes = ROOM): Promise<ToolRecord> {
  const p = page(`x=${X}&y=${A}&${query}`);
  await p.send(XS, YS);
  return p.log(maxBytes);
}

const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
const mark = () => text('correlation-record-mark');
const loss = () => text('correlation-reload-loss');
const cells = () =>
  [...document.querySelectorAll('[data-testid="recorded-statistics"] td')].map(
    (td) => td.textContent
  );

type Series = { type: string; name: string; data: [number, number][] };
const series = (type: string) =>
  ((options.at(-1)?.series ?? []) as Series[]).filter((s) => s.type === type);
/** The names and the points of the sets the chart was last given. */
const sets = () => series('scatter').map(({ name, data }) => [name, data] as const);
const points = (xs: number[], ys: number[]) => xs.map((x, k) => [x, ys[k]]);

const curveOf = (record: ToolRecord, id: string): ToolRecordCurve =>
  record.curves.find((c) => c.id === id)!;
/** The query of `reply` with `changes`. */
const changed = (query: URLSearchParams, changes: Record<string, string>) => {
  const out = new URLSearchParams(query);
  for (const [key, value] of Object.entries(changes)) out.set(key, value);
  return out.toString();
};

beforeAll(() => void installBridge());

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  window.localStorage.clear();
  posted = [];
  files.length = 0;
  vi.spyOn(window.parent, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as Reply);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('is in the table of supported tools with the settings version it writes', () => {
  expect(SUPPORTED_RECORDS.correlation?.settingsVersions).toEqual([CORRELATION_SETTINGS_VERSION]);
});

describe('Show recorded', () => {
  it('draws nothing and listens to nothing before the record arrives', async () => {
    const record = await logged();
    const waiting = page(`fromrecord=1&x=${X}&y=${A}`);
    await settle(1000);
    expect(document.querySelector('main')).toBeNull();
    expect(options).toEqual([]);
    expect(waiting.hare.log).toEqual([]);
    expect(waiting.calls.engine).toBe(0);
    await ask('canopy:tool-open', { show: 'recorded', source: FIRST, record });
    expect(document.querySelector('main')).not.toBeNull();
  });

  it('has the kept points, the period and every setting, and connects to nothing', async () => {
    const record = await logged(`trig=${T}&lookback=2h&n=500&fade=1&xl=Current`);
    const p = await open(record, 'recorded');
    await settle(5000);
    expect(sets()).toEqual([[`${A}, ${PERIOD} vs ${X}`, points(XS, YS)]]);
    expect(mark()).toBe(`Recorded data: ${PERIOD}`);
    expect(p.hare.log).toEqual([]);
    expect(p.calls.engine).toBe(0);
    expect(p.open()).toEqual([]);
    expect(p.reply).toMatchObject({ live: false, linkable: false });
    expect(p.query.getAll('y')).toEqual([]);
    expect(Object.fromEntries(p.query)).toMatchObject({
      x: X,
      trig: T,
      lookback: '2h',
      n: '500',
      fade: '1',
      fit: '1',
      xl: 'Current',
    });
    expect((options.at(-1)!.xAxis as { name: string }).name).toBe(`${X} [A]`);
    expect(text('health-text')).toBe('not collecting: add a Y for live points');
    expect((await p.log()).mode).toBe('recorded');
  });

  it('has the fit and the statistics of all rows, said to be from the capture', async () => {
    const N = 3000;
    const xs = Array.from({ length: N }, (_, k) => k);
    const p = page(`x=${X}&y=${A}&readout=1`);
    await p.send(
      xs,
      xs.map((x) => 2 * x + 5 * Math.sin(x))
    );
    const record = await p.log(20_000);
    expect(curveOf(record, A).counts.kept).toBeLessThan(N);
    await open(record, 'recorded');
    expect(cells()[0]).toBe(`${N} from the capture`);
    expect(cells().every((cell) => cell!.endsWith('from the capture'))).toBe(true);
    const [line] = series('line');
    expect(line.name).toBe(
      `Fit from the capture: ${record.fits[0].text}, ${series('scatter')[0].name}`
    );
  });

  it('says so of a line and of numbers it computes from the kept points', async () => {
    const record = await logged('fit=0&readout=1&m=mean&m=-max&m=other%3Dmax(y1)');
    const first = await open(record, 'recorded');
    expect(series('line')).toEqual([]);
    expect(cells()).toEqual(['4.250 mm from the capture', '8.000 from the capture']);

    const query = new URLSearchParams(first.query);
    query.set('fit', '1');
    query.delete('m');
    for (const m of ['mean', 'max', 'xmean', 'slope', 'new=min(y1)']) query.append('m', m);
    const p = await open(record, 'recorded', { query: query.toString() });
    expect(series('line')[0].name).toMatch(
      /^Fit from kept points: y = 2\.300 x \+ 0\.8000, R² = 0\.98\d+, /
    );
    expect(cells()).toEqual([
      '4.250 mm from the capture',
      '8.000 mm from kept points',
      '1.500 A from kept points',
      '2.300 mm/A from kept points',
      '– from kept points',
    ]);
    const again = await p.log();
    expect(again.fits.map((f) => f.basis)).toEqual(['kept']);
    expect(again.statistics.map((s) => s.basis)).toEqual([
      'capture',
      'kept',
      'kept',
      'kept',
      'kept',
    ]);
  });

  it('collects an added Y against the recorded X, beside the recorded points', async () => {
    const p = await open(await logged(), 'recorded');
    await p.add(A);
    expect(p.hare.subscribed()).toEqual([A, X]);
    expect(p.calls.engine).toBe(1);
    expect(p.open()).toHaveLength(1);
    expect(p.open()[0].spec).toMatchObject({ bindings: { x: X, y: A } });
    await p.send([5, 6], [50, 60]);
    expect(sets()).toEqual([
      [`${A} vs ${X}`, points([5, 6], [50, 60])],
      [`${A}, ${PERIOD} vs ${X}`, points(XS, YS)],
    ]);
    await settle(STATE_OUT_DEBOUNCE_MS);
    expect(posted.at(-1)).toMatchObject({ type: 'canopy:trace-query', live: true });
    expect(new URLSearchParams(posted.at(-1)!.query as string).getAll('y')).toEqual([A]);

    await p.remove(A);
    expect(p.hare.subscribed()).toEqual([]);
    expect(p.open()).toEqual([]);
    expect(sets()).toHaveLength(1);
  });

  it('draws the points of a removed Y no more when another one is added', async () => {
    const p = await open(await logged(), 'recorded');
    await p.add(B);
    await p.send([5, 6], [50, 60]);
    await p.remove(B);
    await p.add(A);
    expect(sets()).toHaveLength(1);
    expect((await p.log()).curves.map((c) => [c.id, c.counts.drawn])).toEqual([
      [A, 4],
      [`${A}-2`, 0],
    ]);
    await p.send([7, 8], [70, 80]);
    expect(sets()[0]).toEqual([`${A} vs ${X}`, points([7, 8], [70, 80])]);
  });

  it('logs no line while the fit line is off', async () => {
    const record = await logged();
    const { query } = await open(record, 'recorded');
    const off = await open(record, 'recorded', { query: changed(query, { fit: '0' }) });
    expect(series('line')).toEqual([]);
    expect((await off.log()).fits).toEqual([]);
  });

  it('draws the line it names after a log axis was logged without its line', async () => {
    const record = await logged('ylog=1');
    expect(curveOf(record, A).look.fitLog).toEqual({ y: true });
    const { query } = await open(record, 'recorded');
    const off = await open(record, 'recorded', { query: changed(query, { fit: '0' }) });
    const second = await off.log();
    expect(second.fits).toEqual([]);
    expect(curveOf(second, A).look).not.toHaveProperty('fitLog');

    // Also of a record that still says on what axes the missing line was made.
    const old = structuredClone(second);
    curveOf(old, A).look.fitLog = { y: true };
    const PLAIN = {
      ylog: '0',
      fitLog: undefined,
      says: 'y = 2.300 x + 0.8000, ',
      ends: [0.8, 7.7],
    };
    const LOG = { ylog: '1', fitLog: { y: true }, says: 'log10(y) = ', ends: [1.2, 9.11] };
    for (const sent of [second, old]) {
      for (const { ylog, fitLog, says, ends } of [PLAIN, LOG]) {
        const p = await open(sent, 'recorded', {
          query: changed(query, { fit: '1', ylog }),
          source: SECOND,
        });
        const [line] = series('line');
        expect(line.name).toContain(`Fit from kept points: ${says}`);
        expect(line.data).toHaveLength(2);
        line.data.forEach(([, y], k) => expect(y).toBeCloseTo(ends[k], 2));

        const third = await p.log();
        expect(third.fits).toHaveLength(1);
        expect(curveOf(third, A).look.fitLog).toEqual(fitLog);
        await open(third, 'recorded', { source: '3-20261223-0001' });
        expect(series('line')[0].data).toEqual(line.data);
      }
    }
  });

  it('computes a line on the axes of the plot, as that of a live Y', async () => {
    const record = await logged('fit=0');
    const { query } = await open(record, 'recorded');
    const p = await open(record, 'recorded', { query: changed(query, { fit: '1', ylog: '1' }) });
    await p.add(A);
    await p.send(XS, YS);
    const [live, recorded] = series('line');
    expect(recorded.name).toMatch(/^Fit from kept points: log10\(y\) = /);
    expect(recorded.data).toHaveLength(2);
    recorded.data.forEach(([x, y], k) => {
      expect(x).toBe(live.data[k][0]);
      expect(y).toBeCloseTo(live.data[k][1], 9);
    });
    // Logged and opened again, it is the same line.
    const again = await p.log();
    expect(again.fits.find((f) => f.curve === A)?.basis).toBe('kept');
    expect(curveOf(again, A).look.fitLog).toEqual({ y: true });
    await open(again, 'recorded', { source: SECOND });
    expect(series('line')[0].data).toEqual(recorded.data);
  });

  it('collects against the X that was drawn, not one chosen while paused', async () => {
    const p = page(`x=${X}&y=${A}`);
    await p.send(XS, YS);
    p.click(/^Pause/);
    const record = await p.log();
    record.tool.settings.x = B;
    const { query } = await open(record, 'recorded');
    expect(query.get('x')).toBe(X);
  });

  it('shows the same after a reload from the record and the reported query', async () => {
    const record = await logged('readout=1&grid=0');
    const { reply } = await open(record, 'recorded');
    const before = JSON.stringify(options.at(-1));
    const again = await open(record, 'recorded', { query: reply.query as string });
    expect(again.reply).toEqual({ ...reply, id: again.reply.id });
    expect(JSON.stringify(options.at(-1))).toBe(before);
    const added = await open(record, 'recorded', { query: `${reply.query as string}&y=${B}` });
    expect(added.reply).toMatchObject({ live: true, linkable: false });
    expect(sets()).toHaveLength(1);
  });

  it('gives a key that is missing in the query its default', async () => {
    const record = await logged('lookback=2h&grid=0');
    const { query } = await open(record, 'recorded', { query: `x=${X}` });
    expect(query.get('lookback')).toBe('1h');
    expect(query.get('grid')).toBe('1');
    expect(sets()).toHaveLength(1);
  });

  it('keeps the set of a density view, also beside a live Y', async () => {
    for (const [dy, shown] of [
      [`&dy=${B}`, B],
      ['', A],
    ]) {
      const p = page(`x=${X}&y=${A}&y=${B}&view=density${dy}`);
      await p.send(XS, YS, [4, 4, 5, 6]);
      const record = await p.log();
      const { query } = await open(record, 'recorded');
      expect(query.get('dy')).toBe(recordedSet(shown));
      const live = await open(record, 'recorded', { query: `${query.toString()}&y=${B}` });
      expect(live.query.get('dy')).toBe(recordedSet(shown));
      expect((options.at(-1)!.legend as { data: string[] }).data[0]).toContain(
        `${shown}, ${PERIOD}`
      );
    }
  });

  it('leaves out a hidden Y, and keeps its statistics', async () => {
    const p = page(`x=${X}&y=${A}&y=${B}&hide=2&readout=1&axes=split&m=max`);
    await p.send(XS, YS, [4, 4, 5, 6]);
    const { log } = await open(await p.log(), 'recorded');
    expect(sets().map(([name]) => name)).toEqual([`${A}, ${PERIOD} vs ${X}`]);
    expect(options.at(-1)!.grid).toHaveLength(1);
    expect(cells()).toEqual(['8.000 mm from the capture', '6.000 mm from the capture']);
    const again = await log();
    expect(again.curves.map((c) => c.id)).toEqual([A, B]);

    // Logged again: it is still hidden, and still not said to be without data.
    await open(again, 'recorded', { source: SECOND });
    expect(sets().map(([name]) => name)).toEqual([`${A}, ${PERIOD} vs ${X}`]);
    expect(options.at(-1)!.grid).toHaveLength(1);
    expect(cells()).toEqual(['8.000 mm from the capture', '6.000 mm from the capture']);
  });

  it('draws a live Y of another channel in a colour of its own, with a solid line', async () => {
    const p = await open(await logged(), 'recorded');
    await p.add(B);
    await p.send([5, 6, 7], [50, 60, 80]);
    const [live, recorded] = series('scatter') as (Series & { color: string })[];
    expect(live.name).toBe(`${B} vs ${X}`);
    expect(live.color).not.toBe(recorded.color);
    const lines = series('line') as (Series & { color: string; lineStyle: { type: string } })[];
    expect(lines.map(({ color, lineStyle }) => [color, lineStyle.type])).toEqual([
      [live.color, 'solid'],
      [recorded.color, 'dashed'],
    ]);
    expect(curveOf(await p.log(), B).look.color).toBe(live.color);
  });

  it('keeps a logged drawing on its recorded set', async () => {
    const on = (pv: string, v: number) => ({
      ...{ id: `d${v}`, kind: 'hline', points: [{ t: 0, v }], axisId: pv, xRef: X },
      ...{ color: '#123456', width: 1.5, text: '' },
    });
    const record = await logged();
    record.tool.settings.drawings = [on(A, 3), on(B, 4)];
    await open(record, 'recorded');
    const [own, gone] = [
      ...document.querySelectorAll('.wb-outline-row[data-section="annotations"]'),
    ].map((row) => row.outerHTML);
    expect(gone).toContain('series removed');
    expect(own).toContain('H-line 3');
    expect(own).not.toContain('series removed');
  });

  it('shows a view without data as that', async () => {
    const { reply } = await open(await page(`x=${X}&y=${A}`).log(), 'recorded');
    expect(mark()).toBe('Recorded view without data');
    expect(reply).toMatchObject({ live: false });
    const empty = await open(await page('').log(), 'recorded');
    expect(empty.reply).toMatchObject({ live: false, linkable: true });
    expect(text('health-text')).toBe('add an X and at least one Y');
  });

  it('exports the picture under the time of the data, and no CSV', async () => {
    const p = await open(await logged(), 'recorded');
    p.click(/^Export PNG/);
    expect(files).toEqual(['correlation-2026-12-21T16-10-03-000Z.png']);
    const csv = within(screen.getByTestId(TESTIDS.actionsBar)).getByRole('button', {
      name: /^Export CSV/,
    });
    expect(csv.getAttribute('aria-disabled') ?? String((csv as HTMLButtonElement).disabled)).toBe(
      'true'
    );
  });
});

describe('Reopen live', () => {
  it('collects the settings over the lookback that ends now', async () => {
    const record = await logged(`trig=${T}&fire=rising&lookback=2h&n=500`);
    const p = await open(record, 'live');
    await p.answer();
    expect(p.hare.subscribed()).toEqual([A, T, X]);
    const [{ spec, opts }] = p.open();
    expect(spec).toMatchObject({ bindings: { x: X, y: A, trig: T }, maxPoints: 500 });
    expect(opts.t0Ns).toBe(-2 * 3600 * 1e9);
    expect(p.reply).toMatchObject({ live: true, linkable: true });
    expect(mark()).toBeNull();
    expect((await p.log()).mode).toBe('live');
  });

  it('marks a set that was recorded already, beside the live one', async () => {
    const first = await open(await logged(), 'recorded');
    await first.add(A);
    await first.send([5, 6], [50, 60]);
    const p = await open(await first.log(ROOM, OTHER), 'live', {
      source: SECOND,
      clock: T0 + 2 * DAY,
    });
    expect(p.query.getAll('y')).toEqual([A]);
    expect(p.reply).toMatchObject({ live: true, linkable: false });
    expect(mark()).toBe(`Recorded data: ${PERIOD}`);
    expect(sets()).toEqual([[`${A}, ${PERIOD} vs ${X}`, points(XS, YS)]]);
  });

  it('keeps hidden drawings hidden, also after a reload', async () => {
    const record = await logged();
    record.tool.settings.drawingsHidden = true;
    const p = await open(record, 'live');
    expect(p.reply).toMatchObject({ linkable: false });
    expect(p.query.get('dhide')).toBe('0');
    expect((await p.log()).tool.settings.drawingsHidden).toBe(true);
    const again = await open(record, 'live', { query: p.reply.query as string });
    expect((await again.log()).tool.settings.drawingsHidden).toBe(true);
    const shown = await open(record, 'live', { query: changed(p.query, { dhide: '' }) });
    expect((await shown.log()).tool.settings.drawingsHidden).toBe(false);
  });

  it('takes off again what was cleared, while it collects the same', async () => {
    const p = page(`x=${X}&y=${A}`);
    await p.send(XS, YS);
    p.click(/^Clear/);
    const record = await p.log();
    // Opened a second after the first row: two of its rows were cleared before.
    const clock = T0 + 2000;
    const live = await open(record, 'live', { clock });
    expect(live.reply).toMatchObject({ linkable: false });
    await live.send(XS, YS);
    expect(sets()[0][1]).toEqual(points([2, 3], [5, 8]));
    expect(loss()).toBeNull();
    live.click(/^Clear/);
    expect(loss()).toBe('Lost when this tab reloads: the last Clear.');

    const other = await open(record, 'live', {
      clock,
      query: changed(live.query, { lookback: '2h' }),
    });
    expect(other.reply).toMatchObject({ linkable: true });
    await other.send(XS, YS);
    expect(sets()[0][1]).toHaveLength(4);
  });
});

describe('a Clear before the lookback', () => {
  it('leaves the live view as an ordinary one', async () => {
    const p = page(`x=${X}&y=${A}&lookback=1h`);
    await p.send(XS, YS);
    p.click(/^Clear/);
    const record = await p.log();
    const live = await open(record, 'live', { clock: T0 + DAY });
    expect(live.reply).toMatchObject({ live: true, linkable: true });
    expect((await live.log()).tool.settings.cut).toBeNull();
  });
});

describe('a recorded view logged again', () => {
  it('keeps the times, the first record and every basis, twice', async () => {
    const record = await logged('readout=1&m=mean');
    record.statistics[0].text = '4.2 mm';
    let last = record;
    const sources = [FIRST, SECOND, '3-20261223-0001'];
    for (const [k, source] of sources.entries()) {
      const p = await open(last, 'recorded', { source, clock: T0 + (k + 1) * DAY });
      expect(mark()).toBe(`Recorded data: ${PERIOD}`);
      last = await p.log(ROOM, OTHER);
      const { recorded, time, counts, label } = curveOf(last, A);
      expect(recorded).toEqual({
        source: FIRST,
        target: RING,
        valueSource: 'live',
        capturedAt: new Date(T0).toISOString(),
      });
      expect(time).toEqual(curveOf(record, A).time);
      expect(counts).toEqual(curveOf(record, A).counts);
      expect(label).toBe(`${A}, ${PERIOD}`);
      expect(last.fits).toEqual(record.fits);
      expect(last.statistics).toEqual(record.statistics);
    }
  });
});

describe('a request it cannot answer', () => {
  const refused = async (change: (record: ToolRecord) => void) => {
    const record = await logged();
    change(record);
    return (await open(record, 'recorded')).reply.error;
  };

  it('is refused in one sentence', async () => {
    expect(await refused((r) => (r.tool.id = 'waveform'))).toBe(
      'This record does not hold a Correlation view.'
    );
    expect(await refused((r) => (r.tool.settingsVersion = 9))).toBe(
      'This Correlation view was recorded with settings of version 9; this tool opens version 1.'
    );
    expect(await refused((r) => (r.tool.settings.ys = 'A'))).toBe(
      'This record is damaged: its settings cannot be read.'
    );
    expect(await refused((r) => (r.columns = {}))).toBe(
      `This record is damaged: the points of curve ${A} cannot be read.`
    );
    expect(document.querySelector('main')).toBeNull();
  });

  it('is refused on a page that was not opened from a record', async () => {
    const record = await logged();
    page(`x=${X}`);
    const reply = await ask('canopy:tool-open', { show: 'live', source: FIRST, record });
    expect(reply.error).toBe('This tab was not opened from a record.');
  });
});

describe('the Hare service of the page', () => {
  it('is connected once, when a channel is first listened to', () => {
    const connect = vi.fn();
    const hare = hareOnUse(Object.assign(new Hare(), { connect }));
    expect(hare.getSnapshot(X)).toBeUndefined();
    expect(hare.getMeta(X)).toBeUndefined();
    expect(hare.status).toBe('connected');
    expect(connect).not.toHaveBeenCalled();
    hare.subscribe(X, () => {});
    hare.subscribe(A, () => {});
    expect(connect).toHaveBeenCalledOnce();
  });
});
