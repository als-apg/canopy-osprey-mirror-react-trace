// @vitest-environment jsdom
//
// The side legend on a mounted plot: a table next to the chart wrapper, beside
// it in a wide panel and below it in a narrow one; a row puts its curve in
// focus, which moves the ruler when Rulers is on "Focused curve", and in that
// mode so does an entry of the legend below the plot (in any other mode that
// click is left to the chart); and an image of the plot shows the chart's own
// legend. Mounts SinglePlot over the fake-instance pattern of
// PlotArea.focus.test.tsx.
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import type { PngSource } from '../io/exportPlotImage';
import type { Axis, Plot, PVTrace } from '../types';
import { SinglePlot } from './PlotArea';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const { fakeInstance, chart } = vi.hoisted(() => {
  const isX = (f: unknown) => typeof f === 'object' && f !== null && 'xAxisIndex' in f;
  const chart = {
    // The handlers SinglePlot gives the chart (`onEvents`).
    events: {} as Record<string, (params: unknown) => void>,
    // The chart legend's `show`, as the plot's option leaves it and as a
    // capture changes it; `captured` is what it was whenever an image was taken.
    legendShown: false,
    captured: [] as boolean[],
    setOptionCalls: 0,
  };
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
    setOption: (option: { legend: { show: boolean } }) => {
      chart.setOptionCalls++;
      chart.legendShown = option.legend.show;
    },
    getDataURL: () => {
      chart.captured.push(chart.legendShown);
      return 'data:image/png;base64,iVBORw0KGgo=';
    },
  };
  return { fakeInstance, chart };
});

vi.mock('echarts-for-react', async () => {
  const React = await import('react');
  class MockECharts extends React.Component<{
    onEvents?: Record<string, (params: unknown) => void>;
    option?: { legend?: { show?: boolean } };
  }> {
    getEchartsInstance() {
      return fakeInstance;
    }
    render() {
      chart.events = this.props.onEvents ?? {};
      chart.legendShown = this.props.option?.legend?.show === true;
      return React.createElement('div', { 'data-mock-echarts': '' });
    }
  }
  return { default: MockECharts };
});

// jsdom decodes no image, so composing the drawing overlay onto the chart's
// PNG would never finish: the chart's image stands for the composed one.
vi.mock('../plot/capture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../plot/capture')>()),
  composeOverlayPng: async (dataUrl: string) => dataUrl,
}));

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

const trace = (id: string, axisId: string, extra: Partial<PVTrace> = {}): PVTrace => ({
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
    { time: 100, value: 20 },
    { time: 300, value: 20 },
  ],
  ...extra,
});

function makePlot(extra: Partial<Plot> = {}): Plot {
  return {
    id: 'p1',
    title: 'Plot 1',
    traces: [
      trace('t1', 'ax1'),
      trace('t2', 'ax2', { description: 'Booster charge' }),
      trace('t3', 'ax1', { visible: false }),
    ],
    axes: [axis('ax1'), axis('ax2', { orientation: 'right', min: 480, max: 502 })],
    backgroundColor: 'default',
    showLegend: true,
    legendPlacement: 'side',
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

// The elements a ResizeObserver watches, so a test can give one a width.
const observed = new Map<Element, Set<ResizeObserverCallback>>();

function resize(el: Element, width: number) {
  act(() => {
    for (const cb of observed.get(el) ?? []) {
      cb([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
    }
  });
}

/** SinglePlot with the focus held as the app holds it: session state. */
function mountPlot(plot: Plot) {
  const onFocusTrace = vi.fn();
  const sources: PngSource[] = [];
  function Host() {
    const [focus, setFocus] = useState<string | null>(null);
    return (
      <SinglePlot
        plot={plot}
        archiveResults={new Map()}
        liveResults={new Map()}
        formulaResults={new Map()}
        onUpdateAxis={() => {}}
        focusedTraceId={focus}
        onFocusTrace={(id) => {
          onFocusTrace(id);
          setFocus(id);
        }}
        onChartInstance={(source, mounted) => {
          if (mounted) sources.push(source);
        }}
      />
    );
  }
  const { container } = render(<Host />);
  const wrap = container.querySelector('[data-plot-id="p1"]') as HTMLElement;
  const legend = () => container.querySelector('[data-side-legend]') as HTMLElement | null;
  const row = (id: string) => container.querySelector(`[data-legend-row="${id}"]`) as HTMLElement;
  return {
    container,
    wrap,
    // The panel: chart, side legend and status line.
    panel: container.firstElementChild as HTMLElement,
    legend,
    row,
    rowIds: () =>
      [...container.querySelectorAll<HTMLElement>('[data-legend-row]')].map(
        (r) => r.dataset.legendRow
      ),
    focusedRows: () =>
      [...container.querySelectorAll<HTMLElement>('[data-legend-row][data-focused]')].map(
        (r) => r.dataset.legendRow
      ),
    // The axes that draw a ruler: each carries an auto-scale badge.
    rulers: () =>
      [...container.querySelectorAll<HTMLElement>('[data-axis-badge]')].map(
        (b) => b.dataset.axisBadge
      ),
    chartEl: container.querySelector('[data-mock-echarts]') as HTMLElement,
    onFocusTrace,
    source: () => sources[sources.length - 1],
  };
}

beforeEach(() => {
  observed.clear();
  chart.events = {};
  chart.legendShown = false;
  chart.captured = [];
  chart.setOptionCalls = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly cb: ResizeObserverCallback;
      private els: Element[] = [];
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(el: Element) {
        this.els.push(el);
        if (!observed.has(el)) observed.set(el, new Set());
        observed.get(el)!.add(this.cb);
      }
      unobserve(el: Element) {
        observed.get(el)?.delete(this.cb);
      }
      disconnect() {
        for (const el of this.els) observed.get(el)?.delete(this.cb);
        this.els = [];
      }
    }
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a plot with legend "side"', () => {
  it('lists its visible curves in a table next to the chart wrapper, not inside it', () => {
    const { wrap, legend, rowIds, row } = mountPlot(makePlot());
    expect(legend()).not.toBeNull();
    expect(rowIds()).toEqual(['t1', 't2']);
    expect(wrap.contains(legend())).toBe(false);
    expect(legend()!.parentElement).toBe(wrap.parentElement);
    expect(wrap.nextElementSibling).toBe(legend());
    expect(row('t2').textContent).toContain('PV:t2');
    expect(row('t2').textContent).toContain('Booster charge');
    expect(row('t2').querySelector('[data-legend-range]')?.textContent).toBe('480 … 502');
  });

  it('hides the chart’s own legend', () => {
    mountPlot(makePlot());
    expect(chart.legendShown).toBe(false);
  });

  it('control: with the legend below the plot, or off, there is no table', () => {
    const below = mountPlot(makePlot({ legendPlacement: undefined }));
    expect(below.legend()).toBeNull();
    // The panel is the plain column it has always been, at any width.
    resize(below.panel, 1200);
    expect(below.panel.style.display).toBe('flex');
    expect(below.panel.style.flexDirection).toBe('column');
    expect(below.wrap.style.minWidth).toBe('');
    expect(chart.legendShown).toBe(true);
    cleanup();
    const off = mountPlot(makePlot({ showLegend: false, legendPlacement: 'off' }));
    expect(off.legend()).toBeNull();
    expect(chart.legendShown).toBe(false);
  });

  it('sits beside the plot in a 1200 px panel and below it in a 590 px one', () => {
    const { panel, wrap, legend } = mountPlot(makePlot());
    resize(panel, 1200);
    expect(legend()!.dataset.sideLegend).toBe('beside');
    // Two columns: the chart (and the status line under it), then the table.
    expect(panel.style.display).toBe('grid');
    expect(legend()!.style.gridColumn).toBe('2');
    resize(panel, 590);
    expect(legend()!.dataset.sideLegend).toBe('below');
    expect(panel.style.display).toBe('flex');
    expect(panel.style.flexDirection).toBe('column');
    expect(legend()!.style.gridColumn).toBe('');
    // Still after the wrapper: below, not above.
    expect(wrap.nextElementSibling).toBe(legend());
    resize(panel, 720);
    expect(legend()!.dataset.sideLegend).toBe('beside');
  });

  it('gives a row one line below the plot in a 590 px panel, two in a 280 px one or beside it', () => {
    const { panel, legend } = mountPlot(makePlot());
    resize(panel, 590);
    expect(legend()!.dataset.legendLines).toBe('1');
    resize(panel, 280);
    expect(legend()!.dataset.sideLegend).toBe('below');
    expect(legend()!.dataset.legendLines).toBe('2');
    resize(panel, 1200);
    expect(legend()!.dataset.legendLines).toBe('2');
  });

  it('is below the plot from the mount in a panel laid out 590 px wide', () => {
    // The panel's width as the browser has it at mount, before any
    // ResizeObserver reports: the chart is created in this layout.
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(590);
    try {
      const { panel, legend } = mountPlot(makePlot());
      expect(legend()!.dataset.sideLegend).toBe('below');
      expect(panel.style.display).toBe('flex');
      // And it still follows the observer afterwards.
      resize(panel, 1200);
      expect(legend()!.dataset.sideLegend).toBe('beside');
    } finally {
      clientWidth.mockRestore();
    }
  });

  it('follows the panel’s width, not the chart’s: moving the table cannot flip it back', () => {
    const { panel, wrap, legend } = mountPlot(makePlot());
    resize(panel, 1000);
    // Beside the table the chart is under 720 px wide; the table stays.
    resize(wrap, 700);
    expect(legend()!.dataset.sideLegend).toBe('beside');
  });

  it('keeps the same wrapper element when the table appears, moves or goes', () => {
    const { panel, wrap, container } = mountPlot(makePlot());
    resize(panel, 590);
    resize(panel, 1200);
    expect(container.querySelector('[data-plot-id="p1"]')).toBe(wrap);
  });
});

describe('focus from the side legend', () => {
  it('starts on the first drawn curve', () => {
    const { focusedRows, rulers } = mountPlot(makePlot({ rulers: 'focus' }));
    expect(focusedRows()).toEqual(['t1']);
    expect(rulers()).toEqual(['ax1']);
  });

  it('a click on a row moves the ruler to that curve’s axis', () => {
    const { row, focusedRows, rulers, onFocusTrace } = mountPlot(makePlot({ rulers: 'focus' }));
    fireEvent.click(row('t2'));
    expect(onFocusTrace).toHaveBeenLastCalledWith('t2');
    expect(focusedRows()).toEqual(['t2']);
    expect(rulers()).toEqual(['ax2']);
    fireEvent.click(row('t1'));
    expect(focusedRows()).toEqual(['t1']);
    expect(rulers()).toEqual(['ax1']);
  });

  it.each([['Enter'], [' ']])('%j on a row’s name does the same', (key) => {
    const { row, focusedRows, rulers } = mountPlot(makePlot({ rulers: 'focus' }));
    fireEvent.keyDown(row('t2').querySelector('button')!, { key });
    expect(focusedRows()).toEqual(['t2']);
    expect(rulers()).toEqual(['ax2']);
  });

  it('control: with a ruler per axis a row still takes focus, and every ruler stays', () => {
    const { row, focusedRows, rulers } = mountPlot(makePlot());
    expect(rulers()).toEqual(['ax1', 'ax2']);
    fireEvent.click(row('t2'));
    expect(focusedRows()).toEqual(['t2']);
    expect(rulers()).toEqual(['ax1', 'ax2']);
  });
});

describe('a click on an entry of the legend below the plot', () => {
  const entry = (name: string) => ({ componentType: 'legend', value: name, event: {} });

  it('puts that curve in focus and does not reach the chart', () => {
    const { chartEl, onFocusTrace, rulers } = mountPlot(
      makePlot({ legendPlacement: undefined, rulers: 'focus' })
    );
    const reachedChart = vi.fn();
    chartEl.addEventListener('click', reachedChart);
    act(() => chart.events.mouseover(entry('PV:t2')));
    fireEvent.click(chartEl);
    expect(onFocusTrace).toHaveBeenCalledTimes(1);
    expect(onFocusTrace).toHaveBeenLastCalledWith('t2');
    // ECharts never sees the click, so it toggles no series.
    expect(reachedChart).not.toHaveBeenCalled();
    expect(rulers()).toEqual(['ax2']);
  });

  it.each([
    ['unset', undefined],
    ['all axes', 'all' as const],
  ])('with rulers %s is left to the chart and moves no focus', (_n, mode) => {
    const { chartEl, onFocusTrace, rulers } = mountPlot(
      makePlot({ legendPlacement: undefined, rulers: mode })
    );
    const reachedChart = vi.fn();
    chartEl.addEventListener('click', reachedChart);
    act(() => chart.events.mouseover(entry('PV:t2')));
    fireEvent.click(chartEl);
    expect(reachedChart).toHaveBeenCalledTimes(1);
    expect(onFocusTrace).not.toHaveBeenCalled();
    expect(rulers()).toEqual(['ax1', 'ax2']);
  });

  it('control: a click anywhere else reaches the chart and moves no focus', () => {
    const { chartEl, onFocusTrace } = mountPlot(
      makePlot({ legendPlacement: undefined, rulers: 'focus' })
    );
    const reachedChart = vi.fn();
    chartEl.addEventListener('click', reachedChart);
    fireEvent.click(chartEl);
    act(() => chart.events.mouseover(entry('PV:t2')));
    act(() => chart.events.mouseout(entry('PV:t2')));
    fireEvent.click(chartEl);
    expect(reachedChart).toHaveBeenCalledTimes(2);
    expect(onFocusTrace).not.toHaveBeenCalled();
  });
});

describe('an image of the plot', () => {
  it('shows the chart legend while it is taken, and hides it again', async () => {
    const { source } = mountPlot(makePlot());
    expect(await source().getDataURL()).toBe(PNG);
    expect(chart.captured).toEqual([true]);
    expect(chart.legendShown).toBe(false);
  });

  it('control: with the legend below the plot the option is not touched', async () => {
    const { source } = mountPlot(makePlot({ legendPlacement: undefined }));
    await source().getDataURL();
    expect(chart.captured).toEqual([true]);
    expect(chart.setOptionCalls).toBe(0);
  });

  it('control: with the legend off the image has none', async () => {
    const { source } = mountPlot(makePlot({ showLegend: false, legendPlacement: 'off' }));
    await source().getDataURL();
    expect(chart.captured).toEqual([false]);
    expect(chart.setOptionCalls).toBe(0);
  });
});
