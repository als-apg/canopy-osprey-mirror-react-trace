// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  STATE_OUT_DEBOUNCE_MS,
  traceRecordReport,
  useTraceStateOut,
  type StateOutPlot,
  type TraceRecordPage,
} from './stateOut';
import {
  buildInitialPlots,
  openTraceRecordQuery,
  type TraceRecordView,
  type TraceView,
} from './initialPlots';
import { MAX_QUERY_BYTES, parseTraceRecordQuery } from './query';
import { newFormula, newPlot } from './plotConfig';
import { defaultAnnotationColor } from '../annotationTheme';
import type { Annotation } from '../annotations/model';
import {
  automaticPalette,
  colorForIndex,
  DEFAULT_PALETTE_ID,
  getPalette,
  withAutomaticColours,
} from '../palettes';
import { setHostSeries, setupColorMode, type HostSeries } from '../state/colorMode';
import { setColorMode } from '@slaclab/canopy-shell/color-mode';
import type { Plot } from '../types';

const A = 'TEST:DIAG:BPM:01:POSITION:X';
const B = 'TEST:DIAG:BPM:02:POSITION:X';
const C = 'TEST:DIAG:BPM:03:POSITION:X';

function plot(pvs: string[], xAxis: StateOutPlot['xAxis'] = { timeRange: '-1h' }): StateOutPlot {
  return { traces: pvs.map((pvName) => ({ kind: 'pv', pvName })), xAxis };
}

function mount(search: string, plots: StateOutPlot[]) {
  window.history.replaceState(null, '', `/x/y/trace/${search}`);
  return renderHook(({ p }) => useTraceStateOut(p), { initialProps: { p: plots } });
}

let post: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('useTraceStateOut', () => {
  it('posts nothing on mount', () => {
    mount('?embedded=true&theme=dark', [plot([A])]);
    advance(2000);
    expect(post).not.toHaveBeenCalled();
  });

  it('posts once, debounced, after rapid edits', () => {
    const { rerender } = mount('?embedded=true&theme=dark', [plot([A])]);
    rerender({ p: [plot([A, B])] });
    advance(200);
    rerender({ p: [plot([A, B, C])] });
    advance(200);
    rerender({ p: [plot([A, B, C], { timeRange: '-15m' })] });
    advance(STATE_OUT_DEBOUNCE_MS - 1);
    expect(post).not.toHaveBeenCalled();
    advance(1);
    const query = `pv=${A}&pv=${B}&pv=${C}&range=-15m`;
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ type: 'canopy:trace-query', query }, location.origin);
    advance(5000);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('rewrites its own URL in place, keeping theme and embedded', () => {
    const { rerender } = mount('?embedded=true&theme=dark&pv=OLD:PV&range=-1h', [plot([A])]);
    const before = window.history.length;
    rerender({ p: [plot([B])] });
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(window.history.length).toBe(before);
    expect(location.pathname).toBe('/x/y/trace/');
    const params = new URLSearchParams(location.search);
    expect(params.get('embedded')).toBe('true');
    expect(params.get('theme')).toBe('dark');
    expect(params.getAll('pv')).toEqual([B]);
    expect(params.get('range')).toBe('-1h');
  });

  it('keeps the host-bar flag through a state write', () => {
    const { rerender } = mount('?embedded=true&hostbar=1&pv=OLD:PV', [plot([A])]);
    rerender({ p: [plot([B])] });
    advance(STATE_OUT_DEBOUNCE_MS);
    const params = new URLSearchParams(location.search);
    expect(params.get('hostbar')).toBe('1');
    expect(params.getAll('pv')).toEqual([B]);
  });

  it('serializes a custom window', () => {
    const { rerender } = mount('?embedded=true', [plot([A])]);
    rerender({
      p: [
        plot([A], {
          timeRange: 'custom',
          timeFrom: '2026-09-30T10:00',
          timeTo: '2026-09-30T11:30',
        }),
      ],
    });
    advance(STATE_OUT_DEBOUNCE_MS);
    const query = `pv=${A}&range=custom&from=2026-09-30T10:00&to=2026-09-30T11:30`;
    expect(post).toHaveBeenCalledWith({ type: 'canopy:trace-query', query }, location.origin);
    const params = new URLSearchParams(location.search);
    expect(params.get('from')).toBe('2026-09-30T10:00');
    expect(params.get('to')).toBe('2026-09-30T11:30');
  });

  it('serializes an open-ended custom window without `to`', () => {
    const { rerender } = mount('?embedded=true', [plot([A])]);
    rerender({ p: [plot([A], { timeRange: 'custom', timeFrom: '2026-09-30T10:00' })] });
    advance(STATE_OUT_DEBOUNCE_MS);
    const query = `pv=${A}&range=custom&from=2026-09-30T10:00`;
    expect(post).toHaveBeenCalledWith({ type: 'canopy:trace-query', query }, location.origin);
  });

  it('posts a change on the second plot, with its curves', () => {
    const { rerender } = mount('?embedded=true', [plot([A]), plot([B])]);
    rerender({ p: [plot([A]), plot([B, C], { timeRange: '-4h' })] });
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(post).toHaveBeenCalledTimes(1);
    const { query } = post.mock.calls[0][0] as { query: string };
    const params = new URLSearchParams(query);
    expect(params.getAll('pv')).toEqual([A]);
    expect(params.get('range')).toBe('-1h');
    expect(JSON.parse(params.get('plots') ?? '')).toEqual({
      v: 1,
      plots: [{ range: '-4h', pvs: [B, C] }],
    });
    expect(post.mock.calls[0][0]).not.toHaveProperty('live');
  });

  it('posts a formula curve with its expression and inputs, and every change of it', () => {
    const withFormula = (expression: string): StateOutPlot => ({
      traces: [
        { id: 'a', kind: 'pv', pvName: A },
        { id: 'f', kind: 'formula', pvName: '', expression, bindings: { x: 'a' } },
      ],
      xAxis: { timeRange: '-1h' },
    });
    const { rerender } = mount('?embedded=true', [plot([A])]);
    rerender({ p: [withFormula('{x}*2')] });
    advance(STATE_OUT_DEBOUNCE_MS);
    const { query } = post.mock.calls[0][0] as { query: string };
    const { formulas } = JSON.parse(new URLSearchParams(query).get('plots') ?? '');
    expect(formulas).toEqual([
      expect.objectContaining({ plot: 0, expression: '{x}*2', inputs: { x: A } }),
    ]);
    rerender({ p: [withFormula('{x}*3')] });
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not post when the edit returns to the last posted state', () => {
    const { rerender } = mount('?embedded=true', [plot([A])]);
    rerender({ p: [plot([A, B])] });
    advance(100);
    rerender({ p: [plot([A])] });
    advance(STATE_OUT_DEBOUNCE_MS * 2);
    expect(post).not.toHaveBeenCalled();
  });

  it('posts nothing and leaves the URL alone when not embedded', () => {
    const { rerender } = mount('?theme=dark', [plot([A])]);
    rerender({ p: [plot([A, B])] });
    advance(STATE_OUT_DEBOUNCE_MS * 2);
    expect(post).not.toHaveBeenCalled();
    expect(location.search).toBe('?theme=dark');
  });

  it('posts the plot config when an axis changes, and only once', () => {
    const { rerender } = mount('?embedded=true', [plot([A, B])]);
    const logAxis: StateOutPlot = {
      ...plot([A, B]),
      axes: [
        {
          id: 'y-axis-1',
          name: 'Y-Axis 1',
          orientation: 'left',
          autoScale: true,
          logScale: false,
          visible: true,
        },
        {
          id: 'ax-2',
          name: 'Current',
          orientation: 'right',
          autoScale: false,
          min: 0,
          max: 5,
          logScale: true,
          visible: true,
        },
      ],
      traces: [
        { kind: 'pv', pvName: A, axisId: 'y-axis-1' },
        { kind: 'pv', pvName: B, axisId: 'ax-2' },
      ],
    };
    rerender({ p: [logAxis] });
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(post).toHaveBeenCalledTimes(1);
    const { query } = post.mock.calls[0][0] as { query: string };
    const params = new URLSearchParams(query);
    expect(params.getAll('pv')).toEqual([A, B]);
    expect(JSON.parse(params.get('plot') ?? '')).toEqual({
      v: 1,
      axes: [
        {},
        { name: 'Current', orientation: 'right', autoScale: false, min: 0, max: 5, logScale: true },
      ],
      traces: [{}, { axis: 1 }],
    });
    rerender({ p: [{ ...logAxis, traces: logAxis.traces.map((t) => ({ ...t })) }] });
    advance(STATE_OUT_DEBOUNCE_MS * 2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('posts nothing for a plot opened from a query with a plot config', () => {
    const search =
      `?embedded=true&pv=${A}&pv=${B}&range=-1h&plot=` +
      encodeURIComponent(
        JSON.stringify({
          v: 1,
          axes: [{}, { logScale: true, autoScale: false, min: 1, max: 100 }],
          traces: [{ color: '#123456' }, { axis: 1 }],
        })
      );
    const plots = buildInitialPlots(search);
    const { rerender } = mount(search, plots);
    rerender({ p: plots.map((p) => ({ ...p })) });
    advance(STATE_OUT_DEBOUNCE_MS * 2);
    expect(post).not.toHaveBeenCalled();
  });

  it('posts when only a display option changes', () => {
    const { rerender } = mount('?embedded=true', [plot([A])]);
    rerender({ p: [{ ...plot([A]), showLegend: false }] });
    advance(STATE_OUT_DEBOUNCE_MS);
    const query = `pv=${A}&range=-1h&plot={%22v%22:1,%22showLegend%22:false}`;
    expect(post).toHaveBeenCalledWith({ type: 'canopy:trace-query', query }, location.origin);
  });
});

const NOW = 1_790_000_000_000;
const zoom = { fromNs: (NOW - 600_000) * 1e6, toNs: NOW * 1e6 };

function note(i: number, over: Partial<Annotation> = {}): Annotation {
  return {
    id: `annotation-${i}`,
    kind: 'note',
    points: [{ t: NOW + i, v: i }],
    axisId: 'y-axis-1',
    color: defaultAnnotationColor(0),
    width: 0.75,
    text: `note ${i}`,
    ...over,
  };
}

/** Two plots in a grid, a live curve and a formula on the second, as a record holds them. */
function recordView(over: Partial<Plot> = {}): TraceRecordView {
  const first: Plot = { ...buildInitialPlots(`?pv=${A}&pv=${B}&range=-1h`)[0], ...over };
  const empty = newPlot('plot-9', 1);
  const axisId = empty.axes[0].id;
  const curve = { ...first.traces[0], id: 'c', pvName: C, axisId };
  const formula = {
    ...newFormula('f', axisId, '#123456'),
    expression: '{x}+1',
    bindings: { x: 'c' },
  };
  const second: Plot = {
    ...empty,
    xAxis: { timeRange: 'custom', timeFrom: '2026-09-30T10:00', timeTo: '2026-09-30T11:00' },
    autoScroll: false,
    traces: [curve, formula],
    annotations: [note(7, { axisId, traceId: 'c' })],
  };
  return {
    plots: [first, second],
    viewMode: 'grid',
    activePlotId: 'plot-9',
    viewWindowByPlot: new Map([['plot-9', zoom]]),
    annotationsHidden: new Set(['plot-9']),
    recordedColors: [],
    automatic: automaticPalette(),
  };
}

const DEFAULT_PAGE = {
  viewMode: 'tabs' as const,
  activePlotId: 'plot-1',
  viewWindowByPlot: new Map(),
  annotationsHidden: new Set<string>(),
};

function report(view: TraceView, record: TraceRecordView, recorded = false) {
  return traceRecordReport(view.plots, { ...view, record, recorded });
}

/** `view` with its second plot changed. */
function withSecond<V extends TraceView>(view: V, over: Partial<Plot>): V {
  return { ...view, plots: [view.plots[0], { ...view.plots[1], ...over }] };
}

const bytes = (s: string) => new TextEncoder().encode(s).length;
const keepOf = (query: string) => [...parseTraceRecordQuery(query).keep];

describe('the report of a page opened from a record', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('writes the whole state, and it comes back', () => {
    const view = recordView();
    const { query, lost, live, linkable } = report(view, view);
    expect(lost).toEqual([]);
    expect(live).toBe(true);
    expect(linkable).toBe(false);
    const params = new URLSearchParams(query);
    expect(params.get('view')).toBe('grid');
    expect(params.get('active')).toBe('1');
    expect(params.get('dhide')).toBe('1');
    expect(params.getAll('win')).toEqual([
      `1,${new Date(NOW - 600_000).toISOString()},${new Date(NOW).toISOString()}`.replaceAll(
        '.000Z',
        'Z'
      ),
    ]);
    expect(JSON.parse(params.get('plot') ?? '')).toMatchObject({
      showLegend: true,
      showStats: false,
      axes: [{ autoScale: true, logScale: false }],
    });
    const [entry] = JSON.parse(params.get('plots') ?? '').plots;
    expect(entry.from).toBe(new Date('2026-09-30T10:00').toISOString().replace('.000Z', 'Z'));

    const back = openTraceRecordQuery(query, view);
    expect(back).toMatchObject({ viewMode: 'grid', activePlotId: 'plot-9' });
    expect(back.viewWindowByPlot).toEqual(view.viewWindowByPlot);
    expect(back.annotationsHidden).toEqual(view.annotationsHidden);
    expect(back.plots.map((p) => p.traces.map((t) => t.pvName || t.expression))).toEqual([
      [A, B],
      [C, '{x}+1'],
    ]);
    expect(report(back, view).query).toBe(query);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a missing key has its default, never the value of the record', () => {
    const record = recordView({ title: 'Mine', showCrosshair: false });
    const view = openTraceRecordQuery(`pv=${C}`, record);
    expect(view.plots).toHaveLength(1);
    expect(view.plots[0]).toMatchObject({
      title: 'Plot 1',
      showCrosshair: true,
      xAxis: { timeRange: '-1h' },
      autoScroll: true,
    });
    expect(view.plots[0].traces.map((t) => t.pvName)).toEqual([C]);
    expect(view).toMatchObject({ viewMode: 'tabs', activePlotId: 'plot-1' });
    expect(view.viewWindowByPlot.size).toBe(0);
    expect(view.annotationsHidden.size).toBe(0);
  });

  it('a key that names a plot the query does not have is ignored, with a warning', () => {
    const record = recordView();
    const window = `${new Date(NOW).toISOString()},${new Date(NOW + 1000).toISOString()}`;
    const view = openTraceRecordQuery(`pv=${C}&active=1&dhide=1&win=1,${window}`, record);
    expect(view.activePlotId).toBe('plot-1');
    expect(view.viewWindowByPlot.size + view.annotationsHidden.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a new curve never takes the id of a curve that only the record has', () => {
    const record = recordView({ traces: [], annotations: [note(1, { traceId: 'trace-1' })] });
    const { query } = report(record, record, true);
    const [plot] = openTraceRecordQuery(`pv=${C}&${query}`, record).plots;
    expect(plot.annotations?.[0].traceId).toBe('trace-1');
    expect(plot.traces.map((t) => t.pvName)).toEqual([C]);
    expect(plot.traces[0].id).not.toBe('trace-1');
  });

  it('a range given without its window shows that range, and follows', () => {
    const base = recordView();
    const zoomed = {
      ...base,
      plots: [{ ...base.plots[0], autoScroll: false }, base.plots[1]],
      viewWindowByPlot: new Map([['plot-1', zoom]]),
    };
    const { query } = report(zoomed, zoomed);
    expect(query).toContain('win=0,');
    const next = query.replace('range=-1h', 'range=-2h').replace(/&win=[^&]*/, '');
    const { plots, viewWindowByPlot } = openTraceRecordQuery(next, zoomed);
    expect(viewWindowByPlot.size).toBe(0);
    expect(plots[0]).toMatchObject({ xAxis: { timeRange: '-2h' }, autoScroll: true });
  });

  it('takes from the record what no key states, and tells of a change of it', () => {
    const view = recordView({ backgroundColor: '#ffeedd', autoScroll: false });
    view.plots[0].traces[0].breakOnGaps = true;
    view.plots[0].traces[1].liveRetentionMs = 5000;
    const { query, lost } = report(view, view);
    expect(lost).toEqual([]);
    const [back] = openTraceRecordQuery(query, view).plots;
    expect(back).toMatchObject({ backgroundColor: '#ffeedd', autoScroll: false });
    expect(back.traces[0].breakOnGaps).toBe(true);
    expect(back.traces[1].liveRetentionMs).toBe(5000);

    const [first, second] = view.plots;
    const edited = { ...view, plots: [{ ...first, backgroundColor: '#000000' }, second] };
    expect(report(edited, view).lost).toEqual(['plot settings']);
    const running = { ...view, plots: [{ ...first, autoScroll: true }, second] };
    expect(report(running, view).lost).toEqual(['the paused time axis']);
  });

  it('leaves to the record what does not fit, and still carries an edit elsewhere', () => {
    const annotations = Array.from({ length: 60 }, (_, i) => note(i, { text: 'x'.repeat(60) }));
    const record = recordView({ annotations });
    const same = report(record, record);
    expect(bytes(same.query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(keepOf(same.query)).toEqual(['plot']);
    expect(same.lost).toEqual([]);
    expect(openTraceRecordQuery(same.query, record).plots[0].annotations).toEqual(annotations);

    const curve = { ...record.plots[1].traces[0], id: 'new', pvName: 'TEST:NEW' };
    const added = withSecond(record, { traces: [...record.plots[1].traces, curve] });
    const { query, lost } = report(added, record);
    expect(lost).toEqual([]);
    expect(keepOf(query)).toEqual(['plot']);
    expect(openTraceRecordQuery(query, record).plots[1].traces.map((t) => t.pvName)).toEqual([
      C,
      '',
      'TEST:NEW',
    ]);
  });

  it('a pan does not touch what is left to the record', () => {
    const base = recordView();
    const axisId = base.plots[1].axes[0].id;
    const annotations = Array.from({ length: 60 }, (_, i) =>
      note(i, { axisId, text: 'x'.repeat(60) })
    );
    const record = withSecond(base, { annotations });
    const panned = {
      ...record,
      viewWindowByPlot: new Map([['plot-9', { fromNs: zoom.fromNs - 1e9, toNs: zoom.toNs }]]),
    };
    const { query, lost } = report(panned, record);
    expect(keepOf(query)).toEqual(['plots']);
    expect(lost).toEqual([]);
    const back = openTraceRecordQuery(query, record);
    expect(back.plots[1]).toMatchObject({ id: 'plot-9', annotations });
    expect(back.viewWindowByPlot).toEqual(panned.viewWindowByPlot);
  });

  it('leaves to the record what no query can write', () => {
    const annotations = Array.from({ length: 65 }, (_, i) => note(i, { text: '' }));
    for (const over of [
      { annotations },
      { title: 'T'.repeat(201) },
      // Attached to a curve that only the record has.
      { annotations: [note(1, { traceId: 'recorded-1' })] },
    ]) {
      const record = recordView(over);
      const { query, lost } = report(record, record);
      expect(keepOf(query)).toEqual(['plot']);
      expect(lost).toEqual([]);
      expect(openTraceRecordQuery(query, record).plots[0]).toMatchObject(over);
    }
  });

  it('keeps a drawing of the first plot on its formula curve', () => {
    const formula = { ...newFormula('f0', 'y-axis-1', '#123456'), expression: '{x}*2' };
    const base = recordView();
    const [first, second] = base.plots;
    const traces = [...first.traces, { ...formula, bindings: { x: first.traces[1].id } }];
    const annotations = [note(1, { traceId: 'f0' })];
    const record = { ...base, plots: [{ ...first, traces, annotations }, second] };
    const edited = withSecond(record, { title: 'Other' });
    const { query, lost } = report(edited, record);
    expect(lost).toEqual([]);
    const [back] = openTraceRecordQuery(query, record).plots;
    const tied = back.traces.find((t) => t.id === back.annotations?.[0].traceId);
    expect(tied?.expression).toBe('{x}*2');
    expect(back.traces.find((t) => t.id === tied?.bindings?.x)?.pvName).toBe(B);
  });

  it('a drawing on a formula of another plot leaves the plots to the record, until an edit', () => {
    const base = recordView();
    const [, { axes }] = base.plots;
    const record = withSecond(base, {
      annotations: [note(1, { axisId: axes[0].id, traceId: 'f' })],
    });
    const { query, lost } = report(record, record);
    expect(keepOf(query)).toEqual(['plots']);
    expect(lost).toEqual([]);
    expect(openTraceRecordQuery(query, record).plots[1].annotations?.[0].traceId).toBe('f');
    expect(report(withSecond(record, { title: 'Other' }), record).lost).toEqual([
      'the curve a drawing is attached to',
    ]);
  });

  describe('a live curve beside recorded ones', () => {
    const DEF = getPalette(DEFAULT_PALETTE_ID).colors;
    /** A recorded view: the recorded curves have the first two colours of the first plot. */
    const recordedView = (over: Partial<Plot> = {}): TraceRecordView => {
      const base = recordView({ ...over, traces: [] });
      const [first, second] = base.plots;
      const plots = [first, { ...second, traces: [], annotations: undefined }];
      return { ...base, plots, recordedColors: [[DEF[0], DEF[1]], [DEF[0]]] };
    };
    const [curve] = buildInitialPlots(`?pv=${A}&range=-1h`)[0].traces;
    const live = (pvName: string, color: string, over = {}) => ({
      ...curve,
      id: `live-${pvName}`,
      pvName,
      color,
      ...over,
    });
    const withFirst = (view: TraceRecordView, over: Partial<Plot>) => ({
      ...view,
      plots: [{ ...view.plots[0], ...over }, view.plots[1]],
    });
    const lookOf = (view: TraceView, index = 0) =>
      view.plots[index].traces.map((t) => [t.pvName || t.expression, t.color]);

    it('states no colour, so a view that needs the record still leaves its settings to it', () => {
      const drawings = [
        [note(1, { traceId: 'recorded-1' })],
        Array.from({ length: 60 }, (_, i) => note(i, { text: 'x'.repeat(60) })),
      ];
      for (const annotations of drawings) {
        const record = recordedView({ annotations });
        const view = withFirst(record, { traces: [live(A, DEF[2]), live(B, DEF[3])] });
        const { query, lost } = report(view, record, true);
        expect(lost).toEqual([]);
        expect(keepOf(query)).toEqual(['plot']);
        const back = openTraceRecordQuery(query, record);
        expect(lookOf(back)).toEqual(lookOf(view));
        expect(back.plots[0].annotations).toEqual(annotations);
      }
    });

    it('gets a colour of its own from a query with one more, on every plot', () => {
      const record = recordedView();
      const view = withSecond(withFirst(record, { traces: [live(A, DEF[2])] }), {
        traces: [live(A, DEF[1])],
      });
      const { query } = report(view, record, true);
      expect(query).not.toContain('%22color%22');
      const more = query
        .replace('&range=', `&pv=${B}&range=`)
        .replace(`%22pvs%22:[%22${A}%22]`, `%22pvs%22:[%22${A}%22,%22${C}%22]`);
      const back = openTraceRecordQuery(more, record);
      expect(lookOf(back)).toEqual([
        [A, DEF[2]],
        [B, DEF[3]],
      ]);
      expect(lookOf(back, 1)).toEqual([
        [A, DEF[1]],
        [C, DEF[2]],
      ]);
    });

    it('states its colour where it is not the one it would get', () => {
      const record = recordedView();
      const formula = { ...newFormula('f0', curve.axisId, DEF[2]), expression: '1' };
      // Added after another one that is gone; picked; a recorded curve's; a formula; free.
      const traces = [
        live('X1', DEF[5]),
        live('X2', '#123456'),
        live('X3', DEF[0]),
        live('X4', DEF[3]),
        formula,
      ];
      const view = withFirst(record, { traces });
      const { query, lost } = report(view, record, true);
      expect(lost).toEqual([]);
      const looks = parseTraceRecordQuery(query).plot?.traces?.map((t) => t.color);
      expect(looks).toEqual([DEF[5], '#123456', DEF[0], DEF[3]]);
      expect(lookOf(openTraceRecordQuery(query, record))).toEqual(lookOf(view));
    });

    it('comes back the same on a plot that states its palette', () => {
      const { colors } = getPalette('viridis');
      const record = recordedView({ palette: 'viridis' });
      const view = withFirst(record, { traces: [live(A, colors[0]), live(B, colors[4])] });
      const { query, lost } = report(view, record, true);
      expect(lost).toEqual([]);
      expect(parseTraceRecordQuery(query).plot?.traces).toEqual([{}, { color: colors[4] }]);
      expect(lookOf(openTraceRecordQuery(query, record))).toEqual(lookOf(view));
    });

    describe('after the theme of the host changed', () => {
      const SERIES: HostSeries = {
        light: ['#101010', '#202020', '#303030', '#404040', '#505050', '#606060'],
        dark: ['#a1a1a1', '#b2b2b2', '#c3c3c3', '#d4d4d4', '#e5e5e5', '#f6f6f6'],
      };
      const OTHER: HostSeries = {
        light: ['#111111', '#212121', '#313131', '#414141', '#515151', '#616161'],
        dark: ['#aa1111', '#bb2222', '#cc3333', '#dd4444', '#ee5555', '#ff6666'],
      };
      afterEach(() => {
        setHostSeries(null);
        window.localStorage.clear();
        setupColorMode();
      });

      const changes: [string, () => void, () => void][] = [
        [
          'the colour mode',
          () => (setHostSeries(SERIES), setColorMode('dark')),
          () => setColorMode('light'),
        ],
        ['the series colours arrive', () => {}, () => setHostSeries(SERIES)],
        ['the series colours', () => setHostSeries(SERIES), () => setHostSeries(OTHER)],
      ];
      it.each(changes)('leaves to the record what it did before: %s', (_, before, after) => {
        before();
        const from = automaticPalette();
        // In both plots a recorded curve has the first colour; the live ones have the next.
        const at = (i: number) => colorForIndex(from, i);
        const base = recordedView();
        const formula = { ...newFormula('f0', curve.axisId, at(3)), expression: '1' };
        const inSecond = {
          traces: [live(C, at(1), { axisId: base.plots[1].axes[0].id })],
          // On a curve that only the record has, so no query can write either plot.
          annotations: [note(8, { axisId: base.plots[1].axes[0].id, traceId: 'recorded-2' })],
        };
        const annotations = [note(1, { traceId: 'recorded-1' })];
        const record: TraceRecordView = {
          ...withSecond(
            withFirst(base, { traces: [live(A, at(1)), live(B, at(2)), formula], annotations }),
            inSecond
          ),
          recordedColors: [[at(0)], [at(0)]],
          automatic: from,
        };
        expect(keepOf(report(record, record, true).query)).toEqual(['plot', 'plots']);

        after();
        const to = automaticPalette();
        // What the page does with its curves.
        const plots = record.plots.map((p, i) =>
          withAutomaticColours(p, to, from, record.recordedColors[i])
        );
        expect(plots[0].traces[0].color).not.toBe(at(1));
        const { query, lost } = report({ ...record, plots }, record, true);
        expect(lost).toEqual([]);
        expect(keepOf(query)).toEqual(['plot', 'plots']);
      });
    });

    it('comes back beside the live curves and formulas the record has', () => {
      const base = recordedView();
      const formula = { ...newFormula('f0', curve.axisId, DEF[3]), expression: '1' };
      const annotations = [note(1, { traceId: 'recorded-1' })];
      const record = withFirst(base, { traces: [live(A, DEF[2]), formula], annotations });
      const [first] = record.plots;
      const view = withFirst(record, { traces: [...first.traces, live(B, DEF[4])] });
      const { query, lost } = report(view, record, true);
      expect(lost).toEqual([]);
      expect(keepOf(query)).toEqual(['plot']);
      expect(lookOf(openTraceRecordQuery(query, record))).toEqual(lookOf(view));
    });
  });

  it('says what an edit over the limit loses', () => {
    const record = recordView();
    const annotations = Array.from({ length: 60 }, (_, i) => note(i, { text: 'x'.repeat(60) }));
    const [first, second] = record.plots;
    const drawn = { ...record, plots: [{ ...first, annotations }, second] };
    const { query, lost } = report(drawn, record);
    expect(bytes(query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    const kept = parseTraceRecordQuery(query).plot?.drawings?.length ?? 0;
    expect(kept).toBeGreaterThan(0);
    expect(lost).toEqual([`${60 - kept} drawings`]);

    const names = Array.from({ length: 200 }, (_, i) => `pv=TEST:DIAG:BPM:${i}:POSITION:X`);
    const traces = names.flatMap((pv, i) =>
      buildInitialPlots(pv)[0].traces.map((t) => ({
        ...t,
        id: `t-${i}`,
        color: colorForIndex(getPalette(DEFAULT_PALETTE_ID), i),
      }))
    );
    const many = report({ ...record, plots: [{ ...first, traces }, second] }, record);
    expect(bytes(many.query)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(keepOf(many.query)).toEqual(['plot', 'plots']);
    const pvs = parseTraceRecordQuery(many.query).pvs.length;
    expect(many.lost).toEqual([`${200 - pvs} live curves`]);
  });

  it('reads back every curve it names, however close to the limit it is', () => {
    const base = recordView({ traces: [] });
    const [first, second] = base.plots;
    const curve = second.traces[0];
    for (let length = 6; length <= 55; length++) {
      const traces = Array.from({ length: 400 }, (_, i) => ({
        ...curve,
        id: `t-${i}`,
        axisId: first.axes[0].id,
        pvName: `T:${String(i).padStart(length, 'x')}`,
      }));
      const many = { ...base, plots: [{ ...first, traces }, second] };
      const { query, lost } = report(many, base);
      const written = new URLSearchParams(query).getAll('pv').length;
      expect(written).toBeGreaterThan(0);
      expect(openTraceRecordQuery(query, base).plots[0].traces).toHaveLength(written);
      expect(lost).toEqual([`${400 - written} live curves`]);
    }
  });

  it('keeps the axes of the record by their ids, which its curves name', () => {
    const base = recordView();
    const [first, second] = base.plots;
    const more = { ...first.axes[0], id: 'plot-1-axis-3', name: 'Second' };
    const record = { ...base, plots: [{ ...first, axes: [first.axes[0], more] }, second] };
    const ids = (view: TraceView) => view.plots.map((p) => p.axes.map((a) => a.id));
    const { query, lost } = report(record, record, true);
    expect(new URLSearchParams(query).has('plot')).toBe(true);
    expect(ids(openTraceRecordQuery(query, record))).toEqual(ids(record));
    expect(lost).toEqual([]);
    // A plot the query says nothing of, and one with an axis more.
    expect(ids(openTraceRecordQuery(`pv=${A}`, record))).toEqual([['y-axis-1']]);
    const axes = [...record.plots[0].axes, { ...more, id: 'new', name: 'Third' }];
    const wider = { ...record, plots: [{ ...record.plots[0], axes }, second] };
    const back = openTraceRecordQuery(report(wider, record, true).query, record);
    expect(ids(back)[0]).toEqual(['y-axis-1', 'plot-1-axis-3', 'plot-1-axis-3-2']);
  });

  it('tells when a reload draws the recorded curves in another plot or on another axis', () => {
    const base = recordView();
    const [first, second] = base.plots;
    const more = { ...first.axes[0], id: 'other', name: 'Second' };
    const record = { ...base, plots: [{ ...first, axes: [first.axes[0], more] }, second] };
    const moved = ['the place of the recorded curves'];
    const lost = (plots: Plot[], recorded = true) =>
      report({ ...record, plots }, record, recorded).lost;
    // The first plot is closed, or the second one is and another plot is added.
    expect(lost([second])).toEqual(moved);
    expect(lost([second], false)).toEqual([]);
    expect(lost([record.plots[0], newPlot('added', 1)])).toEqual(moved);
    expect(lost([{ ...record.plots[0], traces: [], axes: [more] }, second])).toEqual(moved);
    expect(lost([record.plots[0]])).toEqual([]);
    expect(lost([...record.plots, newPlot('added', 2)])).toEqual([]);
  });

  it('is linkable only when an ordinary page shows the same view', () => {
    const plain: TraceRecordView = { ...recordView(), ...DEFAULT_PAGE };
    const view = withSecond(plain, { autoScroll: true, annotations: undefined });
    const { linkable, query } = report(view, view);
    expect(linkable).toBe(true);
    expect(buildInitialPlots(query).map((p) => p.traces.length)).toEqual([2, 2]);
    expect(report(view, view, true).linkable).toBe(false);
    const hidden = { ...view, annotationsHidden: new Set(['plot-1']) };
    const paused = withSecond(view, { autoScroll: false });
    const second = { ...view, activePlotId: 'plot-9' };
    const zoomed = { ...view, viewWindowByPlot: new Map([['plot-1', zoom]]) };
    for (const other of [{ ...view, viewMode: 'grid' as const }, hidden, paused, second, zoomed]) {
      expect(report(other, view).linkable).toBe(false);
    }
  });

  it('has a live curve on any plot, a formula too', () => {
    const view = recordView();
    const none = { ...view, plots: view.plots.map((p) => ({ ...p, traces: [] })) };
    expect(report(none, none, true).live).toBe(false);
    const formula = withSecond(none, { traces: [view.plots[1].traces[1]] });
    expect(report(formula, none, true).live).toBe(true);
  });

  it('is posted with `live`, the opening one too, and again when only `live` changes', () => {
    const view = recordView();
    const none = { ...view, plots: view.plots.map((p) => ({ ...p, traces: [] })) };
    const opened: TraceRecordPage = { ...none, record: none, recorded: true };
    window.history.replaceState(null, '', '/trace/?embedded=true&fromrecord=1');
    const { result, rerender } = renderHook(
      ({ plots, page }: { plots: readonly Plot[]; page?: TraceRecordPage }) =>
        useTraceStateOut(plots, page),
      { initialProps: { plots: none.plots } as { plots: readonly Plot[]; page?: TraceRecordPage } }
    );
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(post).not.toHaveBeenCalled();
    rerender({ plots: none.plots, page: opened });
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toEqual({
      type: 'canopy:trace-query',
      query: result.current?.query,
      live: false,
    });
    expect(new URLSearchParams(location.search).get('fromrecord')).toBe('1');
    rerender({ plots: view.plots, page: opened });
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][0]).toMatchObject({ live: true });
  });

  it('says what a query leaves out once, when it is posted, not on every edit', () => {
    window.history.replaceState(null, '', '/trace/?embedded=true');
    const many = (n: number) =>
      plot(Array.from({ length: n }, (_, i) => `TEST:DIAG:BPM:${i}:POSITION:X`));
    const { rerender } = renderHook(({ p }) => useTraceStateOut(p), {
      initialProps: { p: [plot([A])] },
    });
    for (const n of [200, 201, 202]) {
      rerender({ p: [many(n)] });
      advance(STATE_OUT_DEBOUNCE_MS / 2);
    }
    expect(warn).not.toHaveBeenCalled();
    advance(STATE_OUT_DEBOUNCE_MS);
    expect(post).toHaveBeenCalledTimes(1);
    const texts = (warn.mock.calls as unknown[][]).map(([text]) => String(text));
    expect(texts.filter((text) => text.includes('PVs.'))).toEqual([
      expect.stringContaining('of 202 PVs.'),
    ]);
  });
});
