// The legend below the plot never reaches the time axis: the grid's bottom
// inset follows the rows the legend wraps onto. The options are drawn on a
// headless chart, and the legend's rows and box and the grid's box are read
// from what ECharts laid out, so the rows the layout predicts are checked
// against the rows ECharts really draws, at every width.
import { afterEach, describe, expect, it } from 'vitest';
import * as echarts from 'echarts';
import { drawingThemeFor } from '../annotationTheme';
import { rulerRangePlot } from '../test/rulerRanges';
import type { LiveSeriesResult } from '../hooks/useLiveSeries';
import { traceLabel } from '../traceLabel';
import type { Plot } from '../types';
import { withLegendPlacement } from '../tools/trace/plotView';
import { ONE_ROW_LEGEND, type LegendLayout, type TextMeasurer } from './legendLayout';
import { GRID_BOTTOM, buildPlotOption, plotLayout, plotLegendLayout } from './plotOption';

const theme = drawingThemeFor('dark');
const END_MS = Date.parse('2026-06-05T12:00:00Z');
const HEIGHT = 600;
const NO_LIVE = new Map<string, LiveSeriesResult>();

/** Text as the headless chart measures it (there is no canvas under node). */
const measure: TextMeasurer = (text, font) => echarts.format.getTextRect(text, font).width;

const base = (): Plot => ({ ...rulerRangePlot(), showLegend: true });

const layoutAt = (plot: Plot, width: number, height = HEIGHT): LegendLayout =>
  plotLegendLayout(plot, NO_LIVE, undefined, width, height, measure);

function optionOf(plot: Plot, legend?: LegendLayout) {
  const option = buildPlotOption({
    plot,
    archiveResults: new Map(),
    liveResults: NO_LIVE,
    formulaResults: new Map(),
    theme,
    endMs: END_MS,
    legend,
  });
  // The fixture has no samples to draw.
  return { ...option, series: option.series.map((s) => ({ ...s, data: [] })) };
}

let chart: echarts.ECharts | null = null;
afterEach(() => {
  chart?.dispose();
  chart = null;
});

interface Box {
  top: number;
  bottom: number;
}

interface Group {
  y: number;
  getBoundingRect(): { y: number; height: number };
  children(): Group[];
}

interface Laid {
  getModel(): {
    getComponent(type: string): {
      coordinateSystem: { getRect(): { y: number; height: number } };
    };
  };
  getViewOfComponentModel(model: unknown): { group: Group; getContentGroup(): Group };
}

interface Drawn {
  /** The rows the legend's entries are drawn on. */
  rows: number;
  legend: Box;
  grid: Box;
}

/** What ECharts laid out for `option` at `width` x `height`. */
function draw(option: object, width: number, height: number): Drawn {
  chart?.dispose();
  chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
  chart.setOption(option as echarts.EChartsCoreOption);
  return read(chart);
}

/** The legend's rows and box and the grid's box, as `drawn` has them laid out. */
function read(drawn: echarts.ECharts): Drawn {
  const laid = drawn as unknown as Laid;
  const model = laid.getModel();
  const view = laid.getViewOfComponentModel(model.getComponent('legend'));
  const rect = view.group.getBoundingRect();
  const grid = model.getComponent('grid').coordinateSystem.getRect();
  const top = view.group.y + rect.y;
  // An entry is a group of icon and text; a row break is an empty one.
  const entries = view
    .getContentGroup()
    .children()
    .filter((g) => g.children().length > 0);
  return {
    rows: new Set(entries.map((g) => g.y)).size,
    legend: { top, bottom: top + rect.height },
    grid: { top: grid.y, bottom: grid.y + grid.height },
  };
}

/** `plot` drawn at `width` x `height` with the legend layout measured for that size. */
const drawnAt = (plot: Plot, width: number, height = HEIGHT): Drawn =>
  draw(optionOf(plot, layoutAt(plot, width, height)), width, height);

/** Every width of the sweep: from a few entries a row to all on one. */
const WIDTHS = Array.from({ length: 300 }, (_, i) => 330 + 7 * i);

describe('the grid inset under a wrapped legend', () => {
  it('is the fixed inset while the legend is one row', () => {
    const plot = base();
    const layout = layoutAt(plot, 4000);
    expect(layout).toBe(ONE_ROW_LEGEND);
    expect(plotLayout([], 0, undefined, layout).gridBottom).toBe(GRID_BOTTOM);
    expect(optionOf(plot, layout).grid.bottom).toBe(GRID_BOTTOM);
  });

  it('draws a one-row legend where it was drawn without a layout', () => {
    const plot = base();
    const before = draw(optionOf(plot), 4000, HEIGHT);
    const after = drawnAt(plot, 4000);
    expect(after).toEqual(before);
    expect(after.rows).toBe(1);
    expect(after.grid.bottom).toBe(HEIGHT - GRID_BOTTOM);
  });

  it('is unchanged in an option built without a layout', () => {
    const option = optionOf(base());
    expect(option.grid.bottom).toBe(GRID_BOTTOM);
    expect(option.legend).not.toHaveProperty('type');
    const plot = base();
    expect(option.legend.data).toEqual(plot.traces.map((t) => traceLabel(t, plot.traces)));
  });

  it('grows by 22 px for each further row', () => {
    const plot = base();
    const seen = new Set<number>();
    for (const width of [4000, 1400, 900, 590, 420]) {
      const layout = layoutAt(plot, width);
      seen.add(layout.rows);
      const inset = GRID_BOTTOM + 22 * (layout.rows - 1);
      expect(optionOf(plot, layout).grid.bottom).toBe(inset);
      expect(plotLayout([], 0, undefined, layout).gridBottom).toBe(inset);
    }
    expect(seen.size).toBeGreaterThanOrEqual(4);
  });

  it('lays out the rows the legend is drawn on, never fewer, at every width', () => {
    const plot = base();
    const seen = new Set<number>();
    let exact = 0;
    for (const width of WIDTHS) {
      const layout = layoutAt(plot, width);
      const drawn = drawnAt(plot, width).rows;
      seen.add(layout.rows);
      // An entry is laid out a pixel or two wider than it is drawn, so within
      // that of a wrap the layout has one row more than the chart needs.
      expect(layout.rows, `rows at ${width} px`).toBeGreaterThanOrEqual(drawn);
      expect(layout.rows, `rows at ${width} px`).toBeLessThanOrEqual(drawn + 1);
      if (layout.rows === drawn) exact += 1;
    }
    expect(Math.min(...seen)).toBe(1);
    expect(Math.max(...seen)).toBeGreaterThanOrEqual(5);
    expect(exact / WIDTHS.length).toBeGreaterThan(0.9);
  });

  it('keeps the legend as far below the grid as with one row, at every width', () => {
    const plot = base();
    const oneRow = drawnAt(plot, 4000);
    const room = oneRow.legend.top - oneRow.grid.bottom;
    expect(room).toBeGreaterThan(26);
    for (const width of WIDTHS) {
      const laidOut = layoutAt(plot, width).rows;
      const { rows, legend, grid } = drawnAt(plot, width);
      expect(legend.bottom, `legend bottom at ${width} px`).toBeCloseTo(HEIGHT - 8, 6);
      const here = legend.top - grid.bottom;
      // Never less room than one row leaves the time axis. No more than the
      // 3 px a row may be shorter than the 14 px laid out for it, and a row
      // laid out and not needed.
      expect(here, `room at ${width} px`).toBeGreaterThanOrEqual(room - 1e-6);
      expect(here, `room at ${width} px`).toBeLessThanOrEqual(
        room + 3 * (rows - 1) + 22 * (laidOut - rows)
      );
    }
  });

  it('counts the live value an entry shows', () => {
    const plot: Plot = { ...base(), showLegendValue: true };
    const live = new Map<string, LiveSeriesResult>(
      plot.traces.map((t) => [
        t.id,
        {
          connected: true,
          latest: { connected: true, value: 123456.789, displayValue: '123456.789 mA' },
          points: [],
        } as unknown as LiveSeriesResult,
      ])
    );
    const texts: string[] = [];
    const recording: TextMeasurer = (text, font) => (texts.push(text), measure(text, font));
    const withValues = plotLegendLayout(plot, live, undefined, 1400, HEIGHT, recording);
    expect(texts).toContain('SR:DCCT: 123456.789 mA');
    expect(withValues.rows).toBeGreaterThan(layoutAt(plot, 1400).rows);
  });
});

describe('a legend taller than its share of the plot', () => {
  it('scrolls on one row and leaves the fixed inset', () => {
    const plot = base();
    // Wrapped, the legend would be several rows of a 160 px chart.
    expect(layoutAt(plot, 590, 0).rows).toBeGreaterThan(2);
    const layout = layoutAt(plot, 590, 160);
    expect(layout).toEqual({ rows: 1, scroll: true, extraInset: 0 });
    const option = optionOf(plot, layout);
    expect(option.legend.type).toBe('scroll');
    expect(option.grid.bottom).toBe(GRID_BOTTOM);
    const { rows, legend, grid } = drawnAt(plot, 590, 160);
    expect(rows).toBe(1);
    expect(legend.top - grid.bottom).toBeGreaterThan(24);
  });

  it('wraps again once the chart is tall enough, in the same chart', () => {
    const plot = base();
    expect(drawnAt(plot, 590, 160).rows).toBe(1);
    const wrapped = layoutAt(plot, 590, HEIGHT);
    expect(wrapped.scroll).toBe(false);
    expect(optionOf(plot, wrapped).legend.type).toBe('plain');
    // The option set over the scrolling one, as PlotArea's chart merges it.
    chart!.resize({ width: 590, height: HEIGHT });
    chart!.setOption(optionOf(plot, wrapped) as echarts.EChartsCoreOption, {
      replaceMerge: ['series', 'yAxis'],
    });
    const again = read(chart!);
    expect(again.rows).toBe(wrapped.rows);
    expect(again.grid.bottom).toBe(HEIGHT - GRID_BOTTOM - wrapped.extraInset);
  });
});

describe('a legend that is not below the plot', () => {
  it('leaves the fixed inset: beside the plot and off', () => {
    for (const placement of ['side', 'off'] as const) {
      const plot = withLegendPlacement(base(), placement);
      expect(layoutAt(plot, 420)).toBe(ONE_ROW_LEGEND);
    }
  });

  it('is one row where text cannot be measured or the chart is not laid out', () => {
    const plot = base();
    expect(plotLegendLayout(plot, NO_LIVE, undefined, 420, HEIGHT, () => null)).toBe(
      ONE_ROW_LEGEND
    );
    expect(layoutAt(plot, 0)).toBe(ONE_ROW_LEGEND);
  });
});
