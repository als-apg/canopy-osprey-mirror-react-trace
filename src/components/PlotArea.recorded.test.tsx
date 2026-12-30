// @vitest-environment jsdom
// The page with curves from a record: what its charts draw beside live curves,
// and in which window it asks for the data of those, in a recorded view, a
// live one and one with a fixed range. The plots are the real ones; only the
// chart and the three sources of data are stand-ins.

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axis, captured, formulaTrace, plot, pvTrace, resetHarness } from '../test/traceAppHarness';
import { WithCanopy } from '../test/canopy';
import { chartStub } from '../test/chartStub';
import type { TimeWindowNs } from '../api/time';
import type { CaptureRequest } from '../record/messages';
import type { RecordedCurve } from '../record/recordedCurves';
import type { Plot, PVTrace } from '../types';
import type { TracePart } from './record/build';
import type { TraceRecorded } from './record/overlay';
import { TraceApp, type TraceTool } from './TraceApp';

const sources = vi.hoisted(() => ({
  archive: new Map<string, unknown>(),
  live: new Map<string, unknown>(),
  formula: new Map<string, unknown>(),
  archiveWindows: new Map<string, unknown>(),
  formulaWindows: new Map<string, unknown>(),
  asked: [] as string[],
}));

vi.mock('@slaclab/canopy-charts', async (original) =>
  (await import('../test/chartStub')).mockCanopyCharts(original)
);
vi.mock('./PlotArea', async (original) => {
  const actual = await original<typeof import('./PlotArea')>();
  const { captured: seen } = await import('../test/traceAppHarness');
  const { createElement: h } = await import('react');
  const PlotArea = (props: Parameters<typeof actual.PlotArea>[0]) => {
    seen.plotArea = props;
    return h(actual.PlotArea, props);
  };
  return { ...actual, PlotArea };
});
vi.mock('../workbench/WorkbenchLayout', async (original) =>
  (await import('../test/traceAppHarness')).mocks.WorkbenchLayout(await original())
);
vi.mock('./DetachedWindow', () => ({ DetachedWindow: () => null }));
vi.mock('../hooks/useArchiveSeries', async (original) => ({
  ...(await original<object>()),
  useArchiveSeries: (traces: PVTrace[], _archivers: unknown, windows: Map<string, unknown>) => {
    sources.asked = traces.map((t) => t.id);
    sources.archiveWindows = windows;
    return sources.archive;
  },
}));
vi.mock('../hooks/useLiveSeries', async (original) => ({
  ...(await original<object>()),
  useLiveSeries: () => sources.live,
}));
vi.mock('../hooks/useFormulaSeries', async (original) => ({
  ...(await original<object>()),
  useFormulaSeries: (_t: unknown, _s: unknown, windows: Map<string, unknown>) => {
    sources.formulaWindows = windows;
    return sources.formula;
  },
}));

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = Date.UTC(2026, 10, 1, 9, 0);
const END = T0 + 60 * MIN;
const NOW = END + 7 * DAY;
const iso = (ms: number) => new Date(ms).toISOString();
const ns = (from: number, to: number) => ({ fromNs: from * 1e6, toNs: to * 1e6 });
const inMs = (w: unknown) => {
  const { fromNs, toNs } = w as TimeWindowNs;
  return [Math.round(fromNs / 1e6), Math.round(toNs / 1e6)];
};

const curve: RecordedCurve = {
  id: 'old',
  plot: 0,
  role: 'curve',
  parent: null,
  label: 'A, 2026-11-01 09:00:00 to 10:00:00 UTC',
  channel: 'A',
  xChannel: null,
  expression: null,
  inputs: null,
  units: null,
  time: { from: iso(T0), to: iso(END) },
  archivedUntil: iso(END),
  counts: { source: 3, drawn: 3 },
  subtracted: false,
  reference: null,
  shift: 0,
  look: {
    axis: 'axis-1',
    color: '#4589ff',
    lineType: 'direct',
    lineStyle: 'solid',
    lineWidth: 2,
    showSymbol: false,
    symbolShape: 'circle',
    symbolSize: 10,
    extension: false,
  },
  recorded: { source: '1-7', target: null, valueSource: 'live', capturedAt: iso(END) },
  columns: { t: [T0, T0 + 30 * MIN, END], y: [1, 2, 3] },
};

const fromRecord = (show: TraceRecorded['show'], curves = [curve]): TraceRecorded => ({
  show,
  view: { curves, snapshots: [], statistics: [] },
  plots: new Map([['plot-1', { index: 0, endMs: END }]]),
});

const both = { useArchive: true, useLive: true, lineType: 'direct' } as const;
const archive = (...samples: [number, number][]) => ({
  status: 'ready',
  mode: 'raw',
  mean: samples.map(([time, value]) => ({ time, value, severity: 'NO_ALARM' })),
  band: [],
});
const live = (...samples: [number, number][]) => ({
  status: 'connected',
  connected: true,
  severity: 'NO_ALARM',
  latest: null,
  error: null,
  points: samples.map(([time, value]) => ({ time, value, severity: 'NO_ALARM' })),
});

let tool: TraceTool | null = null;

/** The page opened from a record, with `traces` on its one plot. */
function open(recorded: TraceRecorded, traces: PVTrace[], extra: Partial<Plot> = {}) {
  const page = () =>
    createElement(TraceApp, { recorded, onTool: (next: TraceTool) => void (tool = next) });
  const { rerender } = render(page(), { wrapper: WithCanopy });
  act(() =>
    captured.layout!.update((s) => ({
      ...s,
      plots: [
        plot('plot-1', [axis('axis-1')], traces, {
          ...s.plots[0],
          traces,
          axes: [axis('axis-1')],
          ...extra,
        }),
      ],
    }))
  );
  return { again: () => act(() => rerender(page())) };
}

interface Option {
  xAxis: { min: number; max: number };
  legend: { data: string[] };
  series: { id: string; data: Float64Array | [number, number | null][] }[];
  tooltip: { formatter(params: unknown): string };
}
const option = () => chartStub.props!.option as unknown as Option;
const shownWindow = () => [option().xAxis.min, option().xAxis.max];
function points(id: string) {
  const data = option().series.find((s) => s.id === id)?.data;
  if (!(data instanceof Float64Array)) return data;
  return Array.from({ length: data.length / 2 }, (_, i) => [data[2 * i], data[2 * i + 1]]);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  resetHarness();
  sources.archive = new Map([['new', archive([NOW - 30 * MIN, 7])]]);
  sources.live = new Map([['new', live([NOW, 9])]]);
  sources.formula = new Map();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a recorded view', () => {
  const recordedPage = () => open(fromRecord('recorded'), [pvTrace('new', 'A', both)]);

  it('shows the recorded curve and lays a live one of the same channel over it', () => {
    recordedPage();
    expect(shownWindow()).toEqual([T0, END]);
    expect(points('old')).toEqual([
      [T0, 1],
      [T0 + 30 * MIN, 2],
      [END, 3],
    ]);
    expect(points('new')).toEqual([
      [T0 + 30 * MIN, 7],
      [END, 9],
    ]);
    expect(option().legend.data).toEqual([
      'A, 2026-11-08 09:00:00 to 10:00:00 UTC, shifted by −7 d',
      'A, 2026-11-01 09:00:00 to 10:00:00 UTC',
    ]);
  });

  it('asks for live data and formulas at their own time, and for no recorded curve', () => {
    open(fromRecord('recorded'), [
      pvTrace('new', 'A', both),
      formulaTrace('f', '{x} * 2', { x: 'new' }),
    ]);
    act(() => vi.advanceTimersByTime(0));
    expect(sources.asked).toEqual(['new', 'f']);
    expect(inMs(sources.archiveWindows.get('new'))).toEqual([NOW - 60 * MIN, NOW]);
    expect(inMs(sources.formulaWindows.get('f'))).toEqual([NOW - 60 * MIN, NOW]);
  });

  it('keeps the present at the end of the window as time goes on', () => {
    const { again } = recordedPage();
    sources.live = new Map([['new', live([NOW, 9], [NOW + 2000, 10])]]);
    again();
    expect(shownWindow()).toEqual([T0, END]);
    expect(points('new')).toEqual([
      [T0 + 30 * MIN - 2000, 7],
      [END - 2000, 9],
      [END, 10],
    ]);
    expect(points('old')![2]).toEqual([END, 3]);
    act(() => vi.advanceTimersByTime(5000));
    expect(points('new')![2]).toEqual([END - 3000, 10]);
    expect(inMs(sources.archiveWindows.get('new'))).toEqual([NOW + 5000 - 60 * MIN, NOW + 5000]);
  });

  it('moves both with pan and zoom, and goes on', () => {
    recordedPage();
    const window = [T0 + 20 * MIN, T0 + 40 * MIN];
    act(() => captured.plotArea!.onViewWindowChange!('plot-1', ns(window[0], window[1])));
    expect(shownWindow()).toEqual(window);
    expect(points('old')![1]).toEqual([T0 + 30 * MIN, 2]);
    expect(points('new')![0]).toEqual([T0 + 30 * MIN, 7]);
    expect(option().legend.data[0]).toContain('2026-11-08 09:20:00 to 09:40:00 UTC');
    expect(captured.plotArea!.plots[0].autoScroll).not.toBe(false);
    act(() => vi.advanceTimersByTime(5000));
    expect(points('new')![0]).toEqual([T0 + 30 * MIN - 5000, 7]);
    expect(inMs(sources.archiveWindows.get('new'))).toEqual(window.map((t) => t + 7 * DAY + 5000));
  });

  it('names both times in the read-out', () => {
    recordedPage();
    const text = option()
      .tooltip.formatter([{ axisValue: T0 + 30 * MIN }])
      .replace(/<[^>]*>/g, '');
    expect(text).toMatch(/2026-11-01.*\(2026-11-08 09:30:00 UTC, shifted by −7 d\)/);
  });

  it('has its curves without any live one, and without an archive', () => {
    sources.archive = new Map();
    sources.live = new Map();
    open(fromRecord('recorded'), []);
    expect(sources.asked).toEqual([]);
    expect(points('old')).toHaveLength(3);
  });

  it('is logged with its curves and the shift of the live one', async () => {
    recordedPage();
    const chart = { getDataURL: async () => 'data:image/png,chart' };
    act(() => captured.plotArea!.onChartInstance!('plot-1', chart, true));
    const { part } = await tool!.capture({ maxBytes: 1 << 20 } as CaptureRequest);
    const { mode, curves } = part as TracePart;
    expect(mode).toBe('recorded');
    expect(curves.map((c) => [c.id, c.shift, c.recorded?.source])).toEqual([
      ['old', 0, '1-7'],
      ['new', -7 * 24 * 3600, undefined],
    ]);
  });
});

describe('a live view', () => {
  it('shifts the recorded curve to the end of a live window, and on with it', () => {
    const { again } = open(fromRecord('live'), [pvTrace('new', 'A', both)]);
    expect(shownWindow()).toEqual([NOW - 60 * MIN, NOW]);
    expect(points('old')).toEqual([
      [NOW - 60 * MIN, 1],
      [NOW - 30 * MIN, 2],
      [NOW, 3],
    ]);
    expect(points('new')).toEqual([
      [NOW - 30 * MIN, 7],
      [NOW, 9],
    ]);
    expect(option().legend.data).toEqual([
      'A',
      'A, 2026-11-01 09:00:00 to 10:00:00 UTC, shifted by +7 d',
    ]);
    sources.live = new Map([['new', live([NOW, 9], [NOW + 2000, 10])]]);
    again();
    expect(points('old')!.at(-1)).toEqual([NOW + 2000, 3]);
    expect(points('new')!.at(-1)).toEqual([NOW + 2000, 10]);
  });

  it('leaves the shift as it is when the window is panned', () => {
    open(fromRecord('live'), [pvTrace('new', 'A', both)]);
    act(() => captured.plotArea!.onViewWindowChange!('plot-1', ns(NOW - 50 * MIN, NOW - 10 * MIN)));
    act(() => vi.advanceTimersByTime(20_000));
    expect(points('old')![1]).toEqual([NOW - 30 * MIN, 2]);
    expect(points('new')![0]).toEqual([NOW - 30 * MIN, 7]);
  });

  it('draws both at their own time in a fixed range', () => {
    sources.archive = new Map([['new', archive([T0 + 10 * MIN, 5])]]);
    sources.live = new Map();
    open(fromRecord('live'), [pvTrace('new', 'A', both)], {
      xAxis: { timeRange: 'custom', timeFrom: iso(T0), timeTo: iso(END) },
    });
    expect(shownWindow()).toEqual([T0, END]);
    expect(points('old')![1]).toEqual([T0 + 30 * MIN, 2]);
    expect(points('new')).toEqual([[T0 + 10 * MIN, 5]]);
    expect(option().legend.data).toEqual(['A', 'A, 2026-11-01 09:00:00 to 10:00:00 UTC']);
    expect(inMs(sources.archiveWindows.get('new'))).toEqual([T0, END]);
  });

  it('shows the recorded curve where the archive has nothing, without a notice over it', () => {
    sources.archive = new Map([
      ['new', { status: 'error', mean: [], band: [], error: { code: 'not_archived', detail: '' } }],
    ]);
    sources.live = new Map();
    open(fromRecord('live'), [pvTrace('new', 'A', both)]);
    expect(points('old')).toHaveLength(3);
    expect(document.querySelector('[data-testid="archive-empty-notice"]')).toBeNull();
  });
});
