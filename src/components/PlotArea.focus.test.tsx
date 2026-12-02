// @vitest-environment jsdom
//
// The curve in focus on a mounted plot, with Rulers on "Focused curve": a
// click near a curve asks for it, the zoom box and the pan still work, and the
// auto-scale badge and the axis band follow the axis in focus. In any other
// mode a click in the plot area asks for nothing. Mounts
// SinglePlot over the fake-instance pattern of AxisBadges.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import { AXIS_BADGE_SIZE } from '../tools/trace/plot/AxisBadges';
import { chartStub } from '../test/chartStub';
import type { Axis, Plot, PVTrace } from '../types';
import { SinglePlot } from './PlotArea';
import { plotLayout } from './plotOption';

// 800x400 canvas. Time t (ms) is at x = 70 + t; value v at y = 340 - 3 v, on
// every axis (both run 0..100 over the grid's 300 px).
const { fakeInstance } = vi.hoisted(() => {
  const isX = (f: unknown) => typeof f === 'object' && f !== null && 'xAxisIndex' in f;
  const fakeInstance = {
    getWidth: () => 800,
    getHeight: () => 400,
    getDom: () => ({}),
    isDisposed: () => false,
    getZr: () => ({ setCursorStyle: () => {} }),
    getModel: () => ({
      getComponent: () => ({ axis: { scale: { getExtent: (): [number, number] => [0, 100] } } }),
    }),
    convertToPixel: (f: unknown, v: number) => (isX(f) ? 70 + v : 340 - (v / 100) * 300),
    convertFromPixel: (f: unknown, px: number) => (isX(f) ? px - 70 : ((340 - px) / 300) * 100),
  };
  return { fakeInstance };
});

vi.mock('@slaclab/canopy-charts', async (importOriginal) =>
  (await import('../test/chartStub')).mockCanopyCharts(importOriginal)
);
chartStub.instance = fakeInstance;

const axis = (id: string, extra: Partial<Axis> = {}): Axis => ({
  id,
  name: id,
  orientation: 'left',
  autoScale: false,
  min: 0,
  max: 100,
  logScale: false,
  visible: true,
  ...extra,
});

// A flat curve at `value` from t = 100 to t = 300: pixels (170..370, 340 - 3 value).
const trace = (id: string, axisId: string, value: number): PVTrace => ({
  id,
  pvName: `PV:${id}`,
  displayName: `PV:${id}`,
  color: '#33b1ff',
  visible: true,
  axisId,
  useLive: false,
  useArchive: false,
  lineWidth: 1,
  lineType: 'direct',
  lineStyle: 'solid',
  showSymbol: false,
  symbolShape: 'none',
  symbolSize: 4,
  data: [
    { time: 100, value },
    { time: 300, value },
  ],
});

function makePlot(extra: Partial<Plot> = {}): Plot {
  return {
    id: 'p1',
    title: 'Plot 1',
    // t1 runs along y = 280, t2 along y = 100.
    traces: [trace('t1', 'ax1', 20), trace('t2', 'ax2', 80)],
    axes: [axis('ax1'), axis('ax2', { orientation: 'right' })],
    backgroundColor: 'default',
    showLegend: false,
    showXGridlines: false,
    showYGridlines: false,
    showCrosshair: false,
    gridStyle: 'solid',
    gridOpacity: 1,
    tickFontSize: 11,
    xAxis: { timeRange: '1h' },
    ...extra,
  };
}

function mountPlot(plot: Plot, focusedTraceId?: string) {
  const onUpdateAxis = vi.fn();
  const onFocusTrace = vi.fn();
  const element = (p: Plot, focus?: string) => (
    <SinglePlot
      plot={p}
      archiveResults={new Map()}
      liveResults={new Map()}
      formulaResults={new Map()}
      onUpdateAxis={onUpdateAxis}
      focusedTraceId={focus}
      onFocusTrace={onFocusTrace}
    />
  );
  const { container, rerender } = render(element(plot, focusedTraceId));
  const wrap = container.querySelector('[data-plot-id="p1"]') as HTMLElement;
  const badges = () =>
    [...container.querySelectorAll<HTMLElement>('[data-axis-badge]')].map((b) => ({
      axisId: b.dataset.axisBadge,
      left: b.style.left,
    }));
  return {
    wrap,
    onUpdateAxis,
    onFocusTrace,
    badges,
    refocus: (focus: string, p: Plot = plot) => rerender(element(p, focus)),
  };
}

let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;

function flushFrames() {
  act(() => {
    for (let round = 0; round < 5 && frames.size > 0; round++) {
      const due = [...frames.values()];
      frames = new Map();
      due.forEach((cb) => cb(performance.now()));
    }
  });
}

// jsdom reports a 0,0 bounding rect for the wrapper, so clientX/clientY are
// canvas pixels.
function click(wrap: HTMLElement, x: number, y: number) {
  fireEvent.mouseDown(wrap, { clientX: x, clientY: y, button: 0 });
  fireEvent.mouseUp(window, { clientX: x, clientY: y });
  flushFrames();
}

function drag(wrap: HTMLElement, from: [number, number], to: [number, number]) {
  fireEvent.mouseDown(wrap, { clientX: from[0], clientY: from[1], button: 0 });
  fireEvent.mouseMove(window, { clientX: to[0], clientY: to[1], buttons: 1 });
  flushFrames();
  fireEvent.mouseUp(window, { clientX: to[0], clientY: to[1] });
  flushFrames();
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 1;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a click in the plot area', () => {
  it.each([
    ['unset', {}],
    ['all axes', { rulers: 'all' as const }],
    ['all axes, in pan mode', { rulers: 'all' as const, dragMode: 'pan' as const }],
  ])('moves no focus and writes nothing with rulers %s', (_name, extra) => {
    const { wrap, onFocusTrace, onUpdateAxis } = mountPlot(makePlot(extra));
    // On t2's line, and on t1's.
    click(wrap, 366, 104);
    click(wrap, 270, 277);
    expect(onFocusTrace).not.toHaveBeenCalled();
    expect(onUpdateAxis).not.toHaveBeenCalled();
  });

  it('puts the nearest curve in focus', () => {
    const { wrap, onFocusTrace, onUpdateAxis } = mountPlot(makePlot({ rulers: 'focus' }));
    // A few px off t2's sample at (370, 100).
    click(wrap, 366, 104);
    expect(onFocusTrace).toHaveBeenCalledTimes(1);
    expect(onFocusTrace).toHaveBeenLastCalledWith('t2');
    click(wrap, 174, 275);
    expect(onFocusTrace).toHaveBeenLastCalledWith('t1');
    // A click writes no axis.
    expect(onUpdateAxis).not.toHaveBeenCalled();
  });

  it('on the line between two samples puts that curve in focus', () => {
    const { wrap, onFocusTrace } = mountPlot(makePlot({ rulers: 'focus' }));
    // Both samples of t2 are 100 px away along its line.
    click(wrap, 270, 103);
    expect(onFocusTrace).toHaveBeenLastCalledWith('t2');
    click(wrap, 270, 277);
    expect(onFocusTrace).toHaveBeenLastCalledWith('t1');
    expect(onFocusTrace).toHaveBeenCalledTimes(2);
  });

  it('on the dashed extension past the last sample puts that curve in focus', () => {
    const { wrap, onFocusTrace } = mountPlot(makePlot({ rulers: 'focus' }));
    click(wrap, 600, 102);
    expect(onFocusTrace).toHaveBeenLastCalledWith('t2');
  });

  it('away from every curve changes nothing', () => {
    const { wrap, onFocusTrace } = mountPlot(makePlot({ rulers: 'focus' }));
    click(wrap, 600, 190);
    expect(onFocusTrace).not.toHaveBeenCalled();
  });

  it('skips a hidden curve', () => {
    const plot = makePlot({ rulers: 'focus' });
    plot.traces[1] = { ...plot.traces[1], visible: false };
    const { wrap, onFocusTrace } = mountPlot(plot);
    click(wrap, 366, 104);
    expect(onFocusTrace).not.toHaveBeenCalled();
  });

  it('a zoom box across a curve still zooms, and moves no focus', () => {
    const { wrap, onFocusTrace, onUpdateAxis } = mountPlot(makePlot({ rulers: 'focus' }));
    // A tall, narrow box (thin in x): both Y axes zoom to y 90..250.
    drag(wrap, [300, 90], [303, 250]);
    expect(onFocusTrace).not.toHaveBeenCalled();
    expect(onUpdateAxis.mock.calls.map((c) => c[0]).sort()).toEqual(['ax1', 'ax2']);
    const [, written] = onUpdateAxis.mock.calls[0];
    expect(written.min).toBeCloseTo(30);
    expect(written.max).toBeCloseTo(250 / 3);
  });

  it('a pan still pans, and moves no focus', () => {
    const { wrap, onFocusTrace, onUpdateAxis } = mountPlot(
      makePlot({ rulers: 'focus', dragMode: 'pan' })
    );
    drag(wrap, [300, 100], [300, 160]);
    expect(onFocusTrace).not.toHaveBeenCalled();
    // 60 px of 300 is 20 % of the span: both manual axes shift up by 20.
    expect(onUpdateAxis.mock.calls.map((c) => c[0]).sort()).toEqual(['ax1', 'ax2']);
    expect(onUpdateAxis.mock.calls[0][1]).toEqual({ min: 20, max: 120 });
  });

  it('in pan mode a click near a curve focuses it', () => {
    const { wrap, onFocusTrace } = mountPlot(makePlot({ rulers: 'focus', dragMode: 'pan' }));
    click(wrap, 366, 104);
    expect(onFocusTrace).toHaveBeenLastCalledWith('t2');
  });
});

describe('the axis in focus', () => {
  // The left axis line: the grid's left inset for one left ruler and no rail.
  const LEFT_LINE = `${plotLayout([axis('only')]).gridLeft - AXIS_BADGE_SIZE / 2}px`;

  it('badges both manual axes, each on its side, without the setting', () => {
    const { badges } = mountPlot(makePlot(), 't2');
    expect(badges().map((b) => b.axisId)).toEqual(['ax1', 'ax2']);
    expect(badges()[0].left).toBe(LEFT_LINE);
    // The right axis line: canvas width less the right inset (70).
    expect(badges()[1].left).toBe(`${800 - 70 - AXIS_BADGE_SIZE / 2}px`);
  });

  it('carries the one auto-scale badge, on the left ruler', () => {
    const { badges, refocus } = mountPlot(makePlot({ rulers: 'focus' }), 't2');
    // ax2 is a right-side axis; in focus its ruler and badge are on the left.
    expect(badges()).toEqual([{ axisId: 'ax2', left: LEFT_LINE }]);
    refocus('t1');
    expect(badges()).toEqual([{ axisId: 'ax1', left: LEFT_LINE }]);
  });

  it('takes the first drawn curve when none is named, or the named one is hidden', () => {
    const plot = makePlot({ rulers: 'focus' });
    const { badges, refocus } = mountPlot(plot);
    expect(badges().map((b) => b.axisId)).toEqual(['ax1']);
    refocus('t2');
    expect(badges().map((b) => b.axisId)).toEqual(['ax2']);
    // Hiding the curve in focus moves focus to the next drawn curve.
    const hidden = {
      ...plot,
      traces: plot.traces.map((t) => (t.id === 't2' ? { ...t, visible: false } : t)),
    };
    refocus('t2', hidden);
    expect(badges().map((b) => b.axisId)).toEqual(['ax1']);
  });

  it('is the axis the left band stretches; the right margin is no band', () => {
    const { wrap, onUpdateAxis } = mountPlot(makePlot({ rulers: 'focus' }), 't2');
    drag(wrap, [790, 200], [790, 300]);
    expect(onUpdateAxis).not.toHaveBeenCalled();
    drag(wrap, [30, 200], [30, 300]);
    expect(onUpdateAxis).toHaveBeenCalledTimes(1);
    expect(onUpdateAxis.mock.calls[0][0]).toBe('ax2');
  });

  it('control: without the setting the left band is the left axis, the right band the right', () => {
    const { wrap, onUpdateAxis } = mountPlot(makePlot(), 't2');
    drag(wrap, [30, 200], [30, 300]);
    drag(wrap, [790, 200], [790, 300]);
    expect(onUpdateAxis.mock.calls.map((c) => c[0])).toEqual(['ax1', 'ax2']);
  });
});
