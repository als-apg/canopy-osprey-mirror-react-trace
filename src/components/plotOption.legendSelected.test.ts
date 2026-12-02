// A curve taken off the plot by a click on its entry of the legend below the
// plot (the chart's own toggle, Rulers on every axis) must not stay hidden once
// that click no longer toggles: on "Focused curve", with the side table or
// with the legend off, every visible curve is drawn. The options are set on a
// headless chart the way PlotArea's chart merges them.
import { afterEach, describe, expect, it } from 'vitest';
import * as echarts from 'echarts';
import { drawingThemeFor } from '../annotationTheme';
import { rulerRangePlot } from '../test/rulerRanges';
import { traceLabel } from '../traceLabel';
import type { Plot } from '../types';
import { withLegendPlacement } from '../tools/trace/plotView';
import { buildPlotOption } from './plotOption';

const theme = drawingThemeFor('dark');
const END_MS = Date.parse('2026-06-05T12:00:00Z');

function optionOf(plot: Plot) {
  return buildOption(plot);
}

/** The option for a headless chart: the fixture has no samples to draw. */
function chartOptionOf(plot: Plot): echarts.EChartsCoreOption {
  const option = buildOption(plot);
  return { ...option, series: option.series.map((s) => ({ ...s, data: [] })) };
}

function buildOption(plot: Plot) {
  return buildPlotOption({
    plot,
    archiveResults: new Map(),
    liveResults: new Map(),
    formulaResults: new Map(),
    theme,
    endMs: END_MS,
  });
}

let chart: echarts.ECharts | null = null;
afterEach(() => {
  chart?.dispose();
  chart = null;
});

/** A headless chart showing `plot`. */
function chartOf(plot: Plot): echarts.ECharts {
  chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 1200, height: 600 });
  chart.setOption(chartOptionOf(plot));
  return chart;
}

/** The plot's option set over the last one, as PlotArea's chart merges it. */
function show(c: echarts.ECharts, plot: Plot): void {
  c.setOption(chartOptionOf(plot), { replaceMerge: ['series', 'yAxis'] });
}

/** Whether the chart draws the curve of `label`. */
function drawn(c: echarts.ECharts, label: string): boolean {
  const legend = (c.getOption().legend as { selected?: Record<string, boolean> }[])[0];
  return legend.selected?.[label] !== false;
}

/** A click on the entry of `label` in the chart's legend: the chart's own toggle. */
function clickEntry(c: echarts.ECharts, label: string): void {
  c.dispatchAction({ type: 'legendToggleSelect', name: label });
}

const base = (): Plot => ({ ...rulerRangePlot(), showLegend: true });

describe('a curve hidden by a click on the legend below the plot', () => {
  it('is hidden by the click with Rulers on every axis, and shown by the next', () => {
    const plot = base();
    const label = traceLabel(plot.traces[0], plot.traces);
    const c = chartOf(plot);
    clickEntry(c, label);
    expect(drawn(c, label)).toBe(false);
    // An unrelated rebuild keeps it as the user left it.
    show(c, { ...plot });
    expect(drawn(c, label)).toBe(false);
    clickEntry(c, label);
    expect(drawn(c, label)).toBe(true);
  });

  it.each<[string, (p: Plot) => Plot]>([
    ['Rulers on "Focused curve"', (p) => ({ ...p, rulers: 'focus' })],
    ['the side table', (p) => withLegendPlacement(p, 'side')],
    ['the legend off', (p) => withLegendPlacement(p, 'off')],
  ])('is drawn again with %s, where the click no longer toggles', (_, to) => {
    const plot = base();
    const labels = plot.traces.map((t) => traceLabel(t, plot.traces));
    const c = chartOf(plot);
    clickEntry(c, labels[0]);
    clickEntry(c, labels[2]);
    expect(drawn(c, labels[0])).toBe(false);
    show(c, to(plot));
    for (const label of labels) expect(drawn(c, label), label).toBe(true);
  });

  it('control: with the click the chart’s own the option leaves the selection alone', () => {
    expect(optionOf(base()).legend).not.toHaveProperty('selected');
  });

  it('selects every visible curve, and names no hidden one', () => {
    const plot = base();
    plot.traces[1] = { ...plot.traces[1], visible: false };
    const selected = (optionOf({ ...plot, rulers: 'focus' }).legend as { selected: object })
      .selected;
    const visible = plot.traces.filter((t) => t.visible);
    expect(selected).toEqual(
      Object.fromEntries(visible.map((t) => [traceLabel(t, plot.traces), true]))
    );
  });
});
