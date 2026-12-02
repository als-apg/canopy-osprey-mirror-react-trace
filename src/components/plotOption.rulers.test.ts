// Colour rulers and tidy rulers, on a plot with many fixed ranges. The tick
// labels are the ones ECharts prints: the option is rendered headless (SVG,
// no DOM) with a recording formatter.
import { describe, expect, it } from 'vitest';
import * as echarts from 'echarts';
import { chartAxisStyle, formatAxisTick } from '@slaclab/canopy-charts';
import { drawingThemeFor } from '../annotationTheme';
import {
  LOG_AXIS_ID,
  NEGATIVE_AXIS_ID,
  SHARED_AXIS_ID,
  rangeColor,
  rulerRangePlot,
} from '../test/rulerRanges';
import type { Plot } from '../types';
import { AXIS_OFFSET } from './axisHitTest';
import { TIDY_TICK_CHARS, buildPlotOption, formatTidyTick } from './plotOption';

const theme = drawingThemeFor('dark');
const END_MS = Date.parse('2026-06-05T12:00:00Z');

function optionOf(plot: Plot) {
  return buildPlotOption({
    plot,
    archiveResults: new Map(),
    liveResults: new Map(),
    formulaResults: new Map(),
    theme,
    endMs: END_MS,
  });
}

/** The y axis of `axisId` in the option of `plot`. */
function rulerOf(plot: Plot, axisId: string) {
  const index = plot.axes.filter((a) => a.visible).findIndex((a) => a.id === axisId);
  return optionOf(plot).yAxis[index];
}

/** The option with every function dropped, for comparing two builds. */
const plain = (option: unknown): unknown => JSON.parse(JSON.stringify(option));

/** The tick labels ECharts prints per y axis of `plot`, in axis order. */
function printedTicks(plot: Plot): string[][] {
  const option = optionOf(plot);
  const printed: string[][] = option.yAxis.map(() => []);
  const recording = {
    ...option,
    // The fixture has no samples, and the ranges are fixed: the ticks do not
    // depend on the series data.
    series: option.series.map((s) => ({ ...s, data: [] })),
    yAxis: option.yAxis.map((axis, i) => ({
      ...axis,
      axisLabel: {
        ...axis.axisLabel,
        formatter: (value: number) => {
          const label = axis.axisLabel.formatter(value);
          printed[i].push(label);
          return label;
        },
      },
    })),
  };
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 1600, height: 600 });
  chart.setOption(recording as never);
  chart.renderToSVGString();
  chart.dispose();
  return printed;
}

describe('colour rulers', () => {
  const plot = { ...rulerRangePlot(), colorRulers: true };
  const neutral = chartAxisStyle(theme);

  it('gives a ruler with one curve that curve’s colour: line, ticks, labels and title', () => {
    for (const axis of plot.axes) {
      if (axis.id === SHARED_AXIS_ID) continue;
      const [trace] = plot.traces.filter((t) => t.axisId === axis.id);
      const ruler = rulerOf(plot, axis.id);
      expect(ruler.axisLine.lineStyle.color).toBe(trace.color);
      expect(ruler.axisTick.lineStyle.color).toBe(trace.color);
      expect(ruler.axisLabel.color).toBe(trace.color);
      expect(ruler.nameTextStyle.color).toBe(trace.color);
    }
  });

  it('counts a formula curve', () => {
    const formula = plot.traces.find((t) => t.kind === 'formula')!;
    expect(formula.axisId).toBe(LOG_AXIS_ID);
    expect(rulerOf(plot, LOG_AXIS_ID).axisLine.lineStyle.color).toBe(formula.color);
  });

  function expectNeutral(ruler: ReturnType<typeof rulerOf>) {
    expect(ruler.axisLine.lineStyle.color).toBe(neutral.axisLine.lineStyle.color);
    expect(ruler.axisTick.lineStyle.color).toBe(neutral.axisTick.lineStyle.color);
    expect(ruler.axisLabel.color).toBe(neutral.axisLabel.color);
    expect(ruler.nameTextStyle.color).toBe(neutral.nameTextStyle.color);
  }

  it('leaves a ruler two curves share neutral', () => {
    expect(plot.traces.filter((t) => t.axisId === SHARED_AXIS_ID)).toHaveLength(2);
    expectNeutral(rulerOf(plot, SHARED_AXIS_ID));
  });

  it('counts drawn curves only: a hidden curve leaves the other one’s colour', () => {
    const [first, second] = plot.traces.filter((t) => t.axisId === SHARED_AXIS_ID);
    const oneHidden = {
      ...plot,
      traces: plot.traces.map((t) => (t.id === first.id ? { ...t, visible: false } : t)),
    };
    expect(rulerOf(oneHidden, SHARED_AXIS_ID).axisLine.lineStyle.color).toBe(second.color);
  });

  it('leaves a ruler with no curve neutral', () => {
    const empty = { ...plot, traces: plot.traces.filter((t) => t.axisId !== NEGATIVE_AXIS_ID) };
    expectNeutral(rulerOf(empty, NEGATIVE_AXIS_ID));
  });

  it('colours nothing while the setting is off', () => {
    const off = rulerRangePlot();
    for (const axis of off.axes) expectNeutral(rulerOf(off, axis.id));
  });

  it('uses distinct fixture colours, so the checks above tell curves apart', () => {
    expect(new Set(plot.traces.map((t) => t.color)).size).toBe(plot.traces.length);
    expect(rangeColor(0)).not.toBe(neutral.axisLine.lineStyle.color);
  });
});

describe('tidy rulers', () => {
  const plot = { ...rulerRangePlot(), tidyRulers: true };

  it('prints no tick label over six characters on any range', () => {
    expect(TIDY_TICK_CHARS).toBe(6);
    const printed = printedTicks(plot);
    expect(printed).toHaveLength(plot.axes.length);
    printed.forEach((labels, i) => {
      // Every ruler printed ticks, the log and the negative one included.
      expect(labels.length, plot.axes[i].id).toBeGreaterThan(1);
      for (const label of labels) {
        expect(label.length, `${plot.axes[i].id}: ${label}`).toBeLessThanOrEqual(TIDY_TICK_CHARS);
      }
    });
  });

  it('today’s formatter does print longer labels on these ranges', () => {
    const longest = Math.max(
      ...printedTicks(rulerRangePlot())
        .flat()
        .map((l) => l.length)
    );
    expect(longest).toBeGreaterThan(TIDY_TICK_CHARS);
  });

  it('keeps the digits that fit', () => {
    expect(formatTidyTick(0)).toBe('0');
    expect(formatTidyTick(0.8)).toBe('0.8');
    expect(formatTidyTick(5230)).toBe('5230');
    expect(formatTidyTick(2738.29348564189)).toBe('2738');
    expect(formatTidyTick(0.30000000000000004)).toBe('0.3');
    expect(formatTidyTick(-0.0025)).toBe('-0.003');
    expect(formatTidyTick(-0.002)).toBe('-0.002');
    expect(formatTidyTick(1234567)).toBe('1.23e6');
    expect(formatTidyTick(1e-11)).toBe('1e-11');
    expect(formatTidyTick(-2.6e-9)).toBe('-3e-9');
    expect(formatTidyTick(Number.NaN)).toBe('NaN');
  });

  it('drops labels that would overlap', () => {
    for (const axis of plot.axes) expect(rulerOf(plot, axis.id).axisLabel.hideOverlap).toBe(true);
  });

  it('sets the title level above the ruler, over the auto-scale badge', () => {
    const named = {
      ...plot,
      axes: plot.axes.map((a) => (a.id === SHARED_AXIS_ID ? { ...a, name: 'My label' } : a)),
    };
    const ruler = rulerOf(named, SHARED_AXIS_ID);
    // A label the user set is kept.
    expect(ruler.name).toBe('My label');
    expect(ruler.nameLocation).toBe('end');
    expect(ruler.nameRotate).toBe(0);
    // The badge takes the 20 px above the grid (4 px gap, 16 px box); the
    // title's baseline sits above it.
    expect(ruler.nameGap).toBeGreaterThan(20);
    expect((ruler as { nameTruncate?: { maxWidth: number } }).nameTruncate?.maxWidth).toBeLessThan(
      AXIS_OFFSET
    );
  });
});

describe('both ruler settings off', () => {
  it('builds the y axes exactly as before the settings existed', () => {
    const plot = rulerRangePlot();
    const axisStyle = chartAxisStyle(theme);
    const option = optionOf(plot);
    option.yAxis.forEach((ruler, i) => {
      const axis = plot.axes[i];
      expect(ruler).toStrictEqual({
        show: true,
        type: axis.logScale ? 'log' : 'value',
        name: axis.name,
        ...axisStyle,
        nameTextStyle: { ...axisStyle.nameTextStyle, fontFamily: undefined, fontSize: 11 },
        nameLocation: 'middle',
        nameRotate: 90,
        nameGap: 65,
        position: axis.orientation,
        offset: Math.floor(i / 2) * AXIS_OFFSET,
        min: axis.min,
        max: axis.max,
        scale: false,
        axisLabel: {
          ...axisStyle.axisLabel,
          fontFamily: undefined,
          fontSize: plot.tickFontSize,
          formatter: formatAxisTick,
        },
        axisLine: { ...axisStyle.axisLine, show: true },
        splitLine: {
          show: plot.showYGridlines && i === 0,
          lineStyle: {
            ...axisStyle.splitLine.lineStyle,
            type: plot.gridStyle,
            opacity: plot.gridOpacity,
          },
        },
      });
    });
  });

  it.each([
    ['absent', {}],
    ['false', { colorRulers: false, tidyRulers: false }],
  ])('builds the same option with the flags %s', (_name, flags) => {
    const base = rulerRangePlot();
    const withFlags = optionOf({ ...base, ...flags });
    const without = optionOf(base);
    expect(withFlags.yAxis).toStrictEqual(without.yAxis);
    expect(plain(withFlags)).toStrictEqual(plain(without));
  });
});
