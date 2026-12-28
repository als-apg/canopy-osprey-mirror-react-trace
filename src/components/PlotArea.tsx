import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { ECharts, EChartsOption } from 'echarts';
import { ErrorBoundary, useChartFont, useColorMode } from '@slaclab/canopy-shell';
import { CanopyChart, useChartTheme } from '@slaclab/canopy-charts';
import { useDrawingTheme } from '../annotationTheme';
import { Add, Close, ColumnDependency, Grid, Launch, Login, Maximize } from '@carbon/icons-react';
import type { Axis, Plot } from '../types';
import { DROP_LABEL_ATTR, DROP_TARGET_ATTR } from '../workbench/dropTarget';
import type { ArchiveSeriesResult } from '../hooks/useArchiveSeries';
import type { LiveSeriesResult } from '../hooks/useLiveSeries';
import type { FormulaSeriesResult } from '../hooks/useFormulaSeries';
import {
  isAtNow,
  nsToMs,
  relativeSpanFor,
  resolveTimeWindow,
  windowMsToNs,
  windowNsToMs,
  type TimeWindowMs,
  type TimeWindowNs,
} from '../api/time';
import {
  buildProjection,
  createProjectionStore,
  isPlotChrome,
  stretchFactorX,
  type ProjectionInstance,
} from '../plot/geometry';
import { nearestCurve, type CurveSeries } from '../plot/nearestCurve';
import { attachReadoutDrag, createReadoutDock, projectionArea } from '../plot/readoutDock';
import { siteDefaults } from '../site/store';
import type { OverlayHandle } from '../annotations/AnnotationLayer';
import type { Annotation } from '../annotations/model';
import { AxisBadges } from '../tools/trace/plot/AxisBadges';
import { DrawingRail } from '../annotations/DrawingRail';
import { RAIL_RIGHT, railRight as railRightOf } from '../annotations/railMetrics';
import { PlotTabName } from './PlotTabName';
import { AxisMenu, TimeBandMenu } from '../tools/trace/plot/menus';
import { BUILTIN_CATALOG } from '../annotations/catalog';
import { DrawingLayers, DrawingRailFor } from '../annotations/host/DrawingOverlay';
import { isEmbedded } from '../embed/embedded';
import { DrawingStatusLine } from '../annotations/host/DrawingStatusLine';
import {
  useDrawingHost,
  useDrawingPlotMenu,
  type DrawingHost,
} from '../annotations/host/useDrawingHost';
import { useTraceHostConfig } from '../tools/trace/drawing/useTraceHostConfig';
import {
  legendPlacementOf,
  plotLayoutOf,
  tracePlotView,
  type PlotLayout,
} from '../tools/trace/plotView';
import { SideLegend } from '../plot/SideLegend';
import { sideLegendOneLine, sideLegendStacks } from '../plot/sideLegendLayout';
import { sideLegendRows } from './sideLegendRows';
import type { PlotView } from '../plot/plotToggles';
import { useTraceDrawingDocument } from '../tools/trace/drawing/document';
import { RangeControls } from '../tools/trace/plot/RangeControls';
import { LayoutControls, PlotToolbar } from '../tools/trace/plot/LayoutControls';
import { DEFAULT_TOOL_PREFS, type AnnotationToolPrefs } from '../annotations/tools';
import { isNavigationCommand, PAN_STEP, ZOOM_STEP } from '../annotations/keys';
import { resolveKey } from '../tools/trace/drawing/builtin';
import {
  allLoadedXAxis,
  panTime,
  stretchTimeRightAnchored,
  zoomTimeAt,
  type LoadedResults,
} from '../tools/trace/drawing/time';
import { traceLabel } from '../traceLabel';
import { useLatest } from '../workbench/useLatest';
import { useContextMenu } from '../workbench/contextMenu/context';
import { LegendMenu, quietLegendHover } from '../tools/contextMenu';
import { TraceCursorContext, tracePointMenu } from '../tools/trace/menu';
import { useElementHeight } from '../hooks/useElementHeight';
import { useElementWidth } from '../hooks/useElementWidth';
import type { PngSource } from '../io/exportPlotImage';
import {
  PLOT_CAPTURE_PIXEL_RATIO,
  composePlotCapture,
  registerPlotChart,
  type CapturableChart,
} from '../capturePlot';
import { StatisticsPanel } from '../statistics/StatisticsPanel';
import { useStatistics } from '../statistics/useStatistics';
import {
  frameClockMs,
  plotMetrics,
  recordedStatistics,
  TRACE_METRICS,
  traceStatFrame,
  traceUnitOf,
  type RecordedStatistics,
  type StoredStatistics,
} from '../tools/trace/metrics';
import {
  bandAt,
  usePlotGestures,
  type GestureAxis,
  type GestureGrid,
  type PlotGestureSurface,
  type SideAxis,
  type XBandDrag,
} from '../plot/gestures';
import {
  AXIS_OFFSET,
  axisHitZonesOf,
  hitTestAxis,
  hitTestTimeBand,
  type AxisHitZone,
  type GridBand,
} from './axisHitTest';
import { drawnTraces, focusedTrace, rulerSettings } from './effectiveRulers';
import {
  loadedCurves,
  overlaidPlot,
  withoutRecordedGaps,
  type PlotOverlay,
} from './record/overlay';
import { extensionAnchor } from './traceGaps';
import {
  notArchivedPvs,
  buildPlotOption,
  GRID_TOP,
  plotLayout,
  plotLegendLayout,
  useTraceData,
  useTraceSamples,
} from './plotOption';
import { refreshIntervalMs } from '../hooks/useAutoScrollTimers';
import { useFollowNow } from '../hooks/useFollowNow';

/** The id of Trace's one X axis, the time window, as the gesture layer names it. */
const TIME_AXIS_ID = 'time';

// The slice of ECharts' chart model that axis reads use.
type AxisModel = { axis?: { scale?: { getExtent: () => [number, number] } } };
type ChartModel = { getComponent: (mainType: string, idx: number) => AxisModel | undefined };

// The chart's model, or null while it has none: echarts-for-react's throwaway
// measuring instance can fire events before its model exists, and dispose()
// drops it. ECharts' typings keep getModel() private, so this is the one place
// that reaches past them.
function chartModel(chart: ECharts): ChartModel | null {
  return (chart as unknown as { getModel: () => ChartModel | null | undefined }).getModel() ?? null;
}

// An axis's current computed [min, max], or null when the chart has no model
// yet or no such axis.
function getAxisExtent(
  chart: ECharts,
  axisType: 'xAxis' | 'yAxis',
  idx: number
): [number, number] | null {
  const ext = chartModel(chart)?.getComponent(axisType, idx)?.axis?.scale?.getExtent();
  return ext ? [ext[0], ext[1]] : null;
}

// The tab bar's squeeze rules (see PlotArea): the strip and the range chips
// shrink in proportion to their content and scroll sideways; the view and Add
// plot buttons keep their size.
const TAB_STRIP_STYLE: CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0,
  overflowX: 'auto',
  overflowY: 'hidden',
  scrollbarWidth: 'thin',
};
const TAB_CONTROLS_STYLE: CSSProperties = { flexShrink: 1, minWidth: 0 };
const TAB_RANGE_SITE_STYLE: CSSProperties = {
  marginRight: 6,
  flex: '0 1 auto',
  minWidth: 0,
  overflowX: 'auto',
  overflowY: 'hidden',
  scrollbarWidth: 'thin',
};

/**
 * A plot's tab or grid cell as a drop target for a Signals card (the workbench
 * Outline's `[data-workbench-drop]`, Trace's `ops.drop`): every plot but the
 * active one, whose curves the Signals pane lists.
 */
function dropTargetProps(plot: Plot, activePlotId: string): Record<string, string> {
  return plot.id === activePlotId
    ? {}
    : { [DROP_TARGET_ATTR]: plot.id, [DROP_LABEL_ATTR]: plot.title };
}

interface PlotAreaProps extends AnnotationChannel {
  plots: Plot[];
  activePlotId: string;
  viewMode: 'tabs' | 'grid';
  archiveResultsByPlot: Map<string, Map<string, ArchiveSeriesResult>>;
  liveResultsByPlot: Map<string, Map<string, LiveSeriesResult>>;
  formulaResultsByPlot: Map<string, Map<string, FormulaSeriesResult>>;
  onSetActivePlot: (id: string) => void;
  onAddPlot: () => void;
  onRemovePlot: (id: string) => void;
  /** Renames a plot from its tab (double-click the name). Without it the name is plain text. */
  onRenamePlot?: (id: string, title: string) => void;
  onSetViewMode: (mode: 'tabs' | 'grid') => void;
  onPopOutPlot: (id: string) => void;
  /** Plot IDs currently detached into their own windows. */
  detachedPlotIds: string[];
  onDetachPlot: (id: string) => void;
  onReattachPlot: (id: string) => void;
  /**
   * The one window-write path: gesture tasks call it with the new
   * visible window; `follow` records the display window only.
   */
  onViewWindowChange?: (plotId: string, window: TimeWindowNs, opts?: { follow?: boolean }) => void;
  /**
   * Each plot's display window (TraceApp's `displayWindowByPlotId`): the
   * controlled `viewWindowNs` of every mount, so the chart shows exactly it.
   */
  displayWindowByPlotId: ReadonlyMap<string, TimeWindowNs>;
  /** The instant each plot's time axis ends at (TraceApp's `axisEndFor`, see axisEndMs). */
  axisEndFor?: (plotId: string) => number;
  /** Whether each plot tracks "now" (TraceApp's `followingFor`, see isFollowing). */
  followingFor?: (plotId: string) => boolean;
  /** What each plot draws of a record; a plot absent from it has live curves only. */
  overlayByPlotId?: ReadonlyMap<string, PlotOverlay>;
  /** The statistics the record holds, for the curves of `overlayByPlotId`. */
  storedStatistics?: StoredStatistics;
  onAxisRangesChange?: (plotId: string, ranges: Map<string, [number, number]>) => void;
  /** Commits a per-axis min/max (or autoScale flip) from a direct axis pan/zoom. */
  onUpdateAxis?: (plotId: string, axisId: string, updates: Partial<Axis>) => void;
  /**
   * Writes a plot's x-axis (a range pick: All, a follow-live stretch, a chip).
   * The new `xAxis` identity drops the plot's view window and re-enables
   * autoscroll.
   */
  onApplyXAxis?: (plotId: string, xAxis: Plot['xAxis']) => void;
  /** Publishes each plot's ECharts instance for PNG capture (active=false on unmount). */
  onChartInstance?: (plotId: string, instance: PngSource, active: boolean) => void;
  /**
   * Each plot's statistics window (TraceApp's `statsWindowByPlotId`: the
   * debounced fetch window, else its relative range against the frozen "now");
   * a plot absent from it resolves its own, quantised to the second.
   */
  statsWindowByPlotId?: ReadonlyMap<string, TimeWindowNs>;
  /** The last relative range each plot showed this session (TraceApp's `lastRelativeSpan`), Now's target. */
  lastRelativeSpanFor?: (plotId: string) => string | undefined;
  /**
   * The host's tile bar draws the verbs, the layout toggle among them: no Tab
   * view / Grid view pair in-frame; Add plot and the range controls stay.
   */
  hostBar?: boolean;
}

/**
 * The drawing channel TraceApp holds for every plot; each
 * mount gets its own plot's slice through `annotationMountProps`.
 */
export interface AnnotationChannel {
  /** Plot ids whose drawings are hidden (TraceApp's `ui.annotationsHidden`). */
  annotationsHiddenPlotIds?: ReadonlySet<string>;
  /** Each plot's drawing-tool prefs (TraceApp's `annotationPrefs`); absent = defaults. */
  annotationPrefsByPlot?: ReadonlyMap<string, AnnotationToolPrefs>;
  /** Patches one plot's drawing-tool prefs (tool, stay, magnet). */
  onAnnotationPrefs?: (plotId: string, patch: Partial<AnnotationToolPrefs>) => void;
  /** The selected drawing's id (an `item`/`annotation` selection), else null. */
  selectedAnnotationId?: string | null;
  /** Selects a drawing of `plotId` (`null` = none) on TraceApp's selection store. */
  onSelectAnnotation?: (plotId: string, id: string | null) => void;
  /**
   * Applies one drawing gesture to `plotId`'s list:
   * TraceApp runs `update()` with `withAnnotations(plot, fn(plot.annotations))`.
   */
  onCommitAnnotations?: (
    plotId: string,
    fn: (list: Annotation[]) => Annotation[],
    label: string
  ) => void;
  /** Writes one plot's hide-all (TraceApp's `ui.setAnnotationsHidden`). */
  onAnnotationsHidden?: (plotId: string, on: boolean) => void;
  /** Patches one plot's view settings (the strip's tooltip and drag mode). */
  onPlotView?: (plotId: string, patch: Partial<PlotView>) => void;
  /** Sets one plot's rulers or legend (`withPlotLayout`), from the plot's own controls. */
  onPlotLayout?: (plotId: string, patch: Partial<PlotLayout>) => void;
  /** Each plot's curve in focus (TraceApp's `focusedTraceByPlot`); absent = the first drawn. */
  focusedTraceByPlot?: ReadonlyMap<string, string>;
  /** Puts a curve of `plotId` in focus. */
  onFocusTrace?: (plotId: string, traceId: string) => void;
}

/** The drawing props of one plot's mount, from the channel (tab, grid, fullscreen, detached). */
// eslint-disable-next-line react-refresh/only-export-components -- shared by TraceApp's fullscreen and detached mounts
export function annotationMountProps(
  plotId: string,
  channel: AnnotationChannel
): Pick<
  SinglePlotProps,
  | 'annotationsHidden'
  | 'annotationPrefs'
  | 'onAnnotationPrefs'
  | 'selectedAnnotationId'
  | 'onSelectAnnotation'
  | 'onCommitAnnotations'
  | 'onAnnotationsHidden'
  | 'onPlotView'
  | 'onPlotLayout'
  | 'focusedTraceId'
  | 'onFocusTrace'
> {
  const {
    onAnnotationPrefs,
    onSelectAnnotation,
    onCommitAnnotations,
    onAnnotationsHidden,
    onPlotView,
    onPlotLayout,
    onFocusTrace,
  } = channel;
  return {
    annotationsHidden: channel.annotationsHiddenPlotIds?.has(plotId) === true,
    annotationPrefs: channel.annotationPrefsByPlot?.get(plotId) ?? DEFAULT_TOOL_PREFS,
    onAnnotationPrefs: onAnnotationPrefs
      ? (patch: Partial<AnnotationToolPrefs>) => onAnnotationPrefs(plotId, patch)
      : undefined,
    selectedAnnotationId: channel.selectedAnnotationId ?? null,
    onSelectAnnotation: onSelectAnnotation
      ? (id: string | null) => onSelectAnnotation(plotId, id)
      : undefined,
    onCommitAnnotations: onCommitAnnotations
      ? (fn: (list: Annotation[]) => Annotation[], label: string) =>
          onCommitAnnotations(plotId, fn, label)
      : undefined,
    onAnnotationsHidden: onAnnotationsHidden
      ? (on: boolean) => onAnnotationsHidden(plotId, on)
      : undefined,
    onPlotView: onPlotView ? (patch: Partial<PlotView>) => onPlotView(plotId, patch) : undefined,
    onPlotLayout: onPlotLayout
      ? (patch: Partial<PlotLayout>) => onPlotLayout(plotId, patch)
      : undefined,
    focusedTraceId: channel.focusedTraceByPlot?.get(plotId) ?? null,
    onFocusTrace: onFocusTrace ? (traceId: string) => onFocusTrace(plotId, traceId) : undefined,
  };
}

// Shown in the main window where a detached plot's chart would otherwise be.
function DetachedPlaceholder({ title, onReattach }: { title: string; onReattach: () => void }) {
  return (
    <div className="plot-detached-placeholder">
      <Launch size={24} />
      <span className="plot-detached-placeholder__title">{title} is detached</span>
      <span className="plot-detached-placeholder__hint">Open in its own window</span>
      <button className="plot-detached-placeholder__btn" onClick={onReattach}>
        <Login size={16} />
        Reattach
      </button>
    </div>
  );
}

interface SinglePlotProps {
  plot: Plot;
  archiveResults: Map<string, ArchiveSeriesResult>;
  liveResults: Map<string, LiveSeriesResult>;
  formulaResults: Map<string, FormulaSeriesResult>;
  /**
   * Writes a new visible window. Only gesture handlers call it; the
   * chart itself never reports a window (the inside dataZoom is retired).
   */
  onViewWindowChange?: (window: TimeWindowNs, opts?: { follow?: boolean }) => void;
  /**
   * The controlled visible window: the x axis spans exactly it and every
   * series is cut to it. TraceApp feeds it from `displayWindowByPlotId`; it is
   * never re-resolved from the clock here. Absent (tests, a mount without a
   * window yet) the chart shows the plot's configured range.
   */
  viewWindowNs?: TimeWindowNs;
  /**
   * The instant the plot's time range ends at, from the app (see axisEndMs):
   * the plot's autoscroll clock, or the newest live sample past it while
   * following. The chart never reads the wall clock for it, so a re-render
   * can't move the axis.
   */
  endMs?: number;
  /**
   * True while the plot tracks "now" (see isFollowing). The axis then also
   * scrolls on animation frames between clock ticks (useFollowNow), and
   * `viewWindowNs` is the configured range ending at the scrolled instant.
   */
  following?: boolean;
  /**
   * The recorded curves drawn beside the plot's own, and the time offset of
   * those. The window and `endMs` are on the axis; the results are not moved.
   */
  overlay?: PlotOverlay;
  /** The statistics the record holds of the curves in `overlay` (PlotWithStatistics). */
  storedStatistics?: StoredStatistics;
  /** The resolved window the statistics are computed over (PlotWithStatistics). */
  statsWindowNs?: TimeWindowNs;
  onAxisRangesChange?: (ranges: Map<string, [number, number]>) => void;
  /**
   * Commits a per-axis min/max (or autoScale flip) when the user drags or wheels
   * directly on a Y-axis band. See the per-axis pointer listeners in SinglePlot.
   */
  onUpdateAxis?: (axisId: string, updates: Partial<Axis>) => void;
  /**
   * Writes this plot's x-axis; the new identity resets the view window and
   * re-enables autoscroll.
   */
  onApplyXAxis?: (xAxis: Plot['xAxis']) => void;
  /**
   * True when this instance is the fullscreen (popped-out) copy of a plot. The
   * in-window copy stays mounted underneath with the same `data-plot-id`, so
   * this marks which one a print snapshot should capture; see capturePlotPng.
   */
  fullscreen?: boolean;
  /**
   * Publishes this plot's live ECharts instance so the app can capture it as a
   * PNG for e-log posting. Called with active=true after mount, active=false on
   * unmount; the same instance object is passed both times so a registry can
   * match by identity (a plot can be mounted twice, e.g. grid + fullscreen).
   */
  onChartInstance?: (instance: PngSource, active: boolean) => void;
  /**
   * The drawing channel, read by the drawing overlay.
   * `annotationsHidden`: this plot's drawings are hidden (hide-all, session
   * only — no `Plot` field). `annotationPrefs`: this plot's tool prefs;
   * `onAnnotationPrefs` patches them. `selectedAnnotationId`: the selected
   * drawing, if any; `onSelectAnnotation` selects one (`null` = none).
   */
  annotationsHidden?: boolean;
  annotationPrefs?: AnnotationToolPrefs;
  onAnnotationPrefs?: (patch: Partial<AnnotationToolPrefs>) => void;
  selectedAnnotationId?: string | null;
  onSelectAnnotation?: (id: string | null) => void;
  /** Applies one drawing gesture's edit to this plot's drawings. */
  onCommitAnnotations?: (fn: (list: Annotation[]) => Annotation[], label: string) => void;
  /** Writes this plot's hide-all from the drawing rail. */
  onAnnotationsHidden?: (on: boolean) => void;
  /** Patches this plot's view settings from the strip (tooltip, drag mode). */
  onPlotView?: (patch: Partial<PlotView>) => void;
  /** Sets this plot's rulers or legend from its right-click menu. */
  onPlotLayout?: (patch: Partial<PlotLayout>) => void;
  /**
   * The curve in focus (session only, no `Plot` field): with Rulers on
   * "Focused curve" its axis draws the one ruler. Absent, or naming a curve
   * that is not drawn, the first drawn curve is in focus.
   */
  focusedTraceId?: string | null;
  /** Puts a curve in focus (a click near it in the plot area). */
  onFocusTrace?: (traceId: string) => void;
  /**
   * This plot's position in the plot list. Embedded, only the first plot is
   * saved in the tile; the status line of any other says so.
   */
  plotIndex?: number;
}

/**
 * What the drawing overlay exposes to its plot: `AnnotationLayer` attaches it
 * to the `overlayRef` SinglePlot owns, via useImperativeHandle. While no overlay is mounted the ref stays null and nothing
 * is claimed.
 */
export type { OverlayHandle };

export function SinglePlot({
  plot: ownPlot,
  archiveResults: ownArchive,
  liveResults: ownLive,
  formulaResults: ownFormula,
  overlay,
  viewWindowNs: viewWindowProp,
  endMs,
  following = false,
  onViewWindowChange,
  onAxisRangesChange,
  onUpdateAxis,
  onApplyXAxis,
  fullscreen,
  onChartInstance,
  annotationsHidden,
  annotationPrefs,
  onAnnotationPrefs,
  selectedAnnotationId,
  onSelectAnnotation,
  onCommitAnnotations,
  onAnnotationsHidden,
  onPlotView,
  onPlotLayout,
  focusedTraceId,
  onFocusTrace,
  plotIndex,
}: SinglePlotProps) {
  // The plot as it is drawn: every curve on the time axis, with the recorded
  // ones after its own. Without a record it is the plot itself.
  const drawnPlot = overlaidPlot(
    {
      plot: ownPlot,
      archiveResults: ownArchive,
      liveResults: ownLive,
      formulaResults: ownFormula,
    },
    overlay
  );
  const { plot, archiveResults, liveResults, formulaResults } = drawnPlot;
  // The canopy-charts theme of the current canopy-shell colour mode, with
  // the drawing colours layered on (annotationTheme.ts).
  const { colorMode } = useColorMode();
  const theme = useDrawingTheme();
  // The x of the rail's right edge. The rail wraps onto more columns in a plot
  // too short for one, and says so.
  const [railEdge, setRailEdge] = useState(RAIL_RIGHT);
  const handleRailColumns = useCallback((columns: number) => setRailEdge(railRightOf(columns)), []);
  // The drawing rail mounts unless Display › Drawing tools is off or nothing
  // drives it; while it does, the left gutter widens so the outermost Y axis
  // name clears it, in the option and the hit-zones alike.
  const railShown =
    plot.showDrawingTools !== false &&
    (onAnnotationPrefs !== undefined ||
      onAnnotationsHidden !== undefined ||
      onPlotView !== undefined);
  const railRight = railShown ? railEdge : 0;
  // Embedded in a host tile (the page query does not change while mounted).
  const [embedded] = useState(isEmbedded);
  const visibleAxes = plot.axes.filter((a) => a.visible);
  // Slots, sides and grid insets, under the plot's Rulers setting and the
  // curve in focus (effectiveRulers.ts). The bottom inset is for a legend of
  // one row; `layout` below has the measured one.
  const baseLayout = plotLayout(visibleAxes, railRight, rulerSettings(plot, focusedTraceId));
  const { axisIndexMap, sideIndexMap, sideMap, gridLeft, gridRight } = baseLayout;
  // The visible axes that draw a ruler, where the auto-scale badges sit. One
  // without only scales its curves.
  const rulerAxes = visibleAxes.filter((a) => sideMap.has(a.id));
  // One line-data map per result change, shared by the option builder and the
  // drawing overlay instead of recomputed on every render; the samples feed the
  // tooltip and the INVALID markers.
  const traceData = useTraceData(plot.traces, archiveResults, liveResults, formulaResults);
  const allSamples = useTraceSamples(plot.traces, archiveResults, liveResults, formulaResults);
  const samples = useMemo(
    () => withoutRecordedGaps(allSamples, drawnPlot),
    [allSamples, drawnPlot]
  );
  // The overlay's curves (magnet candidates, the measure's adopted curve, the
  // style panel's curve colours) and the binned-archive facts its measure
  // card reads.
  const overlayTraces = useMemo(
    () =>
      plot.traces
        .filter((t) => t.visible)
        .map((t) => ({
          id: t.id,
          axisId: t.axisId,
          color: t.color,
          name: t.displayName || t.pvName,
        })),
    [plot.traces]
  );
  const { binnedTraceIds, archiveEndMs } = useMemo(() => {
    const ids = new Set<string>();
    const ends = new Map<string, number>();
    for (const [id, result] of archiveResults) {
      if (result.mode !== 'binned') continue;
      ids.add(id);
      const last = result.mean[result.mean.length - 1];
      if (last) ends.set(id, last.time);
    }
    return {
      binnedTraceIds: ids as ReadonlySet<string>,
      archiveEndMs: ends as ReadonlyMap<string, number>,
    };
  }, [archiveResults]);

  // The chart's ECharts instance. CanopyChart hands over each new instance
  // through onReady (after the first render and after any re-init) but never
  // reports a disposal, so reads go through liveChart(), which treats a
  // disposed instance as no instance.
  const chartRef = useRef<ECharts | null>(null);
  const liveChart = useCallback((): ECharts | null => {
    const chart = chartRef.current;
    return chart && !chart.isDisposed() ? chart : null;
  }, []);
  // Our own wrapper around the chart. It carries data-plot-id for capture, and
  // the per-axis pointer listeners attach here because it outlives any ECharts
  // instance created under it. `wrapCallbackRef` attaches it and follows its
  // width, which republishes the projection on a resize.
  const [wrapCallbackRef, width, wrapRef] = useElementWidth();
  // The whole panel (chart, side legend, status line): its width decides
  // whether a side legend sits beside the plot or below it. It does not change
  // when the legend moves, so the choice cannot flip back and forth.
  const [panelCallbackRef, panelWidth] = useElementWidth();
  const sideLegendShown = legendPlacementOf(plot) === 'side';
  const sideLegendStacked = sideLegendShown && sideLegendStacks(panelWidth);
  const sideLegendBeside = sideLegendShown && !sideLegendStacked;
  const sideLegendRef = useLatest(sideLegendShown);
  // Rulers on "Focused curve": a click on a curve, or on its entry in the
  // legend below the plot, puts it in focus. In any other mode neither click
  // is touched.
  const focusMode = plot.rulers === 'focus';
  // The [data-chart-host] slot CanopyChart renders into. It holds the chart's
  // DOM (and so its read-out box) at the wrapper's origin, for as long as the
  // plot is mounted.
  const chartHostRef = useRef<HTMLDivElement>(null);
  // The drawing rail stops pointerdown, so the wrapper's focus-on-press never
  // sees a rail press: arming focuses the root here.
  const focusPlotRoot = useCallback(() => {
    wrapRef.current?.focus({ preventScroll: true });
  }, [wrapRef]);
  // Canvas text does not inherit CSS: the chart draws in the family the
  // wrapper computes, named only once it has loaded so the option changes
  // then and ECharts redraws with the real face.
  const chartFont = useChartFont(wrapRef);
  const chartFontFamily = chartFont.ready ? chartFont.fontFamily : undefined;
  // The legend below the plot, measured at the chart's size: the rows it wraps
  // onto deepen the grid's bottom inset, in the option and in everything that
  // reads the layout (projection, hit-testing, badges).
  const height = useElementHeight(wrapRef);
  const legendBox = plotLegendLayout(plot, liveResults, chartFontFamily, width, height);
  const gridBottom = baseLayout.gridBottom + legendBox.extraInset;
  const layout = { ...baseLayout, gridBottom };

  // Projection + cursor stores, one each per mount; the overlay, axis badges
  // and status line subscribe.
  // The projection is rebuilt only when a new chart is ready, from `finished`
  // and from the resize path, never during render, and each rebuild resolves
  // the *live* instance (liveChart), since a re-created chart leaves a
  // disposed one behind. The layout it projects through (and its
  // live-instance lookup) is installed as the store's source after each
  // render. The cursor store is the drawing host's own (one per mount); the
  // wrapper's mousemove writes it, so a pointer move re-renders only its
  // readers.
  const [projectionStore] = useState(createProjectionStore);
  // A new instance is laid out against the current option: republish, so the
  // overlay and badges project through it without waiting for `finished`.
  const handleReady = useCallback(
    (chart: ECharts) => {
      chartRef.current = chart;
      projectionStore.bump();
    },
    [projectionStore]
  );
  // The data read-out's dock (pinned: the top-right corner), and its grip,
  // while the plot's Dock data tooltip is on; off, the read-out follows the
  // cursor, as on main (a pinned one sits at the top-right).
  const docked = plot.dockReadout === true;
  const [readoutDock] = useState(() =>
    createReadoutDock({ grid: projectionArea(projectionStore) })
  );
  useLayoutEffect(() => {
    readoutDock.setPinned(plot.pinDataWindow === true);
  }, [readoutDock, plot.pinDataWindow]);
  // The grip is wired on the chart host, not on the instance's DOM: the chart
  // becomes ready only after mount, and the host already holds its DOM, and so
  // the read-out box, at the same origin.
  useEffect(() => {
    const dom = chartHostRef.current;
    return docked && dom ? attachReadoutDrag(dom, readoutDock) : undefined;
  }, [readoutDock, docked]);

  // Per-axis screen geometry + metadata, recomputed each render and read by the
  // (mount-once) pointer listeners so hit-testing always reflects the current
  // axis layout without re-subscribing. See the option builder for the matching
  // grid/offset math.
  const axisLayoutRef = useRef<AxisHitZone[]>([]);
  const gridBandRef = useRef<GridBand>({ top: 40, bottom: 60, left: 70, right: 20 });

  // What the chart shows. A following plot scrolls smoothly on animation
  // frames between clock ticks (useFollowNow), so its window is the configured
  // range ending at the scrolled instant; any other plot shows `viewWindowNs`.
  const getWindow = useCallback(
    () => wrapRef.current?.ownerDocument.defaultView ?? null,
    [wrapRef]
  );
  const getWidthPx = useCallback(
    () =>
      (wrapRef.current?.clientWidth ?? 0) - gridBandRef.current.left - gridBandRef.current.right,
    [wrapRef]
  );
  const follows = following && endMs !== undefined;
  const spanWindow = resolveTimeWindow(plot.xAxis, endMs ?? 0).window;
  const shownEndMs = useFollowNow({
    following: follows,
    anchorMs: endMs ?? 0,
    spanMs: nsToMs(spanWindow.toNs - spanWindow.fromNs),
    getWindow,
    getWidthPx,
  });
  const viewWindowNs = follows ? resolveTimeWindow(plot.xAxis, shownEndMs).window : viewWindowProp;
  // Latest onUpdateAxis, so the mount-once listeners always call the current one.
  const onUpdateAxisRef = useRef(onUpdateAxis);
  // Latest onApplyXAxis, for the mount-once listeners (range gestures).
  const onApplyXAxisRef = useRef(onApplyXAxis);
  // Time-window wheel state. The latest window
  // prop, its writer and the configured range mirror into refs for the
  // mount-once wheel router. Wheel results accumulate in `pendingWindowRef`
  // (epoch ms), which stands in for the prop until the prop catches up, and
  // flush once per animation frame through onViewWindowChange.
  const viewWindowRef = useRef(viewWindowNs);
  const onViewWindowChangeRef = useRef(onViewWindowChange);
  const xAxisRef = useRef(plot.xAxis);
  const autoScrollRef = useRef(plot.autoScroll !== false);
  const pendingWindowRef = useRef<TimeWindowMs | null>(null);
  const windowFrameRef = useRef<number | null>(null);
  // Time-band gestures: the refresh interval decides whether a window "ends at
  // now" (isAtNow), and the loaded buffers + visible curve ids feed the
  // double-click All.
  const refreshIntervalRef = useRef(refreshIntervalMs(plot));
  // The open context menu, set by the wrapper's contextmenu listener. `target`
  // is the wrapper's own document body and x/y that document's client
  // coordinates, so a detached plot's menu opens in its own window. The
  // interior plot menu is the drawing host's; one menu is open at a time, so
  // opening either closes the other.
  const [contextMenu, setContextMenu] = useState<
    | null
    | { kind: 'axis'; axisId: string; target: Element; x: number; y: number }
    | { kind: 'time'; all: Plot['xAxis'] | null; target: Element; x: number; y: number }
  >(null);
  const loadedRef = useRef<{ results: LoadedResults; visibleTraceIds: string[] }>({
    results: { archive: archiveResults, live: liveResults, formula: formulaResults },
    visibleTraceIds: [],
  });
  // What a left-drag in the plot does (the strip's drag mode).
  const dragModeRef = useRef(tracePlotView(plot).drag);
  // What a click in the plot area reads: the focus writer (none unless Rulers
  // is on "Focused curve") and the drawn curves' lines, for the mount-once
  // gesture surface.
  const focusClickRef = useRef<{
    onFocusTrace: ((traceId: string) => void) | undefined;
    series: CurveSeries[];
  }>({ onFocusTrace: undefined, series: [] });
  // The drawing host: Trace's config (built once per mount; live data read
  // through a ref, frames bumped on traceData) over a document adapting the
  // AnnotationChannel props. The host owns the overlay's handle: the interior
  // pan never starts while it claims the press, and the overlay forwards the
  // cursor to the *live* chart instance while it covers the canvas.
  const drawingConfig = useTraceHostConfig({
    traceData,
    traces: overlayTraces,
    binnedTraceIds,
    archiveEndMs,
    axes: visibleAxes,
  });
  const drawingDocument = useTraceDrawingDocument({
    annotations: plot.annotations,
    annotationsHidden,
    annotationPrefs,
    onAnnotationPrefs,
    selectedAnnotationId,
    onSelectAnnotation,
    onCommitAnnotations,
    onAnnotationsHidden,
  });
  const host = useDrawingHost(drawingConfig, drawingDocument, projectionStore, {
    axes: visibleAxes,
    theme,
    chart: liveChart,
    toolsOff: plot.showDrawingTools === false,
  });
  const { cursorStore } = host;
  // The cursor's time while it is inside the plot: "Copy value at cursor"
  // from a row or the legend reads the last one.
  const recordCursor = useContext(TraceCursorContext);
  const plotId = plot.id;
  useEffect(() => {
    if (recordCursor === null) return;
    return cursorStore.subscribe(() => {
      const c = cursorStore.get();
      const proj = projectionStore.get();
      const grid = c && proj ? proj.gridAt(c.x, c.y) : undefined;
      const t = grid && c ? grid.xToT(c.x) : Number.NaN;
      if (Number.isFinite(t)) recordCursor(plotId, t);
    });
  }, [cursorStore, projectionStore, recordCursor, plotId]);
  // The plot menu's drawing entries are disabled without a commit writer
  // (today's rule): with no writer, they are read through a host whose owner
  // rule places nothing.
  const canCommit = onCommitAnnotations !== undefined;
  const menuHost = useMemo<DrawingHost>(
    () => (canCommit ? host : { ...host, config: { ...host.config, ownerAxisAt: () => null } }),
    [host, canCommit]
  );
  // The latest host for the mount-once listeners. Alt+tool arms only when
  // there is a prefs writer (claimed only then); Esc and Delete go through
  // the host and are claimed only when consumed, so an Esc with nothing to
  // cancel falls through to the workbench's Escape reset. primary+Z stays the
  // TraceApp document listener.
  const drawingRef = useRef({ host, canArm: onAnnotationPrefs !== undefined });
  useLayoutEffect(() => {
    drawingRef.current = { host, canArm: onAnnotationPrefs !== undefined };
  });

  // Publish stable capture proxies for PNG capture: a PngSource up to the app
  // (e-log attachments), and the chart against our wrapper for capturePlotPng
  // (print, PNG export, copy). Clear both on unmount so a captured-but-gone
  // plot (closed tab, reattached window) isn't stale. The proxies read the
  // current ECharts instance on each call instead of capturing one at mount:
  // the chart isn't ready at mount, and a re-created chart leaves a disposed
  // instance behind that yields no image.
  useEffect(() => {
    const chart: CapturableChart = {
      getDataURL: (opts) => liveChart()?.getDataURL(opts) ?? '',
      getWidth: () => liveChart()?.getWidth() ?? 0,
      getHeight: () => liveChart()?.getHeight() ?? 0,
      // A capture of a plot with a side legend shows the chart's own legend.
      setOption: (option) => liveChart()?.setOption(option),
    };
    const source: PngSource = {
      async getDataURL(opts) {
        const root = wrapRef.current;
        if (!liveChart() || !root) return '';
        // The layer renders no svg while drawings are hidden, so none is composed.
        return composePlotCapture(
          root,
          chart,
          opts?.backgroundColor ?? theme.bg,
          opts?.pixelRatio ?? PLOT_CAPTURE_PIXEL_RATIO,
          false,
          sideLegendRef.current
        );
      },
    };
    onChartInstance?.(source, true);
    const wrap = wrapRef.current;
    const unregister = wrap ? registerPlotChart(wrap, chart) : undefined;
    return () => {
      onChartInstance?.(source, false);
      unregister?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- register once per mount; the callback is stable
  }, []);

  // Chart event handlers get the chart that fired the event. CanopyChart drops
  // events from a disposed chart before they reach us; the handler also
  // ignores a chart without a model (not built yet, or disposed), so it does
  // not depend on that filter.
  const handleFinished = useCallback(
    (_params: unknown, chart: ECharts) => {
      // Every finished layout republishes the projection, whoever else listens.
      projectionStore.bump();
      // Without a model there are no extents to report, and an empty map would
      // wipe the ranges the app already has.
      if (!onAxisRangesChange || !chartModel(chart)) return;
      const next = new Map<string, [number, number]>();
      visibleAxes.forEach((axis, idx) => {
        const ext = getAxisExtent(chart, 'yAxis', idx);
        if (ext) next.set(axis.id, ext);
      });
      onAxisRangesChange(next);
    },
    [onAxisRangesChange, visibleAxes, projectionStore]
  );

  // Pointer position for the status line, in wrapper-local pixels. Its own
  // listener, kept out of the gesture effect: it only writes the cursor store.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onMove = (e: MouseEvent) => {
      if (isPlotChrome(e.target)) return;
      const r = wrap.getBoundingClientRect();
      cursorStore.set({ x: e.clientX - r.left, y: e.clientY - r.top });
    };
    const onLeave = () => cursorStore.set(null);
    wrap.addEventListener('mousemove', onMove);
    wrap.addEventListener('mouseleave', onLeave);
    return () => {
      wrap.removeEventListener('mousemove', onMove);
      wrap.removeEventListener('mouseleave', onLeave);
    };
  }, [wrapRef, cursorStore]);

  // The plot gestures (annotations/gestures.ts) — the same drags, wheel and
  // double-clicks as every plot tool — over Trace's surface: one grid whose X
  // axis is the time window and whose Y axes are the visible axes. The time
  // band's drag stays Trace's own (anchored at its right edge, following now).
  // Context menus and keys are Trace's and stay below.
  //
  // Listeners live on OUR wrapper div (and its window), never on the ECharts /
  // zrender instance: CanopyChart initializes asynchronously through
  // echarts-for-react, which measures with a throwaway instance that it
  // disposes right after the first `finished` event, then builds the real
  // chart, and re-creates it if the init options change. Anything subscribed
  // to a zrender instance at mount time dies within the first frame. The
  // wrapper div is stable for the lifetime of this component, so each handler
  // resolves the *live* instance on demand (liveChart).
  //
  // Axis extents are read through getAxisExtent, which returns null while the
  // chart has no model yet or after dispose().

  // Grid rectangle in canvas px (left/top/width/height).
  const gridRectOf = (ec: ECharts) => {
    const g = gridBandRef.current;
    return {
      left: g.left,
      top: g.top,
      width: ec.getWidth() - g.left - g.right,
      height: ec.getHeight() - g.top - g.bottom,
    };
  };

  // The window a gesture acts on: the pending one while a write is in flight,
  // else the prop, else the configured range (no controlled window).
  const currentWindowMs = useCallback((): TimeWindowMs => {
    if (pendingWindowRef.current) return pendingWindowRef.current;
    const w = viewWindowRef.current ?? resolveTimeWindow(xAxisRef.current, Date.now()).window;
    return windowNsToMs(w);
  }, []);

  // Queue a window and flush it once per frame: any number of
  // wheel events between two frames reach the app as ONE onViewWindowChange.
  const queueWindow = useCallback(
    (next: TimeWindowMs) => {
      if (!Number.isFinite(next.from) || !Number.isFinite(next.to) || next.to <= next.from) return;
      pendingWindowRef.current = next;
      if (windowFrameRef.current !== null) return;
      const win = wrapRef.current?.ownerDocument.defaultView ?? window;
      windowFrameRef.current = win.requestAnimationFrame(() => {
        windowFrameRef.current = null;
        const w = pendingWindowRef.current;
        if (!w) return;
        onViewWindowChangeRef.current?.(windowMsToNs(w));
      });
    },
    [wrapRef]
  );

  // A drag of the time band: the window captured at mousedown is scaled about
  // its RIGHT edge by the total horizontal drag, one write per animation
  // frame. `follow` is fixed at mousedown: a window that ends at now keeps
  // following, so its frames write `{ follow: true }` and the gesture ends
  // with ONE relative xAxis. The end (mouseup, a lost release, blur, cleanup)
  // delivers a still-pending frame; a follow drag ALWAYS performs its final
  // write from the newest window it knows of, so no plot is left holding a
  // follow window with autoscroll on. That write is one relative xAxis, or a
  // plain frozen window when the span is under the relative floor or no xAxis
  // writer is wired.
  const timeBandDrag = useCallback((): XBandDrag | null => {
    if (!onViewWindowChangeRef.current) return null;
    const win = wrapRef.current?.ownerDocument.defaultView ?? window;
    const captured = currentWindowMs();
    const follow = isAtNow(captured, Date.now(), refreshIntervalRef.current);
    let active = false;
    let latest: TimeWindowMs | null = null;
    let frame: number | null = null;
    let pendingDx: number | null = null;
    const stretched = (dx: number) => {
      const factor = stretchFactorX(dx);
      if (factor === 1) return null;
      const next = stretchTimeRightAnchored(captured, factor);
      if (!Number.isFinite(next.from) || !(next.to > next.from)) return null;
      return next;
    };
    const flush = () => {
      const dx = pendingDx;
      pendingDx = null;
      if (dx === null) return;
      const next = stretched(dx);
      if (!next) return;
      latest = next;
      if (follow) onViewWindowChangeRef.current?.(windowMsToNs(next), { follow: true });
      else onViewWindowChangeRef.current?.(windowMsToNs(next));
    };
    const cancelFrame = () => {
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
    };
    return {
      move(dx) {
        active = true;
        pendingDx = dx;
        if (frame !== null) return;
        frame = win.requestAnimationFrame(() => {
          frame = null;
          flush();
        });
      },
      end(commit) {
        cancelFrame();
        if (commit && !follow) flush();
        else if (follow && pendingDx !== null) latest = stretched(pendingDx) ?? latest;
        pendingDx = null;
        if (!follow || !active || !latest) return;
        const span = relativeSpanFor(latest);
        const apply = onApplyXAxisRef.current;
        if (span && apply) apply({ ...xAxisRef.current, timeRange: span });
        else onViewWindowChangeRef.current?.(windowMsToNs(latest));
      },
      // Escape or blur: back to the window at the press, with no final
      // time-range write. A frozen window gets the press window back. A live
      // one had only display frames: its own range is re-applied unchanged,
      // so it follows now again, never the stretched span.
      cancel() {
        cancelFrame();
        pendingDx = null;
        if (!active || !latest) return;
        const apply = onApplyXAxisRef.current;
        if (follow && apply) apply({ ...xAxisRef.current });
        else
          onViewWindowChangeRef.current?.(windowMsToNs(captured), follow ? { follow } : undefined);
      },
    };
  }, [wrapRef, currentWindowMs]);

  // The gesture axes, kept across events so a freeze marks them manual at
  // once; rebuilt from the plot after each render.
  // `sides` are the axes with a ruler, which takes the band gestures;
  // `rulerless` have none, so only the plot-area gestures reach them.
  const gestureAxesRef = useRef<{
    x: GestureAxis;
    sides: SideAxis[];
    rulerless: GestureAxis[];
    indexOf: Map<string, number>;
  }>({
    x: { id: TIME_AXIS_ID, dim: 'x', log: false, auto: false },
    sides: [],
    rulerless: [],
    indexOf: new Map(),
  });
  const gestureSurface = useMemo<PlotGestureSurface>(() => {
    const gridOf = (ec: ECharts): GestureGrid => {
      // Rulers first: the primary Y (Alt+wheel) is one the user can see.
      const { x, sides, rulerless } = gestureAxesRef.current;
      return { rect: gridRectOf(ec), x, ys: [...sides.map((s) => s.axis), ...rulerless] };
    };
    return {
      chart() {
        const ec = liveChart();
        if (!ec) return null;
        return {
          getWidth: () => ec.getWidth(),
          getHeight: () => ec.getHeight(),
          setCursor: (cursor) => ec.getZr().setCursorStyle(cursor),
        };
      },
      grids() {
        const ec = liveChart();
        return ec ? [gridOf(ec)] : [];
      },
      axisAt(x, y) {
        const ec = liveChart();
        if (!ec) return null;
        return bandAt(x, y, gridOf(ec), gestureAxesRef.current.sides, AXIS_OFFSET);
      },
      extent(axis) {
        if (axis.dim === 'x') {
          const w = currentWindowMs();
          return { min: w.from, max: w.to };
        }
        const ec = liveChart();
        const idx = gestureAxesRef.current.indexOf.get(axis.id);
        if (!ec || idx === undefined) return null;
        const ext = getAxisExtent(ec, 'yAxis', idx);
        return ext ? { min: ext[0], max: ext[1] } : null;
      },
      valueAt(axis, grid, px) {
        if (axis.dim === 'x') {
          // From the window being zoomed, never convertFromPixel, which lags
          // until the next `finished`.
          const w = currentWindowMs();
          return w.from + ((px - grid.rect.left) / grid.rect.width) * (w.to - w.from);
        }
        const ec = liveChart();
        const idx = gestureAxesRef.current.indexOf.get(axis.id);
        if (!ec || idx === undefined) return NaN;
        return ec.convertFromPixel({ yAxisIndex: idx }, px);
      },
      write(axis, { min, max }, { freeze, wheel }) {
        if (axis.dim === 'x') {
          const next = { from: min, to: max };
          // A wheel burst flushes once per frame; a drag frame writes at once.
          if (wheel) queueWindow(next);
          else onViewWindowChangeRef.current?.(windowMsToNs(next));
          return true;
        }
        onUpdateAxisRef.current?.(axis.id, freeze ? { autoScale: false, min, max } : { min, max });
        // Context menus read the same zone: it is manual from now on.
        const zone = axisLayoutRef.current.find((a) => a.axisId === axis.id);
        if (zone && freeze) zone.autoScale = false;
        return true;
      },
      reset(axis) {
        if (axis.dim === 'y') {
          onUpdateAxisRef.current?.(axis.id, { autoScale: true });
          const zone = axisLayoutRef.current.find((a) => a.axisId === axis.id);
          if (zone) zone.autoScale = true;
          return;
        }
        // The time range the user picked ("Last 1 h", a custom range): the
        // plot's own `xAxis`, re-applied as Reset view does, so a zoom or pan
        // window is dropped and a relative range follows now again (C4).
        onApplyXAxisRef.current?.({ ...xAxisRef.current });
      },
      dragMode: () => dragModeRef.current,
      // Rulers on "Focused curve": a click on or near a curve's line puts
      // that curve in focus. In any other mode a click does nothing.
      click(_grid, x, y) {
        const { onFocusTrace: focus, series } = focusClickRef.current;
        const grid = projectionStore.get()?.gridAt(x, y);
        if (!focus || !grid) return;
        const hit = nearestCurve(series, grid, x, y);
        if (hit !== null) focus(hit);
      },
      claimsPointer: (e) => drawingRef.current.host.claimsPointer(e),
      // The site's gesture choices (src/site), read at event time.
      prefs: () => siteDefaults().trace.plot,
      xBandDrag: () => timeBandDrag(),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs only; built once per mount
  }, []);
  usePlotGestures(wrapRef, gestureSurface);

  // Context menus and keys (Trace's own; the gestures are the layer's above).
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    // Wrapper-local coordinates. The wrapper exactly overlays the chart canvas
    // (both fill 100% × 100% with no padding), so these are canvas pixels.
    const toLocal = (e: MouseEvent) => {
      const r = wrap.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const hitTest = (ec: ECharts, x: number, y: number) =>
      hitTestAxis(x, y, ec.getWidth(), ec.getHeight(), gridBandRef.current, axisLayoutRef.current);

    // Right-click: a Y axis opens the AxisMenu, the time
    // strip the TimeBandMenu, with All resolved from the loaded buffers now.
    // The grid interior opens the PlotMenu; chrome keeps the native menu.
    const onContextMenu = (e: MouseEvent) => {
      if (isPlotChrome(e.target)) return;
      const ec = liveChart();
      if (!ec) return;
      const { x, y } = toLocal(e);
      const target = wrap.ownerDocument.body;
      const hit = hitTest(ec, x, y);
      if (hit) {
        e.preventDefault();
        drawingRef.current.host.menu.set(null);
        setContextMenu({ kind: 'axis', axisId: hit.axisId, target, x: e.clientX, y: e.clientY });
        return;
      }
      if (!hitTestTimeBand(x, y, ec.getWidth(), ec.getHeight(), gridBandRef.current)) {
        const grid = gridRectOf(ec);
        const inside =
          x >= grid.left &&
          x <= grid.left + grid.width &&
          y >= grid.top &&
          y <= grid.top + grid.height;
        if (!inside) return;
        e.preventDefault();
        setContextMenu(null);
        drawingRef.current.host.openPlotMenu({
          localX: x,
          localY: y,
          clientX: e.clientX,
          clientY: e.clientY,
          target,
          hit: e.target,
        });
        return;
      }
      e.preventDefault();
      drawingRef.current.host.menu.set(null);
      const { results, visibleTraceIds } = loadedRef.current;
      const all = allLoadedXAxis(xAxisRef.current, results, visibleTraceIds, Date.now());
      setContextMenu({ kind: 'time', all, target, x: e.clientX, y: e.clientY });
    };

    // Keys: a press focuses the root so its keymap is live —
    // with preventScroll, and only when it is not already focused, so a partly
    // visible grid cell or the embedding iframe never scrolls under the pointer.
    const onPointerDownFocus = () => {
      if (wrap.ownerDocument.activeElement === wrap) return;
      wrap.focus({ preventScroll: true });
    };
    // Shift-measure: a shift+press inside the
    // grid hands the pointer to the overlay. pointerdown precedes mousedown, so
    // the gesture layer then sees the claim and never pans.
    const onPointerDownMeasure = (e: PointerEvent) => {
      if (!e.shiftKey || e.button !== 0 || isPlotChrome(e.target)) return;
      const ec = liveChart();
      if (!ec) return;
      const grid = gridRectOf(ec);
      if (grid.width <= 0 || grid.height <= 0) return;
      const { x, y } = toLocal(e);
      if (x < grid.left || x > grid.left + grid.width) return;
      if (y < grid.top || y > grid.top + grid.height) return;
      drawingRef.current.host.beginModifierGesture(e);
    };
    // ONE native keydown listener on the root: it runs before the workbench's
    // React-delegated Escape handler. Navigation goes through the wheel
    // window's rAF flush; drawing commands go to the host's
    // handleDrawingKey and are claimed only when it reports them consumed.
    const onKeyDown = (e: KeyboardEvent) => {
      const cmd = resolveKey(e);
      if (cmd === null) return;
      if (!isNavigationCommand(cmd)) {
        const { host: h, canArm } = drawingRef.current;
        if (cmd.kind === 'arm' && !canArm) return;
        if (h.handleDrawingKey(cmd)) e.preventDefault();
        return;
      }
      e.preventDefault();
      const w = currentWindowMs();
      const span = w.to - w.from;
      if (cmd.kind === 'pan') {
        queueWindow(panTime(w, cmd.dir * PAN_STEP * span));
      } else {
        const factor = cmd.dir === 'in' ? 1 / ZOOM_STEP : ZOOM_STEP;
        queueWindow(zoomTimeAt(w, w.from + span / 2, factor));
      }
    };

    wrap.addEventListener('pointerdown', onPointerDownFocus);
    wrap.addEventListener('pointerdown', onPointerDownMeasure);
    wrap.addEventListener('keydown', onKeyDown);
    wrap.addEventListener('contextmenu', onContextMenu);

    return () => {
      wrap.removeEventListener('contextmenu', onContextMenu);
      wrap.removeEventListener('pointerdown', onPointerDownFocus);
      wrap.removeEventListener('pointerdown', onPointerDownMeasure);
      wrap.removeEventListener('keydown', onKeyDown);
      const win = wrap.ownerDocument.defaultView ?? window;
      if (windowFrameRef.current !== null) {
        win.cancelAnimationFrame(windowFrameRef.current);
        windowFrameRef.current = null;
      }
      pendingWindowRef.current = null;
    };
    // wrapRef is a stable ref object (useElementWidth's useRef): still mount-once.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers read refs only
  }, [wrapRef]);

  // Install what the projection projects through (read on ready, finished and
  // resize). ProjectionInstance names getModel(), which ECharts' typings keep
  // private, hence the cast.
  useEffect(() => {
    projectionStore.setSource(() => {
      const inst = liveChart() as unknown as ProjectionInstance | null;
      return inst ? buildProjection(inst, layout, visibleAxes) : null;
    });
  });

  // The resize path: a new wrapper width moves the grid, so republish. Declared
  // after the source install above so the mount-time bump already sees the layout.
  // So does a legend that wraps onto another row: the grid's bottom edge moves
  // with no resize, and the chart may have finished before the source above
  // had the new inset.
  useEffect(() => {
    projectionStore.bump();
  }, [width, gridBottom, projectionStore]);

  // Publish per-axis metadata for the pointer listeners. The listener claims the
  // whole out-of-grid margin per side and slots it by sideIndex, so we only need
  // each axis's side and its position within that side here. An axis without a
  // ruler has no band to press.
  const axisHitZones = axisHitZonesOf(visibleAxes, layout);

  // Sync the render-computed geometry + callback into refs the mount-once
  // pointer listeners read. Done in an effect (not during render) so ref writes
  // don't fight React's render rules; listeners only read them on later events.
  useEffect(() => {
    axisLayoutRef.current = axisHitZones;
    gestureAxesRef.current = {
      x: {
        id: TIME_AXIS_ID,
        dim: 'x',
        log: false,
        auto: false,
        fixed: onViewWindowChange === undefined,
      },
      sides: axisHitZones.map((z) => ({
        axis: { id: z.axisId, dim: 'y', log: z.logScale, auto: z.autoScale },
        side: z.side,
        slot: z.sideIndex,
      })),
      rulerless: visibleAxes
        .filter((a) => !sideMap.has(a.id))
        .map((a) => ({ id: a.id, dim: 'y', log: a.logScale, auto: a.autoScale })),
      indexOf: new Map(axisIndexMap),
    };
    dragModeRef.current = tracePlotView(plot).drag;
    focusClickRef.current = {
      onFocusTrace: focusMode ? onFocusTrace : undefined,
      // Each curve as the chart draws it (plotOption.ts): stepped or direct,
      // with its dashed now-extension.
      series: drawnTraces(plot).map((t) => {
        const points = traceData.get(t.id) ?? [];
        const line = t.lineStyle !== 'none';
        return {
          id: t.id,
          axisId: t.axisId,
          points,
          step: t.lineType === 'step',
          line,
          extension:
            line && t.showExtensionLine !== false
              ? extensionAnchor(t, points, archiveResults.get(t.id), liveResults.get(t.id))
              : undefined,
        };
      }),
    };
    gridBandRef.current = { top: GRID_TOP, bottom: gridBottom, left: gridLeft, right: gridRight };
    onUpdateAxisRef.current = onUpdateAxis;
    onApplyXAxisRef.current = onApplyXAxis;
    onViewWindowChangeRef.current = onViewWindowChange;
    // A range pick (a new `xAxis`) or Autoscroll back on resumes following and
    // drops the view window (TraceApp's `lastSeen`), so drop a wheel or arrow
    // key window still queued: landing after the reset, it would freeze the plot
    // again. Checked here, not on `following`, which turns true a render later.
    const autoScroll = plot.autoScroll !== false;
    if (plot.xAxis !== xAxisRef.current || (autoScroll && !autoScrollRef.current)) {
      if (windowFrameRef.current !== null) {
        const win = wrapRef.current?.ownerDocument.defaultView ?? window;
        win.cancelAnimationFrame(windowFrameRef.current);
        windowFrameRef.current = null;
      }
      pendingWindowRef.current = null;
    }
    autoScrollRef.current = autoScroll;
    xAxisRef.current = plot.xAxis;
    refreshIntervalRef.current = refreshIntervalMs(plot);
    loadedRef.current = {
      results: { archive: archiveResults, live: liveResults, formula: formulaResults },
      visibleTraceIds: plot.traces.filter((t) => t.visible).map((t) => t.id),
    };
    const prev = viewWindowRef.current;
    viewWindowRef.current = viewWindowNs;
    // The prop caught up (or someone else moved the window): drop the pending
    // window unless a frame still has to deliver a newer one.
    if (
      pendingWindowRef.current &&
      windowFrameRef.current === null &&
      (prev?.fromNs !== viewWindowNs?.fromNs || prev?.toNs !== viewWindowNs?.toNs)
    ) {
      pendingWindowRef.current = null;
    }
  });

  const built = buildPlotOption({
    plot: ownPlot,
    archiveResults: ownArchive,
    liveResults: ownLive,
    formulaResults: ownFormula,
    overlay,
    theme,
    fontFamily: chartFontFamily,
    legend: legendBox,
    viewWindow: viewWindowNs,
    endMs,
    traceData,
    samples,
    readoutDock: docked ? readoutDock : undefined,
    railRight,
    focusedTraceId,
  });
  // No curve highlights from its (selectable) legend entry (`LegendMenu`).
  const option: EChartsOption = { ...built, series: quietLegendHover(built.series) };
  const missingPvs = notArchivedPvs(plot, archiveResults, liveResults);
  const plotView = tracePlotView(plot);
  // The axis an open AxisMenu edits, read fresh so its checkmarks track the
  // plot; an axis hidden or removed meanwhile simply drops the menu.
  const contextMenuAxis =
    contextMenu?.kind === 'axis' ? visibleAxes.find((a) => a.id === contextMenu.axisId) : undefined;
  const closeContextMenu = () => setContextMenu(null);
  // The interior plot menu: the point menu with the host's add entries and
  // Reset view. The xAxis contract carries nothing but the configured range,
  // so re-applying it drops any wheel/pan window; each manual axis goes back
  // to auto-scale.
  const resetView = () => {
    onApplyXAxis?.({ ...plot.xAxis });
    for (const axis of plot.axes) {
      if (!axis.autoScale) onUpdateAxis?.(axis.id, { autoScale: true });
    }
  };
  useDrawingPlotMenu(menuHost, {
    point: (p) =>
      tracePointMenu(p, {
        plot: ownPlot,
        window: viewWindowNs,
        colorMode,
        drawingsHidden: annotationsHidden === true,
        resetView,
        onPlotLayout,
        traceData,
      }),
  });
  // A right-click on a legend entry: that curve's menu. A recorded curve is not
  // one of the plot's own and has none.
  const hasMenu = (id: string) => ownPlot.traces.some((t) => t.id === id);
  const menus = useContextMenu();
  const onLegend = (name: string, e: MouseEvent): boolean => {
    const trace = plot.traces.find((t) => traceLabel(t, plot.traces) === name);
    if (menus === null || trace === undefined || !hasMenu(trace.id)) return false;
    return menus.openSignals([trace.id], {
      x: e.clientX,
      y: e.clientY,
      target: wrapRef.current?.ownerDocument.body,
    });
  };
  const legendMenu = useLatest(onLegend);
  // A left-click on a legend entry toggles nothing (`LegendMenu`, with
  // `blockClick` on the chart host below). With Rulers on "Focused curve" it
  // puts the entry's curve in focus; in any other mode it does nothing.
  const onLegendClick = (name: string) => {
    if (!focusMode) return;
    const trace = plot.traces.find((t) => traceLabel(t, plot.traces) === name);
    if (trace) onFocusTrace?.(trace.id);
  };
  const legendClick = useLatest(onLegendClick);
  const [legend] = useState(
    () =>
      new LegendMenu(
        (name, e) => legendMenu.current(name, e),
        (name) => legendClick.current(name)
      )
  );
  const chartEvents = legend.events;
  // The legend as a table beside the plot, or below it in a narrow panel.
  const sideLegend = sideLegendShown ? (
    <SideLegend
      rows={sideLegendRows(plot, liveResults)}
      focusedId={focusedTrace(plot, focusedTraceId)?.id}
      onFocus={onFocusTrace}
      onMenu={(id, e) => {
        if (!hasMenu(id)) return;
        const opened = menus?.openSignals([id], {
          x: e.clientX,
          y: e.clientY,
          target: wrapRef.current?.ownerDocument.body,
        });
        if (opened) e.preventDefault();
      }}
      theme={{
        text: theme.axisLabel,
        muted: theme.axisName,
        line: theme.splitLine,
        background: theme.bg,
      }}
      stacked={sideLegendStacked}
      oneLine={sideLegendOneLine(panelWidth)}
    />
  ) : null;
  return (
    // data-plot-id lets capturePlotPng find this plot's wrapper in the
    // document (print snapshots, PNG export) and the chart registered for it.
    // Detached plots live in another window's document, so they're naturally
    // out of scope. data-fullscreen marks the popped-out copy so capture
    // targets it over the in-window one, which shares the same data-plot-id.
    // The flex column puts the status line BELOW the wrapper: the wrapper
    // keeps the remaining height and still exactly overlays the canvas.
    // A side legend is a sibling between the wrapper and the status line,
    // never inside the wrapper, so nothing of the chart's overlay or pointer
    // handling covers it. In a narrow panel it stacks in the same column;
    // beside the plot the root is a two-column grid instead, the table in the
    // second column (it places itself, SideLegend.tsx) and the wrapper and the
    // status line in the first.
    <div
      ref={panelCallbackRef}
      style={
        sideLegendBeside
          ? {
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) auto',
              gridTemplateRows: 'minmax(0, 1fr) auto',
              height: '100%',
              width: '100%',
            }
          : { display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }
      }
    >
      <div
        ref={wrapCallbackRef}
        data-plot-id={plot.id}
        data-fullscreen={fullscreen ? 'true' : undefined}
        // Focusable so the plot keymap receives keys; no ring.
        tabIndex={0}
        style={{
          position: 'relative',
          flex: '1 1 0',
          minHeight: 0,
          width: '100%',
          outline: 'none',
          ...(sideLegendBeside ? { minWidth: 0 } : {}),
        }}
      >
        {/* data-chart-host: the chart's own slot, wherever chrome mounts in
            the wrapper; the read-out grip is wired on it. CanopyChart renders
            the canvas (its default renderer) and binds each event once, so the
            handlers may change identity on every render. */}
        <div
          ref={chartHostRef}
          data-chart-host=""
          style={{ height: '100%', width: '100%' }}
          // Swallows a left-click over a legend entry before the chart sees it
          // (with Rulers on "Focused curve" the click moves focus instead).
          onClickCapture={(e) => legend.blockClick(e.nativeEvent)}
        >
          <CanopyChart
            option={option}
            replaceMerge={['series', 'yAxis']}
            onEvents={{ ...chartEvents, finished: handleFinished }}
            onReady={handleReady}
          />
        </div>
        {missingPvs.length > 0 && (
          <div
            data-testid="archive-empty-notice"
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              color: theme.axisLabel,
              fontSize: 13,
            }}
          >
            {missingPvs.map(({ pv, notice }) => (
              <div key={pv}>{`${notice}: ${pv}`}</div>
            ))}
          </div>
        )}
        {/* Plot chrome mounts after the chart; capture reads the chart
            registered for this wrapper, not one found by position. */}
        <DrawingLayers host={host} />
        <AxisBadges
          projectionStore={projectionStore}
          axes={rulerAxes}
          layout={{ sideIndexMap, sideMap, gridRight, axisOffset: AXIS_OFFSET }}
          theme={theme}
          onUpdateAxis={onUpdateAxis}
        />
        {/* The rail mounts only with a writer; without a prefs writer its
            tools stay disabled and only hide-all is live. Display › Drawing
            tools off mounts neither. */}
        {!railShown ? null : onAnnotationPrefs ? (
          <DrawingRailFor
            host={host}
            focusRoot={focusPlotRoot}
            view={plotView}
            onView={onPlotView}
            onColumns={handleRailColumns}
          />
        ) : (
          <DrawingRail
            catalog={BUILTIN_CATALOG}
            prefs={annotationPrefs ?? DEFAULT_TOOL_PREFS}
            hidden={annotationsHidden === true}
            onHiddenChange={onAnnotationsHidden}
            view={plotView}
            onView={onPlotView}
            focusRoot={focusPlotRoot}
            onColumns={handleRailColumns}
          />
        )}
        {contextMenuAxis && contextMenu?.kind === 'axis' && (
          <AxisMenu
            axis={contextMenuAxis}
            target={contextMenu.target}
            x={contextMenu.x}
            y={contextMenu.y}
            onUpdateAxis={onUpdateAxis}
            onClose={closeContextMenu}
          />
        )}
        {contextMenu?.kind === 'time' && (
          <TimeBandMenu
            xAxis={plot.xAxis}
            all={contextMenu.all}
            target={contextMenu.target}
            x={contextMenu.x}
            y={contextMenu.y}
            onApplyXAxis={onApplyXAxis}
            onClose={closeContextMenu}
          />
        )}
      </div>
      {sideLegend}
      {plot.showStatusLine !== false && (
        <DrawingStatusLine host={host} plotIndex={plotIndex} embedded={embedded} />
      )}
    </div>
  );
}

const BASIS_TEXT = { capture: 'from the capture', kept: 'from kept points' } as const;

/** The statistics of the recorded curves, each with what it was computed from. */
function RecordedReadout({ rows }: { rows: readonly RecordedStatistics[] }) {
  if (rows.length === 0 || rows[0].cells.length === 0) return null;
  return (
    <section
      className="stats-panel"
      aria-label="Statistics of recorded curves"
      data-testid="trace-recorded-statistics"
    >
      <div className="stats-readout">
        <table>
          <thead>
            <tr>
              <th scope="col">Recorded curve</th>
              {rows[0].cells.map(({ metric }, k) => (
                <th key={k} scope="col">
                  {metric}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ curve, label, color, cells }) => (
              <tr key={curve}>
                <th scope="row">
                  <span className="stats-readout__swatch" style={{ color }} aria-hidden="true">
                    ●{' '}
                  </span>
                  {label}
                </th>
                {cells.map(({ text, basis }, k) => (
                  <td key={k} data-basis={basis}>
                    {text}{' '}
                    <span style={{ display: 'block', color: 'var(--cds-text-secondary)' }}>
                      {BASIS_TEXT[basis]}
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * A plot with its statistics panel docked underneath: the
 * chart fills the stage, the panel (when the plot's Show statistics is on)
 * takes the bottom. The frame is the plot's curves inside its view window —
 * the caller's resolved window, else the panned window, else the relative
 * range against the second-quantised clock — and the strips tick on the
 * newest sample. The window's bounds must be stable between frames: one
 * resolved from the clock on every render would make a new frame each time
 * and the statistics hook's render-phase update would chase it.
 * The recorded curves have a table of their own, for the window the chart shows.
 */
export function PlotWithStatistics(props: SinglePlotProps) {
  const {
    plot,
    archiveResults,
    liveResults,
    formulaResults,
    viewWindowNs,
    statsWindowNs,
    storedStatistics,
    ...rest
  } = props;
  const { overlay } = rest;
  // The overlay is a new object each render; of its curves only the shifts change.
  const shifts = overlay?.curves.map((c) => `${c.id} ${c.shift}`).join();
  const recorded = useMemo(
    () =>
      overlay === undefined || viewWindowNs === undefined || storedStatistics === undefined
        ? []
        : recordedStatistics(plot, overlay.curves, viewWindowNs, storedStatistics),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plot, shifts, viewWindowNs?.fromNs, viewWindowNs?.toNs, storedStatistics]
  );
  const theme = useChartTheme();
  const metrics = useMemo(() => plotMetrics(plot), [plot]);
  const window =
    statsWindowNs ??
    viewWindowNs ??
    // eslint-disable-next-line react-hooks/purity -- the second-quantised clock is the stable fallback described above
    resolveTimeWindow(plot.xAxis, Math.floor(Date.now() / 1000) * 1000).window;
  const frame = useMemo(
    () =>
      plot.showStats === true
        ? traceStatFrame(
            plot,
            { archive: archiveResults, live: liveResults, formula: formulaResults },
            window
          )
        : null,
    // The window's identity may change per render; its bounds are what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plot, archiveResults, liveResults, formulaResults, window.fromNs, window.toNs]
  );
  const stats = useStatistics(TRACE_METRICS, frame, metrics, frameClockMs(frame));
  const unitOf = useCallback(
    (rowId: string, unit: string) => traceUnitOf(plot, rowId, unit),
    [plot]
  );
  return (
    <div className="stats-canvas" data-testid="plot-with-statistics">
      <div className="stats-canvas__stage">
        <div className="stats-canvas__fill">
          <SinglePlot
            {...rest}
            plot={plot}
            archiveResults={archiveResults}
            liveResults={liveResults}
            formulaResults={formulaResults}
            viewWindowNs={viewWindowNs}
          />
        </div>
      </div>
      <StatisticsPanel
        show={plot.showStats === true}
        catalog={TRACE_METRICS}
        metrics={metrics}
        table={stats.table}
        strips={stats.strips}
        unitOf={unitOf}
        rowHeading="Curve"
        chartTheme={theme}
        distribution={plot.showDist === true}
        frame={frame}
      />
      <RecordedReadout rows={recorded} />
    </div>
  );
}

const EMPTY_RESULTS: Map<string, ArchiveSeriesResult> = new Map();
const EMPTY_LIVE_RESULTS: Map<string, LiveSeriesResult> = new Map();
const EMPTY_FORMULA_RESULTS: Map<string, FormulaSeriesResult> = new Map();

export function PlotArea({
  plots,
  activePlotId,
  viewMode,
  archiveResultsByPlot,
  liveResultsByPlot,
  formulaResultsByPlot,
  onSetActivePlot,
  onAddPlot,
  onRemovePlot,
  onRenamePlot,
  onSetViewMode,
  onPopOutPlot,
  detachedPlotIds,
  onDetachPlot,
  onReattachPlot,
  onViewWindowChange,
  displayWindowByPlotId,
  axisEndFor,
  followingFor,
  overlayByPlotId,
  storedStatistics,
  onAxisRangesChange,
  onUpdateAxis,
  onApplyXAxis,
  onChartInstance,
  statsWindowByPlotId,
  lastRelativeSpanFor,
  hostBar = false,
  // Every AnnotationChannel field rides through untouched: slicing them out by
  // name once dropped a newly added one (onCommitAnnotations) from the tab and
  // grid mounts while the fullscreen/detached mounts still had it.
  ...annotationChannel
}: PlotAreaProps) {
  const activePlot = plots.find((p) => p.id === activePlotId) ?? plots[0];
  const isDetached = (id: string) => detachedPlotIds.includes(id);
  const channel: AnnotationChannel = annotationChannel;

  // The toolbar for one plot: the tab bar's for the active plot, each grid
  // cell's for its own. The range chips, then the layout switches.
  const { onPlotLayout } = channel;
  const rangeControlsFor = (plot: Plot) => (
    <PlotToolbar>
      <RangeControls
        xAxis={plot.xAxis}
        viewWindowNs={displayWindowByPlotId.get(plot.id)}
        {...loadedCurves(
          {
            plot,
            archiveResults: archiveResultsByPlot.get(plot.id) ?? EMPTY_RESULTS,
            liveResults: liveResultsByPlot.get(plot.id) ?? EMPTY_LIVE_RESULTS,
            formulaResults: formulaResultsByPlot.get(plot.id) ?? EMPTY_FORMULA_RESULTS,
          },
          overlayByPlotId?.get(plot.id)
        )}
        getLastRelativeSpan={lastRelativeSpanFor ? () => lastRelativeSpanFor(plot.id) : undefined}
        onApplyXAxis={onApplyXAxis ? (x) => onApplyXAxis(plot.id, x) : undefined}
      />
      <LayoutControls
        layout={plotLayoutOf(plot)}
        onLayout={onPlotLayout ? (patch) => onPlotLayout(plot.id, patch) : undefined}
      />
    </PlotToolbar>
  );

  // Near-square tiling: columns = ceil(sqrt(n)), rows = ceil(n / columns). This
  // keeps every cell a real, evenly-sized tile so no plot collapses to a sliver
  // (the old fixed 2-col/1-row logic left a 3rd plot with no row to fill).
  const gridColCount = Math.ceil(Math.sqrt(plots.length));
  const gridRowCount = Math.ceil(plots.length / gridColCount);

  return (
    <div className="plot-area">
      {/* Tab bar */}
      <div className="plot-tab-bar">
        {/* At narrow widths the tabs and the range chips share the squeeze:
            both shrink in proportion and scroll sideways, so no tab is ever
            cut off. Main's bar had no chips, so its tabs kept the room. */}
        <div className="plot-tab-bar__tabs" style={TAB_STRIP_STYLE}>
          {viewMode === 'tabs' &&
            plots.map((plot) => (
              <div
                key={plot.id}
                className={`plot-tab ${plot.id === activePlotId ? 'plot-tab--active' : 'plot-tab--inactive'}${isDetached(plot.id) ? ' plot-tab--detached' : ''}`}
                onClick={() => onSetActivePlot(plot.id)}
                {...dropTargetProps(plot, activePlotId)}
              >
                <PlotTabName
                  title={plot.title}
                  onRename={onRenamePlot ? (title) => onRenamePlot(plot.id, title) : undefined}
                />
                <button
                  className="plot-tab__action-btn"
                  title="Fullscreen"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPopOutPlot(plot.id);
                  }}
                >
                  <Maximize size={12} />
                </button>
                <button
                  className="plot-tab__action-btn"
                  title={isDetached(plot.id) ? 'Reattach' : 'Detach to window'}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isDetached(plot.id)) onReattachPlot(plot.id);
                    else onDetachPlot(plot.id);
                  }}
                >
                  {isDetached(plot.id) ? <Login size={12} /> : <Launch size={12} />}
                </button>
                {plots.length > 1 && (
                  <button
                    className="plot-tab__action-btn plot-tab__action-btn--close"
                    title="Close plot"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemovePlot(plot.id);
                    }}
                  >
                    <Close size={12} />
                  </button>
                )}
              </div>
            ))}
          {viewMode === 'grid' && (
            <span style={{ fontSize: 12, color: 'var(--cds-text-secondary)', padding: '0 8px' }}>
              Grid View ({plots.length} plots)
            </span>
          )}
        </div>

        <div className="plot-tab-bar__controls" style={TAB_CONTROLS_STYLE}>
          {viewMode === 'tabs' && (
            <div data-range-site="tab" style={TAB_RANGE_SITE_STYLE}>
              {rangeControlsFor(activePlot)}
            </div>
          )}
          {hostBar ? null : (
            <>
              <button
                className={`canopy-btn view-mode-btn${viewMode === 'tabs' ? ' view-mode-btn--active' : ''}`}
                title="Tab view"
                onClick={() => onSetViewMode('tabs')}
              >
                <ColumnDependency size={16} />
              </button>
              <button
                className={`canopy-btn view-mode-btn${viewMode === 'grid' ? ' view-mode-btn--active' : ''}`}
                title="Grid view"
                onClick={() => onSetViewMode('grid')}
              >
                <Grid size={16} />
              </button>
            </>
          )}
          <button
            className="canopy-btn view-mode-btn"
            title="Add plot"
            onClick={onAddPlot}
            style={{ marginLeft: 4 }}
          >
            <Add size={16} />
          </button>
        </div>
      </div>

      {/* Plot content */}
      <div className="plot-content">
        {viewMode === 'tabs' ? (
          isDetached(activePlot.id) ? (
            <DetachedPlaceholder
              title={activePlot.title}
              onReattach={() => onReattachPlot(activePlot.id)}
            />
          ) : (
            // Each chart has its own boundary, so a crash leaves the plot tabs and
            // view controls usable (switch to another plot, remove or detach this one).
            // Any change to the plot's settings retries it, so undoing the change
            // that broke it recovers without "Try again". Data lives in the
            // stores, not the plot, so new samples don't retry it.
            <ErrorBoundary key={activePlot.id} resetKeys={[activePlot]}>
              <PlotWithStatistics
                plot={activePlot}
                plotIndex={plots.indexOf(activePlot)}
                archiveResults={archiveResultsByPlot.get(activePlot.id) ?? EMPTY_RESULTS}
                liveResults={liveResultsByPlot.get(activePlot.id) ?? EMPTY_LIVE_RESULTS}
                formulaResults={formulaResultsByPlot.get(activePlot.id) ?? EMPTY_FORMULA_RESULTS}
                onViewWindowChange={
                  onViewWindowChange
                    ? (w, opts) => onViewWindowChange(activePlot.id, w, opts)
                    : undefined
                }
                viewWindowNs={displayWindowByPlotId.get(activePlot.id)}
                endMs={axisEndFor?.(activePlot.id)}
                following={followingFor?.(activePlot.id)}
                overlay={overlayByPlotId?.get(activePlot.id)}
                storedStatistics={storedStatistics}
                statsWindowNs={statsWindowByPlotId?.get(activePlot.id)}
                onAxisRangesChange={
                  onAxisRangesChange ? (r) => onAxisRangesChange(activePlot.id, r) : undefined
                }
                onUpdateAxis={
                  onUpdateAxis ? (id, u) => onUpdateAxis(activePlot.id, id, u) : undefined
                }
                onApplyXAxis={onApplyXAxis ? (x) => onApplyXAxis(activePlot.id, x) : undefined}
                onChartInstance={
                  onChartInstance
                    ? (inst, active) => onChartInstance(activePlot.id, inst, active)
                    : undefined
                }
                {...annotationMountProps(activePlot.id, channel)}
              />
            </ErrorBoundary>
          )
        ) : (
          <div
            className="plot-grid"
            style={{
              gridTemplateColumns: `repeat(${gridColCount}, 1fr)`,
              gridTemplateRows: `repeat(${gridRowCount}, 1fr)`,
            }}
          >
            {plots.map((plot) => (
              // A pointer-down anywhere in the cell activates its plot.
              // The event is never stopped, so axis drag/zoom and the cell
              // buttons below still receive it.
              <div
                key={plot.id}
                className={`plot-grid__cell${plot.id === activePlot.id ? ' plot-grid__cell--active' : ''}`}
                {...dropTargetProps(plot, activePlot.id)}
                onPointerDownCapture={() => {
                  if (plot.id !== activePlotId) onSetActivePlot(plot.id);
                }}
              >
                <button
                  className="plot-grid__cell-btn plot-grid__cell-btn--maximize"
                  title="Fullscreen"
                  onClick={() => onPopOutPlot(plot.id)}
                >
                  <Maximize size={14} />
                </button>
                <button
                  className="plot-grid__cell-btn plot-grid__cell-btn--detach"
                  title={isDetached(plot.id) ? 'Reattach' : 'Detach to window'}
                  onClick={() =>
                    isDetached(plot.id) ? onReattachPlot(plot.id) : onDetachPlot(plot.id)
                  }
                >
                  {isDetached(plot.id) ? <Login size={14} /> : <Launch size={14} />}
                </button>
                {plots.length > 1 && (
                  <button
                    className="plot-grid__cell-btn plot-grid__cell-btn--close"
                    title="Remove plot"
                    onClick={() => onRemovePlot(plot.id)}
                  >
                    <Close size={14} />
                  </button>
                )}
                {/* The cell's own range chips, acting on this plot. */}
                <div
                  data-range-site="grid"
                  style={{
                    position: 'absolute',
                    top: 8,
                    right: plots.length > 1 ? 40 : 8,
                    zIndex: 10,
                  }}
                >
                  {rangeControlsFor(plot)}
                </div>
                {isDetached(plot.id) ? (
                  <DetachedPlaceholder
                    title={plot.title}
                    onReattach={() => onReattachPlot(plot.id)}
                  />
                ) : (
                  <ErrorBoundary resetKeys={[plot]}>
                    <PlotWithStatistics
                      plot={plot}
                      plotIndex={plots.indexOf(plot)}
                      archiveResults={archiveResultsByPlot.get(plot.id) ?? EMPTY_RESULTS}
                      liveResults={liveResultsByPlot.get(plot.id) ?? EMPTY_LIVE_RESULTS}
                      formulaResults={formulaResultsByPlot.get(plot.id) ?? EMPTY_FORMULA_RESULTS}
                      onViewWindowChange={
                        onViewWindowChange
                          ? (w, opts) => onViewWindowChange(plot.id, w, opts)
                          : undefined
                      }
                      viewWindowNs={displayWindowByPlotId.get(plot.id)}
                      endMs={axisEndFor?.(plot.id)}
                      following={followingFor?.(plot.id)}
                      overlay={overlayByPlotId?.get(plot.id)}
                      storedStatistics={storedStatistics}
                      statsWindowNs={statsWindowByPlotId?.get(plot.id)}
                      onAxisRangesChange={
                        onAxisRangesChange ? (r) => onAxisRangesChange(plot.id, r) : undefined
                      }
                      onUpdateAxis={
                        onUpdateAxis ? (id, u) => onUpdateAxis(plot.id, id, u) : undefined
                      }
                      onApplyXAxis={onApplyXAxis ? (x) => onApplyXAxis(plot.id, x) : undefined}
                      onChartInstance={
                        onChartInstance
                          ? (inst, active) => onChartInstance(plot.id, inst, active)
                          : undefined
                      }
                      {...annotationMountProps(plot.id, channel)}
                    />
                  </ErrorBoundary>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
