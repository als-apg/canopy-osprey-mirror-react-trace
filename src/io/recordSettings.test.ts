// The Data Browser's settings in a record: every plot with the page's own
// state survives the round trip, and a fixed range is the same two instants
// wherever and whenever it is read.

import { afterEach, describe, expect, it } from 'vitest';
import type { Annotation } from '../annotations/model';
import { msToNs, resolveTimeWindow, windowMsToNs } from '../api/time';
import { newFormula, newPlot, newTrace } from '../embed/plotConfig';
import type { Plot } from '../types';
import {
  TRACE_SETTINGS_VERSION,
  readTraceSettings,
  traceSettings,
  type TraceSettings,
  type TraceSettingsSource,
} from './recordSettings';
import { SCHEMA_VERSION } from './serialize';

const NOW = Date.parse('2026-12-01T12:00:00.250Z');

/** Plot `n`, with a PV and a formula over it. */
function plot(n: number, patch: Partial<Plot> = {}): Plot {
  const base = newPlot(`plot-${n}`, n - 1);
  const axisId = base.axes[0].id;
  return {
    ...base,
    traces: [
      newTrace(`trace-${n}`, `PV:${n}`, axisId, '#112233', []),
      {
        ...newFormula(`formula-${n}`, axisId, '#445566'),
        displayName: 'double',
        expression: '{x} * 2',
        bindings: { x: `trace-${n}` },
      },
    ],
    ...patch,
  };
}

function source(plots: Plot[], patch: Partial<TraceSettingsSource> = {}): TraceSettingsSource {
  return {
    theme: 'dark',
    plots,
    activePlotId: plots[0].id,
    viewMode: 'tabs',
    viewWindowByPlot: new Map(),
    annotationsHidden: new Set(),
    axisEndFor: () => NOW,
    ...patch,
  };
}

const stored = (from: TraceSettingsSource): TraceSettings =>
  JSON.parse(JSON.stringify(traceSettings(from))) as TraceSettings;

const custom = (timeFrom: string, timeTo?: string): Plot['xAxis'] => ({
  timeRange: 'custom',
  timeFrom,
  ...(timeTo === undefined ? {} : { timeTo }),
});

/** The instants the page draws for a range. */
const drawnWindow = (xAxis: Plot['xAxis'], nowMs = NOW) => {
  const { window, error } = resolveTimeWindow(xAxis, nowMs);
  expect(error).toBeUndefined();
  return window;
};

describe('the round trip', () => {
  const drawings: Annotation[] = Array.from({ length: 60 }, (_, k) => ({
    id: `annotation-${k}`,
    kind: 'trend',
    points: [
      { t: NOW - 1000 * k, v: k },
      { t: NOW, v: 1 },
    ],
    axisId: 'plot-2-axis-1',
    color: '#ff0000',
    width: 1,
    text: `note ${k} `.repeat(20),
  }));
  const metrics = [
    { id: 'c1', label: 'span', expr: 'max(y) - min(y)', unit: 'y' as const, on: true, strip: true },
  ];
  const zoomed = windowMsToNs({ from: NOW - 40_000, to: NOW - 10_000 });
  const first = plot(1, { showStats: true, metrics });
  const second = plot(2, { autoScroll: false, annotations: drawings });
  const page = source([first, second], {
    activePlotId: 'plot-2',
    viewMode: 'grid',
    viewWindowByPlot: new Map([['plot-2', zoomed]]),
    annotationsHidden: new Set(['plot-2']),
  });

  it('gives back two plots in a grid with a formula, hidden drawings and a zoomed window', () => {
    const state = readTraceSettings(stored(page));
    expect(state.plots).toEqual([first, second]);
    expect(state.theme).toBe('dark');
    expect(state.viewMode).toBe('grid');
    expect(state.activePlotId).toBe('plot-2');
    const [one, two] = [state.plotViews.get('plot-1'), state.plotViews.get('plot-2')];
    expect(two?.moved).toBe(true);
    expect(two?.drawingsHidden).toBe(true);
    expect(two?.window).toEqual(zoomed);
    expect(one?.moved).toBe(false);
    expect(one?.drawingsHidden).toBe(false);
  });

  it('states the same settings when it is stored again', () => {
    const settings = stored(page);
    const { plots, plotViews, ...rest } = readTraceSettings(settings);
    const again = stored(
      source(plots, {
        ...rest,
        viewWindowByPlot: new Map([...plotViews].map(([id, view]) => [id, view.window])),
        annotationsHidden: new Set(['plot-2']),
      })
    );
    expect(again.workspace.plots).toEqual(settings.workspace.plots);
    expect(again.plotViews.map((v) => v.window)).toEqual(settings.plotViews.map((v) => v.window));
  });

  it('states the window of a plot that shows its range', () => {
    const { plotViews } = stored(page);
    expect(plotViews[0]).toEqual({
      window: { from: '2026-12-01T11:00:00.250Z', to: '2026-12-01T12:00:00.250Z' },
      moved: false,
      drawingsHidden: false,
    });
  });

  it('keeps a window below a millisecond a period', () => {
    const at = msToNs(NOW);
    const settings = stored(
      source([first], {
        viewWindowByPlot: new Map([['plot-1', { fromNs: at, toNs: at + 1000 }]]),
      })
    );
    const { window } = settings.plotViews[0];
    expect(Date.parse(window.to) - Date.parse(window.from)).toBe(1);
    expect(readTraceSettings(settings).plotViews.get('plot-1')?.moved).toBe(true);
  });

  it('has a version of its own and the saved file as it is', () => {
    expect(TRACE_SETTINGS_VERSION).toBe(1);
    expect(stored(page).workspace.schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('leaves the plots of the page alone', () => {
    const p = plot(1, { xAxis: custom('2026-11-01T01:30') });
    const before = structuredClone(p);
    traceSettings(source([p]));
    expect(p).toEqual(before);
  });
});

describe('a fixed range', () => {
  const zone = process.env.TZ;
  const inZone = (tz: string, offsetMinutes: number) => {
    process.env.TZ = tz;
    // The zone took effect, in winter.
    expect(new Date(NOW).getTimezoneOffset()).toBe(offsetMinutes);
  };
  const losAngeles = () => inZone('America/Los_Angeles', 480);
  const zurich = () => inZone('Europe/Zurich', -60);

  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('is stored as UTC with seconds and reads back as the same instants in another zone', () => {
    losAngeles();
    const xAxis = custom('2026-09-30T10:00', '2026-09-30T11:30:15');
    const drawn = drawnWindow(xAxis);
    const settings = stored(source([plot(1, { xAxis })]));
    const utc = custom('2026-09-30T17:00:00.000Z', '2026-09-30T18:30:15.000Z');
    expect(settings.workspace.plots[0].xAxis).toEqual(utc);

    zurich();
    const state = readTraceSettings(settings);
    expect(state.plots[0].xAxis).toEqual(utc);
    expect(drawnWindow(state.plots[0].xAxis)).toEqual(drawn);
    expect(state.plotViews.get('plot-1')?.window).toEqual(drawn);
  });

  it('keeps both passes of the hour a clock change repeats apart, also when stored again', () => {
    losAngeles();
    // 01:30:15 by the clock, before and after it is set back.
    const xAxis = custom('2026-11-01T08:30:15.000Z', '2026-11-01T09:30:15.000Z');
    const settings = stored(source([plot(1, { xAxis })]));
    const state = readTraceSettings(settings);
    expect(state.plots[0].xAxis).toEqual(xAxis);
    expect(drawnWindow(state.plots[0].xAxis)).toEqual(
      windowMsToNs({ from: Date.parse(xAxis.timeFrom!), to: Date.parse(xAxis.timeTo!) })
    );
    expect(stored(source(state.plots)).workspace.plots).toEqual(settings.workspace.plots);
  });

  it('typed inside the repeated hour stays on the instants the plot drew', () => {
    losAngeles();
    const xAxis = custom('2026-11-01T01:10', '2026-11-01T01:50');
    const drawn = drawnWindow(xAxis);
    const settings = stored(source([plot(1, { xAxis })]));
    zurich();
    expect(drawnWindow(readTraceSettings(settings).plots[0].xAxis)).toEqual(drawn);
  });

  it('with an open end ends where the axis ended, not at the time it is opened', () => {
    const xAxis = custom('2026-12-01T10:00:00Z');
    const window = { fromNs: msToNs(NOW - 2000), toNs: msToNs(NOW - 1000) };
    for (const viewWindowByPlot of [new Map(), new Map([['plot-1', window]])]) {
      const settings = stored(source([plot(1, { xAxis })], { viewWindowByPlot }));
      const [read] = readTraceSettings(settings).plots;
      expect(drawnWindow(read.xAxis, NOW + 86_400_000)).toEqual(
        windowMsToNs({ from: Date.parse('2026-12-01T10:00:00Z'), to: NOW })
      );
    }
  });

  it('that the page cannot read is still one it cannot read', () => {
    const xAxis = custom('soon');
    const [read] = readTraceSettings(stored(source([plot(1, { xAxis })]))).plots;
    expect(resolveTimeWindow(read.xAxis, NOW).error).toBe(resolveTimeWindow(xAxis, NOW).error);
  });
});

describe('a relative range', () => {
  it('stays relative, without the fixed times of an earlier choice', () => {
    const xAxis = { timeRange: '-1m', timeFrom: '2026-09-30T10:00', timeTo: '2026-09-30T11:00' };
    const settings = stored(source([plot(1, { xAxis })]));
    expect(settings.workspace.plots[0].xAxis).toEqual({ timeRange: '-1m' });
    expect(readTraceSettings(settings).plots[0].xAxis).toEqual({ timeRange: '-1m' });
  });

  it('stays relative under a zoomed window', () => {
    const viewWindowByPlot = new Map([
      ['plot-1', windowMsToNs({ from: NOW - 2000, to: NOW - 1000 })],
    ]);
    const settings = stored(source([plot(1, { autoScroll: false })], { viewWindowByPlot }));
    const state = readTraceSettings(settings);
    expect(state.plots[0].xAxis).toEqual({ timeRange: '-1h' });
    expect(state.plots[0].autoScroll).toBe(false);
    expect(state.plotViews.get('plot-1')?.moved).toBe(true);
  });
});

describe('settings of another form', () => {
  const good = stored(source([plot(1), plot(2)]));
  const view = good.plotViews[0];
  const legacy = { curves: [], 'y-axes': [] };

  it.each<[string, unknown, RegExp]>([
    ['no object', null, /not an object/],
    ['no workspace', { ...good, workspace: undefined }, /workspace/],
    ['a legacy file', { ...good, workspace: legacy }, /workspace has another form/],
    ['no plots', { ...good, workspace: { ...good.workspace, plots: [] } }, /active/],
    ['an unknown arrangement', { ...good, view: 'stack' }, /view/],
    ['a front plot that is not there', { ...good, active: 2 }, /active/],
    ['a plot without a view', { ...good, plotViews: [view] }, /one entry per plot/],
    ['a view that is no object', { ...good, plotViews: [view, null] }, /plotViews\[1\]/],
    [
      'an empty window',
      { ...good, plotViews: [{ ...view, window: { ...view.window, to: view.window.from } }, view] },
      /window is not a period/,
    ],
    [
      'a window without times',
      { ...good, plotViews: [{ ...view, window: { from: 'a', to: 'b' } }, view] },
      /window is not a period/,
    ],
    ['no moved', { ...good, plotViews: [{ ...view, moved: undefined }, view] }, /moved/],
    [
      'no drawingsHidden',
      { ...good, plotViews: [{ ...view, drawingsHidden: 'no' }, view] },
      /drawingsHidden/,
    ],
  ])('%s is refused with a sentence', (_label, settings, message) => {
    expect(() => readTraceSettings(settings)).toThrow(message);
  });

  it('refuses to write a page whose plot in front is not there', () => {
    expect(() => traceSettings(source([plot(1)], { activePlotId: 'gone' }))).toThrow(/in front/);
  });
});
