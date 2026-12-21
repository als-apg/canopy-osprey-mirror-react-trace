// The option of one strip chart (Strips.tsx): one line per row of metric
// `id` over time, from the strip history.
//
// The metric's name sits on its own line above the plot, starting at the
// plot's left edge, clear of the y axis's tick labels.

import type { EChartsOption } from 'echarts';
import type { ChartTheme } from '@slaclab/canopy-charts';
import type { StripHistory } from './history';

/** A line of a strip: a frame row. */
export interface StripRow {
  id: string;
  label: string;
  color?: string;
}

export const STRIP_HEIGHT = 110;

/** The plot's insets in a strip; the title's line is above `top`. */
const STRIP_GRID = { left: 64, right: 12, top: 22, bottom: 22 } as const;
const TITLE_FONT_SIZE = 11;

export function stripOption(
  history: StripHistory,
  rows: readonly StripRow[],
  id: string,
  label: string,
  theme: ChartTheme,
  fontFamily: string | undefined,
  range?: [number, number]
): EChartsOption {
  const axisStyle = {
    axisLabel: { color: theme.axisLabel },
    axisLine: { lineStyle: { color: theme.axisLine } },
    splitLine: { lineStyle: { color: theme.splitLine } },
  };
  const title = {
    text: label,
    left: STRIP_GRID.left,
    top: 2,
    padding: 0,
    textStyle: { fontSize: TITLE_FONT_SIZE, color: theme.axisLabel },
  };
  return {
    animation: false,
    textStyle: { fontFamily },
    grid: { ...STRIP_GRID },
    title,
    tooltip: {
      trigger: 'axis',
      backgroundColor: theme.tooltipBg,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText },
    },
    xAxis: { type: 'time', ...axisStyle },
    yAxis: {
      type: 'value',
      scale: range === undefined,
      min: range?.[0],
      max: range?.[1],
      ...axisStyle,
    },
    series: rows.map((row) => ({
      type: 'line',
      name: row.label,
      showSymbol: false,
      connectNulls: false,
      color: row.color,
      data: history.points.map((p) => [p.timeMs, p.values[row.id]?.[id] ?? null]),
    })),
  };
}
