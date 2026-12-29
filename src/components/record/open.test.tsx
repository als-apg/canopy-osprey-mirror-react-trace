// @vitest-environment jsdom
// Trace opened from a record. Every record here is one the page logged itself:
// a page captures its view for the host, and a second page, a week later, is
// opened with the answer, through the host's messages on both. The plots are
// the real ones; only the chart, the picture and the three sources of data are
// stand-ins.

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captured, loadWorkspace, resetHarness, workspace } from '../../test/traceAppHarness';
import { WithCanopy } from '../../test/canopy';
import type { FormulaSpec } from '@slaclab/canopy-client';
import type { TimeWindowNs } from '../../api/time';
import type { ToolRecord, ToolRecordTarget } from '../../record/types';
import type { Plot, PVTrace } from '../../types';
import type { TracePart } from './build';

type Samples = [ms: number, value: number][];

const sources = vi.hoisted(() => ({
  /** By PV; a string is the code of a failed request. */
  archive: {} as Record<string, [number, number][] | string>,
  live: {} as Record<string, [number, number][]>,
  formula: [] as [number, number][],
  /** The curves the page asked for last, by PV or expression, with their windows; null, never. */
  asked: null as null | Record<string, unknown>,
  formulas: [] as unknown[],
}));

vi.mock('@slaclab/canopy-charts', async (original) =>
  (await import('../../test/chartStub')).mockCanopyCharts(original)
);
vi.mock('../PlotArea', async (original) => {
  const actual = await original<typeof import('../PlotArea')>();
  const { captured: seen } = await import('../../test/traceAppHarness');
  const { createElement } = await import('react');
  const PlotArea = (props: Parameters<typeof actual.PlotArea>[0]) => {
    seen.plotArea = props;
    return createElement(actual.PlotArea, props);
  };
  return { ...actual, PlotArea };
});
vi.mock('../../workbench/WorkbenchLayout', async (original) =>
  (await import('../../test/traceAppHarness')).mocks.WorkbenchLayout(await original())
);
vi.mock(
  '../PVSearchModal',
  async () => (await import('../../test/traceAppHarness')).mocks.PVSearchModal
);
vi.mock('../../io/download', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../test/traceAppHarness')).mocks.download,
}));
vi.mock('../../hooks/useElogConfig', () => ({ useElogConfig: () => null }));
vi.mock('./build', async (original) => ({
  ...(await original<object>()),
  tracePicture: async () => new Blob(['png'], { type: 'image/png' }),
}));

vi.mock('../../embed/stateOut', async (original) => {
  const actual = await original<typeof import('../../embed/stateOut')>();
  return { ...actual, traceRecordReport: vi.fn(actual.traceRecordReport) };
});
vi.mock('../../tools/trace/metrics', async (original) => {
  const actual = await original<typeof import('../../tools/trace/metrics')>();
  return { ...actual, recordedStatistics: vi.fn(actual.recordedStatistics) };
});

/** `make(curves)`, the same map until the curves or their data are others. */
function perCurve(make: (trace: PVTrace) => unknown) {
  let last = { key: '', map: new Map<string, unknown>() };
  return (traces: readonly PVTrace[]) => {
    const key = JSON.stringify([sources, traces.map((t) => [t.id, t.pvName])]);
    if (key !== last.key) {
      last = { key, map: new Map(traces.map((t) => [t.id, make(t)] as const)) };
    }
    return last.map;
  };
}
const samples = (of: Samples) => of.map(([time, value]) => ({ time, value, severity: 'NO_ALARM' }));
const name = (t: PVTrace) => (t.kind === 'formula' ? t.expression! : t.pvName);
const isPv = (t: PVTrace) => t.kind !== 'formula';

vi.mock('../../hooks/useArchiveSeries', async (original) => {
  const results = perCurve((t) => {
    const of = sources.archive[t.pvName] ?? [];
    if (typeof of !== 'string')
      return { status: 'ready', mode: 'raw', mean: samples(of), band: [] };
    return { status: 'error', mode: 'raw', mean: [], band: [], error: { code: of, detail: of } };
  });
  return {
    ...(await original<object>()),
    useArchiveSeries: (traces: PVTrace[], _of: unknown, windows: Map<string, TimeWindowNs>) => {
      sources.asked = Object.fromEntries(
        traces.map((t) => {
          const { fromNs, toNs } = windows.get(t.id)!;
          return [name(t), [Math.round(fromNs / 1e6), Math.round(toNs / 1e6)]];
        })
      );
      return results(traces.filter(isPv));
    },
  };
});
vi.mock('../../hooks/useLiveSeries', async (original) => {
  const results = perCurve((t) => ({
    status: 'connected',
    connected: true,
    severity: 'NO_ALARM',
    latest: null,
    error: null,
    points: samples(sources.live[t.pvName] ?? []),
  }));
  return {
    ...(await original<object>()),
    useLiveSeries: (traces: PVTrace[]) => results(traces.filter(isPv)),
  };
});
vi.mock('../../hooks/useFormulaSeries', async (original) => {
  const results = perCurve(() => ({ status: 'ready', points: sources.formula }));
  return {
    ...(await original<object>()),
    useFormulaSeries: (traces: PVTrace[], specs: Map<string, FormulaSpec | null>) => {
      sources.formulas = [...specs.values()];
      return results(traces.filter((t) => !isPv(t)));
    },
  };
});

// The page listens for the host from the moment its modules load.
window.history.replaceState(null, '', '/?embedded=true');
const { TraceApp } = await import('../TraceApp');
const { addPvCurves } = await import('../../tools/trace/outline');
const { UnitLookups } = await import('../../tools/trace/schema/curve');
const { overlaidPlot } = await import('./overlay');
const { SUPPORTED_RECORDS } = await import('../../record/supported');
const { TRACE_SETTINGS_VERSION } = await import('../../io/recordSettings');
const { STATE_OUT_DEBOUNCE_MS, traceRecordReport } = await import('../../embed/stateOut');
const { recordedStatistics } = await import('../../tools/trace/metrics');
const { setHostSeries, setupColorMode } = await import('../../state/colorMode');
const { setColorMode } = await import('@slaclab/canopy-shell/color-mode');

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = Date.UTC(2026, 10, 1, 9, 0);
const END = T0 + 60 * MIN;
const LATER = END + 7 * DAY;
const PERIOD = '2026-11-01 09:00:00 to 10:00:00 UTC';
const FIRST = '1-20261101-0001';
const SECOND = '2-20261108-0007';
const RING: ToolRecordTarget = { label: 'Ring', binding: 'ring' };
const OTHER: ToolRecordTarget = { label: 'Simulation', binding: 'sim' };
const iso = (ms: number) => new Date(ms).toISOString();
const ns = (from: number, to: number) => ({ fromNs: from * 1e6, toNs: to * 1e6 });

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
    // No timer is involved, so the clock stands still.
    for (let i = 0; i < 100 && !posted.some((m) => m.id === id); i++) await Promise.resolve();
  });
  return posted.find((m) => m.id === id)!;
}

function page(query: string, now: number) {
  cleanup();
  resetHarness();
  sources.asked = null;
  vi.setSystemTime(now);
  window.history.replaceState(null, '', `/?embedded=true&${query}`);
  render(<TraceApp />, { wrapper: WithCanopy });
}

async function log(target: ToolRecordTarget = RING): Promise<ToolRecord> {
  const reply = await ask('canopy:tool-capture', { maxBytes: 1_000_000 });
  expect(reply.error).toBeUndefined();
  const { tool, ...part } = reply.part as TracePart;
  // As it comes back from a logbook.
  return JSON.parse(
    JSON.stringify({
      ...part,
      format: 'canopy-screen-record',
      version: 1,
      kind: 'tool',
      origin: 'window',
      valueSource: 'live',
      target,
      capturedAt: iso(Date.now()),
      tool: { ...tool, title: 'Data Browser' },
    })
  ) as ToolRecord;
}

async function open(
  record: ToolRecord,
  show: 'live' | 'recorded',
  { query = '', source = FIRST, now = LATER } = {}
): Promise<Reply> {
  page(`fromrecord=1&${query}`, now);
  const reply = await ask('canopy:tool-open', { show, source, record });
  expect(reply.error).toBeUndefined();
  return reply;
}

const area = () => captured.plotArea!;
const plots = () => area().plots;
const edit = (index: number, fn: (plot: Plot) => Plot) =>
  act(() =>
    captured.layout!.update((s) => ({
      ...s,
      plots: s.plots.map((p, i) => (i === index ? fn(p) : p)),
    }))
  );
const add = (index: number, pv: string) =>
  act(() => {
    const { state, update } = captured.layout!;
    const io = {
      getState: () => state,
      update: update as (fn: (s: typeof state) => typeof state) => void,
      lookups: new UnitLookups(),
      lookupUnit: async () => undefined,
    };
    addPvCurves(io, plots()[index].id, [pv]);
  });
/** The last query the page reported; the debounce is over. */
function reported(): Reply {
  act(() => vi.advanceTimersByTime(STATE_OUT_DEBOUNCE_MS));
  return posted.findLast((m) => m.type === 'canopy:trace-query')!;
}
const mark = () => screen.queryByTestId('trace-record-mark')?.textContent ?? null;
const loss = () => screen.queryByTestId('trace-reload-loss')?.textContent ?? null;
const cells = () =>
  [...document.querySelectorAll('[data-testid="trace-recorded-statistics"] td')].map(
    (td) => td.textContent
  );

/** What the plot at `index` draws: per curve its name and its points on the axis. */
function drawn(index: number): Record<string, Samples> {
  const plot = plots()[index];
  const results = {
    plot,
    archiveResults: area().archiveResultsByPlot.get(plot.id)!,
    liveResults: area().liveResultsByPlot.get(plot.id)!,
    formulaResults: area().formulaResultsByPlot.get(plot.id)!,
  };
  const out = overlaidPlot(results, area().overlayByPlotId!.get(plot.id));
  return Object.fromEntries(
    out.plot.traces.map((t) => [
      t.displayName || t.pvName || t.expression!,
      [
        ...(out.archiveResults.get(t.id)?.mean ?? []).map((p): [number, number] => [
          p.time,
          p.value,
        ]),
        ...(out.liveResults.get(t.id)?.points ?? []).map((p): [number, number] => [
          p.time,
          Number(p.value),
        ]),
        ...(out.formulaResults.get(t.id)?.points ?? []),
      ],
    ])
  );
}
const shown = (index: number) => {
  const { fromNs, toNs } = area().displayWindowByPlotId.get(plots()[index].id)!;
  return [Math.round(fromNs / 1e6), Math.round(toNs / 1e6)];
};

const HOUR_A: Samples = [
  [T0, 1],
  [T0 + 30 * MIN, 2],
  [END, 6],
];
const HOUR_B: Samples = [
  [T0, 10],
  [T0 + 30 * MIN, 20],
  [END, 30],
];
const FORMULA: Samples = [
  [T0, 20],
  [END, 60],
];
const FIXED = `"range":"custom","from":"${iso(T0)}","to":"${iso(END)}"`;
const second = (range: string) =>
  `plots=${encodeURIComponent(
    `{"v":1,"plots":[{${range},"pvs":["B"],"plot":{"title":"Pump","showStats":true}}],` +
      `"formulas":[{"plot":1,"expression":"{b}*2","displayName":"2B","inputs":{"b":"B"}}]}`
  )}`;

/** A on plot 1; B and a formula on plot 2, which is in front in a grid, its drawings hidden. */
async function logged(ranges = { first: 'range=-1h', second: FIXED }): Promise<ToolRecord> {
  sources.archive = { A: HOUR_A, B: HOUR_B };
  sources.formula = FORMULA;
  page(`pv=A&${ranges.first}&${second(ranges.second)}`, END);
  act(() => {
    area().onSetViewMode('grid');
    area().onSetActivePlot(plots()[1].id);
    area().onAnnotationsHidden!(plots()[1].id, true);
  });
  return log();
}

beforeEach(() => {
  vi.useFakeTimers({ now: END });
  posted = [];
  sources.archive = {};
  sources.live = {};
  sources.formula = [];
  vi.spyOn(window.parent, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as Reply);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Show recorded', () => {
  it('draws nothing and asks for nothing before the record arrives', () => {
    page('fromrecord=1&pv=A', LATER);
    expect(captured.plotArea).toBeNull();
    expect(sources.asked).toBeNull();
  });

  it('shows every plot with its recorded curves and window, marked, and asks for nothing', async () => {
    const record = await logged();
    const fetched = vi.spyOn(globalThis, 'fetch');
    const reply = await open(record, 'recorded');
    expect(reply).toMatchObject({ live: false, linkable: false });
    expect(plots().map((p) => [p.title, p.traces.length])).toEqual([
      ['Plot 1', 0],
      ['Pump', 0],
    ]);
    expect(drawn(0)).toEqual({ [`A, ${PERIOD}`]: HOUR_A });
    expect(drawn(1)).toEqual({ [`B, ${PERIOD}`]: HOUR_B, [`2B, ${PERIOD}`]: FORMULA });
    expect([shown(0), shown(1)]).toEqual([
      [T0, END],
      [T0, END],
    ]);
    expect(area()).toMatchObject({ viewMode: 'grid', activePlotId: plots()[1].id });
    expect([...area().annotationsHiddenPlotIds!]).toEqual([plots()[1].id]);
    expect(mark()).toBe(`Recorded data: ${PERIOD}`);
    expect(loss()).toBeNull();
    act(() => vi.advanceTimersByTime(MIN));
    expect(sources.asked).toEqual({});
    expect(sources.formulas).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('keeps a zoomed window, until another range is chosen', async () => {
    sources.archive = { A: HOUR_A };
    page('pv=A&range=-1h', END);
    act(() => area().onViewWindowChange!('plot-1', ns(T0 + 10 * MIN, T0 + 40 * MIN)));
    const record = await log();
    await open(record, 'recorded');
    expect(shown(0)).toEqual([T0 + 10 * MIN, T0 + 40 * MIN]);
    act(() => area().onApplyXAxis!('plot-1', { timeRange: '-15m' }));
    expect(shown(0)).toEqual([T0 + 25 * MIN, T0 + 40 * MIN]);
    expect(String(reported().query)).not.toContain('win=');
  });

  it('lays a live curve added to plot 2 over the recorded period, told apart by its time', async () => {
    await open(await logged(), 'recorded');
    sources.live = { B: [[LATER, 99]] };
    sources.archive = { B: [[LATER - 30 * MIN, 77]] };
    add(1, 'B');
    expect(sources.asked).toEqual({ B: [LATER - 60 * MIN, LATER] });
    expect(drawn(1)).toMatchObject({
      [`B, ${PERIOD}`]: HOUR_B,
      'B, 2026-11-08 09:00:00 to 10:00:00 UTC, shifted by −7 d': [
        [END - 30 * MIN, 77],
        [END, 99],
      ],
    });
    expect(Object.keys(drawn(0))).toEqual([`A, ${PERIOD}`]);
    expect(reported()).toMatchObject({ live: true });
    expect(mark()).toBe(`Recorded data: ${PERIOD}`);
  });

  it('gives every curve and formula added there a colour no curve on the plot has', async () => {
    await open(await logged(), 'recorded');
    const { id, axes } = plots()[1];
    const { ops } = captured.layout!.definition.binding;
    const button = (label: RegExp) => screen.getByRole('button', { name: label });
    const recordedColors = area()
      .overlayByPlotId!.get(id)!
      .curves.map(({ look }) => look.color);
    expect(recordedColors).toHaveLength(2);
    // The add row, Search PVs, Add formula and a curve's Create formula.
    await act(async () => void (await ops.add(axes[0].id, 'B')));
    act(() => captured.pvSearchModal!.onAdd(id, ['C', 'D']));
    act(() => button(/^add formula/i).click());
    act(() => captured.layout!.model.createFormula(plots()[1].traces[0].id));
    const added = plots()[1].traces.map(({ color }) => color);
    expect(added).toHaveLength(5);
    expect(new Set([...recordedColors, ...added]).size).toBe(7);
  });

  describe('beside live curves, when the theme of the host changes', () => {
    const SERIES = {
      light: ['#101010', '#202020', '#303030', '#404040', '#505050', '#606060'],
      dark: ['#a1a1a1', '#b2b2b2', '#c3c3c3', '#d4d4d4', '#e5e5e5', '#f6f6f6'],
    };
    const colours = () => plots().map((p) => p.traces.map(({ color }) => color));
    afterEach(() => {
      setHostSeries(null);
      window.localStorage.clear();
      setupColorMode();
    });

    it('leaves the view to the record as before', async () => {
      setHostSeries(SERIES);
      setColorMode('dark');
      await open(await logged(), 'recorded');
      const [first, second] = plots();
      act(() => captured.pvSearchModal!.onAdd(first.id, ['A', 'B']));
      act(() => captured.pvSearchModal!.onAdd(second.id, ['B']));
      // On a curve only the record has: no query can write the plots.
      plots().forEach(({ id, axes }, i) => {
        const [{ id: curve }] = area().overlayByPlotId!.get(id)!.curves;
        const note = {
          id: `note-${i}`,
          kind: 'note' as const,
          points: [{ t: T0, v: 1 }],
          axisId: axes[0].id,
          traceId: curve,
          color: '#ff00ff',
          width: 0.75 as const,
          text: 'here',
        };
        edit(i, (p) => ({ ...p, annotations: [note] }));
      });
      const record = await log();
      const keep = () => new URLSearchParams(String(reported().query)).get('keep');

      await open(record, 'live', { source: SECOND });
      const dark = colours();
      expect(keep()).toBe('plot,plots');
      act(() => setColorMode('light'));
      const light = colours();
      expect(light).not.toEqual(dark);
      expect(keep()).toBe('plot,plots');
      expect(loss()).toBeNull();
    });

    it('gives no live curve the colour of a recorded one when it is opened again', async () => {
      setHostSeries(SERIES);
      setColorMode('light');
      const first = await logged();
      setColorMode('dark');
      await open(first, 'recorded');
      act(() => captured.pvSearchModal!.onAdd(plots()[0].id, ['A', 'B']));
      expect(colours()[0]).toEqual(SERIES.dark.slice(0, 2));
      const record = await log();

      // In the light theme the slot of the first curve has the recorded curve's colour.
      setColorMode('light');
      await open(record, 'live', { source: SECOND });
      const [{ look }] = area().overlayByPlotId!.get(plots()[0].id)!.curves;
      expect(look.color).toBe(SERIES.light[0]);
      const expected = [SERIES.light[2], SERIES.light[1]];
      expect(colours()[0]).toEqual(expected);
      const { query } = reported();
      expect(loss()).toBeNull();
      await open(record, 'live', { source: SECOND, query: String(query) });
      expect(colours()[0]).toEqual(expected);
    });
  });

  it('says so when the view has no data', async () => {
    page('range=-1h', END);
    await open(await log(), 'recorded');
    expect(mark()).toBe('Recorded view without data');
  });
});

describe('the statistics of recorded curves', () => {
  it('are the stored ones, and recomputed ones are said to be from kept points', async () => {
    const record = await logged();
    await open(record, 'recorded');
    const [n, mean] = [cells()[0], cells()[1]];
    expect([n, mean]).toEqual(['3 from the capture', '20.00 from the capture']);
    expect(cells().every((text) => text!.endsWith('from the capture'))).toBe(true);

    // Half of the period: another number than the stored one.
    act(() => area().onViewWindowChange!(plots()[1].id, ns(T0 - MIN, T0 + 40 * MIN)));
    expect(cells().slice(0, 2)).toEqual(['2 from kept points', '15.00 from kept points']);
    // All of the data again.
    act(() => area().onViewWindowChange!(plots()[1].id, ns(T0 - MIN, END + MIN)));
    expect(cells().slice(0, 2)).toEqual([n, mean]);

    const metric = {
      id: 'c1',
      label: 'span',
      expr: 'ptp(y)',
      unit: 'y',
      on: true,
      strip: false,
    } as const;
    const across = {
      id: 'c2',
      label: 'diff',
      expr: 'mean(y) - mean(y1)',
      unit: '',
      on: true,
      strip: false,
    };
    edit(1, (p) => ({ ...p, metrics: [metric, across as typeof metric] }));
    expect(cells().slice(0, 2)).toEqual(['20.00 from kept points', '– from kept points']);
  });

  const whole = ['3 from kept points', '20.00 from kept points'];
  const part = ['2 from kept points', '15.00 from kept points'];
  const zoom = ns(T0 - MIN, T0 + 40 * MIN);

  it.each([
    ['Show recorded', 'recorded', FIXED, part],
    ['Reopen live with a fixed range', 'live', FIXED, part],
    ['Reopen live with a relative range', 'live', '"range":"-1h"', whole],
  ] as const)(
    'of a part, logged again, are not said to be of the whole curve: %s',
    async (_, show, range, atFirst) => {
      await open(await logged({ first: 'range=-1h', second: range }), 'recorded');
      act(() => area().onViewWindowChange!(plots()[1].id, zoom));
      const zoomed = await log(OTHER);
      expect(zoomed.statistics.slice(0, 2).map((s) => s.value)).toEqual([2, 15]);

      await open(zoomed, show, { source: SECOND, now: LATER + DAY });
      expect(cells().slice(0, 2)).toEqual(atFirst);
      act(() => area().onViewWindowChange!(plots()[1].id, ns(T0 - MIN, LATER + 2 * DAY)));
      expect(cells().slice(0, 2)).toEqual(whole);
      const again = await log();
      expect(again.statistics.slice(0, 2).map((s) => [s.value, s.basis])).toEqual([
        [3, 'kept'],
        [20, 'kept'],
      ]);
    }
  );

  it('are the stored ones for a curve that was live in a zoomed view', async () => {
    sources.archive = { A: HOUR_A, B: HOUR_B };
    page(`pv=A&${second(FIXED)}`, END);
    act(() => area().onSetViewMode('grid'));
    act(() => area().onViewWindowChange!(plots()[1].id, ns(T0 + 10 * MIN, T0 + 40 * MIN)));
    act(() => vi.advanceTimersByTime(MIN));
    await open(await log(), 'recorded');
    expect(cells().slice(0, 2)).toEqual(['1 from the capture', '20.00 from the capture']);
  });

  it('are not worked out again while nothing about them changes', async () => {
    await open(await logged(), 'recorded');
    const before = cells();
    vi.mocked(recordedStatistics).mockClear();
    act(() => vi.advanceTimersByTime(MIN));
    act(() => area().onAnnotationsHidden!(plots()[1].id, false));
    expect(recordedStatistics).not.toHaveBeenCalled();
    act(() => area().onViewWindowChange!(plots()[1].id, zoom));
    expect(recordedStatistics).toHaveBeenCalled();
    expect(cells()).not.toEqual(before);
  });
});

describe('Reopen live', () => {
  it('runs a relative range now, without the old zoom, and computes formulas from live inputs', async () => {
    sources.archive = { A: HOUR_A, B: HOUR_B };
    page(`pv=A&range=-1h&${second('"range":"-1h"')}`, END);
    act(() => area().onViewWindowChange!(plots()[1].id, ns(T0 + 10 * MIN, T0 + 40 * MIN)));
    const record = await log();
    sources.archive = { A: [[LATER, 5]], B: [[LATER, 7]] };
    const reply = await open(record, 'live');
    expect(reply).toMatchObject({ live: true, linkable: true });
    const now = [LATER - 60 * MIN, LATER];
    expect([shown(0), shown(1)]).toEqual([now, now]);
    expect(area().followingFor!(plots()[1].id)).toBe(true);
    expect(sources.asked).toEqual({ A: now, B: now, '{b}*2': now });
    expect(sources.formulas).toMatchObject([{ expression: '{b}*2', bindings: { b: 'B' } }]);
    expect(drawn(0)).toEqual({ A: [[LATER, 5]] });
    expect([mark(), loss()]).toEqual([null, null]);
  });

  it('loads a fixed range again, with its zoom, grid and hidden drawings', async () => {
    const zoom = [T0 + 10 * MIN, T0 + 40 * MIN] as const;
    const fixed = `range=custom&from=${iso(T0)}&to=${iso(END)}`;
    page(`pv=A&${fixed}&${second(FIXED)}`, END);
    act(() => area().onViewWindowChange!(plots()[1].id, ns(...zoom)));
    act(() => {
      area().onSetViewMode('grid');
      area().onAnnotationsHidden!(plots()[1].id, true);
    });
    await open(await log(), 'live');
    expect(sources.asked).toEqual({ A: [T0, END], B: [...zoom], '{b}*2': [...zoom] });
    expect([shown(0), shown(1)]).toEqual([[T0, END], [...zoom]]);
    expect(area().viewMode).toBe('grid');
    expect(area().annotationsHiddenPlotIds!.size).toBe(1);
  });

  it('returns curves that were recorded already, marked and inside the present window', async () => {
    await open(await logged({ first: 'range=-1h', second: '"range":"-1h"' }), 'recorded');
    sources.archive = { B: [[LATER, 77]] };
    add(1, 'B');
    const compared = await log(OTHER);
    const now = LATER + DAY;
    sources.archive = { B: [[now, 78]] };
    const reply = await open(compared, 'live', { source: SECOND, now });
    expect(reply).toMatchObject({ live: true, linkable: false });
    expect(shown(1)).toEqual([now - 60 * MIN, now]);
    expect(drawn(1)).toEqual({
      B: [[now, 78]],
      [`B, ${PERIOD}, shifted by +8 d`]: HOUR_B.map(([t, y]) => [t + 8 * DAY, y]),
      [`2B, ${PERIOD}, shifted by +8 d`]: FORMULA.map(([t, y]) => [t + 8 * DAY, y]),
    });
    expect(mark()).toBe(`Recorded data: ${PERIOD}`);
    expect(cells()[0]).toBe('3 from the capture');
  });

  it('shows the notice of the page on a target without an archive', async () => {
    const record = await logged();
    sources.archive = { A: 'archiver_not_configured', B: 'archiver_not_configured' };
    sources.formula = [];
    await open(record, 'live');
    expect(document.body.textContent).toContain('No archiver: A');
    expect(mark()).toBeNull();
  });
});

describe('a query on the page', () => {
  it('is the whole state of every plot: a missing key has its default', async () => {
    const record = await logged();
    await open(record, 'live', { query: 'pv=C' });
    expect(plots().map((p) => p.traces.map((t) => t.pvName))).toEqual([['C']]);
    expect(area().viewMode).toBe('tabs');
    await open(record, 'recorded', { query: 'pv=C' });
    expect(plots().map((p) => p.traces.map((t) => t.pvName))).toEqual([['C']]);
    expect(Object.keys(drawn(0))).toContain(`A, ${PERIOD}`);
  });

  it('that the page reported gives the same view again, with the live curves of plot 2', async () => {
    const record = await logged();
    const first = await open(record, 'recorded');
    expect(reported()).toMatchObject({ query: first.query, live: false });
    add(1, 'B');
    const view = drawn(1);
    const { query, live } = reported();
    expect(live).toBe(true);
    expect(loss()).toBeNull();
    const again = await open(record, 'recorded', { query: String(query) });
    expect(again).toMatchObject({ query, live: true });
    expect(drawn(1)).toEqual(view);
    expect(Object.keys(drawn(0))).toEqual([`A, ${PERIOD}`]);
    expect(area()).toMatchObject({ viewMode: 'grid', activePlotId: plots()[1].id });
    expect(area().annotationsHiddenPlotIds!.size).toBe(1);
  });

  it('with one more channel keeps the colours there, and gives it a new one', async () => {
    const record = await logged();
    await open(record, 'recorded');
    const recorded = area()
      .overlayByPlotId!.get(plots()[0].id)!
      .curves.map(({ look }) => look.color);
    act(() => captured.pvSearchModal!.onAdd(plots()[0].id, ['B']));
    const { query } = reported();
    expect(query).not.toContain('%22color%22');
    const [{ color }] = plots()[0].traces;
    // As the host's channel menu writes it.
    await open(record, 'recorded', { query: `${String(query)}&pv=C` });
    const colours = plots()[0].traces.map((t) => t.color);
    expect(colours[0]).toBe(color);
    expect(new Set([...recorded, ...colours]).size).toBe(recorded.length + 2);
  });

  it('gives a zoomed plot a new range when it states one without `win`', async () => {
    page('pv=A&range=-1h', END);
    act(() => area().onViewWindowChange!('plot-1', ns(T0 + 10 * MIN, T0 + 40 * MIN)));
    const record = await log();
    const { query } = await open(record, 'recorded');
    expect(query).toContain('win=0,');
    const next = String(query)
      .replace(/&win=[^&]*/, '')
      .replace('range=-1h', 'range=-15m');
    await open(record, 'recorded', { query: next });
    expect(shown(0)).toEqual([T0 + 25 * MIN, T0 + 40 * MIN]);
  });

  it('tells when closing a plot moves the recorded curves at the next reload', async () => {
    await open(await logged(), 'recorded');
    act(() => area().onRemovePlot(plots()[0].id));
    expect(Object.keys(drawn(0))[0]).toBe(`B, ${PERIOD}`);
    expect(loss()).toBe('Lost when this tab reloads: the place of the recorded curves.');
  });
});

describe('a workspace loaded over a recorded view', () => {
  it('takes the place of the recorded curves until the tab reloads, and the page says so', async () => {
    await open(await logged(), 'recorded');
    await loadWorkspace(workspace([{ ...plots()[0], title: 'Other' }]));
    expect(drawn(0)).toEqual({});
    expect(mark()).toBeNull();
    expect(loss()).toBe(
      'Lost when this tab reloads: the workspace in place of the recorded curves.'
    );
  });
});

describe('a recorded view logged again', () => {
  it('keeps times, provenance, counts and every basis, and stores the offset', async () => {
    const first = await logged();
    await open(first, 'recorded');
    sources.archive = { B: [[LATER, 77]] };
    add(1, 'B');
    const again = await log(OTHER);
    expect(again.mode).toBe('recorded');
    const here = { source: FIRST, target: RING, valueSource: 'live', capturedAt: iso(END) };
    const old = again.curves.filter((c) => c.recorded !== null);
    expect(old.map((c) => [c.id, c.plot, c.time, c.counts, c.shift, c.recorded])).toEqual(
      first.curves.map((c) => [c.id, c.plot, c.time, c.counts, 0, here])
    );
    const [live] = again.curves.filter((c) => c.recorded === null);
    expect(live).toMatchObject({ plot: 1, channel: 'B', shift: -7 * 24 * 3600 });
    expect(live.time).toEqual({ at: iso(LATER) });
    const known = again.statistics.filter((s) => s.curve !== live.id);
    expect(known).toEqual(first.statistics);

    // A third time, with another metric: that one is from the kept points.
    await open(again, 'recorded', { source: SECOND, now: LATER + DAY });
    expect(mark()).toBe(`Recorded data: ${PERIOD}; 2026-11-08 10:00:00 UTC`);
    const span = {
      id: 'c1',
      label: 'span',
      expr: 'ptp(y)',
      unit: 'y' as const,
      on: true,
      strip: false,
    };
    edit(1, (p) => ({ ...p, metrics: [span] }));
    const third = await log();
    expect(third.curves.map((c) => [c.id, c.recorded?.source, c.shift])).toEqual([
      ...old.map((c) => [c.id, FIRST, 0]),
      [live.id, SECOND, live.shift],
    ]);
    expect(third.statistics.map((s) => [s.metric, s.basis])).toEqual(
      third.curves.filter((c) => c.plot === 1).map(() => ['span', 'kept'])
    );
  });
});

describe('a request the page cannot follow', () => {
  const refused = async (record: object) => {
    page('fromrecord=1', LATER);
    return (await ask('canopy:tool-open', { show: 'recorded', source: FIRST, record })).error;
  };

  it('names the settings version it does not open, and draws nothing', async () => {
    const record = await logged();
    expect(SUPPORTED_RECORDS.trace?.settingsVersions).toEqual([TRACE_SETTINGS_VERSION]);
    expect(await refused({ ...record, tool: { ...record.tool, settingsVersion: 2 } })).toBe(
      'This Trace view was recorded with settings of version 2; this tool opens version 1.'
    );
    expect(captured.plotArea).toBeNull();
  });

  type Damaged = Record<string, unknown> & {
    curves: Record<string, unknown>[];
    columns: Record<string, unknown[]>;
    statistics: Record<string, unknown>[];
  };
  it.each<[string, (record: Damaged) => void]>([
    ['it does not say when it was made', (r) => (r.capturedAt = 'yesterday')],
    ['it has no list of curves', (r) => delete (r as Partial<Damaged>).curves],
    ['it has no data', (r) => delete (r as Partial<Damaged>).columns],
    ['it has no list of statistics', (r) => delete (r as Partial<Damaged>).statistics],
    ['a statistic cannot be read', (r) => (r.statistics[0].basis = 'guess')],
    ['a curve has no id', (r) => delete r.curves[0].id],
    ['two curves have the id ID', (r) => r.curves.push(r.curves[0])],
    ['curve ID names a plot that is not in it', (r) => (r.curves[0].plot = 2)],
    ['curve ID has no label', (r) => delete r.curves[0].label],
    ['curve ID does not say what it shows', (r) => delete r.curves[0].channel],
    ['curve ID has no time offset', (r) => (r.curves[0].shift = null)],
    ['curve ID has a time that cannot be read', (r) => (r.curves[0].time = { at: 'noon' })],
    ['curve ID has a time that cannot be read', (r) => (r.curves[0].time = { from: iso(T0) })],
    ['curve ID does not say how many points it has', (r) => delete r.curves[0].counts],
    ['curve ID does not say how it is drawn', (r) => delete r.curves[0].look],
    ['curve ID does not say which record it is from', (r) => (r.curves[0].recorded = {})],
    ['curve ID has no data', (r) => (r.curves[0].data = {})],
    ['curve ID names data that is not in it', (r) => (r.columns = {})],
    ['curve ID has data of unequal length', (r) => Object.values(r.columns)[0].pop()],
  ])('says that a record is damaged, and draws nothing: %s', async (what, damage) => {
    const record = structuredClone(await logged());
    const id = record.curves[0].id;
    damage(record as unknown as Damaged);
    expect(await refused(record)).toBe(`This record is damaged: ${what.replace('ID', id)}.`);
    expect(captured.plotArea).toBeNull();
  });

  it('draws nothing when it cannot answer with the query', async () => {
    const record = await logged();
    vi.mocked(traceRecordReport).mockImplementationOnce(() => {
      throw new Error('No query.');
    });
    expect(await refused(record)).toBe('No query.');
    expect(captured.plotArea).toBeNull();
  });

  it('refuses the record of another tool, and any record on an ordinary page', async () => {
    const record = await logged();
    expect(await refused({ ...record, tool: { ...record.tool, id: 'waveform' } })).toBe(
      'This record does not hold a Trace view.'
    );
    page('pv=A', LATER);
    const reply = await ask('canopy:tool-open', { show: 'recorded', source: FIRST, record });
    expect(reply.error).toBe('This tab was not opened from a record.');
  });
});

describe('the page entry', () => {
  it('listens for the host before the page starts', async () => {
    window.history.replaceState(null, '', '/?embedded=true&fromrecord=1');
    vi.resetModules();
    const listen = vi.spyOn(window, 'addEventListener');
    const startPage = vi.fn();
    vi.doMock('../../bootstrap', () => ({}));
    vi.doMock('../../App.tsx', () => ({ default: () => null }));
    vi.doMock('../../site/load', () => ({ startPage }));
    await import('../../main');
    expect(startPage).toHaveBeenCalledOnce();
    const records = listen.mock.calls.findIndex(([type]) => type === 'message');
    expect(records).toBeGreaterThanOrEqual(0);
    expect(listen.mock.invocationCallOrder[records]).toBeLessThan(
      startPage.mock.invocationCallOrder[0]
    );
  });
});
