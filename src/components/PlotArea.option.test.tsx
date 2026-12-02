// @vitest-environment jsdom
//
// Renders SinglePlot with canopy-charts' CanopyChart replaced by a recorder and checks
// the ECharts option it builds: canopy-charts' g10/g100 chart theme, the
// plot-background override, trace's own sizing on top, and the canopy-charts
// number formatters in the axis ticks and tooltip.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { CHART_THEMES, formatAxisTick } from '@slaclab/canopy-charts';
import { setColorMode } from '@slaclab/canopy-shell/color-mode';
import { memoryStorage } from '../test/dom';
import { setupColorMode } from '../state/colorMode';
import { SinglePlot } from './PlotArea';
import { plotLayout } from './plotOption';
import type { Plot, PVTrace } from '../types';
import { chartStub } from '../test/chartStub';

// Loose view of the option object; the tests only read a few fields.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Option = Record<string, any>;

const h = vi.hoisted(() => ({ options: [] as Record<string, unknown>[] }));

// No instance: the chart never becomes ready, so SinglePlot's effects bail out
// early without one.
vi.mock('@slaclab/canopy-charts', async (importOriginal) =>
  (await import('../test/chartStub')).mockCanopyCharts(importOriginal)
);
chartStub.onRender = (props) => {
  h.options.push(props.option as Record<string, unknown>);
};

const lastOption = (): Option => h.options[h.options.length - 1] as Option;

const NOW = Date.now();

function makeTrace(values: number[]): PVTrace {
  return {
    id: 't1',
    pvName: 'TEST:PV',
    displayName: 'TEST:PV',
    color: '#33b1ff',
    visible: true,
    axisId: 'ax1',
    useLive: false,
    useArchive: false,
    lineWidth: 1,
    lineType: 'direct',
    lineStyle: 'solid',
    showSymbol: false,
    symbolShape: 'none',
    symbolSize: 4,
    // Mock samples (no live/archive source), one per second ending now.
    data: values.map((value, i) => ({ time: NOW - (values.length - 1 - i) * 1000, value })),
  };
}

function makePlot(overrides: Partial<Plot> = {}): Plot {
  return {
    id: 'p1',
    title: 'Plot 1',
    traces: [makeTrace([1, 2, 3])],
    axes: [
      {
        id: 'ax1',
        name: 'Y',
        orientation: 'left',
        autoScale: true,
        logScale: false,
        visible: true,
      },
    ],
    backgroundColor: '#161616',
    showLegend: true,
    showXGridlines: true,
    showYGridlines: true,
    showCrosshair: true,
    gridStyle: 'solid',
    gridOpacity: 1,
    tickFontSize: 11,
    xAxis: { timeRange: '-1h' },
    ...overrides,
  };
}

function renderPlot(plot: Plot) {
  return render(
    <SinglePlot
      plot={plot}
      endMs={0}
      archiveResults={new Map()}
      liveResults={new Map()}
      formulaResults={new Map()}
    />
  );
}

beforeEach(() => {
  h.options.length = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  setupColorMode(); // nothing stored: dark
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SinglePlot chart theme', () => {
  it('uses the g100 chart theme in dark mode', () => {
    renderPlot(makePlot());
    const opt = lastOption();
    const dark = CHART_THEMES.dark;
    expect(opt.animation).toBe(false);
    expect(opt.backgroundColor).toBe(dark.bg);
    expect(opt.xAxis.axisLabel.color).toBe(dark.axisLabel);
    expect(opt.xAxis.axisLine.lineStyle.color).toBe(dark.axisLine);
    expect(opt.xAxis.splitLine.lineStyle.color).toBe(dark.splitLine);
    expect(opt.yAxis[0].axisLabel.color).toBe(dark.axisLabel);
    expect(opt.yAxis[0].axisLine).toMatchObject({
      show: true,
      lineStyle: { color: dark.axisLine },
    });
    expect(opt.yAxis[0].nameTextStyle.color).toBe(dark.axisName);
    expect(opt.tooltip.backgroundColor).toBe(dark.tooltipBg);
    expect(opt.tooltip.borderColor).toBe(dark.tooltipBorder);
    expect(opt.tooltip.axisPointer.lineStyle.color).toBe(dark.crosshair);
    expect(opt.legend.textStyle.color).toBe(dark.legend);
  });

  it('follows the color mode to the g10 chart theme', () => {
    renderPlot(makePlot());
    act(() => setColorMode('light'));
    const opt = lastOption();
    const light = CHART_THEMES.light;
    expect(opt.backgroundColor).toBe(light.bg);
    expect(opt.yAxis[0].axisLabel.color).toBe(light.axisLabel);
    expect(opt.xAxis.splitLine.lineStyle.color).toBe(light.splitLine);
    expect(opt.tooltip.backgroundColor).toBe(light.tooltipBg);
    expect(opt.legend.textStyle.color).toBe(light.legend);
  });

  it('keeps a user-chosen plot background', () => {
    renderPlot(makePlot({ backgroundColor: '#123456' }));
    expect(lastOption().backgroundColor).toBe('#123456');
  });

  it("keeps trace's own sizes and gridline style on top of the shared styling", () => {
    renderPlot(makePlot({ tickFontSize: 13, gridStyle: 'dashed', gridOpacity: 0.5 }));
    const opt = lastOption();
    expect(opt.xAxis.axisLabel.fontSize).toBe(13);
    expect(opt.yAxis[0].axisLabel.fontSize).toBe(13);
    expect(opt.yAxis[0].nameTextStyle.fontSize).toBe(11);
    expect(opt.xAxis.splitLine.lineStyle).toMatchObject({ type: 'dashed', opacity: 0.5 });
    expect(opt.tooltip.textStyle.fontSize).toBe(11);
    expect(opt.legend.textStyle.fontSize).toBe(11);
    expect(opt.legend.bottom).toBe(8);
  });
});

describe('SinglePlot number formatting', () => {
  // The tooltip line for the trace's sample nearest the cursor (at NOW).
  function tooltipFor(value: number): string {
    renderPlot(makePlot({ traces: [makeTrace([value])] }));
    return lastOption().tooltip.formatter([{ axisValue: NOW }]);
  }

  it('formats y-axis ticks with canopy-charts formatAxisTick', () => {
    const formatter = lastOptionAfterRender().yAxis[0].axisLabel.formatter;
    expect(formatter).toBe(formatAxisTick);
    expect(formatter(5e-4)).toBe('5.0e-4');
    expect(formatter(1_500_000)).toBe('1.5e+6');
    expect(formatter(12.5)).toBe('12.5');
  });

  it('shows tooltip values with trailing zeros trimmed', () => {
    const html = tooltipFor(0.5);
    expect(html).toMatch(/: 0\.5 <span/);
    expect(html).not.toContain('0.5000000');
  });

  it('shows small and large tooltip values in trimmed exponential form', () => {
    expect(tooltipFor(1.23456789e-5)).toMatch(/: 1\.234568e-5 <span/);
    expect(tooltipFor(2e7)).toMatch(/: 2e\+7 <span/);
  });

  it('formats the crosshair y readout the same way', () => {
    const label = lastOptionAfterRender().tooltip.axisPointer.label;
    expect(label.formatter({ value: 12.3, axisDimension: 'y' })).toBe('12.3');
  });

  function lastOptionAfterRender(): Option {
    renderPlot(makePlot());
    return lastOption();
  }
});

// `showRuler: false` takes an axis's ruler off the plot, not its curves.
describe('SinglePlot axes without a ruler', () => {
  type PlotAxis = Plot['axes'][number];
  const axis = (id: string, overrides: Partial<PlotAxis> = {}): PlotAxis => ({
    id,
    name: id,
    orientation: 'left',
    autoScale: true,
    logScale: false,
    visible: true,
    ...overrides,
  });
  const noRuler = (id: string, overrides: Partial<PlotAxis> = {}): PlotAxis =>
    axis(id, { showRuler: false, ...overrides });
  const traceOn = (id: string, axisId: string): PVTrace => ({
    ...makeTrace([1, 2, 3]),
    id,
    pvName: `PV:${id}`,
    displayName: `PV:${id}`,
    axisId,
  });
  const lineOf = (opt: Option, id: string) => opt.series.find((s: Option) => s.id === id);

  it('draws a trace against its ruler-less axis, on its own range', () => {
    renderPlot(
      makePlot({
        traces: [traceOn('t1', 'ax1'), traceOn('t2', 'ax2'), traceOn('t3', 'ax3')],
        axes: [
          axis('ax1', { autoScale: false, min: 0, max: 10 }),
          noRuler('ax2', { autoScale: false, min: -5, max: 500 }),
          noRuler('ax3', { autoScale: false, min: 1, max: 1000, logScale: true }),
        ],
      })
    );
    const opt = lastOption();
    expect(opt.yAxis).toHaveLength(3);
    expect(lineOf(opt, 't1').yAxisIndex).toBe(0);
    expect(lineOf(opt, 't2').yAxisIndex).toBe(1);
    expect(lineOf(opt, 't3').yAxisIndex).toBe(2);
    expect(opt.yAxis[0]).toMatchObject({ show: true, type: 'value', min: 0, max: 10 });
    expect(opt.yAxis[1]).toMatchObject({ show: false, type: 'value', min: -5, max: 500 });
    expect(opt.yAxis[2]).toMatchObject({ show: false, type: 'log', min: 1, max: 1000 });
  });

  it('keeps auto-scale on an axis without a ruler', () => {
    renderPlot(
      makePlot({
        traces: [traceOn('t1', 'ax1'), traceOn('t2', 'ax2')],
        axes: [axis('ax1'), noRuler('ax2', { min: 0, max: 1 })],
      })
    );
    const rulerless = lastOption().yAxis[1];
    expect(rulerless.show).toBe(false);
    expect(rulerless.scale).toBe(true);
    expect(rulerless.min).toBeUndefined();
    expect(rulerless.max).toBeUndefined();
  });

  it('gives a ruler-less axis no room in the grid margins and no ruler offset', () => {
    const l1 = axis('l1');
    const r1 = axis('r1', { orientation: 'right' });
    renderPlot(makePlot({ traces: [traceOn('t1', 'l1')], axes: [l1, r1] }));
    const alone = lastOption().grid;
    // Ruler-less axes ahead of and between the ones with a ruler.
    renderPlot(
      makePlot({
        traces: [traceOn('t1', 'l1'), traceOn('t2', 'l3')],
        axes: [noRuler('l2'), l1, noRuler('l3'), noRuler('r2', { orientation: 'right' }), r1],
      })
    );
    const opt = lastOption();
    expect(opt.grid).toEqual(alone);
    expect(opt.yAxis.map((a: Option) => a.show)).toEqual([false, true, false, false, true]);
    expect(opt.yAxis.map((a: Option) => a.offset)).toEqual([0, 0, 0, 0, 0]);
  });

  it('slots only the rulers on their side', () => {
    const right = { orientation: 'right' } as const;
    const layout = plotLayout([
      noRuler('n1'),
      axis('l1'),
      noRuler('n2'),
      axis('l2'),
      axis('r1', right),
    ]);
    expect([...layout.axisIndexMap]).toEqual([
      ['n1', 0],
      ['l1', 1],
      ['n2', 2],
      ['l2', 3],
      ['r1', 4],
    ]);
    expect([...layout.sideIndexMap]).toEqual([
      ['l1', 0],
      ['l2', 1],
      ['r1', 0],
    ]);
    const rulers = plotLayout([axis('l1'), axis('l2'), axis('r1', right)]);
    expect(layout.gridLeft).toBe(rulers.gridLeft);
    expect(layout.gridRight).toBe(rulers.gridRight);
  });

  it('draws the gridlines of the first axis that shows its ruler', () => {
    renderPlot(
      makePlot({
        traces: [traceOn('t1', 'ax1'), traceOn('t2', 'ax2')],
        axes: [noRuler('ax1'), axis('ax2'), axis('ax3')],
      })
    );
    const shown = lastOption().yAxis.map((a: Option) => a.splitLine.show);
    expect(shown).toEqual([false, true, false]);
  });

  it('still draws every trace when no axis shows a ruler', () => {
    renderPlot(
      makePlot({
        traces: [traceOn('t1', 'ax1'), traceOn('t2', 'ax2')],
        axes: [
          noRuler('ax1', { autoScale: false, min: 0, max: 10 }),
          noRuler('ax2', { orientation: 'right' }),
        ],
      })
    );
    const opt = lastOption();
    expect(opt.yAxis.map((a: Option) => a.show)).toEqual([false, false]);
    expect(lineOf(opt, 't1').yAxisIndex).toBe(0);
    expect(lineOf(opt, 't2').yAxisIndex).toBe(1);
    // No ruler on either side: the margins of a plot without a right axis.
    renderPlot(makePlot({ traces: [], axes: [] }));
    expect(opt.grid).toEqual(lastOption().grid);
  });

  it('a hidden axis still takes its traces off the plot, ruler flag or not', () => {
    renderPlot(
      makePlot({
        traces: [traceOn('t1', 'ax1'), traceOn('t2', 'ax2')],
        axes: [axis('ax1'), noRuler('ax2', { visible: false })],
      })
    );
    const opt = lastOption();
    expect(opt.yAxis).toHaveLength(1);
    expect(lineOf(opt, 't2')).toBeUndefined();
  });
});
