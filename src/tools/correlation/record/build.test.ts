// @vitest-environment jsdom
// Correlation's part of a record, built from the table on screen: whole rows
// with one X and one time for all Ys, the fit and the statistics of all rows,
// and the lists beside them. The last tests capture from the mounted page,
// where the record and the picture must be of one table.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import type {
  FormulaEngineSubscribeOptions,
  FormulaSpec,
  HareConnectionStatus,
  TableResultDTO,
} from '@slaclab/canopy-client';
import { drawingThemeFor } from '../../../annotationTheme';
import type { RecordedCurve } from '../../../record/recordedCurves';
import type {
  ToolRecordCurve,
  ToolRecordProvenance,
  ToolRecordStatistic,
} from '../../../record/types';
import { DOWN, FakeHare, SCALAR } from '../../shared/fakeHare.test-util';
import { applyCut } from '../export';
import { correlationPlotInput } from '../Plot';
import { plotOption } from '../plotOption';
import {
  defaultCorrelationState,
  normalizeCorrelationState,
  recordedSet,
  type CorrelationState,
} from '../query';
import { pairStats, type FrameLike } from '../stats';
import type { FormulaEngineTableService } from '../useTable';
import { correlationPart, type CorrelationOnScreen, type CorrelationPart } from './build';

// The chart's picture is the text of the first Y's points it was last given.
vi.mock('echarts-for-react', async () => {
  const { Component } = await import('react');
  type Option = { series?: { type: string; data: [number, number][] }[] };
  class MockECharts extends Component<{ option: Option }> {
    drawn = 'nothing';
    instance = {
      getDataURL: () => `data:text/plain,${encodeURIComponent(this.drawn)}`,
      getWidth: () => 640,
      getHeight: () => 400,
      isDisposed: () => false,
      dispatchAction: () => {},
      on: () => {},
      off: () => {},
    };
    getEchartsInstance = () => this.instance;
    // As the real one does: the option is set after the render is committed.
    componentDidMount() {
      this.componentDidUpdate();
    }
    componentDidUpdate() {
      const points = this.props.option.series?.find((s) => s.type === 'scatter')?.data ?? [];
      this.drawn = points.length === 0 ? 'nothing' : points.map(([, y]) => y).join(' ');
    }
    render() {
      return null;
    }
  }
  return { default: MockECharts };
});
vi.mock('../../../hooks/useElogConfig', () => ({ useElogConfig: () => null }));

const { CorrelationApp } = await import('../App');
type CorrelationTool = import('../App').CorrelationTool;

const X = 'SIM:X';
const A = 'SIM:A';
const B = 'SIM:B';
const T = 'SIM:TRIGGER';
const ROOM = 50_000_000;
const T0 = Date.UTC(2026, 11, 21, 16, 10, 0);
const ns = (ms: number) => (T0 + ms) * 1e6;
const at = (ms: number) => new Date(T0 + ms).toISOString();

const UNITS: Record<string, string> = { [X]: 'A', [A]: 'mm', [B]: 'mm' };

type Cells = (number | null)[];

/** A frame of X and `ys` by PV, one row a second. */
function frameOf(x: Cells, ys: Record<string, Cells>, totalRows = x.length): FrameLike {
  const pvs = Object.keys(ys);
  const name = (k: number) => (pvs.length === 1 ? 'y' : `y${k + 1}`);
  return {
    table: {
      tsNs: x.map((_, k) => ns(k * 1000)),
      columns: { x, ...Object.fromEntries(pvs.map((pv, k) => [name(k), ys[pv]])) },
      inputs: {},
      totalRows,
    },
    columnPvs: { x: X, ...Object.fromEntries(pvs.map((pv, k) => [name(k), pv])) },
  };
}

function onScreen(
  frame: FrameLike | null,
  patch: Partial<CorrelationState> = {},
  extra: Partial<CorrelationOnScreen> = {}
): CorrelationOnScreen {
  const ys = frame === null ? [A] : Object.values(frame.columnPvs).slice(1);
  return {
    mode: 'live',
    state: normalizeCorrelationState({ ...defaultCorrelationState(), x: X, ys, ...patch }),
    frame,
    cut: null,
    drawingsHidden: false,
    unitsOf: (pv) => UNITS[pv] ?? '',
    channelInfo: (pv) => ({ connected: true, units: UNITS[pv] ?? null }),
    ...extra,
  };
}

function curve(part: CorrelationPart, id: string): ToolRecordCurve {
  const found = part.curves.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no curve ${id}`);
  return found;
}

function column(part: CorrelationPart, id: string, use: 'x' | 't' | 'y'): Cells {
  const name = curve(part, id).data?.[use];
  if (name === undefined) throw new Error(`${id} has no ${use}`);
  return part.columns[name];
}

/** The two ends of the fit line the plot draws for the only Y. */
function drawnLine({ state, frame, unitsOf }: CorrelationOnScreen): [number, number][] {
  const input = { unitsOf, theme: drawingThemeFor('dark'), width: 0 };
  const series = plotOption(correlationPlotInput(state, frame, input)).series;
  const line = [series].flat().find((s) => s?.type === 'line');
  return line?.data as [number, number][];
}

describe('a table with several Ys', () => {
  const frame = frameOf([1, 2, 3, 4], { [A]: [2, 4, null, 8], [B]: [5, 5, 4, 4] }, 9);

  it('is one curve for each Y, which share the X and the time', () => {
    const part = correlationPart(onScreen(frame), ROOM);
    expect(part.curves.map((c) => c.id)).toEqual([A, B]);
    const [a, b] = part.curves;
    expect([a.data?.x, a.data?.t]).toEqual([b.data?.x, b.data?.t]);
    expect(Object.keys(part.columns)).toHaveLength(4);
    expect(column(part, A, 'x')).toEqual([1, 2, 3, 4]);
    expect(column(part, A, 't')).toEqual([0, 1000, 2000, 3000].map((ms) => T0 + ms));
    expect(column(part, A, 'y')).toEqual([2, 4, null, 8]);
    expect(column(part, B, 'y')).toEqual([5, 5, 4, 4]);
    expect(a).toMatchObject({
      role: 'curve',
      channel: A,
      xChannel: { name: X, units: 'A' },
      units: 'mm',
      time: { from: at(0), to: at(3000) },
      counts: { source: 9, drawn: 4, kept: 4 },
      recorded: null,
    });
    expect(part.truncated).toBeNull();
  });

  it('lists the X as axis and the trigger, each with its unit where it is known', () => {
    const channelInfo = (pv: string) => ({ connected: pv !== T, units: UNITS[pv] ?? null });
    const trigger = { mode: 'pv', pv: T } as const;
    const part = correlationPart(onScreen(frame, { trigger }, { channelInfo }), ROOM);
    expect(part.channels).toEqual([
      { name: X, role: 'axis', connected: true, units: 'A' },
      { name: T, role: 'trigger', connected: false, units: null },
      { name: A, role: 'curve', connected: true, units: 'mm' },
      { name: B, role: 'curve', connected: true, units: 'mm' },
    ]);
  });

  it('draws each curve in its colour and marker, under its pinned label', () => {
    const patch: Partial<CorrelationState> = {
      labels: { [A]: 'before' },
      colors: { [A]: '#123456' },
      markers: { [A]: { shape: 'diamond' } },
    };
    const part = correlationPart(onScreen(frame, patch), ROOM);
    expect(curve(part, A)).toMatchObject({
      label: 'before',
      look: { color: '#123456', shape: 'diamond', size: 5, opacity: 0.8 },
    });
    expect(curve(part, B)).toMatchObject({ label: B, look: { shape: 'circle' } });
  });

  it('lists a hidden Y without data or fit, and its statistics while they are shown', () => {
    const part = correlationPart(onScreen(frame, { hidden: { [A]: true }, readout: true }), ROOM);
    expect(curve(part, A)).toMatchObject({ data: null, time: null, counts: { drawn: 0, kept: 0 } });
    expect(curve(part, B).data).not.toBeNull();
    expect(part.fits.map((f) => f.curve)).toEqual([B]);
    expect(part.statistics.some((s) => s.curve === A)).toBe(true);
    expect(part.summary).toContain(`Hidden: ${A}`);
  });

  it('keeps the rows of every Y in the density view, as the scatter does', () => {
    const scatter = correlationPart(onScreen(frame), ROOM);
    const density = correlationPart(onScreen(frame, { view: 'density', dy: B }), ROOM);
    expect(density.columns).toEqual(scatter.columns);
    expect(density.curves).toEqual(scatter.curves);
    expect(density.fits).toEqual(scatter.fits);
    expect(density.tool.settings).toMatchObject({ view: 'density', dy: B });
    expect(density.summary).toContain(`Density of ${B}`);
  });
});

describe('a table larger than the budget', () => {
  const N = 10_000;
  const PVS = Array.from({ length: 8 }, (_, k) => `SIM:Y${k + 1}`);
  const OUTLIER = 6_543;
  const MAX = 1_048_576;
  const x = Array.from({ length: N }, (_, k) => 100 + 10 * Math.sin(k / 37));
  const ys = Object.fromEntries(
    PVS.map((pv, n) => [
      pv,
      x.map((v, k) => (n + 1) * v + Math.cos(k * 1.7 + n) + (n === 2 && k === OUTLIER ? 500 : 0)),
    ])
  );
  const frame = frameOf(x, ys, 12_000);
  const shown = onScreen(frame, { n: N, readout: true });
  const part = correlationPart(shown, MAX);

  it('is written within it, with the counts of all rows', () => {
    const bytes = new TextEncoder().encode(JSON.stringify(part)).length;
    expect(bytes).toBeLessThanOrEqual(MAX);
    expect(bytes).toBeGreaterThan(0.95 * MAX);
    const { kept } = curve(part, PVS[0]).counts;
    expect(kept).toBeLessThan(N);
    for (const pv of PVS) {
      expect(curve(part, pv)).toMatchObject({
        counts: { source: 12_000, drawn: N, kept },
        time: { from: at(0), to: at((N - 1) * 1000) },
      });
      expect(column(part, pv, 'y')).toHaveLength(kept);
    }
    expect(part.truncated).toEqual({ maxBytes: MAX, droppedPoints: 8 * (N - kept) });
  });

  it('keeps whole rows, and the one far from its line', () => {
    const rowOf = new Map(frame.table.tsNs.map((t, k) => [t / 1e6, k]));
    const rows = column(part, PVS[2], 't').map((t) => rowOf.get(t!)!);
    expect(rows).toContain(OUTLIER);
    expect(column(part, PVS[2], 'x')).toEqual(rows.map((k) => x[k]));
    expect(column(part, PVS[2], 'y')).toEqual(rows.map((k) => ys[PVS[2]][k]));
  });

  it('has the fit and the statistics of all rows', () => {
    expect(part.fits).toHaveLength(8);
    for (const fit of part.fits) {
      const { slope, intercept, r2 } = pairStats(x, ys[fit.curve]);
      expect(fit).toMatchObject({ slope, intercept, r2, basis: 'capture' });
    }
    const n = part.statistics.filter((s) => s.metric === 'n');
    expect(n.map((s) => s.text)).toEqual(PVS.map(() => String(N)));
  });

  it('is refused where not even its settings fit', () => {
    expect(() => correlationPart(shown, 2_000)).toThrow('This view cannot be logged');
  });
});

describe('the fit', () => {
  it('is worded as an equation', () => {
    const frame = frameOf([1, 2, 3, 4], { [A]: [-1, 1, 3, 5] });
    expect(correlationPart(onScreen(frame), ROOM).fits).toEqual([
      {
        curve: A,
        text: 'y = 2.000 x − 3.000, R² = 1.000',
        slope: 2,
        intercept: -3,
        r2: 1,
        basis: 'capture',
      },
    ]);
  });

  it('is the line of the plot on log axes, and says so', () => {
    const x = [1, 2, 4, 8, -1];
    const frame = frameOf(x, { [A]: [3, 12, 48, 192, 7] });
    const shown = onScreen(frame, { xScale: { log: true }, yScale: { log: true } });
    const part = correlationPart(shown, ROOM);
    const [fit] = part.fits;
    expect(fit.text).toBe('log10(y) = 2.000 log10(x) + 0.4771, R² = 1.000');
    expect(curve(part, A).look.fitLog).toEqual({ x: true, y: true });
    for (const [px, py] of drawnLine(shown)) {
      expect(Math.log10(py)).toBeCloseTo(fit.intercept! + fit.slope! * Math.log10(px), 9);
    }
    // The row the axes cannot show is in the record all the same.
    expect(column(part, A, 'x')).toEqual(x);
  });

  it('keeps the row farthest from it on log axes', () => {
    const x = Array.from({ length: 5000 }, (_, k) => 10 ** ((k % 500) / 250));
    const y = x.map((v, k) => 10 * v ** 2 * (1 + 0.1 * Math.cos(k * 1.7)));
    // Far from the line on the plot; in the values themselves others are farther.
    const row = x.findIndex((v) => v > 10) + 500;
    y[row] = 30;
    const log = { xScale: { log: true }, yScale: { log: true } };
    const part = correlationPart(onScreen(frameOf(x, { [A]: y }), log), 6_000);
    expect(curve(part, A).counts.kept).toBeLessThan(500);
    expect(column(part, A, 't')).toContain(T0 + row * 1000);
  });

  it('is there only while a line is drawn', () => {
    const frame = frameOf([1, 2, 3], { [A]: [1, 2, 3] });
    expect(correlationPart(onScreen(frame, { fit: false }), ROOM).fits).toEqual([]);
    const flat = frameOf([1, 1, 1], { [A]: [1, 2, 3] });
    expect(correlationPart(onScreen(flat), ROOM).fits).toEqual([]);
  });

  it('has no R² for two points', () => {
    const [fit] = correlationPart(onScreen(frameOf([1, 2], { [A]: [3, 5] })), ROOM).fits;
    expect(fit).toMatchObject({ text: 'y = 2.000 x + 1.000', r2: null });
  });
});

describe('the statistics', () => {
  const frame = frameOf([1, 2, 3, 4], { [A]: [2, 4, null, 8] });
  const metrics = [
    { id: 'n', label: 'n', expr: 'n', unit: '', on: true, strip: false },
    { id: 'mean', label: 'mean', expr: 'mean(y)', unit: 'y', on: true, strip: true },
    { id: 'slope', label: 'slope', expr: 'slope(x, y)', unit: 'y/x', on: true, strip: false },
    { id: 'xmean', label: 'X mean', expr: 'mean(x)', unit: 'x', on: true, strip: false },
    { id: 'r', label: 'r', expr: 'corr(x, y)', unit: '', on: false, strip: false },
  ];

  it('are the cells of the table on screen, with their units', () => {
    const part = correlationPart(onScreen(frame, { readout: true, metrics }), ROOM);
    expect(part.statistics.map((s) => [s.metric, s.text])).toEqual([
      ['n', '3'],
      ['mean', '4.667 mm'],
      ['slope', '2.000 mm/A'],
      ['X mean', '2.333 A'],
    ]);
    expect(part.statistics[1]).toMatchObject({ curve: A, basis: 'capture' });
    expect(part.statistics[1].value).toBeCloseTo(14 / 3, 12);
    expect(part.stripCharts).toBe(true);
  });

  it('are left out while they are not shown', () => {
    const part = correlationPart(onScreen(frame, { metrics }), ROOM);
    expect(part.statistics).toEqual([]);
    expect(part.stripCharts).toBe(false);
  });
});

describe('a view without points', () => {
  it('lists its Ys without data before the first table', () => {
    const part = correlationPart(onScreen(null, { readout: true }), ROOM);
    expect(part.curves).toHaveLength(1);
    expect(curve(part, A)).toMatchObject({
      xChannel: { name: X, units: 'A' },
      time: null,
      counts: { source: null, drawn: 0, kept: 0 },
      data: null,
    });
    expect([part.columns, part.fits, part.statistics]).toEqual([{}, [], []]);
  });

  it('has no rows after a Clear, and says what was cleared', () => {
    const full = frameOf([1, 2], { [A]: [3, 4] });
    const cut = ns(1000);
    const part = correlationPart(onScreen(applyCut(full, cut), {}, { cut }), ROOM);
    expect(curve(part, A)).toMatchObject({ data: null, counts: { source: 2, drawn: 0, kept: 0 } });
    expect(part.tool.settings).toMatchObject({ cut });
    expect(part.summary).toContain('Cleared up to 2026-12-21 16:10:01 UTC');
  });

  it('has the rows after a Clear', () => {
    const cut = ns(1000);
    const full = frameOf([1, 2, 3], { [A]: [3, 4, 5] });
    const part = correlationPart(onScreen(applyCut(full, cut), {}, { cut }), ROOM);
    expect(column(part, A, 'y')).toEqual([5]);
    expect(curve(part, A).time).toEqual({ at: at(2000) });
  });

  it('has nothing at all in a blank view', () => {
    const part = correlationPart(onScreen(null, { x: '', ys: [] }), ROOM);
    expect([part.curves, part.channels]).toEqual([[], []]);
  });

  it('lists a disconnected Y without data beside one with data', () => {
    const frame = frameOf([1, 2, 3], { [A]: [1, 2, 3], [B]: [null, null, null] });
    const channelInfo = (pv: string) => ({ connected: pv !== B, units: null });
    const part = correlationPart(onScreen(frame, { readout: true }, { channelInfo }), ROOM);
    expect(curve(part, A).data).not.toBeNull();
    expect(curve(part, B)).toMatchObject({ data: null, time: null, counts: { source: 3 } });
    expect(part.channels).toContainEqual({ name: B, role: 'curve', connected: false, units: null });
    expect(part.fits.map((f) => f.curve)).toEqual([A]);
    const ofB = part.statistics.filter((s) => s.curve === B);
    expect(ofB.map((s) => [s.metric, s.text, s.value]).slice(0, 2)).toEqual([
      ['n', '0', 0],
      ['mean', '–', null],
    ]);
  });
});

describe('a paused view whose roles were edited', () => {
  it('has the table as it is drawn, and the new Y without data', () => {
    const frame = frameOf([1, 2, 3], { [A]: [1, 2, 3] });
    const shown = onScreen(frame, { x: 'SIM:X2', ys: [B] }, { mode: 'paused' });
    const part = correlationPart(shown, ROOM);
    expect(part.mode).toBe('paused');
    expect(part.curves.map((c) => [c.id, c.xChannel?.name, c.data !== null])).toEqual([
      [A, X, true],
      [B, X, false],
    ]);
    expect(part.channels.map((c) => [c.role, c.name])).toEqual([
      ['axis', X],
      ['axis', 'SIM:X2'],
      ['curve', A],
      ['curve', B],
    ]);
  });
});

describe('the summary', () => {
  it('says in words what changes the view', () => {
    const frame = frameOf([1, 2], { [A]: [1, 2] });
    const patch: Partial<CorrelationState> = {
      lookback: '10m',
      n: 5000,
      trigger: { mode: 'pv', pv: T },
      fire: 'rising',
      axes: 'split',
      fade: true,
      xScale: { auto: false, min: 1 },
      yScale: { log: true },
    };
    expect(correlationPart(onScreen(frame, patch), ROOM).summary).toEqual([
      'Lookback: 10m, up to 5000 rows',
      `Trigger: rising edge of ${T}`,
      'A panel for each Y',
      'Fit line for each curve',
      'Older points faded',
      'X range: 1 to auto',
      'Y axis: logarithmic',
    ]);
  });
});

describe('a view that holds recorded curves', () => {
  const FIRST: ToolRecordProvenance = {
    source: '1-entry-41',
    target: null,
    valueSource: 'live',
    capturedAt: at(-60_000),
  };
  const frame = frameOf([1, 2, 3], { [A]: [2, 4, 6] });

  /** The curve of `frame` as an opened record gives it, with the points of a thinned capture. */
  function recorded(patch: Partial<RecordedCurve> = {}): RecordedCurve {
    const { data, ...drawn } = curve(correlationPart(onScreen(frame), ROOM), A);
    expect(data).not.toBeNull();
    return {
      ...drawn,
      label: 'before',
      xChannel: { name: 'SIM:X1', units: 'V' },
      recorded: FIRST,
      counts: { source: 5000, drawn: 4988 },
      columns: { x: [7, 8], t: [T0 - 9000, T0 - 8000], y: [1, 2] },
      ...patch,
    };
  }
  const fit = {
    curve: A,
    text: 'y = 1.500 x + 1.000',
    slope: 1.5,
    intercept: 1,
    r2: 0.9,
    basis: 'capture',
  } as const;
  const statistic: ToolRecordStatistic = {
    curve: A,
    metric: 'n',
    text: '4981',
    value: 4981,
    basis: 'kept',
  };

  it('hands them back with their fit, statistics, counts and own X', () => {
    const old = { curves: [recorded()], fits: [fit], statistics: [statistic] };
    const shown = onScreen(frame, { readout: true }, { mode: 'recorded', recorded: old });
    const part = correlationPart(shown, ROOM);
    expect(curve(part, A)).toMatchObject({
      label: 'before',
      xChannel: { name: 'SIM:X1', units: 'V' },
      recorded: FIRST,
      counts: { source: 5000, drawn: 4988, kept: 2 },
    });
    expect(column(part, A, 'x')).toEqual([7, 8]);
    // The live curve of the same channel has an id of its own, also in its fit and statistics.
    const live = `${A}-2`;
    expect(curve(part, live)).toMatchObject({ recorded: null, xChannel: { name: X } });
    expect(column(part, live, 'x')).toEqual([1, 2, 3]);
    expect(part.fits.map((f) => f.curve)).toEqual([A, live]);
    expect(part.fits[0]).toEqual(fit);
    expect(part.statistics[0]).toEqual(statistic);
    expect(part.statistics[1]).toMatchObject({ curve: live, basis: 'capture' });
    expect(part.channels).toContainEqual({
      name: 'SIM:X1',
      role: 'axis',
      connected: null,
      units: 'V',
    });
  });

  it('says nothing of collecting while there is no live Y', () => {
    const old = { curves: [recorded()], fits: [fit], statistics: [] };
    const patch: Partial<CorrelationState> = { ys: [], view: 'density', dy: recordedSet(A) };
    const part = correlationPart(onScreen(null, patch, { recorded: old }), ROOM);
    expect(part.curves.map((c) => c.id)).toEqual([A]);
    expect(part.summary).toEqual(['Density of before', 'Fit line for each curve']);
  });

  it('shares the budget between both tables, and keeps the first counts', () => {
    const N = 4000;
    const x = Array.from({ length: N }, (_, k) => Math.sin(k));
    const y = x.map((v) => 2 * v);
    const t = x.map((_, k) => T0 - 1e7 + k * 1000);
    const old = { curves: [recorded({ columns: { x, t, y } })], fits: [fit], statistics: [] };
    const part = correlationPart(onScreen(frameOf(x, { [A]: y }), {}, { recorded: old }), 100_000);
    expect(JSON.stringify(part).length).toBeLessThanOrEqual(100_000);
    const [before, live] = part.curves.map((c) => c.counts);
    expect(before).toMatchObject({ source: 5000, drawn: 4988 });
    for (const { kept } of [before, live]) {
      expect(kept).toBeGreaterThan(100);
      expect(kept).toBeLessThan(N);
    }
    expect(part.truncated?.droppedPoints).toBe(2 * N - before.kept - live.kept);
  });

  it("lists a formula curve's inputs as channels", () => {
    const formula = recorded({ channel: null, expression: 'p * q', inputs: { p: A, q: B } });
    const old = { curves: [formula], fits: [], statistics: [] };
    const part = correlationPart(onScreen(null, { ys: [] }, { recorded: old }), ROOM);
    expect(curve(part, A)).toMatchObject({ expression: 'p * q', inputs: { p: A, q: B } });
    expect(part.channels.filter((c) => c.role === 'input')).toEqual([
      { name: A, role: 'input', connected: null, units: null },
      { name: B, role: 'input', connected: null, units: null },
    ]);
  });
});

describe('a capture of the page', () => {
  class Hare extends FakeHare {
    status: HareConnectionStatus = 'connected';
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    window.localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.history.replaceState(null, '', '/');
  });

  const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  async function mount() {
    window.history.replaceState(null, '', `/correlation.html?x=${X}&y=${A}&y=${B}`);
    const hare = new Hare();
    let opts: FormulaEngineSubscribeOptions | undefined;
    const engine: FormulaEngineTableService = {
      status: 'connected',
      connect: () => {},
      dispose: () => {},
      subscribe: (_spec: FormulaSpec, given: FormulaEngineSubscribeOptions) => {
        opts = given;
        return () => {};
      },
    };
    const tools: CorrelationTool[] = [];
    render(
      createElement(CorrelationApp, {
        hare,
        createFormulaEngine: () => engine,
        search: async () => [],
        onTool: (tool) => tools.push(tool),
      })
    );
    act(() =>
      hare.initial([
        [X, 'A', SCALAR],
        [A, 'mm', SCALAR],
        [B, 'mm', DOWN],
      ])
    );
    // Past the wait for the metadata of a Y that is down, and the settling of the spec.
    await settle(4000);
    const post = (y1: number[]) => {
      const { table } = frameOf(
        y1.map((_, k) => k),
        { [A]: y1, [B]: y1.map(() => null) }
      );
      const input = { history: 'ok', status: 'ok', lateAfterFinal: false };
      const inputs = { x: input, y1: input, y2: input } as unknown as TableResultDTO['inputs'];
      act(() => opts!.onResult?.({ kind: 'table', table: { ...table, inputs } } as never));
    };
    return {
      tool: tools[0],
      post,
      async send(y1: number[]) {
        post(y1);
        await settle(500);
      },
    };
  }

  const partOf = async (answer: ReturnType<CorrelationTool['capture']>) => {
    const { part, image } = await answer;
    return { part: part as CorrelationPart, picture: await image.text() };
  };

  it('has the record and the picture of one table, also when the next one comes at once', async () => {
    const { tool, send, post } = await mount();
    await send([1, 2, 3]);
    const answer = tool.capture({ maxBytes: ROOM });
    post([4, 5, 6]);
    const { part, picture } = await partOf(answer);
    expect(column(part, A, 'y')).toEqual([1, 2, 3]);
    expect(picture).toBe('1 2 3');
    expect(part.channels).toEqual([
      { name: X, role: 'axis', connected: true, units: 'A' },
      { name: A, role: 'curve', connected: true, units: 'mm' },
      { name: B, role: 'curve', connected: false, units: 'mm' },
    ]);
    expect(curve(part, B).data).toBeNull();
  });

  it('gives a page without a table and a paused page a picture too', async () => {
    const { tool, send } = await mount();
    const empty = await partOf(tool.capture({ maxBytes: ROOM }));
    expect(empty.picture).toBe('nothing');
    expect(empty.part.curves.map((c) => c.data)).toEqual([null, null]);
    await send([1, 2, 3]);
    act(() => screen.getByRole('button', { name: /^Pause/ }).click());
    await send([4, 5, 6]);
    const { part, picture } = await partOf(tool.capture({ maxBytes: ROOM }));
    expect(part.mode).toBe('paused');
    expect(column(part, A, 'y')).toEqual([1, 2, 3]);
    expect(picture).toBe('1 2 3');
  });

  it('has the rows after Clear and the cut in its settings', async () => {
    const { tool, send } = await mount();
    await send([1, 2, 3]);
    act(() => screen.getByRole('button', { name: /^Clear/ }).click());
    const { part, picture } = await partOf(tool.capture({ maxBytes: ROOM }));
    expect(part.tool.settings).toMatchObject({ cut: ns(2000), drawingsHidden: false });
    expect(curve(part, A)).toMatchObject({ data: null, counts: { drawn: 0 } });
    expect(picture).toBe('nothing');
  });
});
