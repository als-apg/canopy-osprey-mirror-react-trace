// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capturePlotPng, composePlotCapture } from './capturePlot';
import type { Plot } from './types';

// getInstanceByDom is replaced by a lookup into charts registered per host
// element; jsdom has no canvas for real ECharts instances.
const h = vi.hoisted(() => ({
  charts: new Map<Element, { getDataURL: (opts: unknown) => string }>(),
}));

vi.mock('echarts', () => ({
  getInstanceByDom: (el: Element) => h.charts.get(el),
}));

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function plot(backgroundColor = '#161616'): Plot {
  return {
    id: 'p1',
    title: 'Plot 1',
    traces: [],
    axes: [],
    backgroundColor,
    showLegend: true,
    showXGridlines: true,
    showYGridlines: true,
    showCrosshair: true,
    gridStyle: 'solid',
    gridOpacity: 1,
    tickFontSize: 11,
    xAxis: { timeRange: '-1h' },
  };
}

// Mount a SinglePlot-shaped wrapper: [data-plot-id] > [data-chart-host] >
// (chart host div).
function mountChart(opts: { fullscreen?: boolean; dataUrl?: string } = {}) {
  const wrap = document.createElement('div');
  wrap.dataset.plotId = 'p1';
  if (opts.fullscreen) wrap.dataset.fullscreen = 'true';
  const chartHost = document.createElement('div');
  chartHost.dataset.chartHost = '';
  const host = document.createElement('div');
  chartHost.appendChild(host);
  wrap.appendChild(chartHost);
  document.body.appendChild(wrap);
  const getDataURL = vi.fn(() => opts.dataUrl ?? PNG);
  h.charts.set(host, { getDataURL });
  return getDataURL;
}

beforeEach(() => {
  h.charts.clear();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('capturePlotPng', () => {
  it('returns null when the plot is not mounted in this document', async () => {
    expect(await capturePlotPng(plot(), 'dark')).toBeNull();
  });

  it('captures at pixel ratio 2 with the theme background for a default plot', async () => {
    const getDataURL = mountChart();
    expect(await capturePlotPng(plot(), 'dark')).toBe(PNG);
    expect(getDataURL).toHaveBeenLastCalledWith({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: '#161616',
    });
    await capturePlotPng(plot(), 'light');
    expect(getDataURL).toHaveBeenLastCalledWith(
      expect.objectContaining({ backgroundColor: '#f4f4f4' })
    );
  });

  it('keeps a user-chosen background', async () => {
    const getDataURL = mountChart();
    await capturePlotPng(plot('#123456'), 'light');
    expect(getDataURL).toHaveBeenLastCalledWith(
      expect.objectContaining({ backgroundColor: '#123456' })
    );
  });

  it('prefers the fullscreen copy when asked, the in-window one otherwise', async () => {
    const inWindow = mountChart({ dataUrl: 'data:image/png;base64,aW4=' });
    const fullscreen = mountChart({ fullscreen: true, dataUrl: 'data:image/png;base64,ZnM=' });
    expect(await capturePlotPng(plot(), 'dark', true)).toBe('data:image/png;base64,ZnM=');
    expect(fullscreen).toHaveBeenCalledTimes(1);
    expect(await capturePlotPng(plot(), 'dark')).toBe('data:image/png;base64,aW4=');
    expect(inWindow).toHaveBeenCalledTimes(1);
  });

  it('returns null instead of throwing when the chart yields no image', async () => {
    mountChart({ dataUrl: '' });
    expect(await capturePlotPng(plot(), 'dark')).toBeNull();
  });
});

// A chart that keeps its legend's `show` as the plot's option leaves it (hidden
// under a side legend) and notes what it was whenever an image is taken.
function legendChart(getDataURL: () => string = () => PNG) {
  const state = { show: false, duringCapture: [] as boolean[], setOptionCalls: 0 };
  const chart = {
    getDataURL: () => {
      state.duringCapture.push(state.show);
      return getDataURL();
    },
    getWidth: () => 800,
    getHeight: () => 400,
    setOption: (option: { legend: { show: boolean } }) => {
      state.setOptionCalls++;
      state.show = option.legend.show;
    },
  };
  return { chart, state };
}

describe('a capture of a plot with a side legend', () => {
  const root = document.createElement('div');

  it('shows the chart legend while the image is taken and hides it again', async () => {
    const { chart, state } = legendChart();
    expect(await composePlotCapture(root, chart, '#161616', 2, false, true)).toBe(PNG);
    expect(state.duringCapture).toEqual([true]);
    expect(state.show).toBe(false);
  });

  it('hides it again when the chart throws', async () => {
    const { chart, state } = legendChart(() => {
      throw new Error('disposed');
    });
    expect(await composePlotCapture(root, chart, '#161616', 2, false, true)).toBe('');
    expect(state.duringCapture).toEqual([true]);
    expect(state.show).toBe(false);
  });

  it('control: any other plot is captured as it is, its option untouched', async () => {
    const { chart, state } = legendChart();
    await composePlotCapture(root, chart, '#161616');
    expect(state.duringCapture).toEqual([false]);
    expect(state.setOptionCalls).toBe(0);
  });

  it('is what capturePlotPng does for legend "side", and only for it', async () => {
    const shown: boolean[] = [];
    const mount = () => {
      mountChart();
      const [host, registered] = [...h.charts.entries()][0];
      let show = false;
      h.charts.set(host, {
        ...registered,
        getDataURL: () => {
          shown.push(show);
          return PNG;
        },
        setOption: (option: { legend: { show: boolean } }) => {
          show = option.legend.show;
        },
      } as never);
    };
    mount();
    expect(await capturePlotPng({ ...plot(), legendPlacement: 'side' }, 'dark')).toBe(PNG);
    await capturePlotPng(plot(), 'dark');
    // Legend off wins over a stored placement: nothing to show.
    await capturePlotPng({ ...plot(), showLegend: false, legendPlacement: 'side' }, 'dark');
    expect(shown).toEqual([true, false, false]);
  });
});
