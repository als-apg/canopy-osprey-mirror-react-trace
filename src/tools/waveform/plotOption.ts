// The Waveform chart's ECharts option. Pure: state, model and the published frames
// in, option out. The canvas component (Plot.tsx) calls it once per publish
// and merges the result by series id.
//
// Rules:
//   - Every series has a stable id: `live:<pv>` for a curve's latest frame,
//     `trail:<age>:<pv>` for its persistence trails (age 1 = the frame before
//     the latest), `held:<pv>` for a frozen shot (dotted, drawn like a trail), `ref` for a PV reference and `ref:<pv>` for a snapshot
//     entry. The id set changes only when a curve, persistence or the
//     reference does.
//   - No per-point tuples: one dataset of keyed columns — a shared `x`
//     column and one Float64Array per series, the series encoding
//     `{x: 'x', y: <id>}`. Without a range, Δ or decimation a column *is* the
//     array the ring stores (trails by identity); an element range is a
//     `subarray` view on it, never a copy. Δ and decimation write into
//     `WaveformPlotBuffers` when the caller keeps one, so a publish does not
//     allocate per curve.
//   - NaN passes through and lines break: no `connectNulls`.
//   - Sampling: `minmax` only when the drawn array is at least SAMPLING_FACTOR
//     × the plot's device-pixel width and holds no NaN, so a dead element is
//     always a gap.
//   - The Live-axis scale (auto, min/max, log) is the y axis; the X axis is the
//     X-source column when the model says it is usable and chosen, else the
//     element index. The element range applies to every series and the x
//     column; Decimation (`dec`, 0 = off) caps the drawn points per curve after
//     the range, for drawing only: each bucket of elements draws its minimum
//     and maximum in element order at the bucket's first and last x, and a
//     bucket holding a NaN draws its second point as NaN, so the gap survives.
//   - A persistence trail draws as a hairline — one device pixel wide, or
//     the curve's width when that is thinner — and only the latest frame at
//     the curve's width. A stroke wider than a device pixel is rasterised as
//     a filled outline, which at persistence 16 (120 trails × 4096 elements at
//     device scale 2) costs seconds per frame; a hairline is about twenty
//     times cheaper, and the fading trails read the same.
//   - Bars are an overlay — every bar curve shares one column per element
//     (`barGap: '-100%'`), in curve order, in large mode, never progressive
//     (a progressive paint restarts on every publish and never finishes) —
//     and draw no trails.
//   - A rolling reference draws like a snapshot, one entry per curve; a
//     reference with a σ (rolling, or a snapshot frozen from one) also draws
//     its ±kσ band per curve as two stacked, silent line series (`band:`),
//     around zero in Δ.
//   - The reference draws dashed or as a shaded band; it is not drawn in Δ
//     mode, where each live curve subtracts it (its own entry for a snapshot).
//   - Only what the model marks drawable is drawn.
//   - Nothing is drawn under the drawing rail: the grid's left gutter starts
//     past the rail's right edge (`waveformGridLeft`), and the legend, centred
//     above the plot, is no wider than what keeps it clear of the rail.
//   - The legend never runs into the plot: a legend that wraps at the
//     chart's width pushes the grid down a row per extra row, and one that
//     would take more than its share of the height pages on one row instead
//     (Trace's rule, components/legendLayout). The Y axis's unit, drawn
//     above the grid's left edge, gets a band of its own under a legend that
//     reaches over it.
//
//   - A curve's dash is Trace's pattern for the same wire value
//     (`echartsLineType`), so a dash reads the same in every tool.
//
// The chart source comes from this same builder: the option without
// series, printed through `codeFragment` with data elided.

import {
  LEGEND_PADDING,
  legendLayout,
  legendRowWidth,
  legendTextWidths,
  ONE_ROW_LEGEND,
  type LegendLayout,
} from '../../components/legendLayout';
import { tooltipOption } from '../../plot/readoutDock';
import type { EChartsOption } from 'echarts';
import { codeFragment } from '../codeFragment';
import { LEGEND_MENU_OPTION, quietLegendHover } from '../contextMenu';
import {
  bandId,
  columnOf,
  columns,
  drawnSeries,
  seriesOf,
  X_COLUMN,
  type Series,
  type WaveformPlotInput,
} from './series';

export { decimateInto, WaveformPlotBuffers } from './decimate';
export {
  bandId,
  heldId,
  liveId,
  REF_ID,
  refId,
  renderedXSource,
  SAMPLING_FACTOR,
  trailId,
  X_COLUMN,
  type WaveformCurveFrames,
  type WaveformPlotFrames,
  type WaveformPlotInput,
} from './series';

/** The Waveform chart option. */
export function waveformPlotOption(input: WaveformPlotInput): EChartsOption {
  const { state, model, theme, buffers } = input;
  const drawn = drawnSeries(input);
  const cols = columns(input, drawn);
  const source: Record<string, Float64Array> = { [X_COLUMN]: cols.x };
  const series: Series[] = [];
  for (const d of drawn) {
    const column = columnOf(d, cols, buffers);
    source[d.id] = column;
    series.push(seriesOf(d, column, input.widthPx));
  }
  // The band's upper series is stacked on its lower one: turn the decimated
  // upper edge into the height above the decimated lower edge, in place (the
  // column is this option's own buffer or a view of the band's own array).
  for (const d of drawn) {
    if (d.kind !== 'band-hi' || d.pv === null) continue;
    const lo = source[bandId(d.pv, 'lo')];
    const hi = source[d.id];
    if (lo === undefined || lo.length !== hi.length) continue;
    for (let i = 0; i < hi.length; i++) hi[i] -= lo[i];
  }

  const scale = state.yScale ?? {};
  const fixed = scale.auto === false;
  const xScale = state.xScale ?? {};
  const xFixed = xScale.auto === false;
  const splitLine = { show: state.grid, lineStyle: { color: theme.splitLine } };
  // The axis pointer triggers the axis tooltip, so it is on while either the
  // crosshair or the tooltip is; without the crosshair it draws no line.
  const axisPointer = {
    show: state.crosshair || state.tooltip,
    type: state.crosshair ? ('line' as const) : ('none' as const),
    snap: false,
  };
  const axisStyle = {
    axisLabel: { color: theme.axisLabel },
    axisLine: { lineStyle: { color: theme.axisLine } },
    nameTextStyle: { color: theme.axisName },
    splitLine,
    axisPointer,
  };
  const legendNames: string[] = [];
  for (const d of drawn) {
    if (d.kind === 'trail' || d.kind === 'band-lo' || d.kind === 'band-hi') continue;
    if (!legendNames.includes(d.name)) legendNames.push(d.name);
  }
  const railRight = input.railRight ?? 0;
  const gridLeft = waveformGridLeft(railRight);
  const legend = topLegend(legendNames, input, railRight, gridLeft);

  return {
    animation: false,
    legend: {
      show: state.legend,
      data: legendNames,
      // Not clickable: visibility lives on the Outline eye. Selectable only so
      // a right-click reaches an entry (the signal's menu); a left-click
      // toggles nothing (Plot.tsx).
      ...LEGEND_MENU_OPTION,
      type: legend.layout.scroll ? 'scroll' : 'plain',
      top: LEGEND_TOP,
      ...(legend.width === undefined ? {} : { width: legend.width }),
      textStyle: { color: theme.legend, fontSize: LEGEND_FONT_SIZE },
    },
    // The tooltip and the crosshair are independent: the axis pointers are the
    // crosshair, the strip's tooltip toggle shows or hides the read-out box.
    tooltip: {
      showContent: state.tooltip,
      trigger: 'axis',
      ...(input.readoutDock ? tooltipOption(input.readoutDock) : {}),
      backgroundColor: theme.tooltipBg,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText },
    },
    grid: {
      ...WAVEFORM_GRID_INSETS,
      left: gridLeft,
      top: WAVEFORM_GRID_INSETS.top + legend.layout.extraInset + legend.unitBand,
    },
    dataset: { dimensions: [X_COLUMN, ...drawn.map((d) => d.id)], source },
    xAxis: {
      type: 'value',
      name: model.xAxis.label,
      nameLocation: 'middle',
      nameGap: 30,
      min: xFixed && xScale.min !== undefined ? xScale.min : 'dataMin',
      max: xFixed && xScale.max !== undefined ? xScale.max : 'dataMax',
      ...axisStyle,
    },
    yAxis: {
      type: scale.log ? 'log' : 'value',
      name: model.unit ?? '',
      scale: true,
      ...(fixed && scale.min !== undefined ? { min: scale.min } : {}),
      ...(fixed && scale.max !== undefined ? { max: scale.max } : {}),
      ...axisStyle,
    },
    series: quietLegendHover(series),
  } as EChartsOption;
}

// ------------------------------------------------------------------ layout

/** The grid's insets without a drawing rail and with a legend of one row. */
export const WAVEFORM_GRID_INSETS = { left: 64, right: 24, top: 36, bottom: 48 } as const;

/** The room the Y axis's tick labels have between the rail (or the plot's edge) and the grid. */
const Y_LABEL_ROOM = 56;

/**
 * The grid's left inset. The drawing rail floats over the left gutter, so
 * with a rail whose right edge is at `railRight` the tick labels get their
 * room to the right of it; without one the gutter is the plain inset.
 */
export function waveformGridLeft(railRight = 0): number {
  return Math.max(WAVEFORM_GRID_INSETS.left, railRight + Y_LABEL_ROOM);
}

/** The legend's distance from the chart's top edge. */
const LEGEND_TOP = 4;
/** The legend's text size (ECharts' default, stated so the rows are measured at it). */
const LEGEND_FONT_SIZE = 12;
/** Between the drawing rail's right edge and the legend's nearest entry. */
const LEGEND_RAIL_CLEARANCE = 8;

/** Between the legend's last row and the Y axis's unit, when the row reaches over it. */
const UNIT_BAND = 16;
/** Between the unit and a legend entry beside it, on the same line. */
const UNIT_CLEARANCE = 8;

/** The legend above the plot, as the option draws it. */
interface TopLegend {
  /** The width the entries wrap in; absent while the chart is not measured. */
  width?: number;
  layout: LegendLayout;
  /** What the grid's top inset grows by so the Y axis's unit clears the legend's last row. */
  unitBand: number;
}

/**
 * The legend above the plot in a chart of the input's size: the width its
 * entries wrap in, and the rows they take there. The legend is centred on the
 * chart, so the width leaves the rail's extent free on both sides. The Y
 * axis's unit is drawn above the grid's left edge (`gridLeft`), on the line of
 * the legend's last row: a legend that reaches that far gets the grid moved
 * down by a band, so the two never share a line. Not measured (no size, no
 * canvas) is one row at ECharts' own width.
 */
function topLegend(
  names: readonly string[],
  input: WaveformPlotInput,
  railRight: number,
  gridLeft: number
): TopLegend {
  const size = input.chartSize;
  if (!input.state.legend || size === undefined || !(size.width > 0)) {
    return { layout: ONE_ROW_LEGEND, unitBand: 0 };
  }
  const clear = railRight > 0 ? railRight + LEGEND_RAIL_CLEARANCE : LEGEND_PADDING;
  const width = Math.max(0, Math.floor(size.width - 2 * clear));
  const measured = legendTextWidths(
    [...names, input.model.unit ?? ''],
    input.fontFamily,
    input.measureText,
    LEGEND_FONT_SIZE
  );
  if (measured === null) return { width, layout: ONE_ROW_LEGEND, unitBand: 0 };
  const widths = measured.slice(0, names.length);
  const unitWidth = measured[names.length];
  // `legendLayout` takes the chart's width and leaves the legend's padding out itself.
  const wrapped = legendLayout(widths, width + 2 * LEGEND_PADDING, size.height);
  // ECharts draws an entry wider than the row past the row's ends, which is
  // where the rail is: such a legend pages, which clips it to its width.
  const fits = widths.every((w) => legendRowWidth([w]) <= width);
  const layout: LegendLayout = fits ? wrapped : { rows: 1, scroll: true, extraInset: 0 };
  if (unitWidth === 0 || names.length === 0) return { width, layout, unitBand: 0 };
  // One row that ends short of the unit on both sides shares its line with it.
  const beside = size.width - 2 * (gridLeft + unitWidth / 2 + UNIT_CLEARANCE);
  const besideUnit = layout.rows === 1 && !layout.scroll && legendRowWidth(widths) <= beside;
  return { width, layout, unitBand: besideUnit ? 0 : UNIT_BAND };
}

// ------------------------------------------------------------ chart source

/** The chart option without series. */
export function selectToolFragment(input: WaveformPlotInput): Omit<EChartsOption, 'series'> {
  const option: EChartsOption = { ...waveformPlotOption(input) };
  delete option.series;
  return option;
}

/** The chart source: the option without series, data elided. */
export function toolCodeFragment(input: WaveformPlotInput): string {
  return codeFragment(selectToolFragment(input));
}
