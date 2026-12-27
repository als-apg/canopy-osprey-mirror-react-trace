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
//   - A recorded curve (`recorded:<id>`) has a dataset of its own, the points
//     of its record at their positions. So have the series of a curve whose
//     snapshot came from a record without all its elements: they are drawn at
//     the elements it holds, joined, and break only where a value is missing.
//     The shared dataset stays the first one.
//   - NaN passes through and lines break: no `connectNulls`.
//   - Sampling: `minmax` only when the drawn array is at least SAMPLING_FACTOR
//     × the plot's device-pixel width and holds no NaN, so a dead element is
//     always a gap.
//   - Each y axis has its own scale (auto, min/max, log): `yScale` the left
//     axis, the first unit's, `y2Scale` the right one, the second unit's, which
//     exists only while the model has a second unit. A series names its axis
//     only when it is the right one (`yAxisIndex: 1`), and the one-axis option
//     is exactly what it was before the right axis existed: one `yAxis` object.
//   - With two axes the plot follows Trace's rulers: the right axis sits on
//     the grid's right edge with a gutter of its own (WAVEFORM_RIGHT_INSET),
//     both draw their axis line, only the left one draws grid lines (their
//     ticks fall at different heights), and an axis that carries exactly one
//     drawn curve takes that curve's colour for its line, ticks, labels and
//     unit, so the reader sees which curve reads against which axis (Trace's
//     coloured rulers, Correlation's overlay axes). An axis carrying several
//     curves, or none, keeps the theme's colours.
//   - The X axis is the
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
//     (Trace's rule, components/legendLayout). The y axes' units, drawn
//     above the grid's left edge and, with a right axis, its right edge, get
//     a band of their own under a legend that reaches over either.
//
//   - Every linear axis prints its labels at the precision of its ticks
//     (tickLabels.ts), so an end ECharts labels with a raw extent (a host
//     time base, a zoom) reads like the ticks beside it. An end keeps its
//     label; a regular tick whose label would meet it is not labelled.
//
//   - The hover read-out is read at one x: the X axis's pointer alone
//     triggers it, and it has one row per curve's latest frame and one per
//     reference (hoverReadout.ts). Trails, a frozen shot and band edges are
//     kept out of the tooltip at the series (`tooltip.show: false`). A
//     recorded curve has a row where it has a point at the x that is read; its
//     name, in the legend as well, says when it was recorded.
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
import { readoutFormatter, type ReadoutInput, type ReadoutRow } from './hoverReadout';
import { finiteExtent, tickLabelFormatter, type TickExtent } from './tickLabels';
import {
  WAVEFORM_AXIS2_ID,
  WAVEFORM_AXIS_ID,
  type WaveformAxisId,
  type WaveformAxisScale,
} from './query';
import { LEGEND_MENU_OPTION, quietLegendHover } from '../contextMenu';
import {
  bandId,
  columnOf,
  columns,
  drawnSeries,
  placesOf,
  recordedSeries,
  REF_ID,
  seriesOf,
  X_COLUMN,
  type Drawn,
  type RecordedDrawn,
  type Series,
  type WaveformPlotInput,
} from './series';

export { decimateInto, WaveformPlotBuffers } from './decimate';
export {
  bandId,
  heldId,
  liveId,
  recordedId,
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

/** An ECharts dataset of keyed columns. */
interface Dataset {
  dimensions: string[];
  source: Record<string, Float64Array>;
}

/** The Waveform chart option. */
export function waveformPlotOption(input: WaveformPlotInput): EChartsOption {
  const { state, model, theme, buffers } = input;
  const drawn = drawnSeries(input);
  const cols = columns(input, drawn);
  const recorded = recordedSeries(input);
  const datasets: Dataset[] = [{ dimensions: [X_COLUMN], source: { [X_COLUMN]: cols.x } }];
  const series: Series[] = [];
  /** The columns as drawn, by series id. */
  const source: Record<string, Float64Array> = {};
  const add = (d: Drawn, column: Float64Array, datasetIndex: number) => {
    const { dimensions, source: into } = datasets[datasetIndex];
    dimensions.push(d.id);
    into[d.id] = column;
    source[d.id] = column;
    series.push(seriesOf(d, column, input.widthPx, datasetIndex));
  };
  // The dataset of the series that share `key`: the elements, or the positions.
  const indexes = new Map<object, number>();
  const datasetOf = (key: object, x: () => Float64Array): number => {
    const known = indexes.get(key);
    if (known !== undefined) return known;
    indexes.set(key, datasets.length);
    return datasets.push({ dimensions: [X_COLUMN], source: { [X_COLUMN]: x() } }) - 1;
  };
  for (const d of recorded)
    add(
      d,
      d.values,
      datasetOf(d.x, () => d.x)
    );
  for (const d of drawn) {
    const { elements } = d;
    const at = elements === undefined ? 0 : datasetOf(elements, () => placesOf(elements, cols).x);
    add(d, columnOf(d, cols, buffers), at);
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

  const xScale = state.xScale ?? {};
  const xFixed = xScale.auto === false;
  // The X extent ECharts draws: the set range, else the data's (`dataMin`/`dataMax`).
  const xExtent =
    xFixed && xScale.min !== undefined && xScale.max !== undefined
      ? { min: xScale.min, max: xScale.max }
      : extentOver(datasets);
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
  };
  // The read-out is read at one x. A y axis's pointer is the crosshair's
  // other line only: left to trigger the tooltip as well, it adds a block of
  // its own to the box, the series nearest the cursor's height on that axis.
  const yAxisPointer = { ...axisPointer, triggerTooltip: false };
  // A linear axis's labels. An end of the axis that is not a tick keeps its
  // label, and the regular tick beside it gives way when the two would meet
  // (`300` beside an end at `324`): ECharts measures the drawn labels, with
  // their margins (`hideOverlap`), and drops the inner one of the pair.
  const linearAxisLabel = (extent: TickExtent | undefined) => ({
    ...axisStyle.axisLabel,
    formatter: tickLabelFormatter(extent),
    showMinLabel: true,
    showMaxLabel: true,
    hideOverlap: true,
  });
  const legendNames: string[] = [];
  for (const d of [...drawn, ...recorded]) {
    if (d.kind === 'trail' || d.kind === 'band-lo' || d.kind === 'band-hi') continue;
    if (!legendNames.includes(d.name)) legendNames.push(d.name);
  }
  const railRight = input.railRight ?? 0;
  const gridLeft = waveformGridLeft(railRight);
  const twoAxes = model.unit2 !== null;
  const gridRight = twoAxes ? WAVEFORM_RIGHT_INSET : WAVEFORM_GRID_INSETS.right;
  const legend = topLegend(legendNames, input, railRight, gridLeft, gridRight);

  const yAxisOf = (scale: WaveformAxisScale, name: string) => {
    const fixed = scale.auto === false;
    const extent =
      fixed && scale.min !== undefined && scale.max !== undefined
        ? { min: scale.min, max: scale.max }
        : undefined;
    return {
      type: scale.log ? 'log' : 'value',
      name,
      scale: true,
      ...(fixed && scale.min !== undefined ? { min: scale.min } : {}),
      ...(fixed && scale.max !== undefined ? { max: scale.max } : {}),
      ...axisStyle,
      axisPointer: yAxisPointer,
      // A log axis labels its powers itself.
      ...(scale.log ? {} : { axisLabel: linearAxisLabel(extent) }),
    };
  };
  const left = yAxisOf(state.yScale ?? {}, model.unit ?? '');
  let yAxis: Record<string, unknown> | Record<string, unknown>[] = left;
  if (twoAxes) {
    // The colour an axis takes: its one drawn curve's, else the theme's (undefined).
    const rulerColor = (axis: WaveformAxisId): string | undefined => {
      const curves = [...drawn, ...recorded].filter((d) => d.kind === 'live' && d.axis === axis);
      return curves.length === 1 ? curves[0].color : undefined;
    };
    const ruler = (axis: WaveformAxisId, base: { axisLabel: object }) => {
      const color = rulerColor(axis);
      const lineColor = color ?? theme.axisLine;
      return {
        axisLine: { show: true, lineStyle: { color: lineColor } },
        axisTick: { show: true, lineStyle: { color: lineColor } },
        axisLabel: { ...base.axisLabel, color: color ?? theme.axisLabel },
        nameTextStyle: { color: color ?? theme.axisName },
      };
    };
    const right = yAxisOf(state.y2Scale ?? {}, model.unit2 ?? '');
    yAxis = [
      { ...left, ...ruler(WAVEFORM_AXIS_ID, left) },
      {
        ...right,
        position: 'right',
        ...ruler(WAVEFORM_AXIS2_ID, right),
        splitLine: { show: false },
      },
    ];
  }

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
      formatter: readout(
        [
          ...readoutRows(drawn, source, input).map((row) => ({
            row,
            x: datasets.find((set) => set.dimensions.includes(row.id))!.source[X_COLUMN],
          })),
          ...recordedRows(recorded),
        ],
        { xExtent, muted: theme.tooltipMuted }
      ),
      ...(input.readoutDock ? tooltipOption(input.readoutDock) : {}),
      backgroundColor: theme.tooltipBg,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText },
    },
    grid: {
      ...WAVEFORM_GRID_INSETS,
      left: gridLeft,
      right: gridRight,
      top: WAVEFORM_GRID_INSETS.top + legend.layout.extraInset + legend.unitBand,
    },
    dataset: datasets.length === 1 ? datasets[0] : datasets,
    xAxis: {
      type: 'value',
      name: model.xAxis.label,
      nameLocation: 'middle',
      nameGap: 30,
      min: xFixed && xScale.min !== undefined ? xScale.min : 'dataMin',
      max: xFixed && xScale.max !== undefined ? xScale.max : 'dataMax',
      ...axisStyle,
      axisPointer,
      axisLabel: linearAxisLabel(xExtent),
    },
    yAxis,
    series: quietLegendHover(series),
  } as EChartsOption;
}

// ---------------------------------------------------------------- read-out

/**
 * The series the hover read-out has a row for: each curve's latest frame in
 * curve order, then the references. A reference entry reads in its curve's
 * unit, a PV reference in its axis's.
 */
function readoutRows(
  drawn: readonly Drawn[],
  source: Readonly<Record<string, Float64Array>>,
  input: WaveformPlotInput
): ReadoutRow[] {
  const { model } = input;
  const egu = new Map(model.live.map((row) => [row.pv, row.egu]));
  const unitOf = (d: Drawn): string =>
    d.id === REF_ID || d.pv === null
      ? ((d.axis === WAVEFORM_AXIS2_ID ? model.unit2 : model.unit) ?? '')
      : (egu.get(d.pv) ?? '');
  const row = (d: Drawn): ReadoutRow => ({
    id: d.id,
    name: d.name,
    color: d.color,
    unit: unitOf(d),
    values: source[d.id],
  });
  return [
    ...drawn.filter((d) => d.kind === 'live').map(row),
    ...drawn.filter((d) => d.kind === 'ref').map(row),
  ];
}

function recordedRows(recorded: readonly RecordedDrawn[]): PlacedRow[] {
  const inOrder = ['live', 'ref'].flatMap((kind) => recorded.filter((d) => d.kind === kind));
  return inOrder.map(({ id, name, color, unit, values, x }) => ({
    row: { id, name, color, unit, values },
    x,
  }));
}

/** A row and the positions of its values. */
interface PlacedRow {
  row: ReadoutRow;
  x: Float64Array;
}

/** The formatter over rows with positions of their own: the first row that is shown gives the header. */
function readout(
  placed: readonly PlacedRow[],
  rest: Pick<ReadoutInput, 'xExtent' | 'muted'>
): (params: unknown) => string {
  const rows = placed.map(({ row }) => row);
  return (params) => {
    const shown = new Set((Array.isArray(params) ? params : [params]).map((p) => p?.seriesId));
    const x = placed.find(({ row }) => shown.has(row.id))?.x ?? [];
    return readoutFormatter({ rows, x, ...rest })(params);
  };
}

/** The X extent over all datasets, or undefined without a finite position. */
function extentOver(datasets: readonly Dataset[]): TickExtent | undefined {
  const ends = datasets.flatMap(({ source }) => {
    const extent = finiteExtent(source[X_COLUMN]);
    return extent === undefined ? [] : [extent.min, extent.max];
  });
  return finiteExtent(ends);
}

// ------------------------------------------------------------------ layout

/** The grid's insets without a drawing rail and with a legend of one row. */
export const WAVEFORM_GRID_INSETS = { left: 64, right: 24, top: 36, bottom: 48 } as const;

/**
 * The grid's right inset with a right axis: room for its tick labels between
 * the grid and the plot's right edge, as the left axis has without a rail.
 */
export const WAVEFORM_RIGHT_INSET = 64;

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

/** Between the legend's last row and the y axes' units, when the row reaches over one. */
const UNIT_BAND = 16;
/** Between the unit and a legend entry beside it, on the same line. */
const UNIT_CLEARANCE = 8;

/** The legend above the plot, as the option draws it. */
interface TopLegend {
  /** The width the entries wrap in; absent while the chart is not measured. */
  width?: number;
  layout: LegendLayout;
  /** What the grid's top inset grows by so the y axes' units clear the legend's last row. */
  unitBand: number;
}

/**
 * The legend above the plot in a chart of the input's size: the width its
 * entries wrap in, and the rows they take there. The legend is centred on the
 * chart, so the width leaves the rail's extent free on both sides. The left
 * axis's unit is drawn above the grid's left edge (`gridLeft`) and the right
 * axis's above its right edge (`gridRight` in from the chart's), on the line
 * of the legend's last row: a legend that reaches either gets the grid moved
 * down by a band, so the two never share a line. Not measured (no size, no
 * canvas) is one row at ECharts' own width.
 */
function topLegend(
  names: readonly string[],
  input: WaveformPlotInput,
  railRight: number,
  gridLeft: number,
  gridRight: number
): TopLegend {
  const size = input.chartSize;
  if (!input.state.legend || size === undefined || !(size.width > 0)) {
    return { layout: ONE_ROW_LEGEND, unitBand: 0 };
  }
  const clear = railRight > 0 ? railRight + LEGEND_RAIL_CLEARANCE : LEGEND_PADDING;
  const width = Math.max(0, Math.floor(size.width - 2 * clear));
  const measured = legendTextWidths(
    [...names, input.model.unit ?? '', input.model.unit2 ?? ''],
    input.fontFamily,
    input.measureText,
    LEGEND_FONT_SIZE
  );
  if (measured === null) return { width, layout: ONE_ROW_LEGEND, unitBand: 0 };
  const widths = measured.slice(0, names.length);
  const [unitWidth, unit2Width] = measured.slice(names.length);
  // `legendLayout` takes the chart's width and leaves the legend's padding out itself.
  const wrapped = legendLayout(widths, width + 2 * LEGEND_PADDING, size.height);
  // ECharts draws an entry wider than the row past the row's ends, which is
  // where the rail is: such a legend pages, which clips it to its width.
  const fits = widths.every((w) => legendRowWidth([w]) <= width);
  const layout: LegendLayout = fits ? wrapped : { rows: 1, scroll: true, extraInset: 0 };
  if ((unitWidth === 0 && unit2Width === 0) || names.length === 0) {
    return { width, layout, unitBand: 0 };
  }
  // One centred row that ends short of the units on both sides shares their line.
  const reach = Math.max(
    unitWidth === 0 ? 0 : gridLeft + unitWidth / 2,
    unit2Width === 0 ? 0 : gridRight + unit2Width / 2
  );
  const beside = size.width - 2 * (reach + UNIT_CLEARANCE);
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
