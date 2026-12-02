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
import {
  TIDY_TICK_CHARS,
  UNFOCUSED_OPACITY,
  buildPlotOption,
  formatTidyTick,
  plotLayout,
} from './plotOption';

const theme = drawingThemeFor('dark');
const END_MS = Date.parse('2026-06-05T12:00:00Z');

type Built = ReturnType<typeof buildPlotOption>;
/**
 * A y axis of a plot with visible axes. The option's other y axis, the hidden
 * one a plot with no visible axis keeps, has none of a ruler's keys; every
 * plot here has visible axes.
 */
type Ruler = Extract<Built['yAxis'][number], { name: string }>;

/** `option` with its y axes read as rulers. */
function withRulers(option: Built) {
  return { ...option, yAxis: option.yAxis as Ruler[] };
}

function optionOf(plot: Plot) {
  return withRulers(
    buildPlotOption({
      plot,
      archiveResults: new Map(),
      liveResults: new Map(),
      formulaResults: new Map(),
      theme,
      endMs: END_MS,
    })
  );
}

/** The y axis of `axisId` in `option`, built from `plot`. */
function rulerOfOption(option: ReturnType<typeof optionOf>, plot: Plot, axisId: string) {
  const index = plot.axes.filter((a) => a.visible).findIndex((a) => a.id === axisId);
  return option.yAxis[index];
}

/** The y axis of `axisId` in the option of `plot`. */
function rulerOf(plot: Plot, axisId: string) {
  return rulerOfOption(optionOf(plot), plot, axisId);
}

/** The option with every function dropped, for comparing two builds. */
const plain = (option: unknown): unknown => JSON.parse(JSON.stringify(option));

/** Values a tick formatter is read at: small, plain and large. */
const TICK_SAMPLES = [0.00123456, 1.386, 109.64, 123456.789];

/**
 * The rulers with each tick formatter as the text it prints. An axis with a
 * fixed range gets a formatter of its own on every build, so two builds are
 * compared by what the ticks read, not by the function.
 */
const rulersOf = (option: { yAxis: Ruler[] }) =>
  option.yAxis.map((ruler) => ({
    ...ruler,
    axisLabel: {
      ...ruler.axisLabel,
      formatter: TICK_SAMPLES.map((v) => ruler.axisLabel.formatter(v)),
    },
  }));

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

  it('titles a ruler by its units when its label is still Y-Axis n', () => {
    const axes = plot.axes.map((a, i) =>
      i === 5
        ? { ...a, name: 'Y-Axis 6', units: '%/hour' }
        : i === 6
          ? { ...a, name: 'Y-Axis 7' }
          : a
    );
    const option = optionOf({ ...plot, axes });
    expect(option.yAxis[5].name).toBe('%/hour');
    // Neither a label nor units: the position is all there is to print.
    expect(option.yAxis[6].name).toBe('Y-Axis 7');
  });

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

describe('rulers on the focused curve', () => {
  const base: Plot = { ...rulerRangePlot(), rulers: 'focus' };
  const seriesOf = (option: Pick<Built, 'series'>, id: string) =>
    (option.series as { id: string; [key: string]: unknown }[]).find((s) => s.id === id)!;
  const focusOn = (plot: Plot, focusedTraceId?: string) =>
    withRulers(
      buildPlotOption({
        plot,
        archiveResults: new Map(),
        liveResults: new Map(),
        formulaResults: new Map(),
        theme,
        endMs: END_MS,
        focusedTraceId,
      })
    );

  it('draws only the ruler of the curve in focus, on the left with no offset', () => {
    for (const trace of base.traces) {
      const option = focusOn(base, trace.id);
      option.yAxis.forEach((ruler, i) => {
        const inFocus = base.axes[i].id === trace.axisId;
        expect(ruler.show).toBe(inFocus);
        if (inFocus) {
          expect(ruler.position).toBe('left');
          expect(ruler.offset).toBe(0);
        }
      });
      expect(option.yAxis).toHaveLength(base.axes.length);
    }
  });

  it('keeps the grid where it is whichever curve is in focus', () => {
    const grids = base.traces.map((t) => focusOn(base, t.id).grid);
    for (const grid of grids) expect(grid).toEqual(grids[0]);
    // One left ruler and no drawing rail: the margins of a single-axis plot.
    expect(grids[0]).toEqual({
      top: 40,
      bottom: 60,
      left: plotLayout([base.axes[0]]).gridLeft,
      right: 20,
      outerBoundsMode: 'none',
    });
  });

  it('focuses the first drawn curve when none is named (the Code tab)', () => {
    const option = focusOn(base);
    expect(option.yAxis.map((r) => r.show)).toEqual(base.axes.map((a) => a.id === SHARED_AXIS_ID));
  });

  it('draws an axis that hides its ruler once its curve is in focus', () => {
    const trace = base.traces[3];
    const hidden = {
      ...base,
      axes: base.axes.map((a) => (a.id === trace.axisId ? { ...a, showRuler: false } : a)),
    };
    expect(rulerOfOption(focusOn(hidden, trace.id), hidden, trace.axisId).show).toBe(true);
  });

  it('follows the gridlines of the ruler in focus', () => {
    const trace = base.traces[3];
    const option = focusOn(base, trace.id);
    expect(option.yAxis.map((r) => r.splitLine.show)).toEqual(
      base.axes.map((a) => a.id === trace.axisId)
    );
  });

  it('dims the lines of the other axes and leaves the focused axis at full strength', () => {
    const [first, second, third] = base.traces;
    const option = focusOn(base, first.id);
    // The third curve shares the axis in focus.
    expect(third.axisId).toBe(first.axisId);
    for (const full of [first, third]) {
      expect(seriesOf(option, full.id).lineStyle).toMatchObject({ opacity: 1 });
      expect(seriesOf(option, full.id).itemStyle).toEqual({ color: full.color });
    }
    expect(seriesOf(option, second.id).lineStyle).toMatchObject({ opacity: UNFOCUSED_OPACITY });
    expect(seriesOf(option, second.id).itemStyle).toEqual({
      color: second.color,
      opacity: UNFOCUSED_OPACITY,
    });
  });

  it('dims bands and extension lines too, but not INVALID markers or alarm tints', () => {
    const T = END_MS - 60_000;
    const [first, second] = base.traces;
    const plot: Plot = {
      ...base,
      traces: base.traces.map((t) =>
        t.id === second.id ? { ...t, useLive: true, useArchive: true, alarmColoring: true } : t
      ),
    };
    const live = {
      connected: true,
      latest: undefined,
      points: [
        { time: T, value: 1, severity: 'MINOR' },
        { time: T + 1000, value: 1.05, severity: 'MINOR' },
        { time: T + 2000, value: 1.2, severity: 'INVALID' },
        { time: T + 3000, value: 1.1, severity: 'NO_ALARM' },
        { time: T + 4000, value: 1.3, severity: 'NO_ALARM' },
      ],
    };
    const archive = {
      status: 'ready',
      mode: 'binned',
      mean: [
        { time: T - 20_000, value: 1 },
        { time: T - 10_000, value: 1.1 },
      ],
      band: [
        { time: T - 20_000, min: 0.9, max: 1.1 },
        { time: T - 10_000, min: 1, max: 1.2 },
      ],
    };
    const build = (focusedTraceId: string) =>
      buildPlotOption({
        plot,
        archiveResults: new Map([[second.id, archive]]) as never,
        liveResults: new Map([[second.id, live]]) as never,
        formulaResults: new Map(),
        theme,
        endMs: END_MS,
        focusedTraceId,
      });
    const focused = build(second.id);
    const dimmed = build(first.id);
    const parts = ['band-max', 'extension', 'invalid', 'alarm-MINOR'].map(
      (p) => `${second.id}-${p}`
    );
    // Every part is drawn, so the comparison below covers all four.
    for (const id of parts) expect(seriesOf(focused, id), id).toBeDefined();

    expect(seriesOf(focused, `${second.id}-band-max`).areaStyle).toMatchObject({ opacity: 0.18 });
    expect(seriesOf(dimmed, `${second.id}-band-max`).areaStyle).toMatchObject({
      opacity: 0.18 * UNFOCUSED_OPACITY,
    });
    expect(seriesOf(focused, `${second.id}-extension`).lineStyle).toMatchObject({ opacity: 0.7 });
    expect(seriesOf(dimmed, `${second.id}-extension`).lineStyle).toMatchObject({
      opacity: 0.7 * UNFOCUSED_OPACITY,
    });
    for (const id of [`${second.id}-invalid`, `${second.id}-alarm-MINOR`]) {
      expect(plain(seriesOf(dimmed, id)), id).toEqual(plain(seriesOf(focused, id)));
    }
  });

  it('leaves a ruler two curves share neutral, also with colour rulers on', () => {
    const coloured = { ...base, colorRulers: true };
    const neutral = chartAxisStyle(theme);
    const shared = rulerOfOption(focusOn(coloured, base.traces[0].id), coloured, SHARED_AXIS_ID);
    expect(shared.show).toBe(true);
    expect(shared.axisLine.lineStyle.color).toBe(neutral.axisLine.lineStyle.color);
    expect(shared.axisLabel.color).toBe(neutral.axisLabel.color);
  });

  it('means nothing without the setting: the curve in focus changes no option', () => {
    const plot = rulerRangePlot();
    const a = focusOn(plot, plot.traces[0].id);
    const b = focusOn(plot, plot.traces[5].id);
    expect(rulersOf(a)).toStrictEqual(rulersOf(b));
    expect(plain(a)).toStrictEqual(plain(b));
    expect(plain(a)).toStrictEqual(plain(optionOf(plot)));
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
          // A fixed range prints its ticks to the precision of its span.
          formatter: axis.autoScale ? formatAxisTick : expect.any(Function),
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
    expect(rulersOf(withFlags)).toStrictEqual(rulersOf(without));
    expect(plain(withFlags)).toStrictEqual(plain(without));
  });
});
