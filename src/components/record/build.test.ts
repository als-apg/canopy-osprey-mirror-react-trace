// @vitest-environment jsdom
// The Data Browser's part of a record, built from the plots, the results of
// the archive, the live channels and the formulas, and the windows on view.
// The last tests capture from the mounted page, where every plot is in the
// picture, on the page or not. Off-screen charts are laid out by the real
// ECharts; only the image, which needs a canvas, is a list of what they drew.

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  axis,
  captured,
  formulaTrace,
  loadWorkspace,
  plot,
  pvTrace,
  resetHarness,
  workspace,
} from '../../test/traceAppHarness';
import { WithCanopy } from '../../test/canopy';
import { drawingThemeFor } from '../../annotationTheme';
import { registerPlotChart } from '../../capturePlot';
import type { ArchiveSeriesResult } from '../../hooks/useArchiveSeries';
import type { FormulaSeriesResult } from '../../hooks/useFormulaSeries';
import type { LiveSeriesResult } from '../../hooks/useLiveSeries';
import { readTraceSettings } from '../../io/recordSettings';
import type { ToolRecordCurve } from '../../record/types';
import type { Plot, PVTrace } from '../../types';
import { buildPlotOption } from '../plotOption';
import { TraceApp, type TraceTool } from '../TraceApp';
import {
  tracePart,
  type ShownPlot,
  type TraceLook,
  type TracePart,
  type TraceShown,
} from './build';

const results = vi.hoisted(() => ({
  archive: new Map<string, unknown>(),
  live: new Map<string, unknown>(),
}));

vi.mock('../PlotArea', async (original) =>
  (await import('../../test/traceAppHarness')).mocks.PlotArea(await original())
);
vi.mock('../../workbench/WorkbenchLayout', async (original) =>
  (await import('../../test/traceAppHarness')).mocks.WorkbenchLayout(await original())
);
vi.mock(
  '../../io/download',
  async () => (await import('../../test/traceAppHarness')).mocks.download
);
vi.mock('../DetachedWindow', () => ({ DetachedWindow: () => null }));
vi.mock('../../hooks/useArchiveSeries', async (original) => ({
  ...(await original<object>()),
  useArchiveSeries: () => results.archive,
}));
vi.mock('../../hooks/useLiveSeries', async (original) => ({
  ...(await original<object>()),
  useLiveSeries: () => results.live,
}));
vi.mock('echarts', async (original) => {
  const echarts = await original<typeof import('echarts')>();
  return {
    ...echarts,
    init: (_el: unknown, _theme: unknown, { width, height }: { width: number; height: number }) => {
      const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
      chart.getDataURL = () => {
        const { series } = chart.getOption() as { series: { id: string }[] };
        return `data:image/png,off screen ${width}x${height}: ${series.map((s) => s.id).join(' ')}`;
      };
      return chart;
    },
  };
});
vi.mock('../../plot/capture', () => ({
  composeOverlayPng: async (url: string, svgs: SVGSVGElement | SVGSVGElement[]) => {
    const drawings = [svgs].flat().flatMap((s) => [...s.querySelectorAll('[data-annotation-id]')]);
    return `${url} + ${new Set(drawings.map((d) => d.getAttribute('data-annotation-id'))).size}`;
  },
}));
vi.mock('../../io/exportPlotImage', async (original) => ({
  ...(await original<object>()),
  composePlots: async (plots: { dataUrl: string }[]) =>
    new Blob([plots.map((p) => p.dataUrl.replace('data:image/png,', '')).join('\n')]),
}));

const ROOM = 1 << 20;
const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 1, 9, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const ns = (from: number, to: number) => ({ fromNs: from * 1e6, toNs: to * 1e6 });

const archived = (id: string, extra: Partial<PVTrace> = {}) =>
  pvTrace(id, id.toUpperCase(), { useArchive: true, ...extra });

function raw(samples: [ms: number, value: number, more?: object][], extra = {}) {
  return {
    status: 'ready',
    mode: 'raw',
    mean: samples.map(([time, value, more]) => ({ time, value, severity: 'NO_ALARM', ...more })),
    band: [],
    decimated: false,
    ...extra,
  } as ArchiveSeriesResult;
}

function binned(bins: [ms: number, mean: number, min: number, max: number, count: number][]) {
  return {
    status: 'ready',
    mode: 'binned',
    mean: bins.map(([time, value]) => ({ time, value, severity: 'NO_ALARM' })),
    band: bins.map(([time, , min, max]) => ({ time, min, max, severity: 'NO_ALARM' })),
    counts: bins.map(([, , , , count]) => count),
  } as ArchiveSeriesResult;
}

function live(points: [ms: number, value: number][], extra: Partial<LiveSeriesResult> = {}) {
  return {
    status: 'connected',
    connected: true,
    severity: 'NO_ALARM',
    latest: { value: points.at(-1)?.[1] ?? null, units: 'mA' },
    error: null,
    points: points.map(([time, value]) => ({ time, value, severity: 'NO_ALARM' })),
    ...extra,
  } as LiveSeriesResult;
}

interface Data {
  archive?: Record<string, ArchiveSeriesResult>;
  live?: Record<string, LiveSeriesResult>;
  formula?: Record<string, FormulaSeriesResult>;
}

/** The view of `plots` over [T0, T0 + 10 min]. */
function view(plots: Plot[], data: Data = {}, extra: Partial<ShownPlot> = {}): TraceShown {
  const viewWindow = ns(T0, T0 + 10 * MIN);
  return {
    mode: 'live',
    settings: {
      theme: 'dark',
      plots,
      activePlotId: plots[0].id,
      viewMode: 'tabs',
      viewWindowByPlot: new Map(),
      annotationsHidden: new Set(),
      axisEndFor: () => T0 + 10 * MIN,
    },
    plots: plots.map((p) => ({
      chart: {
        plot: p,
        archiveResults: new Map(Object.entries(data.archive ?? {})),
        liveResults: new Map(Object.entries(data.live ?? {})),
        formulaResults: new Map(Object.entries(data.formula ?? {})),
        theme: drawingThemeFor('dark'),
        viewWindow,
      },
      statsWindow: viewWindow,
      following: true,
      detached: false,
      ...extra,
    })),
  };
}

const one = (traces: PVTrace[], extra: Partial<Plot> = {}) => [
  plot('p1', [axis('axis-1', 'Current', { units: 'mA' })], traces, extra),
];

const curve = (part: TracePart, id: string): ToolRecordCurve =>
  part.curves.find((c) => c.id === id)!;
const column = (part: TracePart, id: string, use: 't' | 'y' | 'lo' | 'hi') =>
  part.columns[curve(part, id).data![use]!];
const lookOf = (part: TracePart, id: string) => curve(part, id).look as unknown as TraceLook;

/** The points the chart's own series of curve `id` has. */
function charted(shown: TraceShown, id: string): (number | null)[][] {
  const { series } = buildPlotOption(shown.plots[0].chart) as { series: { id?: string }[] };
  const { data } = series.find((s) => s.id === id) as unknown as {
    data: Float64Array | ((number | null)[] | { value: number[] })[];
  };
  if (data instanceof Float64Array) {
    return Array.from({ length: data.length / 2 }, (_, k) => [data[2 * k], data[2 * k + 1]]);
  }
  return data.map((p) => ('value' in p ? p.value : p));
}

describe('the points of a curve', () => {
  it('has raw archived samples, with one neighbour on each side of the window, as charted', () => {
    const shown = view(one([archived('a')]), {
      archive: {
        a: raw([
          [T0 - 9 * MIN, 9],
          [T0 - MIN, 1],
          [T0 + MIN, 2],
          [T0 + 5 * MIN, 3],
          [T0 + 11 * MIN, 4],
          [T0 + 12 * MIN, 5],
        ]),
      },
    });
    const part = tracePart(shown, ROOM);
    const [t, y] = [column(part, 'a', 't'), column(part, 'a', 'y')];
    expect(t).toEqual([T0 - MIN, T0 + MIN, T0 + 5 * MIN, T0 + 11 * MIN]);
    expect(t.map((at, k) => [at, y[k]])).toEqual(charted(shown, 'a'));
    expect(curve(part, 'a')).toMatchObject({
      channel: 'A',
      units: 'mA',
      time: { from: iso(T0), to: iso(T0 + 10 * MIN) },
      archivedUntil: iso(T0 + 11 * MIN),
      counts: { source: 4, drawn: 4, kept: 4 },
    });
    expect(curve(part, 'a').data).not.toHaveProperty('lo');
    expect(lookOf(part, 'a').extension).toBe(false);
  });

  it('merges bins with their band and live points, and says where the archive ends', () => {
    const shown = view(one([archived('a', { useLive: true })]), {
      archive: {
        a: binned([
          [T0 + MIN, 2, 0.1, 3.3, 40],
          [T0 + 2 * MIN, 3, 1, 9, 2],
        ]),
      },
      live: {
        a: live([
          [T0 + MIN, 7],
          [T0 + 3 * MIN, 4],
          [T0 + 4 * MIN, 5],
        ]),
      },
    });
    const part = tracePart(shown, ROOM);
    expect(column(part, 'a', 't')).toEqual([1, 2, 3, 4].map((m) => T0 + m * MIN));
    expect(column(part, 'a', 'y')).toEqual([2, 3, 4, 5]);
    expect(column(part, 'a', 'lo')).toEqual([0.1, 1, null, null]);
    expect(column(part, 'a', 'hi')).toEqual([3.3, 9, null, null]);
    expect(curve(part, 'a')).toMatchObject({
      time: { from: iso(T0 + MIN), to: iso(T0 + 4 * MIN) },
      archivedUntil: iso(T0 + 2 * MIN),
      counts: { source: 44, drawn: 4 },
    });
    expect(lookOf(part, 'a').extension).toBe(true);
  });

  it('has no band where the plot draws none', () => {
    const data = { archive: { a: binned([[T0 + MIN, 2, 1, 3, 4]]) } };
    const part = tracePart(view(one([archived('a', { showArchiveBand: false })]), data), ROOM);
    expect(Object.keys(curve(part, 'a').data!).sort()).toEqual(['t', 'y']);
  });

  it('has live points alone, with a gap where the channel was away', () => {
    const shown = view(one([pvTrace('a', 'A', { useLive: true, lineType: 'direct' })]), {
      live: {
        a: live(
          [
            [T0 + MIN, 1],
            [T0 + 5 * MIN, 2],
          ],
          {
            breaks: [T0 + 2 * MIN],
            resumes: [{ after: T0 + 2 * MIN, time: T0 + 3 * MIN, value: 1 }],
          }
        ),
      },
    });
    const part = tracePart(shown, ROOM);
    const [t, y] = [column(part, 'a', 't'), column(part, 'a', 'y')];
    expect(y).toEqual([1, null, 1, 2]);
    expect(t.map((at, k) => [at, y[k]])).toEqual(charted(shown, 'a'));
    expect(curve(part, 'a')).toMatchObject({
      archivedUntil: null,
      counts: { source: 2, drawn: 4 },
    });
    expect(part.channels).toEqual([{ name: 'A', role: 'curve', connected: true, units: 'mA' }]);
  });

  it('draws a run of INVALID samples as one gap and counts every sample', () => {
    const invalid = { severity: 'INVALID' };
    const part = tracePart(
      view(one([archived('a')]), {
        archive: {
          a: raw([
            [T0 + MIN, 1],
            [T0 + 2 * MIN, 0, invalid],
            [T0 + 3 * MIN, 0, invalid],
            [T0 + 4 * MIN, 2],
          ]),
        },
      }),
      ROOM
    );
    expect(column(part, 'a', 'y')).toEqual([1, null, 2]);
    expect(curve(part, 'a').counts).toEqual({ source: 4, drawn: 3, kept: 3 });
  });

  it('gives the value held at the window start its own time', () => {
    const heldFrom = T0 - 90 * MIN;
    const part = tracePart(
      view(one([archived('a')]), {
        archive: {
          a: raw([
            [T0, 5, { heldFrom }],
            [T0 + 5 * MIN, 6],
          ]),
        },
      }),
      ROOM
    );
    expect(column(part, 'a', 't')).toEqual([heldFrom, T0 + 5 * MIN]);
    expect(curve(part, 'a').time).toEqual({ from: iso(T0), to: iso(T0 + 5 * MIN) });
    expect(lookOf(part, 'a').held).toBe(iso(T0));

    const alone = tracePart(
      view(one([archived('a')]), { archive: { a: raw([[T0, 5, { heldFrom }]]) } }),
      ROOM
    );
    expect(curve(alone, 'a')).toMatchObject({
      time: { at: iso(heldFrom) },
      archivedUntil: iso(heldFrom),
    });
  });

  it('does not say how many samples a thinned answer stands for', () => {
    const data = { archive: { a: raw([[T0 + MIN, 1]], { decimated: true }) } };
    const part = tracePart(view(one([archived('a')]), data), ROOM);
    expect(curve(part, 'a').counts).toEqual({ source: null, drawn: 1, kept: 1 });
  });

  it('has a line that crosses the window, and none that ended before it', () => {
    const before: [number, number] = [T0 - MIN, 1];
    const at = (trace: PVTrace, samples: [number, number][]) =>
      curve(tracePart(view(one([trace]), { archive: { a: raw(samples) } }), ROOM), 'a');
    const crossing = at(archived('a'), [before, [T0 + 20 * MIN, 2]]);
    expect(crossing.counts.kept).toBe(2);
    expect(crossing.time).toEqual({ from: iso(T0), to: iso(T0 + 10 * MIN) });
    expect(at(archived('a'), [before]).time).toEqual({ at: iso(T0 - MIN) });
    expect(at(archived('a', { showExtensionLine: false }), [before]).data).toBeNull();
    expect(at(archived('a'), [[T0 + 20 * MIN, 2]]).data).toBeNull();
  });

  it('cuts the curves of a shifted plot to their own time', () => {
    const samples: [number, number][] = [0, 1, 2, 3].map((h) => [T0 + h * 60 * MIN + MIN, h]);
    const data = { archive: { a: raw(samples) } };
    const part = tracePart(view(one([archived('a')]), data, { shift: -3600 }), ROOM);
    expect(curve(part, 'a')).toMatchObject({ shift: -3600, time: { from: iso(T0 + 60 * MIN) } });
    expect(column(part, 'a', 'y')).toEqual([0, 1, 2]);
  });
});

describe('the curves of the view', () => {
  const formulaPlots = () => [
    ...one([archived('a', { displayName: 'Beam' }), archived('b')]),
    plot(
      'p2',
      [axis('axis-1', 'Sum', { unitLabel: 'A' }), axis('axis-2', 'Off', { visible: false })],
      [
        pvTrace('a', 'A', { useLive: true }),
        pvTrace('c', 'C', { useLive: true, visible: false }),
        pvTrace('d', 'D', { useLive: true, axisId: 'axis-2' }),
        formulaTrace('f', ' {x} + {y} ', { x: 'a', y: 'c', unused: 'd' }),
        pvTrace('new', ''),
        formulaTrace('empty', '', {}),
      ]
    ),
  ];
  const data: Data = {
    archive: { a: raw([[T0 + MIN, 1]]) },
    live: { a: live([[T0 + MIN, 2]]), c: live([[T0 + MIN, 3]]), d: live([[T0 + MIN, 4]]) },
    formula: {
      f: {
        status: 'ready',
        points: [
          [T0 + MIN, 3],
          [T0 + 2 * MIN, 4],
        ],
      },
    },
  };

  it('has those of every plot, a formula with its expression and inputs', () => {
    const part = tracePart(view(formulaPlots(), data), ROOM);
    expect(part.curves.map(({ id, plot: n, label }) => [id, n, label])).toEqual([
      ['a', 0, 'Beam'],
      ['b', 0, 'B'],
      ['a-2', 1, 'A'],
      ['c', 1, 'C'],
      ['d', 1, 'D'],
      ['f', 1, ' {x} + {y} '],
    ]);
    expect(curve(part, 'f')).toMatchObject({
      channel: null,
      expression: '{x} + {y}',
      inputs: { x: 'A', y: 'C' },
      units: 'A',
      archivedUntil: null,
      counts: { source: null, drawn: 2, kept: 2 },
    });
    expect(column(part, 'f', 'y')).toEqual([3, 4]);
    expect(part.channels).toEqual([
      { name: 'A', role: 'curve', connected: true, units: 'mA' },
      { name: 'B', role: 'curve', connected: null, units: null },
      { name: 'C', role: 'curve', connected: true, units: 'mA' },
      { name: 'D', role: 'curve', connected: true, units: 'mA' },
      { name: 'A', role: 'input', connected: true, units: 'mA' },
      { name: 'C', role: 'input', connected: true, units: 'mA' },
    ]);
  });

  it('lists a hidden curve, and one on a hidden axis, without data', () => {
    const part = tracePart(view(formulaPlots(), data), ROOM);
    for (const id of ['c', 'd']) {
      expect(curve(part, id)).toMatchObject({
        time: null,
        counts: { source: null, drawn: 0, kept: 0 },
        data: null,
      });
    }
    expect(part.summary).toContain('p2: Hidden: C, D');
    const { plots } = readTraceSettings(part.tool.settings);
    expect(plots[1].traces.map((t) => t.visible)).toContain(false);
    expect(plots[1].traces).toHaveLength(6);
  });

  it('is complete for an empty and a disconnected view', () => {
    const empty = tracePart(view(one([])), ROOM);
    expect(empty).toMatchObject({ curves: [], columns: {}, channels: [], truncated: null });
    const off = { connected: false, status: 'disconnected' as const, latest: null };
    const traces = [
      pvTrace('a', 'A', { useLive: true }),
      pvTrace('b', 'B', { useLive: true }),
      archived('c'),
    ];
    const part = tracePart(
      view(one(traces), {
        live: { a: live([], off), b: live([], { ...off, status: 'connecting' }) },
        archive: { c: { status: 'error', mean: [], band: [] } },
      }),
      ROOM
    );
    expect(part.curves.map((c) => c.data)).toEqual([null, null, null]);
    expect(part.channels.map((c) => c.connected)).toEqual([false, null, null]);
  });

  it('carries what the view has from a record as it is, beside the live curves', () => {
    const shown = view(one([archived('a')]), { archive: { a: raw([[T0 + MIN, 1]]) } });
    const first = tracePart(shown, ROOM);
    const recorded = {
      ...{ source: '12-abc', target: null, valueSource: 'live' as const },
      capturedAt: iso(T0),
    };
    const { counts, data: points, ...rest } = first.curves[0];
    expect(points).not.toBeNull();
    const old = { ...rest, counts, recorded, shift: 60, columns: { t: [T0], y: [7] } };
    const statistic = { curve: 'a', metric: 'n', text: '1', value: 1, basis: 'kept' as const };
    const part = tracePart(
      { ...shown, recorded: { curves: [old], snapshots: [], statistics: [statistic] } },
      ROOM
    );
    expect(part.curves.map(({ id, shift }) => [id, shift])).toEqual([
      ['a', 60],
      ['a-2', 0],
    ]);
    expect(curve(part, 'a').recorded).toEqual(recorded);
    expect(part.statistics).toEqual([statistic]);
    expect(part.channels).toEqual([{ name: 'A', role: 'curve', connected: null, units: 'mA' }]);
  });
});

describe('the size', () => {
  const COUNT = 5000;
  const long = (spike: number) =>
    binned(
      Array.from({ length: COUNT }, (_, k) => {
        const y = Math.sin(k / 50);
        const top = k === spike ? 1000 : y + 0.1;
        return [T0 + k * 100, y, y - 0.1, top, 3];
      })
    );

  it('keeps a spike in each of many curves above the budget', () => {
    const ids = Array.from({ length: 12 }, (_, n) => `c${n}`);
    const shown = view(one(ids.map((id) => archived(id))), {
      archive: Object.fromEntries(ids.map((id, n) => [id, long(1234 + n)])),
    });
    const maxBytes = 300_000;
    const part = tracePart(shown, maxBytes);
    expect(new TextEncoder().encode(JSON.stringify(part)).length).toBeLessThanOrEqual(maxBytes);
    let kept = 0;
    ids.forEach((id, n) => {
      const at = column(part, id, 'hi').indexOf(1000);
      expect(column(part, id, 't')[at]).toBe(T0 + (1234 + n) * 100);
      expect(curve(part, id).counts).toMatchObject({ source: 3 * COUNT, drawn: COUNT });
      kept += curve(part, id).counts.kept;
    });
    expect(part.truncated).toEqual({ maxBytes, droppedPoints: 12 * COUNT - kept });
  });

  it('fails in one sentence when not even the settings fit', () => {
    expect(() => tracePart(view(one([archived('a')])), 500)).toThrow(
      /^This view cannot be logged: .*\.$/
    );
  });
});

describe('what is written beside the curves', () => {
  const samples = raw([
    [T0 - MIN, 100],
    [T0 + MIN, 1],
    [T0 + 2 * MIN, 3],
  ]);
  const metrics = [
    { id: 'mean', label: 'mean', expr: 'mean(y)', unit: 'y', on: true, strip: true },
    { id: 'max', label: 'max', expr: 'max(y)', unit: 'y', on: false, strip: false },
  ];

  it('has the statistics as the panel shows them, over the window of the panel', () => {
    const traces = [archived('a'), archived('b', { visible: false })];
    const plots = one(traces, { showStats: true, metrics } as Partial<Plot>);
    const part = tracePart(view(plots, { archive: { a: samples } }), ROOM);
    expect(part.statistics).toEqual([
      {
        curve: 'a',
        metric: 'mean',
        text: expect.stringMatching(/^2(\.0*)? mA$/),
        value: 2,
        basis: 'capture',
      },
    ]);
    expect(part.stripCharts).toBe(true);
    const statsWindow = ns(T0 + 1.5 * MIN, T0 + 3 * MIN);
    const later = tracePart(view(plots, { archive: { a: samples } }, { statsWindow }), ROOM);
    expect(later.statistics[0].value).toBe(3);
  });

  it('has none while the panel is off', () => {
    const plots = one([archived('a')], { metrics } as Partial<Plot>);
    const part = tracePart(view(plots, { archive: { a: samples } }), ROOM);
    expect(part).toMatchObject({ statistics: [], fits: [], stripCharts: false });
  });

  it('says in words what changes the view', () => {
    expect(tracePart(view(one([])), ROOM).summary).toEqual(['Time range: last 1h']);
    const fixed = plot(
      'p2',
      [axis('axis-1', 'Field', { autoScale: false, min: 0, max: 5, logScale: true })],
      [],
      {
        title: 'Magnets',
        xAxis: { timeRange: 'custom', timeFrom: iso(T0 - 60 * MIN), timeTo: iso(T0 + 60 * MIN) },
      }
    );
    const shown = view([...one([]), fixed], {}, { following: false });
    const settings = {
      ...shown.settings,
      viewMode: 'grid' as const,
      viewWindowByPlot: new Map([['p2', ns(T0, T0 + 10 * MIN)]]),
    };
    expect(tracePart({ ...shown, mode: 'paused', settings }, ROOM).summary).toEqual([
      'Plots: 2, in a grid',
      'p1: Time range: last 1h',
      'p1: Stopped at 2026-11-01 09:10:00 UTC',
      'Magnets: Time range: 2026-11-01 08:00:00 to 2026-11-01 10:00:00 UTC',
      'Magnets: Panned or zoomed to 2026-11-01 09:00:00 to 2026-11-01 09:10:00 UTC',
      'Magnets: Field range: 0 to 5',
      'Magnets: Field axis: logarithmic',
    ]);
  });
});

describe('the capture of the page', () => {
  const fixed = { timeRange: 'custom', timeFrom: iso(T0), timeTo: iso(T0 + 10 * MIN) };
  const note = {
    id: 'n1',
    kind: 'vline',
    points: [{ t: T0 + MIN, v: 0 }],
    color: '#4589ff',
    width: 1,
  };
  const stats = {
    showStats: true,
    metrics: [{ id: 'n', label: 'n', expr: 'n', unit: '', on: true }],
  };
  const page = () =>
    workspace([
      plot('p1', [axis('axis-1')], [archived('a')], { xAxis: fixed }),
      plot('p2', [axis('axis-1')], [archived('b'), formulaTrace('f', '{x} * 2', { x: 'b' })], {
        ...stats,
        xAxis: fixed,
        annotations: [note],
      } as unknown as Partial<Plot>),
    ]);

  beforeEach(() => {
    resetHarness();
    results.archive = new Map([
      ['a', raw([[T0 + MIN, 1]])],
      ['b', raw([[T0 + MIN, 2]])],
    ]);
    results.live = new Map();
  });
  afterEach(cleanup);

  async function mount(text = page()) {
    let tool: TraceTool | null = null;
    const onTool = (next: TraceTool) => void (tool = next);
    render(createElement(TraceApp, { onTool }), {
      wrapper: WithCanopy,
    });
    await loadWorkspace(text);
    const chart = (id: string, picture = `on the page: ${id}`) => {
      const getDataURL = vi.fn(async () => `data:image/png,${picture}`);
      act(() => captured.plotArea!.onChartInstance!(id, { getDataURL }, true));
      return getDataURL;
    };
    const capture = async () => {
      const { part, image } = await tool!.capture({ maxBytes: ROOM });
      return { part: part as TracePart, picture: (await image.text()).split('\n') };
    };
    return { chart, capture };
  }

  it('has every plot in tabs, the ones behind with their drawings and statistics', async () => {
    const { chart, capture } = await mount();
    chart('p1');
    const { part, picture } = await capture();
    expect(picture).toEqual([
      'on the page: p1',
      expect.stringMatching(/^off screen 960x600: b( b-extension)? f \+ 1$/),
    ]);
    expect(part.mode).toBe('paused');
    expect(part.curves.map((c) => [c.id, c.plot, c.counts.drawn])).toEqual([
      ['a', 0, 1],
      ['b', 1, 1],
      ['f', 1, 0],
    ]);
    expect(part.statistics).toEqual([
      expect.objectContaining({ curve: 'b', metric: 'n', value: 1 }),
      expect.objectContaining({ curve: 'f', metric: 'n' }),
    ]);
  });

  it('has the charts on the page in a grid, and a detached plot off screen', async () => {
    const { chart, capture } = await mount();
    act(() => captured.plotArea!.onSetViewMode('grid'));
    chart('p1');
    chart('p2');
    expect((await capture()).picture).toEqual(['on the page: p1', 'on the page: p2']);
    act(() => captured.plotArea!.onDetachPlot('p2'));
    const { part, picture } = await capture();
    expect(picture[0]).toBe('on the page: p1');
    expect(picture[1]).toMatch(/^off screen/);
    expect(part.curves).toHaveLength(3);
    expect(readTraceSettings(part.tool.settings).viewMode).toBe('grid');
  });

  it('draws a plot behind in the size of the one on the page', async () => {
    const { capture } = await mount();
    const wrapper = document.createElement('div');
    wrapper.dataset.plotId = 'p1';
    document.body.append(wrapper);
    const size = { getWidth: () => 700, getHeight: () => 300 };
    const unregister = registerPlotChart(wrapper, { ...size, getDataURL: () => '' });
    expect((await capture()).picture[1]).toMatch(/^off screen 700x300/);
    unregister();
    wrapper.remove();
  });

  it('leaves hidden drawings out of a plot drawn off screen', async () => {
    const { capture } = await mount();
    act(() => captured.plotArea!.onAnnotationsHidden!('p2', true));
    const { part, picture } = await capture();
    expect(picture[1]).not.toContain(' + ');
    expect(part.summary).toContain('p2: Drawings: hidden');
  });

  it('gives an empty page a picture, and says that it is live', async () => {
    const empty = plot('p1', [axis('axis-1')], []);
    const { capture } = await mount(workspace([empty]));
    const { part, picture } = await capture();
    expect(part).toMatchObject({ mode: 'live', curves: [] });
    expect(picture).toHaveLength(1);
  });
});
