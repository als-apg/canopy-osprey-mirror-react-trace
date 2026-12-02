// Which axes draw a ruler and where, the curve in focus, and what the layout
// and the hit zones make of them.
import { describe, expect, it } from 'vitest';
import { rulerRangePlot, SHARED_AXIS_ID } from '../test/rulerRanges';
import type { Axis, Plot } from '../types';
import { axisHitZonesOf, hitTestAxis } from './axisHitTest';
import { drawnTraces, effectiveRulers, focusedTrace, rulerSettings } from './effectiveRulers';
import { plotLayout } from './plotOption';

const axis = (id: string, extra: Partial<Axis> = {}): Axis => ({
  id,
  name: id,
  orientation: 'left',
  autoScale: true,
  logScale: false,
  visible: true,
  ...extra,
});
const RIGHT = { orientation: 'right' } as const;

describe('effectiveRulers', () => {
  const axes = [axis('l1'), axis('n1', { showRuler: false }), axis('r1', RIGHT), axis('l2')];
  const ids = (rulers: ReturnType<typeof effectiveRulers>) =>
    rulers.map((r) => [r.axis.id, r.side]);

  it('draws every axis on its own side, except one that hides its ruler', () => {
    const all = [
      ['l1', 'left'],
      ['r1', 'right'],
      ['l2', 'left'],
    ];
    expect(ids(effectiveRulers(axes))).toEqual(all);
    expect(ids(effectiveRulers(axes, {}))).toEqual(all);
    expect(ids(effectiveRulers(axes, { mode: 'all' }))).toEqual(all);
    // The axis in focus means nothing outside focus mode.
    expect(ids(effectiveRulers(axes, { focusAxisId: 'r1' }))).toEqual(all);
  });

  it('in focus mode draws the one axis in focus, on the left', () => {
    expect(ids(effectiveRulers(axes, { mode: 'focus', focusAxisId: 'l2' }))).toEqual([
      ['l2', 'left'],
    ]);
    expect(ids(effectiveRulers(axes, { mode: 'focus', focusAxisId: 'r1' }))).toEqual([
      ['r1', 'left'],
    ]);
  });

  it('in focus mode draws the axis in focus whatever its own ruler setting', () => {
    expect(ids(effectiveRulers(axes, { mode: 'focus', focusAxisId: 'n1' }))).toEqual([
      ['n1', 'left'],
    ]);
  });

  it('in focus mode with nothing in focus keeps the first visible axis', () => {
    expect(ids(effectiveRulers(axes, { mode: 'focus' }))).toEqual([['l1', 'left']]);
    expect(ids(effectiveRulers(axes, { mode: 'focus', focusAxisId: 'gone' }))).toEqual([
      ['l1', 'left'],
    ]);
    expect(effectiveRulers([], { mode: 'focus' })).toEqual([]);
  });
});

describe('the curve in focus', () => {
  const plot = rulerRangePlot();
  const [first, second, third] = plot.traces;
  const hide = (p: Plot, traceId: string): Plot => ({
    ...p,
    traces: p.traces.map((t) => (t.id === traceId ? { ...t, visible: false } : t)),
  });

  it('is the first drawn curve until one is named', () => {
    expect(focusedTrace(plot)?.id).toBe(first.id);
    expect(focusedTrace(plot, null)?.id).toBe(first.id);
    expect(focusedTrace(plot, third.id)?.id).toBe(third.id);
  });

  it('moves to the first drawn curve when its curve is hidden', () => {
    expect(focusedTrace(hide(plot, third.id), third.id)?.id).toBe(first.id);
    // Hiding the first curve while it is in focus: the next drawn one.
    expect(focusedTrace(hide(plot, first.id), first.id)?.id).toBe(second.id);
    expect(focusedTrace(hide(plot, first.id))?.id).toBe(second.id);
  });

  it('moves on when its curve is removed', () => {
    const removed = { ...plot, traces: plot.traces.filter((t) => t.id !== third.id) };
    expect(focusedTrace(removed, third.id)?.id).toBe(first.id);
  });

  it('moves on when its axis is hidden', () => {
    // The fourth curve has an axis of its own (the third shares the first's).
    const fourth = plot.traces[3];
    expect(fourth.axisId).not.toBe(first.axisId);
    const axisHidden = {
      ...plot,
      axes: plot.axes.map((a) => (a.id === fourth.axisId ? { ...a, visible: false } : a)),
    };
    expect(focusedTrace(axisHidden, fourth.id)?.id).toBe(first.id);
    expect(drawnTraces(axisHidden).some((t) => t.id === fourth.id)).toBe(false);
    // The first curve's own axis hidden: the first curve on another axis.
    const firstAxisHidden = {
      ...plot,
      axes: plot.axes.map((a) => (a.id === SHARED_AXIS_ID ? { ...a, visible: false } : a)),
    };
    expect(focusedTrace(firstAxisHidden)?.id).toBe(second.id);
  });

  it('is none when the plot draws nothing', () => {
    expect(focusedTrace({ ...plot, traces: [] }, first.id)).toBeUndefined();
  });

  it('decides the ruler settings only while Rulers is "Focused curve"', () => {
    expect(rulerSettings(plot, third.id)).toEqual({});
    expect(rulerSettings({ ...plot, rulers: 'all' }, third.id)).toEqual({});
    expect(rulerSettings({ ...plot, rulers: 'focus' }, third.id)).toEqual({
      mode: 'focus',
      focusAxisId: third.axisId,
    });
    expect(rulerSettings({ ...plot, rulers: 'focus' })).toEqual({
      mode: 'focus',
      focusAxisId: first.axisId,
    });
  });
});

describe('the layout in focus mode', () => {
  const plot: Plot = { ...rulerRangePlot(), rulers: 'focus' };
  const visibleAxes = plot.axes.filter((a) => a.visible);
  const layoutFor = (traceId: string) => plotLayout(visibleAxes, 0, rulerSettings(plot, traceId));

  it('has axes on both sides to begin with', () => {
    expect(new Set(visibleAxes.map((a) => a.orientation))).toEqual(new Set(['left', 'right']));
  });

  it('draws one ruler, on the left, for every curve in focus', () => {
    for (const trace of plot.traces) {
      const layout = layoutFor(trace.id);
      expect([...layout.sideMap]).toEqual([[trace.axisId, 'left']]);
      expect([...layout.sideIndexMap]).toEqual([[trace.axisId, 0]]);
    }
  });

  it('keeps the grid insets identical whichever curve is in focus', () => {
    const insets = plot.traces.map((trace) => {
      const { gridTop, gridBottom, gridLeft, gridRight } = layoutFor(trace.id);
      return { gridTop, gridBottom, gridLeft, gridRight };
    });
    // The fixture's second axis is on the right: its curve is among them.
    const rightSide = plot.traces.find(
      (t) => visibleAxes.find((a) => a.id === t.axisId)?.orientation === 'right'
    );
    expect(rightSide).toBeDefined();
    for (const inset of insets) expect(inset).toEqual(insets[0]);
    // One left ruler and no right one: the margins of a single-axis plot.
    const single = plotLayout([axis('only')]);
    expect(insets[0].gridLeft).toBe(single.gridLeft);
    expect(insets[0].gridRight).toBe(single.gridRight);
  });

  it('keeps every axis its slot in the option, so each curve keeps its scale', () => {
    const all = plotLayout(visibleAxes);
    expect([...layoutFor(plot.traces[3].id).axisIndexMap]).toEqual([...all.axisIndexMap]);
  });

  it('gives all eleven axes a ruler again without the setting', () => {
    const all = plotLayout(visibleAxes, 0, rulerSettings({ ...plot, rulers: undefined }));
    expect(all.sideMap.size).toBe(visibleAxes.length);
    expect(all).toEqual(plotLayout(visibleAxes));
  });
});

describe('hit zones', () => {
  const axes = [
    axis('l1'),
    axis('r1', { ...RIGHT, logScale: true, autoScale: false }),
    axis('n1', { showRuler: false }),
  ];
  const GRID = { top: 40, bottom: 60, left: 70, right: 20 };

  it('are the rulers on their own sides without the setting', () => {
    expect(axisHitZonesOf(axes, plotLayout(axes))).toEqual([
      { axisId: 'l1', yAxisIndex: 0, logScale: false, autoScale: true, side: 'left', sideIndex: 0 },
      {
        axisId: 'r1',
        yAxisIndex: 1,
        logScale: true,
        autoScale: false,
        side: 'right',
        sideIndex: 0,
      },
    ]);
  });

  it('follow the axis in focus: its band is the left margin, its slot in the option its own', () => {
    const layout = plotLayout(axes, 0, { mode: 'focus', focusAxisId: 'r1' });
    const zones = axisHitZonesOf(axes, layout);
    expect(zones).toEqual([
      { axisId: 'r1', yAxisIndex: 1, logScale: true, autoScale: false, side: 'left', sideIndex: 0 },
    ]);
    const grid = { ...GRID, left: layout.gridLeft, right: layout.gridRight };
    // The left margin presses the axis in focus; the right margin presses nothing.
    expect(hitTestAxis(30, 200, 800, 400, grid, zones)?.axisId).toBe('r1');
    expect(hitTestAxis(795, 200, 800, 400, grid, zones)).toBeNull();
  });

  it('reach an axis that hides its ruler once it is in focus', () => {
    const zones = axisHitZonesOf(axes, plotLayout(axes, 0, { mode: 'focus', focusAxisId: 'n1' }));
    expect(zones.map((z) => z.axisId)).toEqual(['n1']);
  });
});
