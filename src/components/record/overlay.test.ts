// @vitest-environment jsdom
// Recorded curves beside live ones in one plot: which curve is moved in a
// recorded view, a live one and one with a fixed range, what the chart is
// handed of it, and what goes into the next record. The curves come from
// records the page itself wrote.

import { describe, expect, it } from 'vitest';
import { drawingThemeFor } from '../../annotationTheme';
import type { ArchiveSeriesResult } from '../../hooks/useArchiveSeries';
import type { LiveSeriesResult } from '../../hooks/useLiveSeries';
import { recordedCurves } from '../../record/recordedCurves';
import type { ToolRecord } from '../../record/types';
import { axis, formulaTrace, plot, pvTrace } from '../../test/traceAppHarness';
import type { Plot, PVTrace } from '../../types';
import { buildPlotOption, plotLegendLayout } from '../plotOption';
import { tracePart, type TraceShown } from './build';
import {
  clockPlot,
  loadedCurves,
  overlaidPlot,
  plotOverlay,
  recordedEndMs,
  shownRecorded,
  unshifted,
  type PlotOverlay,
  type TraceRecorded,
} from './overlay';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The record's window is [T0, T0 + 10 min]; the present is a week and three hours later. */
const T0 = Date.UTC(2026, 10, 1, 9, 0);
const END = T0 + 10 * MIN;
const NOW = END + 7 * DAY + 3 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const ns = (from: number, to: number) => ({ fromNs: from * 1e6, toNs: to * 1e6 });
const theme = drawingThemeFor('dark');

type Sample = [ms: number, value: number, more?: object];

const raw = (samples: Sample[]): ArchiveSeriesResult => ({
  status: 'ready',
  mode: 'raw',
  mean: samples.map(([time, value, more]) => ({ time, value, severity: 'NO_ALARM', ...more })),
  band: [],
});

const binned = (bins: [ms: number, mean: number, min: number, max: number][], bad = -1) => {
  const at = (n: number) => ({ severity: n === bad ? 'INVALID' : 'NO_ALARM' }) as const;
  return {
    status: 'ready',
    mode: 'binned',
    mean: bins.map(([time, value], n) => ({ time, value, ...at(n) })),
    band: bins.map(([time, , min, max], n) => ({ time, min, max, ...at(n) })),
  } as ArchiveSeriesResult;
};

const live = (points: Sample[], extra: Partial<LiveSeriesResult> = {}) =>
  ({
    status: 'connected',
    connected: true,
    severity: 'NO_ALARM',
    latest: null,
    error: null,
    points: points.map(([time, value]) => ({ time, value, severity: 'NO_ALARM' })),
    ...extra,
  }) as LiveSeriesResult;

const archived = (id: string, extra: Partial<PVTrace> = {}) =>
  pvTrace(id, 'A', { useArchive: true, lineType: 'direct', ...extra });

const page = (traces: PVTrace[], extra: Partial<Plot> = {}) =>
  plot('p1', [axis('axis-1')], traces, extra);

interface Data {
  archive?: Record<string, ArchiveSeriesResult>;
  live?: Record<string, LiveSeriesResult>;
}

/** A view of one plot over [from, to], with what it has from a record. */
function shown(
  p: Plot,
  data: Data,
  [from, to] = [T0, END],
  by?: { recorded: TraceRecorded; overlay: PlotOverlay }
): TraceShown {
  const viewWindow = ns(from, to);
  return {
    mode: 'paused',
    settings: {
      theme: 'dark',
      plots: [p],
      activePlotId: p.id,
      viewMode: 'tabs',
      viewWindowByPlot: new Map(),
      annotationsHidden: new Set(),
      axisEndFor: () => to,
    },
    plots: [
      {
        chart: { ...inputOf(p, data), viewWindow, overlay: by?.overlay },
        statsWindow: viewWindow,
        following: false,
        detached: false,
        shift: by?.overlay.shift,
      },
    ],
    ...(by && { recorded: shownRecorded(by.recorded, [by.overlay]) }),
  };
}

const inputOf = (p: Plot, data: Data = {}) => ({
  plot: p,
  archiveResults: new Map(Object.entries(data.archive ?? {})),
  liveResults: new Map(Object.entries(data.live ?? {})),
  formulaResults: new Map(),
  theme,
});

const recordOf = (view: TraceShown, capturedAt = END) =>
  ({
    ...tracePart(view, 1 << 20),
    target: null,
    valueSource: 'live',
    capturedAt: iso(capturedAt),
  }) as unknown as ToolRecord;

function opened(record: ToolRecord, open: 'live' | 'recorded', source = '1-7'): TraceRecorded {
  // A live view gets the curves that were recorded before; here the record's
  // own curves stand for those.
  const view = recordedCurves(record, source, 'recorded');
  return {
    show: open,
    view: { ...view, statistics: record.statistics },
    plots: new Map([['p1', { index: 0, endMs: END }]]),
  };
}

const RECORD = recordOf(
  shown(page([archived('a')]), {
    archive: {
      a: raw([
        [T0, 1],
        [T0 + 5 * MIN, 2],
        [END, 3],
      ]),
    },
  })
);

const at = (endMs: number, presentMs = NOW, span = 10 * MIN) => ({
  endMs,
  presentMs,
  window: ns(endMs - span, endMs),
});

/** The points of a series, as `[ms, value]`. */
function pointsOf(option: ReturnType<typeof buildPlotOption>, id: string) {
  const series = option.series.find((s) => s.id === id);
  if (series === undefined) return undefined;
  const { data } = series as unknown as { data: Float64Array | unknown[] };
  if (!(data instanceof Float64Array)) {
    return data.map((p) => (Array.isArray(p) ? p : (p as { value: number[] }).value));
  }
  return Array.from({ length: data.length / 2 }, (_, i) => [data[2 * i], data[2 * i + 1]]);
}

const readout = (option: ReturnType<typeof buildPlotOption>, ms: number) =>
  option.tooltip
    .formatter([{ axisValue: ms }])
    .split('<br/>')
    .map((line) => line.replace(/<[^>]*>/g, ''));

const localText = (ms: number) => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` +
    `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
  );
};

describe('the shift of a curve', () => {
  it('in a recorded view: none for the recorded, one for all live curves', () => {
    const overlay = plotOverlay(opened(RECORD, 'recorded'), page([]), at(END))!;
    expect(overlay.curves.map((c) => c.shift)).toEqual([0]);
    expect(overlay.shift).toBe((END - NOW) / 1000);
    expect(overlay.period).toEqual({ from: NOW - 10 * MIN, to: NOW });
  });

  it('follows the present, and does not change with pan and zoom', () => {
    const recorded = opened(RECORD, 'recorded');
    const later = plotOverlay(recorded, page([]), at(END, NOW + 1500))!;
    expect(later.shift).toBe((END - NOW) / 1000 - 1.5);
    const window = ns(T0 + MIN, T0 + 2 * MIN);
    const panned = plotOverlay(recorded, page([]), { ...at(END), window })!;
    expect(panned.shift).toBe((END - NOW) / 1000);
    expect(panned.period).toEqual({ from: NOW - 9 * MIN, to: NOW - 8 * MIN });
  });

  it('in a live window: the recorded period ends where the window ends', () => {
    const overlay = plotOverlay(opened(RECORD, 'live'), page([]), at(NOW))!;
    expect(overlay.shift).toBe(0);
    expect(overlay.curves.map((c) => c.shift)).toEqual([(NOW - END) / 1000]);
  });

  it('keeps curves of one record at the same distance, and each record at its own', () => {
    const { view, ...rest } = opened(RECORD, 'live');
    const [curve] = view.curves;
    const to = (end: number) => ({ from: iso(T0), to: iso(end) });
    const curves = [
      curve,
      { ...curve, id: 'b', time: to(T0 + 4 * MIN) },
      { ...curve, id: 'c', time: null, columns: null },
      {
        ...curve,
        id: 'd',
        time: to(T0 - DAY),
        recorded: { ...curve.recorded, source: '1-3' },
      },
    ];
    const overlay = plotOverlay({ ...rest, view: { ...view, curves } }, page([]), at(NOW))!;
    const week = (NOW - END) / 1000;
    expect(overlay.curves.map((c) => c.shift)).toEqual([
      week,
      week,
      week,
      (NOW - (T0 - DAY)) / 1000,
    ]);
  });

  it('with a fixed range: as stored, in a recorded view and a live one', () => {
    const { view, ...rest } = opened(RECORD, 'live');
    const curves = view.curves.map((c) => ({ ...c, shift: 42 }));
    const recorded = { ...rest, view: { ...view, curves } };
    const fixed = page([], {
      xAxis: { timeRange: 'custom', timeFrom: iso(T0), timeTo: iso(END) },
    });
    const inLive = plotOverlay(recorded, fixed, at(END))!;
    expect([inLive.shift, inLive.curves[0].shift]).toEqual([0, 42]);
    const inRecorded = plotOverlay({ ...recorded, show: 'recorded' }, fixed, at(END))!;
    expect([inRecorded.shift, inRecorded.curves[0].shift]).toEqual([(END - NOW) / 1000, 42]);
  });

  it('leaves a plot alone that has nothing from the record', () => {
    const recorded = opened(RECORD, 'recorded');
    const added = { ...page([]), id: 'new' };
    expect(plotOverlay(recorded, added, at(NOW))).toBeUndefined();
    expect(recordedEndMs(recorded, 'new')).toBeUndefined();
    expect(clockPlot(added, recorded)).toBe(added);
    expect(plotOverlay(undefined, page([]), at(NOW))).toBeUndefined();
    const of = inputOf(page([archived('a')]));
    expect(overlaidPlot(of, undefined)).toMatchObject({ plot: of.plot, curves: new Map() });
  });

  it('keeps the clock of a recorded plot going, whatever its range', () => {
    const recorded = opened(RECORD, 'recorded');
    const fixed = page([], { autoScroll: false, xAxis: { timeRange: 'custom' } });
    expect(clockPlot(fixed, recorded)).toMatchObject({
      autoScroll: true,
      xAxis: { timeRange: '-1h' },
    });
    expect(clockPlot(fixed, { ...recorded, show: 'live' })).toBe(fixed);
  });

  it('asks for the data of a window at the own time of the curves', () => {
    expect(unshifted(ns(T0, END), END - NOW)).toEqual(ns(NOW - 10 * MIN, NOW));
  });
});

describe('the chart', () => {
  it('has the live curve over the recorded one in a recorded view', () => {
    const recorded = opened(RECORD, 'recorded');
    // The live curve has the id of the recorded one: both are drawn.
    const p = page([archived('a', { useLive: true })]);
    const data = {
      archive: { a: raw([[NOW - 5 * MIN, 7]]) },
      live: {
        a: live([
          [NOW - 5 * MIN, 7],
          [NOW, 9],
        ]),
      },
    };
    const overlay = plotOverlay(recorded, p, at(END))!;
    const input = { ...inputOf(p, data), viewWindow: ns(T0, END), overlay };
    const option = buildPlotOption(input);
    expect(pointsOf(option, 'a')).toEqual([
      [T0 + 5 * MIN, 7],
      [END, 9],
    ]);
    expect(pointsOf(option, 'a-2')).toEqual([
      [T0, 1],
      [T0 + 5 * MIN, 2],
      [END, 3],
    ]);
    expect(option.legend.data).toEqual([
      'A, 2026-11-08 12:00:00 to 12:10:00 UTC, shifted by −7 d 3 h',
      'A, 2026-11-01 09:00:00 to 09:10:00 UTC',
    ]);
    expect(readout(option, T0 + 5 * MIN)).toEqual([
      `${localText(T0 + 5 * MIN)}A: 7 (2026-11-08 12:05:00 UTC, shifted by −7 d 3 h)`,
      'A, 2026-11-01 09:00:00 to 09:10:00 UTC: 2 (0s)',
    ]);
    // The results themselves stay where they were.
    expect(input.archiveResults.get('a')!.mean[0].time).toBe(NOW - 5 * MIN);
  });

  it('has the recorded curve over the live one in a live window', () => {
    const p = page([archived('b')]);
    const overlay = plotOverlay(opened(RECORD, 'live'), p, at(NOW))!;
    const option = buildPlotOption({
      ...inputOf(p, { archive: { b: raw([[NOW - MIN, 7]]) } }),
      viewWindow: ns(NOW - 10 * MIN, NOW),
      overlay,
    });
    expect(pointsOf(option, 'a')).toEqual([
      [NOW - 10 * MIN, 1],
      [NOW - 5 * MIN, 2],
      [NOW, 3],
    ]);
    expect(option.legend.data).toEqual([
      'A',
      'A, 2026-11-01 09:00:00 to 09:10:00 UTC, shifted by +7 d 3 h',
    ]);
    expect(readout(option, NOW - 5 * MIN)[1]).toBe(
      'A, 2026-11-01 09:00:00 to 09:10:00 UTC: 2 ' +
        '(2026-11-01 09:05:00 UTC, shifted by +7 d 3 h)'
    );
  });

  it('draws gaps, bands, a held value and the look of the curve as stored', () => {
    const look = { color: '#ff0000', lineWidth: 3, lineStyle: 'dashed' } as const;
    const bins: [number, number, number, number][] = [
      [T0 + MIN, 0, -5, 5],
      [T0 + 2 * MIN, 1, -4, 4],
      [T0 + 3 * MIN, 0, 0, 0],
      [T0 + 4 * MIN, 2, -3, 3],
    ];
    const p = page([archived('g', look), archived('h', { pvName: 'H' })]);
    const data = {
      archive: {
        g: binned(bins, 2),
        h: raw([
          [T0, 5, { heldFrom: T0 - DAY }],
          [T0 + MIN, 6],
        ]),
      },
    };
    const window = ns(T0, END);
    const first = buildPlotOption({ ...inputOf(p, data), viewWindow: window });
    const recorded = opened(recordOf(shown(p, data)), 'recorded');
    const overlay = plotOverlay(recorded, page([]), at(END))!;
    const again = buildPlotOption({ ...inputOf(page([])), viewWindow: window, overlay });

    const ids = ['g-band-min', 'g-band-max', 'g', 'g-extension', 'h', 'h-extension'];
    expect(again.series.map((s) => s.id)).toEqual(ids);
    for (const id of ids) expect(pointsOf(again, id)).toEqual(pointsOf(first, id));
    expect(pointsOf(again, 'g')).toContainEqual([T0 + 3 * MIN, null]);
    expect(again.series.find((s) => s.id === 'g')).toMatchObject({
      lineStyle: { color: '#ff0000', width: 3 },
    });
    // The band is added up also below zero.
    expect(again.series[0]).toMatchObject({ stackStrategy: 'all' });
    expect(readout(again, T0 + 3 * MIN)[0]).toContain(': 1 (−1m)');
    expect(readout(again, T0)[1]).toContain(`last archived ${localText(T0 - DAY)}`);
  });

  it('continues a recorded curve no further than its record is known', () => {
    const data = {
      archive: {
        a: raw([
          [T0, 1],
          [T0 + 5 * MIN, 2],
        ]),
      },
    };
    const record = recordOf(shown(page([archived('a')]), data));
    const overlay = plotOverlay(opened(record, 'recorded'), page([]), at(END))!;
    const draw = (to: number) =>
      buildPlotOption({ ...inputOf(page([])), viewWindow: ns(T0, to), overlay });
    expect(pointsOf(draw(END + HOUR), 'a-extension')).toEqual([
      [T0 + 5 * MIN, 2],
      [END, 2],
    ]);
    expect(pointsOf(draw(T0 + 7 * MIN), 'a-extension')![1]).toEqual([T0 + 7 * MIN, 2]);
  });

  it('lists no recorded curve that was not drawn, and puts one without its axis on the first', () => {
    const traces = [archived('a'), archived('hidden', { visible: false })];
    const record = recordOf(shown(page(traces), { archive: { a: raw([[T0, 1]]) } }));
    const other = plot('p1', [axis('left'), axis('right')], []);
    const overlay = plotOverlay(opened(record, 'recorded'), other, at(END))!;
    const option = buildPlotOption({ ...inputOf(other), viewWindow: ns(T0, END), overlay });
    expect(option.legend.data).toEqual(['A, 2026-11-01 09:00:00 UTC']);
    expect(option.series[0]).toMatchObject({ id: 'a', yAxisIndex: 0 });
  });

  it('measures the legend and shows all with the recorded curves', () => {
    const overlay = plotOverlay(opened(RECORD, 'recorded'), page([]), at(END))!;
    const of = inputOf(page([]));
    const { results, visibleTraceIds } = loadedCurves(of, overlay);
    expect(visibleTraceIds).toEqual(['a']);
    expect(results.archive.get('a')!.mean.map((p) => p.time)).toEqual([T0, T0 + 5 * MIN, END]);
    const texts: string[] = [];
    const measure = (text: string) => (texts.push(text), 100);
    const { plot: drawn, liveResults } = overlaidPlot(of, overlay);
    plotLegendLayout(drawn, liveResults, 'x', 800, 400, measure as never);
    expect(texts).toContain('A, 2026-11-01 09:00:00 to 09:10:00 UTC');
  });

  it('moves a formula with the live curves', () => {
    const p = page([formulaTrace('f', '{x}', { x: 'a' })]);
    const overlay = plotOverlay(opened(RECORD, 'recorded'), p, at(END))!;
    const option = buildPlotOption({
      ...inputOf(p),
      formulaResults: new Map([['f', { status: 'ready', points: [[NOW - MIN, 4]] }]]),
      viewWindow: ns(T0, END),
      overlay,
    });
    expect(pointsOf(option, 'f')).toEqual([[END - MIN, 4]]);
  });
});

describe('the next record', () => {
  it('has the recorded curve as it came and the live one with its shift, and draws the same', () => {
    const recorded = opened(RECORD, 'recorded');
    const p = page([archived('n')]);
    const data = {
      archive: {
        n: raw([
          [NOW - 5 * MIN, 7],
          [NOW, 9],
        ]),
      },
    };
    const overlay = plotOverlay(recorded, p, at(END))!;
    const view = shown(p, data, [T0, END], { recorded, overlay });
    const record = recordOf(view, NOW);
    const [a, n] = record.curves;
    expect(a).toMatchObject({
      ...RECORD.curves[0],
      label: expect.any(String),
      data: a.data,
      recorded: { source: '1-7' },
    });
    expect(n).toMatchObject({
      shift: (END - NOW) / 1000,
      time: { from: iso(NOW - 5 * MIN), to: iso(NOW) },
      recorded: null,
    });

    const again = plotOverlay(opened(record, 'recorded', '1-8'), page([]), at(END, NOW + DAY))!;
    const [before, after] = [
      buildPlotOption(view.plots[0].chart),
      buildPlotOption({ ...inputOf(page([])), viewWindow: ns(T0, END), overlay: again }),
    ];
    for (const id of ['a', 'n']) expect(pointsOf(after, id)).toEqual(pointsOf(before, id));
  });

  it('names the plots as they are now, and drops what belonged to a removed one', () => {
    const recorded = opened(RECORD, 'recorded');
    const overlay = plotOverlay(recorded, page([]), at(END))!;
    const statistics = [
      { curve: 'a', metric: 'n', text: '3', value: 3, basis: 'capture' as const },
    ];
    const withStats = { ...recorded, view: { ...recorded.view, statistics } };
    const moved = shownRecorded(withStats, [undefined, overlay]);
    expect(moved.curves.map((c) => [c.id, c.plot])).toEqual([['a', 1]]);
    expect(moved.statistics).toEqual(statistics);
    expect(shownRecorded(withStats, [undefined])).toMatchObject({ curves: [], statistics: [] });
  });
});
