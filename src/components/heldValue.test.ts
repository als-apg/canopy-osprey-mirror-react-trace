// @vitest-environment jsdom
//
// The held value, end to end: the real ArchiveStore over a faked archiver, its
// buffer handed to the line builder, the option builder and every reader.
//
// One rule at every window length, raw (a 10-minute window) and binned (an
// hour):
//   1. Value: the value at a time is the last archived sample at or before
//      it, also when that sample lies before the window.
//   2. Drawing: solid between two samples, dashed after the last one. A
//      window with no sample is one dashed line across the plot, with no
//      solid segment and no lone point.
//   3. Reading: a held value carries its sample's own time wherever it is
//      read, never the window edge's.
//   4. Statistics leave it out; CSV export writes it at its own time.
//   5. `breakOnGaps` shows silence as a gap: no held line, no extension.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawingThemeFor } from '../annotationTheme';
import { toDatetimeLocal } from '../api/time';
import type { ArchiveSeriesResult } from '../hooks/useArchiveSeries';
import type { LiveSeriesResult } from '../hooks/useLiveSeries';
import { buildCsvFiles } from '../io/exportCsv';
import { ArchiveStore, type FetchDataFn } from '../state/archiveStore';
import type { Annotation } from '../annotations/model';
import { measureReadout } from '../tools/trace/drawing/measure';
import { traceMenuWriters, tracePointMenu } from '../tools/trace/menu';
import { traceStatFrame } from '../tools/trace/metrics';
import type { Plot, PVTrace } from '../types';
import { buildPlotOption, lastArchivedText, legendValueText } from './plotOption';
import {
  bandLineData,
  breaksOnGaps,
  extensionAnchor,
  heldFrom,
  traceLineData,
  traceSamples,
} from './traceGaps';

const S = 1_000;
const MIN = 60 * S;
const DAY = 86_400 * S;
const NOW = Date.parse('2026-12-06T12:00:00Z');
const PV = 'SR:CURRENT';

// Raw up to 30 minutes, binned past it (archiveStore's mode policy).
const MODES = [
  { mode: 'raw', span: 10 * MIN, range: '-10m' },
  { mode: 'binned', span: 60 * MIN, range: '-1h' },
] as const;
type Mode = (typeof MODES)[number];

type Change = [ms: number, value: number];

// A PV archived on change, served like Mole: binned, one bin per change in the
// window (and no value before it); raw, the changes in the window plus the
// last one before it when asked.
function archiver(changes: readonly Change[]): FetchDataFn {
  return async (pv, params) => {
    const toNs = params.toNs ?? params.fromNs;
    const base = { pv, archiver: 'test', from: params.fromNs, to: toNs };
    const inWindow = changes.filter(([ms]) => ms * 1e6 >= params.fromNs && ms * 1e6 <= toNs);
    if (params.binning) {
      return {
        ...base,
        mode: 'binned',
        binning: 'auto',
        binSizeNs: null,
        targetBuckets: params.maxPoints ?? 0,
        points: inWindow.map(([ms, v]) => ({
          tsNs: ms * 1e6,
          binNs: 1e9,
          mean: v,
          stdDev: 0,
          min: v - 1,
          max: v + 1,
          count: 1,
          severity: 'NO_ALARM' as const,
        })),
      };
    }
    const before = changes.filter(([ms]) => ms * 1e6 < params.fromNs).slice(-1);
    return {
      ...base,
      mode: 'raw',
      decimated: false,
      samples: [...(params.includeLastBefore ? before : []), ...inWindow].map(([ms, value]) => ({
        tsNs: ms * 1e6,
        value,
        severity: 'NO_ALARM' as const,
        source: 'archive' as const,
      })),
    };
  };
}

// The buffer the store holds for the window of `m` ending now.
async function load(m: Mode, changes: readonly Change[]): Promise<ArchiveSeriesResult> {
  const store = new ArchiveStore({ fetchData: archiver(changes), now: () => NOW });
  store.request('t1', {
    pv: PV,
    archiver: undefined,
    window: { fromNs: (NOW - m.span) * 1e6, toNs: NOW * 1e6 },
  });
  // The fetch, and for a binned window the request for the value at its start.
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const entry = store.getSnapshot().get('t1')!;
  expect(entry.status).toBe('ready');
  expect(entry.mode).toBe(m.mode);
  return entry;
}

function curve(over: Partial<PVTrace> = {}): PVTrace {
  return {
    id: 't1',
    pvName: PV,
    displayName: '',
    color: '#0f62fe',
    visible: true,
    axisId: 'a1',
    useLive: false,
    useArchive: true,
    lineWidth: 2,
    lineType: 'step',
    lineStyle: 'solid',
    showSymbol: true,
    symbolShape: 'circle',
    symbolSize: 6,
    data: [],
    ...over,
  } as PVTrace;
}

function plotOf(trace: PVTrace, m: Mode): Plot {
  return {
    id: 'p1',
    title: 'Plot',
    xAxis: { timeRange: m.range },
    axes: [
      {
        id: 'a1',
        name: 'Y',
        units: 'mA',
        orientation: 'left',
        autoScale: true,
        logScale: false,
        visible: true,
      },
    ],
    traces: [trace],
  } as unknown as Plot;
}

const liveOf = (points: Change[], connected = true): LiveSeriesResult =>
  ({
    status: connected ? 'connected' : 'connecting',
    connected,
    points: points.map(([time, value]) => ({ time, value, severity: 'NO_ALARM' })),
  }) as unknown as LiveSeriesResult;

function optionFor(trace: PVTrace, m: Mode, archive: ArchiveSeriesResult, live?: LiveSeriesResult) {
  return buildPlotOption({
    plot: plotOf(trace, m),
    archiveResults: new Map([['t1', archive]]),
    liveResults: new Map(live ? [['t1', live]] : []),
    formulaResults: new Map(),
    theme: drawingThemeFor('dark'),
    endMs: NOW,
  });
}

type Option = ReturnType<typeof optionFor>;
type Hold = { value: [number, number]; symbol: 'none' };
type Drawn = [number, number | null] | Hold;
interface Series {
  id: string;
  data: unknown;
  lineStyle?: { type?: string; opacity?: number };
}

const seriesOf = (option: Option, id: string): Series | undefined =>
  (option.series as unknown as Series[]).find((s) => s.id === id);

// A series' data as points (the flat typed array, when unbroken, too).
function points(option: Option, id: string): Drawn[] {
  const data = seriesOf(option, id)?.data;
  if (data === undefined) return [];
  if (!(data instanceof Float64Array)) return data as Drawn[];
  const out: Drawn[] = [];
  for (let i = 0; i + 1 < data.length; i += 2) out.push([data[i], data[i + 1]]);
  return out;
}

const hold = (t: number, v: number): Hold => ({ value: [t, v], symbol: 'none' });

// The dashed extension's two ends; undefined when none is drawn.
function extension(option: Option): [number, number][] | undefined {
  const series = seriesOf(option, 't1-extension');
  if (!series) return undefined;
  expect(series.lineStyle?.type).toBe('dashed');
  return points(option, 't1-extension') as [number, number][];
}

// The tooltip's text at `cursorMs`, tags dropped.
function tooltipAt(option: Option, cursorMs: number): string {
  const html = (option.tooltip.formatter as (p: unknown) => string)([{ axisValue: cursorMs }]);
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const dateTime = (ms: number) => toDatetimeLocal(ms).replace('T', ' ');

beforeEach(() => {
  // The read-out says how long ago a held value was archived.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(MODES)('held value, $mode window', (m) => {
  const from = NOW - m.span;
  // Last archived twelve days before the window; nothing since.
  const SILENT_AT = from - 12 * DAY;
  const silent: Change[] = [[SILENT_AT, 42.5]];
  // Archived two hours before the window, then three times in it.
  const HELD_AT = from - 120 * MIN;
  const t1 = from + 4 * MIN;
  const changed: Change[] = [
    [HELD_AT, 10],
    [t1, 11],
    [t1 + 10 * S, 12],
    [t1 + 20 * S, 13],
  ];

  describe('1. value', () => {
    it('a window with no sample has the last archived value from its start', async () => {
      const archive = await load(m, silent);
      expect(archive.mean).toEqual([
        { time: from, value: 42.5, severity: 'NO_ALARM', heldFrom: SILENT_AT },
      ]);
      const line = traceLineData(curve(), archive, undefined, undefined);
      expect(line).toEqual([[from, 42.5]]);
      expect(heldFrom(line[0])).toBe(SILENT_AT);
    });

    it('the value before the first sample in the window is the one from before it', async () => {
      const archive = await load(m, changed);
      const line = traceLineData(curve(), archive, undefined, undefined);
      expect(line).toEqual([
        [from, 10],
        [t1, 11],
        [t1 + 10 * S, 12],
        [t1 + 20 * S, 13],
      ]);
      // Only the first point is a held value; the rest are samples where they sit.
      expect(line.map(heldFrom)).toEqual([HELD_AT, undefined, undefined, undefined]);
    });
  });

  describe('2. drawing', () => {
    it('a window with no sample is one dashed line across the plot', async () => {
      const option = optionFor(curve(), m, await load(m, silent));
      // The curve's own series holds the one point the line would start from,
      // without a symbol: no solid segment and no lone point.
      expect(points(option, 't1')).toEqual([hold(from, 42.5)]);
      expect(extension(option)).toEqual([
        [from, 42.5],
        [NOW, 42.5],
      ]);
    });

    it('draws the same with symbols off, as plain data', async () => {
      const option = optionFor(curve({ showSymbol: false }), m, await load(m, silent));
      expect(seriesOf(option, 't1')!.data).toBeInstanceOf(Float64Array);
      expect(points(option, 't1')).toEqual([[from, 42.5]]);
      expect(extension(option)).toEqual([
        [from, 42.5],
        [NOW, 42.5],
      ]);
    });

    it('is the same dashed line with Live on and no live sample yet', async () => {
      const trace = curve({ useLive: true });
      const option = optionFor(trace, m, await load(m, silent), liveOf([], false));
      expect(points(option, 't1')).toEqual([hold(from, 42.5)]);
      expect(extension(option)).toEqual([
        [from, 42.5],
        [NOW, 42.5],
      ]);
    });

    it('with Live on, is solid up to the first live sample and dashed after the last', async () => {
      const trace = curve({ useLive: true });
      const live = liveOf([[NOW - 2 * MIN, 43]]);
      const option = optionFor(trace, m, await load(m, silent), live);
      expect(points(option, 't1')).toEqual([hold(from, 42.5), [NOW - 2 * MIN, 43]]);
      expect(seriesOf(option, 't1')!.lineStyle?.type).toBe('solid');
      expect(extension(option)).toEqual([
        [NOW - 2 * MIN, 43],
        [NOW, 43],
      ]);
    });

    it('is solid from the left edge to the first sample, dashed after the last', async () => {
      const option = optionFor(curve(), m, await load(m, changed));
      expect(points(option, 't1')).toEqual([
        hold(from, 10),
        [t1, 11],
        [t1 + 10 * S, 12],
        [t1 + 20 * S, 13],
      ]);
      expect(extension(option)).toEqual([
        [t1 + 20 * S, 13],
        [NOW, 13],
      ]);
    });
  });

  describe('3. reading', () => {
    it('the tooltip dates a held value with its sample time and age', async () => {
      const option = optionFor(curve(), m, await load(m, silent));
      const text = tooltipAt(option, NOW - 5 * MIN);
      expect(text).toContain(`${PV} : 42.5 (${lastArchivedText(SILENT_AT, NOW)})`);
      // Twelve days before the window start, so that plus the window's length ago.
      const age = m.mode === 'raw' ? '12 d' : '12 d 1 h';
      expect(text).toMatch(/\(last archived \d{4}-\d\d-\d\d \d\d:\d\d:\d\d, [^)]+ ago\)$/);
      expect(text.endsWith(`, ${age} ago)`)).toBe(true);
    });

    it('the tooltip keeps the offset for a sample in the window', async () => {
      const option = optionFor(curve(), m, await load(m, changed));
      // Nearest the held value at the left edge; then nearest a real sample.
      expect(tooltipAt(option, from + MIN)).toContain(`10 (${lastArchivedText(HELD_AT, NOW)})`);
      expect(tooltipAt(option, t1 + 20 * S + 3 * MIN)).toMatch(/: 13 \(−3m\)$/);
    });

    it('Copy value names a held value with its own date and time', async () => {
      const archive = await load(m, silent);
      const plot = plotOf(curve(), m);
      const copy = traceMenuWriters({
        state: { plots: [plot], activePlotId: plot.id },
        archiveResultsByPlot: new Map([[plot.id, new Map([['t1', archive]])]]),
        liveResultsByPlot: new Map(),
        formulaResultsByPlot: new Map(),
        cursorOf: () => NOW - 5 * MIN,
      }).copyValue!({ id: 't1', pv: PV })!;
      expect(copy.label).toBe('Copy value at cursor');
      expect(copy.text).toBe('42.5');
      expect(copy.what).toBe(`${PV} = 42.5 mA (last archived ${dateTime(SILENT_AT)})`);
    });

    it('Copy reading on the held value carries its own time', async () => {
      const trace = curve();
      const archive = await load(m, silent);
      const menu = tracePointMenu(
        {
          at: { localX: 0, localY: 0, clientX: 0, clientY: 0 },
          hit: { t: from, v: 42.5, axisId: 'a1', traceId: 't1' },
          t: from,
          v: 42.5,
        },
        {
          plot: plotOf(trace, m),
          colorMode: 'light',
          drawingsHidden: false,
          resetView: () => {},
          traceData: new Map([['t1', traceLineData(trace, archive, undefined, undefined)]]),
        }
      );
      expect(menu.reading).toEqual({
        header: `last archived ${dateTime(SILENT_AT)} · 42.50 mA · ${PV}`,
        text: `${PV}\t${dateTime(SILENT_AT)}\t42.50 mA`,
      });
    });

    it('the legend value is the live value only: an archived one never shows there', () => {
      expect(legendValueText(curve(), undefined)).toBeNull();
    });
  });

  describe('4. statistics and export', () => {
    it('the statistics have no row value for a window with no sample', async () => {
      const trace = curve();
      const archive = await load(m, silent);
      const frame = traceStatFrame(
        plotOf(trace, m),
        { archive: new Map([['t1', archive]]), live: new Map(), formula: new Map() },
        { fromNs: from * 1e6, toNs: NOW * 1e6 }
      );
      expect(frame).toBeNull();
    });

    it('the statistics count the samples in the window, not the held value', async () => {
      const trace = curve();
      const archive = await load(m, changed);
      const frame = traceStatFrame(
        plotOf(trace, m),
        { archive: new Map([['t1', archive]]), live: new Map(), formula: new Map() },
        { fromNs: from * 1e6, toNs: NOW * 1e6 }
      );
      expect(frame!.rows[0].columns.y).toEqual([11, 12, 13]);
    });

    it('a measure over the whole window counts the samples only', async () => {
      const trace = curve();
      const line = traceLineData(trace, await load(m, changed), undefined, undefined);
      const readout = measureReadout(
        {
          id: 'm1',
          kind: 'measure',
          points: [
            { t: from, v: 10 },
            { t: NOW, v: 13 },
          ],
          axisId: 'a1',
        } as unknown as Annotation,
        {
          traceData: new Map([['t1', line]]),
          traces: [{ id: 't1', axisId: 'a1' }],
          primaryAxisId: 'a1',
        }
      );
      expect(readout.n).toBe(3);
      expect(readout.mean).toBe(12);
    });

    it('CSV export writes the held value at the time it was archived', async () => {
      const trace = curve();
      const archive = await load(m, changed);
      const [file] = buildCsvFiles(
        [plotOf(trace, m)],
        new Map([['p1', new Map([['t1', archive]])]])
      );
      const rows = file.csv.trim().split('\n').slice(1);
      expect(rows.map((r) => r.split(',')[2])).toEqual(
        [HELD_AT, t1, t1 + 10 * S, t1 + 20 * S].map((ms) => new Date(ms).toISOString())
      );
      expect(rows[0]).toBe(`${PV},${HELD_AT * 1e6},${new Date(HELD_AT).toISOString()},10`);
    });
  });

  describe('5. breakOnGaps', () => {
    const gappy = curve({ lineType: 'direct', breakOnGaps: true });

    it('a window with no sample stays blank: no held line, no extension', async () => {
      const archive = await load(m, silent);
      expect(traceLineData(gappy, archive, undefined, undefined)).toEqual([]);
      expect(traceSamples(gappy, archive, undefined, undefined)).toEqual([]);
      const option = optionFor(gappy, m, archive);
      expect(points(option, 't1')).toEqual([]);
      expect(extension(option)).toBeUndefined();
      expect(tooltipAt(option, NOW - 5 * MIN)).toMatch(/: no data$/);
      if (m.mode === 'binned') {
        expect(bandLineData(archive.band, true)).toEqual({ min: [], max: [] });
        expect(points(option, 't1-band-max')).toEqual([]);
      }
    });

    it('stays blank with Live on until a live sample arrives', async () => {
      const trace = { ...gappy, useLive: true };
      const archive = await load(m, silent);
      expect(traceLineData(trace, archive, liveOf([], false), undefined)).toEqual([]);
      const live = liveOf([[NOW - MIN, 43]]);
      expect(traceLineData(trace, archive, live, undefined)).toEqual([[NOW - MIN, 43]]);
    });

    it('leaves the held segment out when the silence before the first sample is a gap', async () => {
      // Two hours of silence before samples ten seconds apart.
      const archive = await load(m, changed);
      const line = traceLineData(gappy, archive, undefined, undefined);
      expect(line).toEqual([
        [t1, 11],
        [t1 + 10 * S, 12],
        [t1 + 20 * S, 13],
      ]);
      expect(traceSamples(gappy, archive, undefined, undefined).map((p) => p.time)).toEqual([
        t1,
        t1 + 10 * S,
        t1 + 20 * S,
      ]);
      if (m.mode === 'binned') {
        expect(bandLineData(archive.band, true).min.map((p) => p[0])).toEqual(
          line.map((p) => p[0])
        );
      }
    });

    it('keeps the held segment when the first sample follows within the threshold', async () => {
      // On the recorder's ten-second grid, across the window start.
      const grid: Change[] = [-5, 5, 15, 25, 35].map((s, i) => [from + s * S, 20 + i]);
      const archive = await load(m, grid);
      const line = traceLineData(gappy, archive, undefined, undefined);
      expect(line.map((p) => p[1])).toEqual([20, 21, 22, 23, 24]);
      expect(line[0][0]).toBe(from);
      expect(heldFrom(line[0])).toBe(from - 5 * S);
      // The last sample is far from the window end: no extension after a stale tail.
      expect(extensionAnchor(gappy, line, archive, undefined)).toBeUndefined();
    });

    it('a Step curve holds: the switch does nothing on it', async () => {
      const step = curve({ lineType: 'step', breakOnGaps: true });
      expect(breaksOnGaps(step)).toBe(false);
      const archive = await load(m, silent);
      expect(traceLineData(step, archive, undefined, undefined)).toEqual([[from, 42.5]]);
      expect(extension(optionFor(step, m, archive))).toEqual([
        [from, 42.5],
        [NOW, 42.5],
      ]);
    });
  });
});
