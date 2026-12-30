import type { PlotView } from '../plot/plotToggles';
import {
  plotLayoutOf,
  withPlotLayout,
  withPlotView,
  type PlotLayout,
} from '../tools/trace/plotView';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import { Close, Login, ChevronUp } from '@carbon/icons-react';
import { Button, Theme, ToastNotification } from '@carbon/react';
import {
  ErrorBoundary,
  ErrorFallback,
  setColorMode,
  useColorMode,
  useHostTheme,
} from '@slaclab/canopy-shell';
import { chartThemeFor } from '@slaclab/canopy-charts';
import type { FormulaSpec } from '@slaclab/canopy-client';
import type { Plot, PVTrace } from '../types';
import { DetachedWindow } from './DetachedWindow';
import { RangeControls } from '../tools/trace/plot/RangeControls';
import { LayoutControls, PlotToolbar } from '../tools/trace/plot/LayoutControls';
import { DataInsightTool } from './DataInsightTool';
import {
  PlotArea,
  PlotWithStatistics,
  annotationMountProps,
  type AnnotationChannel,
} from './PlotArea';
import { capturePlotPng } from '../capturePlot';
import { drawingThemeFor } from '../annotationTheme';
import { registerRecordTool, type Captured, type CaptureRequest } from '../record/messages';
import { supportedTool } from '../record/supported';
import { traceRecordReport, useTraceStateOut } from '../embed/stateOut';
import { reloadLoss, type RecordReport } from '../tools/shared/publishQuery';
import { recordedStatistics } from '../tools/trace/metrics';
import { isFromRecord, openTrace, recordMark, recordPage, type OpenedTrace } from './record/open';
import { tracePart, tracePicture, type TraceShown } from './record/build';
import {
  clockPlot,
  loadedCurves,
  plotOverlay,
  recordedColours,
  recordedEndMs,
  shownRecorded,
  unshifted,
  type PlotOverlay,
  type TraceRecorded,
} from './record/overlay';
import { useArchiveSeries, type ArchiveSeriesResult } from '../hooks/useArchiveSeries';
import { useLiveSeries, type LiveSeriesResult } from '../hooks/useLiveSeries';
import { archiveStore } from '../state/archiveStore';
import {
  followingEndMs,
  isFollowing,
  axisEndMs,
  useAutoScrollTimers,
} from '../hooks/useAutoScrollTimers';
import { useFormulaSeries, type FormulaSeriesResult } from '../hooks/useFormulaSeries';
import type { TimeWindowNs } from '../api/time';
import { relativeRangeMs, resolveTimeWindow } from '../api/time';
import { useHostSeries, useHostThemeId } from '../state/colorMode';
import { automaticPalette, newCurveColours, paletteOf, withAutomaticColours } from '../palettes';
import { withFilePalette } from '../io/paletteInference';
import { downloadBlob, downloadDataUrl, pickFile } from '../io/download';
import {
  serializeWorkspace,
  deserializeConfigData,
  deserializeWorkspace,
  type DeserializeResult,
} from '../io/serialize';
import { getConfig } from '../api/magpie';
import { errorInfo } from '../api/errorInfo';
import { buildCsvFiles } from '../io/exportCsv';
import { safeFilename, timestamp } from '../io/filename';
import { makeId } from '../id';
import { resolveFormulaSpec } from '../formula';
import { capturePlots, type PngSource, type CapturedPlot } from '../io/exportPlotImage';
import { createChartRegistry } from '../io/chartRegistry';
import { PostToElogModal } from './PostToElogModal';
import { PVSearchModal } from './PVSearchModal';
import { moleSearch, toSearchRegex } from '../pvSearch';
import { ConfigStoreModal } from './ConfigStoreModal';
import { useElogConfig } from '../hooks/useElogConfig';
import {
  INITIAL_PLOT_ID,
  configLinkIgnores,
  configLinkSlug,
  configLinkWithoutStore,
  CONFIG_LINK_KEY,
  initialSelection,
  rangeSpanMs,
} from '../embed/initialPlots';
import { isEmbedded } from '../embed/embedded';
import { initialTracePlots, newSitePlot, traceCreation } from '../tools/trace/defaults';
import { withCurveCreation } from '../tools/trace/creation';
import { WorkbenchLayout, type WorkbenchPaneWrapper } from '../workbench/WorkbenchLayout';
import { useContextMenuWriters } from '../workbench/contextMenu/context';
import { TraceCursorContext, traceMenuWriters, type TraceMenuInput } from '../tools/trace/menu';
import { createSelectionStore, type SelectionStore } from '../workbench/selection';
import type { Selection } from '../workbench/types';
import { useStandardActionsOptions } from '../tools/standardActionsOptions';
import {
  traceHostState,
  useTraceCanvasActions,
  type TraceActionsOptions,
} from '../tools/trace/actions';
import { useTraceCapabilities } from '../tools/trace/capabilities';
import { addPvCurves, moleUnitLookup } from '../tools/trace/outline';
import { traceHeading } from '../tools/trace/header';
import { PV_CURVE_ITEM_KIND, UnitLookups, plotHoldingCurve } from '../tools/trace/schema/curve';
import { FORMULA_CURVE_ITEM_KIND } from '../tools/trace/schema/formula';
import {
  useTraceDefinition,
  type TraceModel,
  type TraceState,
  type TraceUi,
} from '../tools/trace/tool';
import { DRAWING_ITEM_KIND } from '../annotations/host/workbench';
import { DEFAULT_TOOL_PREFS, type AnnotationToolPrefs } from '../annotations/tools';
import type { Annotation } from '../annotations/model';
import { withAnnotations } from '../tools/trace/drawing/plotDrawings';
import type { AnnotationMark, HistoryTag } from '../annotations/history';
import { UndoKeyListener } from '../annotations/host/UndoKeyListener';
import { popAnnotationHistory, withAnnotationHistory } from '../tools/trace/drawing/history';

type InsightProps = ComponentProps<typeof DataInsightTool>;

function sameWindows(
  a: InsightProps['windowByPlotId'],
  b: InsightProps['windowByPlotId']
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, w] of a) {
    const o = b.get(id);
    if (!o || o.fromNs !== w.fromNs || o.toNs !== w.toNs) return false;
  }
  return true;
}

// The DIT re-renders only when what it inspects changes: its plots, their
// windows (by value — TraceApp rebuilds the map every render) or the selected
// PV. Every callback TraceApp passes is a functional `setInsight` update, so a
// stale closure is equivalent to a fresh one and callback identity is ignored.
// Without this, every live frame re-rendered the DIT's Carbon overflow menu,
// whose popover layout effect reads computed styles on each render.
const InsightTool = memo(
  DataInsightTool,
  (prev, next) =>
    prev.selectedPv === next.selectedPv &&
    prev.detached === next.detached &&
    prev.plots.length === next.plots.length &&
    prev.plots.every((p, i) => p === next.plots[i]) &&
    sameWindows(prev.windowByPlotId, next.windowByPlotId)
);

/** Trace's tool state as the app holds it (the workbench writes it through `update`). */
interface TraceAppState {
  plots: Plot[];
  activePlotId: string;
  /** Each plot's annotation undo ring; advanced by `update`. */
  history: Map<string, Annotation[][]>;
  /** The last single-drawing write, so a drag coalesces into one undo step. */
  annotationMark?: AnnotationMark | null;
}

/** The selected drawing's id: an `item`-level selection of kind `annotation`, else null. */
function selectedAnnotationOf(selection: SelectionStore): string | null {
  const s = selection.get().selection;
  return s?.level === 'item' && s.kind === DRAWING_ITEM_KIND ? s.id : null;
}

/**
 * The opening selection: the first curve of the opening plot, else the
 * tool level. It fills Properties without switching the sidebar's tab.
 */
function openingSelection(plots: readonly Plot[]): Selection {
  const opening = initialSelection(plots);
  if (opening?.type !== 'trace') return null;
  const curve = plots[0]?.traces.find((t) => t.id === opening.id);
  if (!curve) return null;
  const kind = curve.kind === 'formula' ? FORMULA_CURVE_ITEM_KIND : PV_CURVE_ITEM_KIND;
  return { level: 'item', kind, id: curve.id };
}

/**
 * Picking a time range is an explicit reset, as it always was: a plot whose
 * `xAxis` the write replaced tracks "now" again (its panned window is dropped
 * by the effect in TraceApp).
 */
function withRangeReset(prev: TraceAppState, next: TraceAppState): TraceAppState {
  let changed = false;
  const plots = next.plots.map((p) => {
    const before = prev.plots.find((q) => q.id === p.id);
    if (!before || before.xAxis === p.xAxis || p.autoScroll !== false) return p;
    changed = true;
    return { ...p, autoScroll: true };
  });
  return changed ? { ...next, plots } : next;
}

/** Trailing debounce from the view window to the fetch window. */
const FETCH_DEBOUNCE_MS = 400;

const NO_ARCHIVE: ReadonlyMap<string, ArchiveSeriesResult> = new Map();
const NO_LIVE: ReadonlyMap<string, LiveSeriesResult> = new Map();
const NO_LIVE_MAP: Map<string, LiveSeriesResult> = new Map();
const NO_FORMULA: ReadonlyMap<string, FormulaSeriesResult> = new Map();

/** Registers Trace's right-click writers with the workbench's menu host. */
function TraceMenu({ input }: { input: TraceMenuInput }) {
  useContextMenuWriters(traceMenuWriters(input));
  return null;
}

/** Registers Trace's actions in the workbench's actions bar from inside the canvas. */
function TraceCanvasActions({ options }: { options: TraceActionsOptions }) {
  useTraceCanvasActions(options);
  return null;
}

/**
 * The root of a detached window: the Carbon theme zone, which is also the
 * host-theme anchor of that window's document. Rendered inside the
 * DetachedWindow portal, so the anchor lives in the popup.
 */
function DetachedRoot({
  style,
  children,
}: {
  style: React.CSSProperties;
  children: React.ReactNode;
}) {
  const { colorMode, carbonTheme } = useColorMode();
  const { anchorRef, anchorProps } = useHostTheme<HTMLDivElement>(
    useHostThemeId() ?? colorMode,
    colorMode
  );
  return (
    <Theme ref={anchorRef} {...anchorProps} theme={carbonTheme} style={style}>
      {children}
    </Theme>
  );
}

// Data Insight's close, minimize and reattach buttons are inside the tool, so
// its error fallback (docked or detached) adds a way to close it; the actions
// bar's Data Insight action only opens it.
function DataInsightFallback({
  error,
  reset,
  onClose,
}: {
  error: Error;
  reset: () => void;
  onClose: () => void;
}) {
  return (
    <div className="insight-fallback">
      <ErrorFallback error={error} reset={reset} />
      <Button kind="ghost" size="sm" onClick={onClose}>
        Close Data Insight
      </Button>
    </div>
  );
}

/** What the page gives its record tool. */
export interface TraceTool {
  /** The record's part and its picture, of the frame on screen. */
  capture(request: CaptureRequest): Promise<Captured>;
}

/** A line above the plots of a page opened from a record. */
function RecordNote(props: { testId: string; role: 'note' | 'status'; children: string }) {
  const { testId, role, children } = props;
  return (
    <p
      role={role}
      data-testid={testId}
      style={{
        flexShrink: 0,
        margin: '0 8px 8px',
        padding: '6px 8px',
        borderLeft: `3px solid var(--cds-support-${role === 'note' ? 'info' : 'warning'})`,
        backgroundColor: 'var(--cds-layer-01)',
        color: 'var(--cds-text-primary)',
      }}
    >
      {children}
    </p>
  );
}

/** What a reload loses; when a workspace took the place of the recorded curves, also that. */
function lossOf(report: RecordReport, replaced: boolean): string | null {
  const back = replaced ? ['the workspace in place of the recorded curves'] : [];
  return reloadLoss({ ...report, lost: [...report.lost, ...back] });
}

const NOT_DRAWN = 'The plots are not drawn yet.';
const NOT_FROM_RECORD = 'This tab was not opened from a record.';

export interface TraceAppProps {
  /** Receives the page's tool once it is mounted; the same object for as long as it stays. */
  onTool?: (tool: TraceTool) => void;
  /** What the page has of the record it was opened from, until a workspace is loaded over it. */
  recorded?: TraceRecorded;
}

/**
 * Trace on its page. It answers the host's two requests about records, and
 * waits for the record on a page the host opens with one.
 */
export function TraceApp({ onTool, ...props }: TraceAppProps) {
  const [fromRecord] = useState(isFromRecord);
  const [page, setPage] = useState<{ opened: OpenedTrace; n: number } | null>(null);
  const drawn = useRef<TraceTool | null>(null);
  const takeTool = useCallback(
    (tool: TraceTool) => {
      drawn.current = tool;
      onTool?.(tool);
    },
    [onTool]
  );
  useEffect(
    () =>
      registerRecordTool(
        supportedTool('trace', {
          capture: (request) => {
            if (drawn.current === null) throw new Error(NOT_DRAWN);
            return drawn.current.capture(request);
          },
          open: (request) => {
            if (!fromRecord) throw new Error(NOT_FROM_RECORD);
            const opened = openTrace(request, window.location.search);
            // Before the page is drawn: a request that fails opens nothing.
            const report = traceRecordReport(opened.view.plots, recordPage(opened, opened.view));
            setPage((prev) => ({ opened, n: (prev?.n ?? 0) + 1 }));
            return report;
          },
        })
      ),
    [fromRecord]
  );
  if (!fromRecord) return <TracePage {...props} onTool={takeTool} />;
  if (page === null) return null;
  const { opened, n } = page;
  return <TracePage key={n} onTool={takeTool} recorded={opened.recorded} opened={opened} />;
}

function TracePage({
  onTool,
  recorded: openedWith,
  opened,
}: TraceAppProps & {
  /** What the page opens with and writes its query against, when that is a record. */
  opened?: OpenedTrace;
}) {
  // Opening state comes from the page query (the CANOPY workspace names PVs
  // and a range); without one Trace opens a single empty plot. A page the host
  // opens with a record gets it from there (record/open.ts).
  const [initial] = useState(() => {
    if (opened !== undefined) {
      const { view } = opened;
      const front = view.plots.filter((p) => p.id === view.activePlotId);
      return { ...view, plots: [...view.plots], selection: openingSelection(front) };
    }
    // A fresh tab or link (no `plot=`) opens with the site defaults, in the
    // user's remembered palette when it names a valid one (`rememberPaletteId`
    // writes it on a pick), else the site's.
    const seeded = initialTracePlots(window.location.search);
    return {
      plots: seeded,
      activePlotId: INITIAL_PLOT_ID,
      viewMode: 'tabs' as const,
      viewWindowByPlot: new Map<string, TimeWindowNs>(),
      annotationsHidden: new Set<string>(),
      selection: openingSelection(seeded),
    };
  });
  // A config-store link (`?config=<slug>`): the stored workspace the effect
  // below loads at startup, and the link's plot keys it ignores. Read once.
  // In a build without a config store such a link is no link: its plot keys
  // open, and `unstored` names the slug ignored.
  // A page opened from a record opens nothing else.
  const [configLink] = useState(() => {
    const search = opened === undefined ? window.location.search : '';
    return {
      slug: configLinkSlug(search),
      ignores: configLinkIgnores(search),
      unstored: configLinkWithoutStore(search),
    };
  });
  // The plots and the active plot are one record: the workbench's single
  // writer (`update`) transforms both at once.
  const [tool, setTool] = useState<TraceAppState>(() => ({
    plots: initial.plots,
    activePlotId: initial.activePlotId,
    history: new Map(),
  }));
  const { plots, activePlotId } = tool;
  const setPlots = useCallback((next: SetStateAction<Plot[]>) => {
    setTool((s) => ({ ...s, plots: typeof next === 'function' ? next(s.plots) : next }));
  }, []);
  const setActivePlotId = useCallback((id: string) => {
    setTool((s) => (s.activePlotId === id ? s : { ...s, activePlotId: id }));
  }, []);
  // The in-flight unit lookups of every curve. Ids repeat across workspaces,
  // so a workspace load aborts them all, and so does unmounting.
  const [unitLookups] = useState(() => new UnitLookups());
  useEffect(() => () => unitLookups.abortAll(), [unitLookups]);
  const update = useCallback((fn: (state: TraceState) => TraceState, tag?: HistoryTag) => {
    // Read once outside the updater, so a StrictMode double call records one
    // undo step.
    const nowMs = Date.now();
    // Trace's transforms keep the plot array shape; `readonly` is the schema's view.
    setTool((s) => withAnnotationHistory(s, withRangeReset(s, fn(s) as TraceAppState), tag, nowMs));
  }, []);
  // Undo the newest drawing edit of `plotId`; not an undo step itself.
  const undoAnnotations = useCallback(
    (plotId: string) => update((s) => popAnnotationHistory(s as TraceAppState, plotId), 'undo'),
    [update]
  );
  // One drawing gesture on `plotId`: a single
  // `update()`, so the history records it as one undo step.
  const commitAnnotations = useCallback(
    (plotId: string, fn: (list: Annotation[]) => Annotation[]) =>
      update((s) => ({
        ...s,
        plots: s.plots.map((p) =>
          p.id === plotId ? withAnnotations(p, fn(p.annotations ?? [])) : p
        ),
      })),
    [update]
  );
  // The workbench selection: the Outline, Properties and the footer share it.
  const [selection] = useState<SelectionStore>(() =>
    createSelectionStore({ initial: initial.selection })
  );
  // The drawing channel. All session-only: no Plot field.
  // Hide-all per plot, handed to the workbench as `ui`. The record is memoized
  // on the set and a stable setter, so the panes re-render only when a plot's
  // hide state flips, never per live sample.
  const [annotationsHidden, setAnnotationsHiddenSet] = useState<ReadonlySet<string>>(
    initial.annotationsHidden
  );
  const setAnnotationsHidden = useCallback((plotId: string, on: boolean) => {
    setAnnotationsHiddenSet((prev) => {
      if (prev.has(plotId) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(plotId);
      else next.delete(plotId);
      return next;
    });
  }, []);
  const ui = useMemo<TraceUi>(
    () => ({ annotationsHidden, setAnnotationsHidden }),
    [annotationsHidden, setAnnotationsHidden]
  );
  // Each plot's curve in focus: session-only like hide-all, so the tile, the
  // fullscreen and the detached copy of a plot agree, and a change of focus
  // touches no Plot (nothing to save, no query to post). A plot without an
  // entry, or whose entry is no longer drawn, focuses its first drawn curve
  // (effectiveRulers.ts `focusedTrace`).
  const [focusedTraceByPlot, setFocusedTraceMap] = useState<ReadonlyMap<string, string>>(
    () => new Map()
  );
  const focusTrace = useCallback((plotId: string, traceId: string) => {
    setFocusedTraceMap((prev) =>
      prev.get(plotId) === traceId ? prev : new Map(prev).set(plotId, traceId)
    );
  }, []);
  // Each plot's drawing-tool prefs; gesture state stays overlay-local. A patch replaces only that plot's entry.
  const [annotationPrefs, setAnnotationPrefsMap] = useState<
    ReadonlyMap<string, AnnotationToolPrefs>
  >(() => new Map());
  const setAnnotationPrefs = useCallback((plotId: string, patch: Partial<AnnotationToolPrefs>) => {
    setAnnotationPrefsMap((prev) => {
      const next = new Map(prev);
      next.set(plotId, { ...DEFAULT_TOOL_PREFS, ...prev.get(plotId), ...patch });
      return next;
    });
  }, []);
  // The selected drawing, derived from the workbench selection; a drawing
  // click selects it on the same store the Outline reads.
  const getSelectedAnnotation = useCallback(() => selectedAnnotationOf(selection), [selection]);
  const selectedAnnotationId = useSyncExternalStore(
    selection.subscribe,
    getSelectedAnnotation,
    getSelectedAnnotation
  );
  // An item selected in a plot that is not the active one (a drawing clicked
  // in a grid cell, the fullscreen or a detached mount; the last curve the
  // Search PVs dialog added to another plot) activates that plot and is
  // queued: activation resets the selection (`useResetOnChange` in
  // `useTraceDefinition`), so the select is applied by an effect declared after
  // it. The comparison reads the committed active plot, not any
  // activation already requested in this event: a grid cell activates in its
  // capture phase, before the overlay's select.
  const committedActivePlotId = useRef(activePlotId);
  useEffect(() => {
    committedActivePlotId.current = activePlotId;
  }, [activePlotId]);
  const pendingSelection = useRef<{ plotId: string; kind: string; id: string } | null>(null);
  const selectOnPlot = useCallback(
    (plotId: string, item: { kind: string; id: string } | null) => {
      if (item !== null && plotId !== committedActivePlotId.current) {
        pendingSelection.current = { plotId, ...item };
        setActivePlotId(plotId);
        return;
      }
      // A select (or `null`, back to the tool level) on the active plot
      // supersedes any queued one.
      pendingSelection.current = null;
      selection.select(item === null ? null : { level: 'item', ...item }, 'user');
    },
    [selection, setActivePlotId]
  );
  const onSelectAnnotation = useCallback(
    (plotId: string, id: string | null) =>
      selectOnPlot(plotId, id === null ? null : { kind: DRAWING_ITEM_KIND, id }),
    [selectOnPlot]
  );
  const [viewMode, setViewMode] = useState<'tabs' | 'grid'>(initial.viewMode);
  const [poppedOutPlot, setPoppedOutPlot] = useState<string | null>(null);
  // Plots detached into their own browser windows. Their charts render there
  // via a portal; the main window shows a reattach placeholder in their place.
  const [detachedPlotIds, setDetachedPlotIds] = useState<string[]>([]);
  // What the browser last refused to open as a pop-up (a plot title or "Data
  // Insight"), shown in a toast. DetachedWindow reattaches it on its own.
  const [blockedPopup, setBlockedPopup] = useState<string | null>(null);
  // Data Insight Tool: a dockable panel that can be minimized or popped out into
  // its own window. `pv` is the trace id whose PV is being inspected.
  const [insight, setInsight] = useState<{
    open: boolean;
    minimized: boolean;
    detached: boolean;
    pv?: string;
  }>({ open: false, minimized: false, detached: false });
  // Bumped on every workspace load. It keys the plot subtree (and the error
  // boundaries' resets), so a loaded workspace that reuses a plot id remounts
  // its charts instead of inheriting the outgoing workspace's chart state.
  const [workspaceGeneration, setWorkspaceGeneration] = useState(0);
  // A loaded workspace may reuse the plot ids of the record.
  const recorded = workspaceGeneration === 0 ? openedWith : undefined;
  const { colorMode } = useColorMode();
  // The automatic palette: the host theme's series colours in the current
  // mode, else the built-in default. When it changes (the host's colours
  // arrive, the mode flips) the automatic curves of every plot follow it by
  // slot; a plot that states a palette and a colour the user set stay. The
  // colours are not part of the `plot=` config (plotConfig.ts writes an
  // automatic colour as absent), so this posts no query, and it is no undo
  // step.
  const hostSeries = useHostSeries();
  const automatic = automaticPalette(hostSeries, colorMode);
  const automaticRef = useRef(automatic);
  useEffect(() => {
    const from = automaticRef.current;
    if (from === automatic) return;
    automaticRef.current = automatic;
    setTool((s) => {
      const next = s.plots.map((p) =>
        withAutomaticColours(p, automatic, from, recordedColours(recorded, p.id))
      );
      return next.every((p, i) => p === s.plots[i]) ? s : { ...s, plots: next };
    });
  }, [automatic, recorded]);
  const elogConfig = useElogConfig();
  const capabilities = useTraceCapabilities();
  // E-Log post dialog. `captured` holds the plot PNGs snapshotted at open time
  // (data URLs), so editing in the dialog works against a stable image set.
  const [elogModal, setElogModal] = useState<{ open: boolean; captured: CapturedPlot[] }>({
    open: false,
    captured: [],
  });
  // The Search PVs dialog (#43) and the plot it opens for. `openCount` keys the
  // dialog, so each open mounts a fresh one with an empty pattern and selection.
  const [pvSearch, setPvSearch] = useState({
    open: false,
    plotId: INITIAL_PLOT_ID,
    openCount: 0,
  });
  const openPvSearch = useCallback(
    (plotId: string) =>
      setPvSearch((prev) => ({ open: true, plotId, openCount: prev.openCount + 1 })),
    []
  );
  const closePvSearch = useCallback(() => setPvSearch((prev) => ({ ...prev, open: false })), []);
  // The config store dialog (save, open and manage stored workspaces).
  const [configStoreOpen, setConfigStoreOpen] = useState(false);
  // Shared success/error toast (E-Log posts, the config store's save and load,
  // a `?config=` link). `seq` keys the ToastNotification: Carbon arms
  // its auto-dismiss timer in an effect keyed on `timeout`, so two same-kind
  // toasts in a row would reuse one instance and the first toast's timer would
  // dismiss the second early.
  const [toast, setToast] = useState<{
    kind: 'success' | 'error';
    title: string;
    subtitle?: string;
    timeout?: number;
    seq: number;
  } | null>(null);
  const toastSeq = useRef(0);
  const showToast = useCallback(
    (t: { kind: 'success' | 'error'; title: string; subtitle?: string; timeout?: number }) => {
      setToast({ ...t, seq: ++toastSeq.current });
    },
    []
  );
  // The visible window each plot's gestures wrote (the view window owns the
  // visible range). The chart shows it at once; a plot absent from
  // it shows its relative range against "now".
  const [viewWindowByPlot, setViewWindowByPlot] = useState<Map<string, TimeWindowNs>>(
    () => new Map(initial.viewWindowByPlot)
  );
  // `viewWindowByPlot` after a purely trailing 400 ms debounce:
  // the archive requests, the statistics and the Data Insight Tool follow it,
  // so a burst of pan/zoom frames costs one fetch, not one per frame.
  const [fetchWindowByPlot, setFetchWindowByPlot] = useState<Map<string, TimeWindowNs>>(
    () => new Map(initial.viewWindowByPlot)
  );
  const fetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (fetchTimerRef.current !== null) clearTimeout(fetchTimerRef.current);
    fetchTimerRef.current = setTimeout(() => {
      fetchTimerRef.current = null;
      setFetchWindowByPlot((prev) =>
        sameWindows(prev, viewWindowByPlot) ? prev : viewWindowByPlot
      );
    }, FETCH_DEBOUNCE_MS);
    return () => {
      if (fetchTimerRef.current !== null) clearTimeout(fetchTimerRef.current);
      fetchTimerRef.current = null;
    };
  }, [viewWindowByPlot]);
  // Per-plot "now". A following plot's anchor advances once per its refresh
  // interval; any other plot's anchor holds, which freezes its window. While
  // the embedding host hides Trace (and nothing is detached) every anchor
  // holds, so live re-renders neither slide a window nor refetch.
  const anyDetached = detachedPlotIds.length > 0 || (insight.open && insight.detached);
  // In a recorded view the axis holds, and the anchor is the present its live
  // curves are shifted to (record/overlay.ts): it goes on also when panned.
  const clockPlots = recorded === undefined ? plots : plots.map((p) => clockPlot(p, recorded));
  const clockWindows =
    recorded === undefined
      ? viewWindowByPlot
      : new Map([...viewWindowByPlot].filter(([id]) => recordedEndMs(recorded, id) === undefined));
  const clock = useAutoScrollTimers(clockPlots, clockWindows, anyDetached);

  // Embedded: report the plots to the host so a reload keeps them; on a page
  // opened from a record with the rest of its state, and with what a reload loses.
  const report = useTraceStateOut(
    plots,
    opened && recordPage(opened, { viewMode, activePlotId, viewWindowByPlot, annotationsHidden })
  );

  const activePlot = plots.find((p) => p.id === activePlotId) ?? plots[0];

  const allTraces = plots.flatMap((p) => p.traces);

  // Each plot's stats window: the debounced fetch window, else its relative
  // range at the plot's anchor. The archive and formula requests,
  // `statsWindowNs` and the Data Insight Tool read it. What the chart shows
  // (`displayWindowByPlotId`, below) also follows live samples past the anchor.
  // It is at the curves' own time: where they are drawn shifted, not the axis's.
  const statsWindowByPlotId = new Map<string, TimeWindowNs>();
  for (const p of plots) {
    const nowMs = clock.nowFor(p.id);
    const recordEnd = recordedEndMs(recorded, p.id);
    const onAxis =
      fetchWindowByPlot.get(p.id) ?? resolveTimeWindow(p.xAxis, recordEnd ?? nowMs).window;
    statsWindowByPlotId.set(
      p.id,
      recordEnd === undefined ? onAxis : unshifted(onAxis, Math.round(recordEnd - nowMs))
    );
  }

  // The fetch window per trace is its plot's stats window. The time range is
  // plot-level — traces don't carry their own.
  const windowByTrace = new Map<string, TimeWindowNs>();
  // Each trace inherits its plot's default archiver unless it sets its own.
  const plotArchiverByTrace = new Map<string, string | undefined>();
  // Resolved Formula Engine spec per formula trace (bindings mapped to PV names); null when
  // the formula isn't ready to evaluate (empty expression or an unbound variable).
  const formulaSpecByTrace = new Map<string, FormulaSpec | null>();
  // The plot's range span per live trace: an automatic (undefined) retention
  // resolves from it, so a -1h plot keeps min(span, MAX) of live samples.
  const liveSpanMsByTrace = new Map<string, number>();
  for (const plot of plots) {
    const win = statsWindowByPlotId.get(plot.id)!;
    for (const trace of plot.traces) {
      if (trace.useArchive) windowByTrace.set(trace.id, win);
      if (trace.useLive) liveSpanMsByTrace.set(trace.id, rangeSpanMs(plot.xAxis));
      plotArchiverByTrace.set(trace.id, plot.archiver);
      if (trace.kind === 'formula') {
        windowByTrace.set(trace.id, win);
        formulaSpecByTrace.set(trace.id, resolveFormulaSpec(trace, plot.traces));
      }
    }
  }

  const archiveResults = useArchiveSeries(allTraces, plotArchiverByTrace, windowByTrace);
  // Live data subscriptions are owned at the app level so detached / popped-out
  // / grid views all share one WebSocket. The hook handles add/remove of
  // subscriptions when traces toggle their `useLive` flag.
  const liveResults = useLiveSeries(allTraces, liveSpanMsByTrace);
  const formulaResults = useFormulaSeries(allTraces, formulaSpecByTrace, windowByTrace);

  // The one window-write path, called only by gesture handlers.
  const handleViewWindowChange = (
    plotId: string,
    window: TimeWindowNs,
    opts?: { follow?: boolean }
  ) => {
    setViewWindowByPlot((prev) => {
      const cur = prev.get(plotId);
      if (cur && cur.fromNs === window.fromNs && cur.toNs === window.toNs) return prev;
      const next = new Map(prev);
      next.set(plotId, window);
      return next;
    });
    // A follow-live stretch frame records the display window only; its one
    // relative write happens on mouseup. The axis of a recorded view follows
    // nothing that would have to stop.
    if (opts?.follow || recordedEndMs(recorded, plotId) !== undefined) return;
    // The first manual frame on a following plot freezes it where its axis
    // ends, so no tick or live batch slides the axis under the gesture.
    const plot = plots.find((p) => p.id === plotId);
    if (plot && isFollowing(plot, viewWindowByPlot)) freezeAtDisplayedEnd(plot);
    // A manual pan/zoom takes over the window, so stop tracking "now". Picking a
    // time range re-enables it (`withRangeReset`). Written only when it changes,
    // so a burst of frames is one `plots` identity change.
    setPlots((prev) =>
      prev.some((p) => p.id === plotId && p.autoScroll !== false)
        ? prev.map((p) => (p.id === plotId ? { ...p, autoScroll: false } : p))
        : prev
    );
  };

  // Write a plot's x-axis (All, a follow-live stretch, a range chip) through
  // `update()`: the new `xAxis` identity re-enables autoscroll
  // (`withRangeReset`) and the effect below drops the plot's view and fetch
  // windows.
  const handleApplyXAxis = (plotId: string, xAxis: Plot['xAxis']) => {
    update((s) => ({
      ...s,
      plots: s.plots.map((p) => (p.id === plotId ? { ...p, xAxis } : p)),
    }));
  };

  // The last relative range ("-1h", "-40m") each plot showed, session-only:
  // "Now" returns to it after a go-to wrote a custom range.
  const lastRelativeSpan = useRef(new Map<string, string>());
  // Read at click time by every mount's Now chip.
  const lastRelativeSpanFor = useCallback(
    (plotId: string) => lastRelativeSpan.current.get(plotId),
    []
  );

  // Split the flat result maps per plot. Memoized on (plots, archiveResults,
  // liveResults, formulaResults): live/formula data drives frequent re-renders
  // via useSyncExternalStore, and rebuilding these maps every render would churn
  // the props passed into PlotArea and the workbench model. The hooks return
  // stable references when their data is unchanged, so this memo holds across
  // frames that don't touch the underlying series.
  const { archiveResultsByPlot, liveResultsByPlot, formulaResultsByPlot } = useMemo(() => {
    const archive = new Map<string, Map<string, ArchiveSeriesResult>>();
    const live = new Map<string, Map<string, LiveSeriesResult>>();
    const formula = new Map<string, Map<string, FormulaSeriesResult>>();
    for (const plot of plots) {
      const a = new Map<string, ArchiveSeriesResult>();
      const l = new Map<string, LiveSeriesResult>();
      const f = new Map<string, FormulaSeriesResult>();
      for (const trace of plot.traces) {
        const ar = archiveResults.get(trace.id);
        if (ar) a.set(trace.id, ar);
        const lr = liveResults.get(trace.id);
        if (lr) l.set(trace.id, lr);
        const fr = formulaResults.get(trace.id);
        if (fr) f.set(trace.id, fr);
      }
      archive.set(plot.id, a);
      live.set(plot.id, l);
      formula.set(plot.id, f);
    }
    return {
      archiveResultsByPlot: archive,
      liveResultsByPlot: live,
      formulaResultsByPlot: formula,
    };
  }, [plots, archiveResults, liveResults, formulaResults]);

  // Where each plot's time axis ends (see axisEndMs): its anchor, or for a
  // following plot the newest live sample past it. The chart draws to this,
  // and stopping Autoscroll or a pan freezes the plot here, so both agree.
  const axisEndFor = (plotId: string): number => {
    const recordEnd = recordedEndMs(recorded, plotId);
    if (recordEnd !== undefined) return recordEnd;
    const plot = plots.find((p) => p.id === plotId);
    const anchorMs = clock.nowFor(plotId);
    if (!plot) return anchorMs;
    const live = liveResultsByPlot.get(plotId) ?? NO_LIVE_MAP;
    return axisEndMs(plot, anchorMs, isFollowing(plot, viewWindowByPlot), live);
  };
  const followingFor = (plotId: string): boolean => {
    const plot = plots.find((p) => p.id === plotId);
    return (
      plot !== undefined &&
      recordedEndMs(recorded, plotId) === undefined &&
      isFollowing(plot, viewWindowByPlot)
    );
  };

  // Each plot's display window, what its chart shows: the gesture-written
  // window at once, else the relative range ending at its axis end. Mounts
  // take `viewWindowNs` from it.
  const displayWindowByPlotId = new Map<string, TimeWindowNs>();
  for (const p of plots) {
    displayWindowByPlotId.set(
      p.id,
      viewWindowByPlot.get(p.id) ?? resolveTimeWindow(p.xAxis, axisEndFor(p.id)).window
    );
  }

  // What each plot draws of the record, beside its live curves.
  const overlayByPlotId = new Map<string, PlotOverlay>();
  for (const p of recorded === undefined ? [] : plots) {
    const live = liveResultsByPlot.get(p.id) ?? NO_LIVE_MAP;
    const overlay = plotOverlay(recorded, p, {
      endMs: axisEndFor(p.id),
      presentMs: followingEndMs(clockPlot(p, recorded), clock.nowFor(p.id), live),
      window: displayWindowByPlotId.get(p.id)!,
    });
    if (overlay !== undefined) overlayByPlotId.set(p.id, overlay);
  }
  const recordedColors = (plotId: string) => recordedColours(recorded, plotId);

  // When a following plot stops following, pin its anchor where its axis ends
  // right now so freezing doesn't pull the axis back: at its axis end (it may
  // be ahead of the anchor), or later, since a following axis also scrolls on
  // animation frames to within a pixel of the current time (useFollowNow).
  const freezeAtDisplayedEnd = useCallback(
    (plot: Plot) => {
      const live = liveResultsByPlot.get(plot.id) ?? NO_LIVE_MAP;
      const endMs = followingEndMs(plot, clock.nowFor(plot.id), live);
      clock.resync([plot.id], Math.max(Date.now(), endMs));
    },
    [clock, liveResultsByPlot]
  );

  // A plot resumes following when its time range is picked again (a new
  // `xAxis`, which `withRangeReset` pairs with autoscroll on) or Autoscroll is
  // turned back on, even after a pan: its panned viewport and debounced fetch
  // window are dropped and its anchor moves to the current time. A plot that
  // stops following through the Autoscroll toggle freezes where its axis
  // ends. A new plot (added or imported) is anchored at the current time.
  const lastSeen = useRef(
    new Map<string, { xAxis: Plot['xAxis']; autoScroll: boolean; following: boolean }>()
  );
  useEffect(() => {
    for (const p of plots) {
      if (relativeRangeMs(p.xAxis.timeRange) !== null) {
        lastRelativeSpan.current.set(p.id, p.xAxis.timeRange);
      }
    }
    const seen = lastSeen.current;
    const resumed: Plot[] = [];
    const added: string[] = [];
    for (const p of plots) {
      const before = seen.get(p.id);
      if (before === undefined) {
        if (seen.size > 0) added.push(p.id);
        continue;
      }
      const autoScroll = p.autoScroll !== false;
      if (before.xAxis !== p.xAxis || (autoScroll && !before.autoScroll)) resumed.push(p);
      else if (!autoScroll && before.following && !viewWindowByPlot.has(p.id)) {
        freezeAtDisplayedEnd(p);
      }
    }
    lastSeen.current = new Map(
      plots.map((p) => [
        p.id,
        {
          xAxis: p.xAxis,
          autoScroll: p.autoScroll !== false,
          following: isFollowing(p, viewWindowByPlot),
        },
      ])
    );
    if (added.length > 0 || resumed.length > 0) {
      clock.resync([...added, ...resumed.map((p) => p.id)]);
    }
    if (resumed.length === 0) return;
    // A pending debounce would re-copy the dropped window; cancel it. Dropping
    // the entry below changes `viewWindowByPlot`, which re-arms the timer for
    // any other plot's pending window.
    if (fetchTimerRef.current !== null) {
      clearTimeout(fetchTimerRef.current);
      fetchTimerRef.current = null;
    }
    const drop = (prev: Map<string, TimeWindowNs>) => {
      if (!resumed.some((p) => prev.has(p.id))) return prev;
      const next = new Map(prev);
      for (const p of resumed) next.delete(p.id);
      return next;
    };
    // A transition the workbench's state write made (a range pick, the
    // Autoscroll toggle) has no event handler here to drop the windows from.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- acts once per transition (lastSeen)
    setViewWindowByPlot(drop);
    setFetchWindowByPlot(drop);
    // Runs on every render that may change what it compares; `lastSeen` makes
    // each transition act once.
  }, [plots, viewWindowByPlot, clock, freezeAtDisplayedEnd]);

  // The plot toolbar of the fullscreen header and a detached title bar: the
  // range chips bound to that plot's xAxis writer, and its layout switches.
  const rangeControlsFor = (plot: Plot) => (
    <PlotToolbar>
      <RangeControls
        xAxis={plot.xAxis}
        viewWindowNs={displayWindowByPlotId.get(plot.id)}
        {...loadedCurves(
          {
            plot,
            archiveResults: archiveResultsByPlot.get(plot.id) ?? NO_ARCHIVE,
            liveResults: liveResultsByPlot.get(plot.id) ?? NO_LIVE,
            formulaResults: formulaResultsByPlot.get(plot.id) ?? NO_FORMULA,
          },
          overlayByPlotId.get(plot.id)
        )}
        getLastRelativeSpan={() => lastRelativeSpanFor(plot.id)}
        onApplyXAxis={(x) => handleApplyXAxis(plot.id, x)}
      />
      <LayoutControls
        layout={plotLayoutOf(plot)}
        onLayout={(patch) => setPlotLayout(plot.id, patch)}
      />
    </PlotToolbar>
  );

  // Live ECharts instances per plot, for capturing PNGs to post to the e-log.
  // A plot can be mounted twice (its tab or grid cell plus the fullscreen
  // overlay), so the registry keeps every mounted copy: closing the overlay
  // falls back to the in-window copy, and while popped out the fullscreen copy
  // is captured, as print and PNG export do.
  const chartInstancesRef = useRef(createChartRegistry());
  const handleChartInstance = useCallback(
    (plotId: string, instance: PngSource, active: boolean, fullscreen = false) => {
      const registry = chartInstancesRef.current;
      if (active) registry.register(plotId, instance, fullscreen);
      else registry.unregister(plotId, instance);
    },
    []
  );

  // What the page says of the record it was opened from.
  const mark =
    recorded === undefined
      ? null
      : recordMark(
          recorded.show,
          [...overlayByPlotId.values()].flatMap((o) => o.curves)
        );
  const loss = report === null ? null : lossOf(report, recorded === undefined);

  // What the charts were last drawn from. A plot sets its chart's option in an
  // effect, and a child's effects run before its parent's, so a capture's part
  // and picture are of one frame.
  const shownRef = useRef<TraceShown | null>(null);
  // `shown` with the statistics on screen for its recorded curves, worked out
  // for a capture only.
  const withNumbersRef = useRef<(shown: TraceShown) => TraceShown>((shown) => shown);
  useEffect(() => {
    const theme = drawingThemeFor(colorMode);
    const axisEnds = new Map(plots.map((p) => [p.id, axisEndFor(p.id)]));
    shownRef.current = {
      mode:
        recorded?.show === 'recorded'
          ? 'recorded'
          : plots.some((p) => followingFor(p.id))
            ? 'live'
            : 'paused',
      settings: {
        theme: colorMode,
        plots,
        activePlotId,
        viewMode,
        viewWindowByPlot,
        annotationsHidden,
        axisEndFor: (plotId) => axisEnds.get(plotId)!,
      },
      plots: plots.map((plot) => ({
        chart: {
          plot,
          archiveResults: archiveResultsByPlot.get(plot.id) ?? NO_ARCHIVE,
          liveResults: liveResultsByPlot.get(plot.id) ?? NO_LIVE,
          formulaResults: formulaResultsByPlot.get(plot.id) ?? NO_FORMULA,
          theme,
          viewWindow: displayWindowByPlotId.get(plot.id)!,
          endMs: axisEnds.get(plot.id),
          focusedTraceId: focusedTraceByPlot.get(plot.id),
          overlay: overlayByPlotId.get(plot.id),
        },
        shift: overlayByPlotId.get(plot.id)?.shift,
        statsWindow: statsWindowByPlotId.get(plot.id)!,
        following: followingFor(plot.id),
        detached: detachedPlotIds.includes(plot.id),
      })),
      ...(recorded === undefined
        ? {}
        : {
            recorded: shownRecorded(
              recorded,
              plots.map((p) => overlayByPlotId.get(p.id))
            ),
          }),
    };
  });
  useEffect(() => {
    withNumbersRef.current = (shown) => {
      if (opened === undefined || shown.recorded === undefined) return shown;
      const statistics = shown.plots.flatMap(({ chart: { plot, overlay, viewWindow } }) =>
        recordedStatistics(plot, overlay?.curves ?? [], viewWindow, opened.stored)
      );
      return {
        ...shown,
        recorded: { ...shown.recorded, statistics: statistics.flatMap(({ cells }) => cells) },
      };
    };
  });
  const [recordTool] = useState<TraceTool>(() => ({
    capture: async ({ maxBytes }) => {
      if (shownRef.current === null) throw new Error(NOT_DRAWN);
      const shown = withNumbersRef.current(shownRef.current);
      const part = tracePart(shown, maxBytes);
      const image = await tracePicture(shown, (id) => chartInstancesRef.current.get(id));
      return { part, image };
    },
  }));
  useEffect(() => onTool?.(recordTool), [onTool, recordTool]);

  // The Y range each plot's chart last drew, per axis (its `finished` event):
  // what Auto-scale off seeds Min and Max from, as main did. A ref, not state:
  // nothing renders from it.
  const axisRangesRef = useRef(new Map<string, Map<string, [number, number]>>());
  const handleAxisRangesChange = useCallback(
    (plotId: string, ranges: Map<string, [number, number]>) => {
      axisRangesRef.current.set(plotId, ranges);
    },
    []
  );

  // ── Plot operations ─────────────────────────────────────────────────────────

  const addPlot = () => {
    const id = makeId('plot');
    // A new plot opens with the site defaults, in the user's remembered
    // palette, as on main, else the site's.
    const plot = newSitePlot(id, plots.length);
    setTool((s) => ({ ...s, plots: [...s.plots, plot], activePlotId: id }));
  };

  const removePlot = (plotId: string) => {
    if (plots.length === 1) return;
    setTool((s) => {
      const remaining = s.plots.filter((p) => p.id !== plotId);
      const activeId = s.activePlotId === plotId ? remaining[0].id : s.activePlotId;
      const history = new Map(s.history);
      history.delete(plotId);
      const annotationMark = s.annotationMark?.plotId === plotId ? null : s.annotationMark;
      return { ...s, plots: remaining, activePlotId: activeId, history, annotationMark };
    });
    if (poppedOutPlot === plotId) setPoppedOutPlot(null);
    setDetachedPlotIds((prev) => prev.filter((id) => id !== plotId));
  };

  const detachPlot = (plotId: string) => {
    setDetachedPlotIds((prev) => (prev.includes(plotId) ? prev : [...prev, plotId]));
    // A detached plot shouldn't also be in the fullscreen overlay.
    if (poppedOutPlot === plotId) setPoppedOutPlot(null);
  };

  const reattachPlot = (plotId: string) => {
    setDetachedPlotIds((prev) => prev.filter((id) => id !== plotId));
  };

  // Escape closes the fullscreen overlay. The listener is on window, which a
  // keydown reaches after document: a Carbon modal opened on top (e.g. Post to
  // E-Log) handles Escape on document and calls preventDefault, and so does a
  // plot's keymap when Escape cancels a drawing, so that keypress does only that.
  // Deliberate (decision C8): with a drawing tool armed, the first Escape
  // disarms it and the next leaves fullscreen (TraceApp.escapeLayers.test.tsx).
  useEffect(() => {
    if (!poppedOutPlot) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setPoppedOutPlot(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [poppedOutPlot]);

  // Plot-scoped axis update: direct axis pan/zoom in PlotArea targets a specific
  // plot (grid cells and popouts aren't necessarily the active plot), so route
  // by the plot id rather than assuming activePlotId.
  const updateAxisInPlot = (
    plotId: string,
    axisId: string,
    updates: Partial<Plot['axes'][number]>
  ) => {
    setPlots((prev) =>
      prev.map((p) =>
        p.id === plotId
          ? {
              ...p,
              axes: p.axes.map((a) => (a.id === axisId ? { ...a, ...updates } : a)),
            }
          : p
      )
    );
  };

  // A plot renamed from its tab: the same title as Display's Title field.
  const renamePlot = (plotId: string, title: string) => {
    setPlots((prev) => prev.map((p) => (p.id === plotId ? { ...p, title } : p)));
  };

  // A plot's view settings from the strip (tooltip, drag mode), routed by plot
  // id like the axis writes above.
  const setPlotView = (plotId: string, patch: Partial<PlotView>) => {
    setPlots((prev) => prev.map((p) => (p.id === plotId ? withPlotView(p, patch) : p)));
  };

  // A plot's rulers and legend from the plot's own controls: the same
  // `update` and `withPlotLayout` write as the Properties fields.
  const setPlotLayout = (plotId: string, patch: Partial<PlotLayout>) => {
    update((s) => ({
      ...s,
      plots: s.plots.map((p) => (p.id === plotId ? withPlotLayout(p, patch) : p)),
    }));
  };

  // Derive a formula curve from an existing PV trace (the "transform" entry
  // point, the curve's Create formula action). Non-destructive: the source
  // curve is untouched; a new formula is seeded with it bound to {x1} and an
  // identity expression the user then edits, and is selected.
  const createFormulaFromTrace = (sourceTraceId: string) => {
    const plot = plotHoldingCurve(tool, sourceTraceId);
    const source = plot?.traces.find((t) => t.id === sourceTraceId);
    if (!plot || !source) return;
    const id = makeId('formula');
    const [color] = newCurveColours(plot.traces, 1, paletteOf(plot), recordedColors(plot.id));
    const base: PVTrace = {
      id,
      kind: 'formula',
      pvName: '',
      displayName: `f(${source.pvName || source.displayName || 'curve'})`,
      color,
      visible: true,
      axisId: source.axisId,
      useLive: false,
      useArchive: false,
      expression: '{x1}',
      bindings: { x1: sourceTraceId },
      lineWidth: 2,
      lineType: 'direct',
      lineStyle: 'solid',
      showSymbol: false,
      symbolShape: 'circle',
      symbolSize: 10,
      data: [],
    };
    const formula = withCurveCreation(base, traceCreation().trace);
    setPlots((prev) =>
      prev.map((p) => (p.id === plot.id ? { ...p, traces: [...p.traces, formula] } : p))
    );
    selection.select({ level: 'item', kind: FORMULA_CURVE_ITEM_KIND, id }, 'user');
  };

  // The Search PVs dialog's Add: the curves land on the target plot in one
  // write and take the add row's unit lookup, registered with the others so
  // a workspace load aborts them. The last one is selected; a target that is
  // not the active plot is activated first, since the Signals pane shows only
  // the active plot.
  const addSearchedPvs = (plotId: string, pvNames: string[]) => {
    const ids = addPvCurves<TraceState>(
      {
        getState: () => tool,
        update,
        lookups: unitLookups,
        lookupUnit: moleUnitLookup,
        recordedColors,
      },
      plotId,
      pvNames
    );
    const last = ids[ids.length - 1];
    if (last !== undefined) selectOnPlot(plotId, { kind: PV_CURVE_ITEM_KIND, id: last });
  };

  // ── Action handlers ─────────────────────────────────────────────────────────

  const handleSave = () => {
    const json = serializeWorkspace({ theme: colorMode, plots });
    // Same local-time YYYYMMDD_HHMMSS stamp as the PNG export.
    downloadBlob(`trace-${timestamp()}.trc.json`, 'application/json', json);
  };

  // Apply a deserialized workspace to app state: the one code path for "set
  // plots + active plot + theme", shared by file import, the config store's
  // Load and `?config=` links.
  const applyWorkspace = (result: DeserializeResult) => {
    // A workspace with no plots would leave `activePlot` undefined, which the
    // render body dereferences: refuse it rather than blank the app. This
    // throws before any state changes, so the open workspace and its unit
    // lookups stay as they were.
    if (result.plots.length === 0) {
      throw new Error('Workspace contains no plots');
    }
    unitLookups.abortAll();
    // A `.trc.json` plot opens in the palette it states, else the one its curve
    // colours imply; a legacy `.trc` states none. Either way the automatic
    // colours are brought to the automatic palette in force.
    const loadedPlots =
      result.source === 'native'
        ? result.plots.map(withFilePalette)
        : result.plots.map((p) => withAutomaticColours(p));
    // A newly opened workspace starts with empty undo rings.
    setTool({
      plots: loadedPlots,
      activePlotId: loadedPlots[0].id,
      history: new Map(),
      annotationMark: null,
    });
    setWorkspaceGeneration((generation) => generation + 1);
    if (result.theme) setColorMode(result.theme);
    // Everything below is keyed by plot id, and ids collide across workspaces
    // (the default plot is `plot-1`, native saves keep ids verbatim, and the
    // legacy .trc converter hardcodes `plot-1`). Carrying it over would let the
    // outgoing workspace's viewport, detach state, hidden drawings or selection
    // attach itself to the incoming plots, so reset it all as part of "apply a
    // workspace". The clock needs no reset here: every loaded plot carries a
    // new `xAxis`, which the `lastSeen` effect re-anchors at the current time.
    if (fetchTimerRef.current !== null) {
      clearTimeout(fetchTimerRef.current);
      fetchTimerRef.current = null;
    }
    setViewWindowByPlot(new Map());
    setFetchWindowByPlot(new Map());
    axisRangesRef.current.clear();
    setDetachedPlotIds([]);
    setPoppedOutPlot(null);
    setAnnotationsHiddenSet(new Set());
    lastRelativeSpan.current.clear();
    pendingSelection.current = null;
    selection.reset();
    setInsight((prev) => ({ ...prev, pv: undefined }));
  };

  // A `?config=<slug>` link loads that stored workspace at startup. The
  // link's plot keys were ignored (`buildInitialPlots`); say so once, also
  // under StrictMode's second mount. Standalone, the slug then leaves the URL,
  // so a reload doesn't fetch it again and a later edit isn't replaced by the
  // stale link. Embedded, the host owns this page's URL and Trace leaves it
  // alone. The fetch aborts on unmount.
  const configLinkNoted = useRef(false);
  useEffect(() => {
    const { slug, ignores, unstored } = configLink;
    if (unstored !== null && !configLinkNoted.current) {
      configLinkNoted.current = true;
      console.info(
        `Trace: this deployment has no config store; the link's config ${unstored} is ignored.`
      );
    }
    if (slug === null) return;
    if (ignores.length > 0 && !configLinkNoted.current) {
      configLinkNoted.current = true;
      console.info(
        `Trace: the link opens config ${slug} from the config store; its ${ignores.join(', ')} ${
          ignores.length === 1 ? 'key is' : 'keys are'
        } ignored.`
      );
    }
    let cancelled = false;
    const abort = new AbortController();
    void (async () => {
      try {
        const dto = await getConfig(slug, abort.signal);
        if (cancelled) return;
        const result = deserializeConfigData(dto.data);
        applyWorkspace(result);
        showToast({
          kind: 'success',
          title: 'Workspace loaded',
          subtitle: [
            dto.name ? `Loaded "${dto.name}"` : `Loaded config ${slug}`,
            ...result.warnings,
          ].join('\n'),
          timeout: result.warnings.length > 0 ? 0 : undefined,
        });
      } catch (err) {
        if (cancelled) return;
        showToast({
          kind: 'error',
          title: 'Could not load shared workspace',
          subtitle: errorInfo(err).detail,
        });
      } finally {
        // Not after unmount: the URL may belong to a later route.
        if (!cancelled && !isEmbedded()) {
          const url = new URL(window.location.href);
          url.searchParams.delete(CONFIG_LINK_KEY);
          window.history.replaceState(window.history.state, '', url);
        }
      }
    })();
    return () => {
      cancelled = true;
      abort.abort();
    };
    // Mount-only: the launch URL is read once. applyWorkspace and showToast
    // close over setters and refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleImport = async () => {
    const file = await pickFile('.trc,.trc.json,.json,.xml,.stp');
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.xml') || lower.endsWith('.stp')) {
      alert(`Import: ${lower.split('.').pop()?.toUpperCase()} files are not supported yet.`);
      return;
    }
    const text = await file.text();
    let result;
    // A file that fails to parse, or holds no plots, leaves the open workspace,
    // and its lookups, alone. Formula curves import intact in every mode:
    // embedded, the host relays the Formula Engine's validate and evaluate POSTs.
    try {
      result = deserializeWorkspace(text);
      applyWorkspace(result);
    } catch (err) {
      alert(`Failed to import: ${(err as Error).message}`);
      return;
    }
    if (result.warnings.length > 0) {
      console.warn('Import warnings:', result.warnings);
      alert(`Imported with ${result.warnings.length} warning(s):\n\n${result.warnings.join('\n')}`);
    }
  };

  const handleExport = () => {
    const files = buildCsvFiles(plots, archiveResultsByPlot, formulaResultsByPlot);
    if (files.length === 0) {
      alert('No data to export. Toggle archive on a trace or add a formula, then wait for data.');
      return;
    }
    for (const f of files) {
      downloadBlob(f.filename, 'text/csv', f.csv);
    }
  };

  // Plot snapshots staged for printing. Non-null while the print sheet is
  // rendered; the effect below opens the print dialog and clears it after.
  const [printShots, setPrintShots] = useState<
    { plotId: string; title: string; dataUrl: string }[] | null
  >(null);

  // Snapshot what's on screen, for print and PNG export: the fullscreen copy
  // if a plot is popped out, the active plot in tab view, or every plot in grid
  // view. When a plot is fullscreen, that copy is captured rather than the
  // in-window one hidden behind it (both share a data-plot-id). Detached plots
  // live in another window, so capture returns null and they're skipped.
  const captureOnScreenPlots = async () => {
    const targets = poppedOutPlot
      ? plots.filter((p) => p.id === poppedOutPlot)
      : viewMode === 'tabs'
        ? [activePlot]
        : plots;
    const urls = await Promise.all(
      targets.map((p) =>
        capturePlotPng(p, colorMode, p.id === poppedOutPlot, annotationsHidden.has(p.id))
      )
    );
    return targets.flatMap((p, i) => {
      const dataUrl = urls[i];
      return dataUrl ? [{ plotId: p.id, title: p.title, dataUrl }] : [];
    });
  };

  // Export plots as PNG (one file each, mirroring the CSV export), captured
  // exactly as print does. Filenames share one timestamp so a grid export
  // reads as a single batch.
  const handleExportImage = async () => {
    const stamp = timestamp();
    const shots = await captureOnScreenPlots();
    if (shots.length === 0) {
      alert('No plot is ready to export yet. Wait for the chart to render and try again.');
      return;
    }
    for (const s of shots) {
      void downloadDataUrl(`${safeFilename(s.title)}_${stamp}.png`, s.dataUrl).catch(() => {
        alert(`Failed to export "${s.title}".`);
      });
    }
  };

  const handlePrint = async () => {
    const shots = await captureOnScreenPlots();
    if (shots.length === 0) {
      // Nothing capturable (e.g. everything detached): fall back to the
      // browser's default full-page print.
      window.print();
      return;
    }
    setPrintShots(shots);
  };

  useEffect(() => {
    if (!printShots) return;
    document.body.classList.add('printing-chart');
    let cancelled = false;
    // Give the sheet's images a chance to decode before the blocking print
    // dialog opens. Both decode() and rAF can stall on hidden pages, so race
    // against a short timer to guarantee print fires regardless.
    const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.print-sheet img'));
    const decoded = Promise.allSettled(imgs.map((img) => img.decode()));
    const timeout = new Promise((resolve) => setTimeout(resolve, 500));
    Promise.race([decoded, timeout]).then(() => {
      if (cancelled) return;
      window.print();
      setPrintShots(null);
    });
    return () => {
      cancelled = true;
      document.body.classList.remove('printing-chart');
    };
  }, [printShots]);

  // Capture context-aware plots (active plot in tabs view, all plots in grid)
  // and open the e-log post dialog. Background matches the current chart theme.
  const openElogPost = useCallback(async () => {
    if (!elogConfig?.enabled) return;
    const targetPlots = viewMode === 'grid' ? plots : [activePlot];
    const bg = chartThemeFor(colorMode).bg;
    const captured = await capturePlots(
      targetPlots.map((p) => ({
        id: p.id,
        title: p.title,
        instance: chartInstancesRef.current.get(p.id),
      })),
      bg
    );
    setElogModal({ open: true, captured });
  }, [elogConfig?.enabled, viewMode, plots, activePlot, colorMode]);

  const buildElogConfigFile = useCallback((): File => {
    const json = serializeWorkspace({ theme: colorMode, plots });
    return new File([json], 'trace_config.json', { type: 'application/json' });
  }, [colorMode, plots]);

  const handleRefreshArchive = () => {
    archiveStore.refetchAll();
  };

  // ── Data Insight Tool ─────────────────────────────────────────────────────────

  const openInsight = (traceId?: string) => {
    const pv = traceId ?? activePlot.traces.find((t) => t.pvName)?.id;
    setInsight((prev) => ({ ...prev, open: true, minimized: false, pv: pv ?? prev.pv }));
  };

  // The DIT inspects every visible plot in grid view (so any plot's PVs are
  // reachable), or just the active plot in tab view.
  const insightPlots = viewMode === 'grid' ? plots : [activePlot];
  // Keep the selected PV valid for the inspectable set; fall back to its first PV.
  const insightTraces = insightPlots.flatMap((p) => p.traces);
  const insightPv =
    (insight.pv && insightTraces.some((t) => t.id === insight.pv)
      ? insight.pv
      : insightTraces.find((t) => t.pvName)?.id) ?? '';

  // ── Workbench ───────────────────────────────────────────────────────────────

  // Each plot's last cursor time inside the plot ("Copy value at cursor").
  const [cursorTimes] = useState(() => new Map<string, number>());
  const recordCursor = useCallback(
    (plotId: string, t: number) => void cursorTimes.set(plotId, t),
    [cursorTimes]
  );

  // The model: what the schemas read beyond the state — the palette new curves
  // follow, each plot's chart-option input (Code tab, row status dots), and
  // the two curve actions that are not state transforms, and the unit lookups.
  const chartTheme = chartThemeFor(colorMode);
  const model: TraceModel = {
    palette: paletteOf(activePlot),
    recordedColors,
    fragmentInput: (plot) => ({
      plot,
      archiveResults: archiveResultsByPlot.get(plot.id) ?? NO_ARCHIVE,
      liveResults: liveResultsByPlot.get(plot.id) ?? NO_LIVE,
      formulaResults: formulaResultsByPlot.get(plot.id) ?? NO_FORMULA,
      theme: chartTheme,
      endMs: overlayByPlotId.get(plot.id)?.endMs,
      overlay: overlayByPlotId.get(plot.id),
    }),
    inspect: (traceId) => openInsight(traceId),
    createFormula: (traceId) => createFormulaFromTrace(traceId),
    unitLookups,
    shownAxisRange: (plotId, axisId) => axisRangesRef.current.get(plotId)?.get(axisId),
  };
  // The add rows' PV search: the active plot's archiver, and a glob typed as
  // main's PV name field read it (`toSearchRegex`), as the curve's PV name
  // field does.
  const activeArchiver = activePlot.archiver;
  const addRowSearch = useMemo(
    () => moleSearch({ archiver: activeArchiver, toPattern: toSearchRegex }),
    [activeArchiver]
  );
  const definition = useTraceDefinition({
    state: tool,
    model,
    update,
    selection,
    search: addRowSearch,
    // The add rows' Search PVs: the Signals pane shows the active plot.
    searchPvs: () => openPvSearch(activePlotId),
    // A curve dropped on another plot's tab or grid cell: the source plot
    // stays active, so say where it went.
    onMovedToPlot: (label, plot) =>
      showToast({ kind: 'success', title: `Moved ${label} to ${plot.title}` }),
  });
  // An error boundary around each pane of the properties panel, with main's
  // default fallback (the message, "Try again", "Reload"). Signals resets like
  // main's Layers panel (the active plot, the view mode, a workspace load)
  // and, since the open curve card renders in it, on a new selection;
  // Properties like main's right panel (the active plot, the selection, a
  // workspace load). Rebuilt only when a key changes: the layout memoizes the
  // panel on it.
  const wrapPane = useCallback<WorkbenchPaneWrapper>(
    (pane, content, selectionKey) => (
      <ErrorBoundary
        resetKeys={
          pane === 'signals'
            ? [activePlotId, viewMode, workspaceGeneration, selectionKey]
            : [activePlotId, selectionKey, workspaceGeneration]
        }
      >
        {content}
      </ErrorBoundary>
    ),
    [activePlotId, viewMode, workspaceGeneration]
  );
  // The queued drawing select, applied once its plot is active. Declared after
  // `useTraceDefinition`, whose activation reset runs first in the same commit.
  useEffect(() => {
    const pending = pendingSelection.current;
    if (pending === null || pending.plotId !== activePlotId) return;
    pendingSelection.current = null;
    selection.select({ level: 'item', kind: pending.kind, id: pending.id }, 'user');
  }, [activePlotId, selection]);

  // Trace's actions bar: every former toolbar button and shortcut, each
  // shortcut bound by the workbench from its action (no table of Trace's own).
  const standardOptions = useStandardActionsOptions(colorMode);
  const actionOptions: TraceActionsOptions = {
    handlers: {
      searchPvs: () => openPvSearch(activePlotId),
      refreshArchive: handleRefreshArchive,
      dataInsight: () => openInsight(),
      postElog: () => void openElogPost(),
      save: handleSave,
      configStore: () => setConfigStoreOpen(true),
      print: () => void handlePrint(),
      import: () => void handleImport(),
      exportCsv: handleExport,
      exportPng: () => void handleExportImage(),
    },
    capabilities,
    ...standardOptions,
    // Under the host bar only: the tile bar's "Plots as grid" toggle, pressed = grid.
    viewMode: {
      grid: viewMode === 'grid',
      toggle: () => setViewMode((m) => (m === 'grid' ? 'tabs' : 'grid')),
    },
  };
  // The drawing channel: PlotArea slices it per tab and grid mount, the
  // fullscreen and detached mounts below take the same slice.
  const annotationChannel: AnnotationChannel = {
    annotationsHiddenPlotIds: ui.annotationsHidden,
    annotationPrefsByPlot: annotationPrefs,
    onAnnotationPrefs: setAnnotationPrefs,
    selectedAnnotationId,
    onSelectAnnotation,
    onCommitAnnotations: commitAnnotations,
    onAnnotationsHidden: setAnnotationsHidden,
    onPlotView: setPlotView,
    onPlotLayout: setPlotLayout,
    focusedTraceByPlot,
    onFocusTrace: focusTrace,
  };
  return (
    <div className="trace-app">
      {/* The workbench: actions bar on top, the sidebar (Layers + Properties)
          beside the plot canvas, which takes all the remaining width. */}
      <WorkbenchLayout
        definition={definition}
        state={tool}
        model={model}
        ui={ui}
        update={update}
        capabilities={capabilities}
        selection={selection}
        archiver={activePlot.archiver}
        toolId="trace"
        hostState={
          recorded?.show === 'recorded' && allTraces.length === 0
            ? 'recorded'
            : traceHostState(plots)
        }
        heading={traceHeading(activePlot, standardOptions.embedded)}
        wrapPane={wrapPane}
      >
        <TraceCanvasActions options={actionOptions} />
        <TraceMenu
          input={{
            state: tool,
            archiveResultsByPlot,
            liveResultsByPlot,
            formulaResultsByPlot,
            // The menu reads the live curves at their own time.
            cursorOf: (id) => {
              const onAxis = cursorTimes.get(id);
              const shiftMs = (overlayByPlotId.get(id)?.shift ?? 0) * 1000;
              return onAxis === undefined ? undefined : onAxis - shiftMs;
            },
            // Move to plot runs the same move as a drop on a tab or cell.
            moveToPlot: (id, plotId) => definition.binding.ops.drop?.(id, plotId),
          }}
        />
        <UndoKeyListener onUndo={() => undoAnnotations(poppedOutPlot ?? activePlotId)} />
        <div className="plot-and-insight">
          {mark !== null && (
            <RecordNote testId="trace-record-mark" role="note">
              {mark}
            </RecordNote>
          )}
          {loss !== null && (
            <RecordNote testId="trace-reload-loss" role="status">
              {loss}
            </RecordNote>
          )}
          <div className="plot-and-insight__plot">
            <TraceCursorContext.Provider value={recordCursor}>
              <ErrorBoundary resetKeys={[activePlotId, viewMode, workspaceGeneration]}>
                <PlotArea
                  key={workspaceGeneration}
                  plots={plots}
                  activePlotId={activePlotId}
                  viewMode={viewMode}
                  archiveResultsByPlot={archiveResultsByPlot}
                  liveResultsByPlot={liveResultsByPlot}
                  formulaResultsByPlot={formulaResultsByPlot}
                  onSetActivePlot={setActivePlotId}
                  onAddPlot={addPlot}
                  onRemovePlot={removePlot}
                  onRenamePlot={renamePlot}
                  onSetViewMode={setViewMode}
                  onPopOutPlot={setPoppedOutPlot}
                  detachedPlotIds={detachedPlotIds}
                  onDetachPlot={detachPlot}
                  onReattachPlot={reattachPlot}
                  onViewWindowChange={handleViewWindowChange}
                  displayWindowByPlotId={displayWindowByPlotId}
                  axisEndFor={axisEndFor}
                  followingFor={followingFor}
                  overlayByPlotId={overlayByPlotId}
                  storedStatistics={opened?.stored}
                  onUpdateAxis={updateAxisInPlot}
                  onApplyXAxis={handleApplyXAxis}
                  lastRelativeSpanFor={lastRelativeSpanFor}
                  onChartInstance={handleChartInstance}
                  onAxisRangesChange={handleAxisRangesChange}
                  statsWindowByPlotId={statsWindowByPlotId}
                  hostBar={standardOptions.hostBar}
                  {...annotationChannel}
                />
              </ErrorBoundary>
            </TraceCursorContext.Provider>
          </div>
          {insight.open && !insight.detached && insight.minimized && (
            <div className="insight-minbar">
              <span className="insight-minbar__title">Data Insight</span>
              <button
                className="insight-tool__btn"
                title="Restore"
                onClick={() => setInsight((p) => ({ ...p, minimized: false }))}
              >
                <ChevronUp size={16} />
              </button>
              <button
                className="insight-tool__btn"
                title="Close"
                onClick={() => setInsight((p) => ({ ...p, open: false }))}
              >
                <Close size={16} />
              </button>
            </div>
          )}
          {insight.open && !insight.detached && !insight.minimized && (
            <div className="insight-dock">
              <ErrorBoundary
                resetKeys={[insightPv, workspaceGeneration]}
                fallback={(error, reset) => (
                  <DataInsightFallback
                    error={error}
                    reset={reset}
                    onClose={() => setInsight((p) => ({ ...p, open: false }))}
                  />
                )}
              >
                <InsightTool
                  plots={insightPlots}
                  windowByPlotId={statsWindowByPlotId}
                  selectedPv={insightPv}
                  onSelectPv={(id) => setInsight((p) => ({ ...p, pv: id }))}
                  onClose={() => setInsight((p) => ({ ...p, open: false }))}
                  onMinimize={() => setInsight((p) => ({ ...p, minimized: true }))}
                  onDetach={() => setInsight((p) => ({ ...p, detached: true }))}
                />
              </ErrorBoundary>
            </div>
          )}
        </div>
      </WorkbenchLayout>

      {/* Fullscreen modal */}
      {poppedOutPlot &&
        (() => {
          const plot = plots.find((p) => p.id === poppedOutPlot);
          if (!plot) return null;
          return (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(0,0,0,0.8)',
                zIndex: 50,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 32,
              }}
            >
              <div
                style={{
                  background: 'var(--cds-background)',
                  border: '1px solid var(--cds-border-subtle)',
                  borderRadius: 8,
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  color: 'var(--cds-text-primary)',
                }}
              >
                <div
                  style={{
                    height: 48,
                    background: 'var(--cds-layer)',
                    borderBottom: '1px solid var(--cds-border-subtle)',
                    borderRadius: '8px 8px 0 0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '0 16px',
                    flexShrink: 0,
                  }}
                >
                  <span style={{ fontSize: 14, fontWeight: 500 }}>{plot.title}</span>
                  <div
                    data-range-site="fullscreen"
                    style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    {rangeControlsFor(plot)}
                    <button
                      onClick={() => setPoppedOutPlot(null)}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--cds-text-secondary)',
                        cursor: 'pointer',
                        padding: 4,
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      <Close size={20} />
                    </button>
                  </div>
                </div>
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  {/* The close button above stays outside, so a chart error
                      can be dismissed. */}
                  <ErrorBoundary>
                    <PlotWithStatistics
                      plot={plot}
                      fullscreen
                      archiveResults={archiveResultsByPlot.get(plot.id) ?? new Map()}
                      liveResults={liveResultsByPlot.get(plot.id) ?? new Map()}
                      formulaResults={formulaResultsByPlot.get(plot.id) ?? new Map()}
                      // Wired like the detached mount: fullscreen gestures go through
                      // the one window-write path.
                      onViewWindowChange={(w, opts) => handleViewWindowChange(plot.id, w, opts)}
                      viewWindowNs={displayWindowByPlotId.get(plot.id)}
                      endMs={axisEndFor(plot.id)}
                      following={followingFor(plot.id)}
                      overlay={overlayByPlotId.get(plot.id)}
                      storedStatistics={opened?.stored}
                      statsWindowNs={statsWindowByPlotId.get(plot.id)}
                      onUpdateAxis={(id, u) => updateAxisInPlot(plot.id, id, u)}
                      // eslint-disable-next-line react-hooks/refs -- ref is written on the chart's finished event, not during render
                      onAxisRangesChange={(r) => handleAxisRangesChange(plot.id, r)}
                      onApplyXAxis={(x) => handleApplyXAxis(plot.id, x)}
                      // Registered as the fullscreen copy, which e-log capture
                      // prefers while it is mounted (see createChartRegistry).
                      onChartInstance={(inst, active) =>
                        // eslint-disable-next-line react-hooks/refs -- ref is written on mount/unmount, not during render
                        handleChartInstance(plot.id, inst, active, true)
                      }
                      {...annotationMountProps(plot.id, annotationChannel)}
                    />
                  </ErrorBoundary>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Notice for a detach the browser blocked (DetachedWindow onBlocked). */}
      {blockedPopup &&
        createPortal(
          <div
            style={{ position: 'fixed', top: 56, right: 16, zIndex: 9999 }}
            role="status"
            aria-live="polite"
          >
            <ToastNotification
              kind="warning"
              title="Pop-up blocked"
              subtitle={`${blockedPopup} couldn't open in a new window. Allow pop-ups for this site in your browser, then try again.`}
              timeout={0}
              onClose={() => {
                setBlockedPopup(null);
                return true;
              }}
            />
          </div>,
          document.body
        )}

      {/* Detached plots — each renders into its own browser window via portal. */}
      {detachedPlotIds.map((id) => {
        const plot = plots.find((p) => p.id === id);
        if (!plot) return null;
        return (
          <DetachedWindow
            key={id}
            name={`trace-plot-${id}`}
            title={`${plot.title} — Trace`}
            onBlocked={() => setBlockedPopup(plot.title || 'This plot')}
            onClose={() => reattachPlot(id)}
          >
            <DetachedRoot
              style={{
                height: '100vh',
                background: 'var(--cds-background)',
                color: 'var(--cds-text-primary)',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <UndoKeyListener onUndo={() => undoAnnotations(plot.id)} />
              <div
                style={{
                  height: 40,
                  flexShrink: 0,
                  background: 'var(--cds-layer)',
                  borderBottom: '1px solid var(--cds-border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0 12px',
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 500 }}>{plot.title}</span>
                <div
                  data-range-site="detached"
                  style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                >
                  {rangeControlsFor(plot)}
                  <button
                    onClick={() => reattachPlot(id)}
                    title="Reattach to main window"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      background: 'none',
                      border: '1px solid var(--cds-border-subtle)',
                      borderRadius: 2,
                      color: 'var(--cds-text-primary)',
                      cursor: 'pointer',
                      padding: '4px 8px',
                      fontSize: 12,
                    }}
                  >
                    <Login size={14} />
                    Reattach
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, minHeight: 0 }}>
                {/* The portal shares this React tree: without a boundary a chart
                    error here would unmount the whole app. Reattach stays outside. */}
                <ErrorBoundary>
                  <PlotWithStatistics
                    plot={plot}
                    archiveResults={archiveResultsByPlot.get(plot.id) ?? new Map()}
                    liveResults={liveResultsByPlot.get(plot.id) ?? new Map()}
                    formulaResults={formulaResultsByPlot.get(plot.id) ?? new Map()}
                    onViewWindowChange={(w, opts) => handleViewWindowChange(plot.id, w, opts)}
                    viewWindowNs={displayWindowByPlotId.get(plot.id)}
                    endMs={axisEndFor(plot.id)}
                    following={followingFor(plot.id)}
                    overlay={overlayByPlotId.get(plot.id)}
                    storedStatistics={opened?.stored}
                    statsWindowNs={statsWindowByPlotId.get(plot.id)}
                    onUpdateAxis={(id, u) => updateAxisInPlot(plot.id, id, u)}
                    onAxisRangesChange={(r) => handleAxisRangesChange(plot.id, r)}
                    onApplyXAxis={(x) => handleApplyXAxis(plot.id, x)}
                    onChartInstance={(inst, active) => handleChartInstance(plot.id, inst, active)}
                    {...annotationMountProps(plot.id, annotationChannel)}
                  />
                </ErrorBoundary>
              </div>
            </DetachedRoot>
          </DetachedWindow>
        );
      })}

      {/* Data Insight Tool detached into its own window */}
      {insight.open && insight.detached && (
        <DetachedWindow
          name="data-insight"
          title="Data Insight Tool"
          width={720}
          height={560}
          onBlocked={() => setBlockedPopup('Data Insight')}
          onClose={() => setInsight((p) => ({ ...p, detached: false }))}
        >
          <DetachedRoot
            style={{
              height: '100vh',
              background: 'var(--cds-background)',
              color: 'var(--cds-text-primary)',
            }}
          >
            <ErrorBoundary
              resetKeys={[insightPv, workspaceGeneration]}
              fallback={(error, reset) => (
                <DataInsightFallback
                  error={error}
                  reset={reset}
                  onClose={() => setInsight((p) => ({ ...p, open: false, detached: false }))}
                />
              )}
            >
              <InsightTool
                plots={insightPlots}
                windowByPlotId={statsWindowByPlotId}
                selectedPv={insightPv}
                detached
                onSelectPv={(id) => setInsight((p) => ({ ...p, pv: id }))}
                onClose={() => setInsight((p) => ({ ...p, open: false, detached: false }))}
                onReattach={() => setInsight((p) => ({ ...p, detached: false }))}
              />
            </ErrorBoundary>
          </DetachedRoot>
        </DetachedWindow>
      )}

      {/* Sheet shown only by the @media print rules while printing-chart is
          set on <body>; see handlePrint. Portaled under <body> so it escapes
          the app shell's fixed-height/overflow layout and can flow across
          printed pages. Tiled into columns matching the on-screen grid
          (--print-cols from the plot count). */}
      {printShots &&
        createPortal(
          <div
            className="print-sheet"
            style={{
              ['--print-cols' as string]: Math.ceil(Math.sqrt(printShots.length)),
              // Rows the grid wraps to; image height is capped at a per-row
              // share of the page so a multi-row grid fits on one page.
              ['--print-rows' as string]: Math.ceil(
                printShots.length / Math.ceil(Math.sqrt(printShots.length))
              ),
            }}
          >
            {printShots.map((shot) => (
              <figure key={shot.plotId} className="print-sheet__plot">
                <figcaption>{shot.title}</figcaption>
                <img src={shot.dataUrl} alt={shot.title} />
              </figure>
            ))}
          </div>,
          document.body
        )}

      <PVSearchModal
        key={pvSearch.openCount}
        open={pvSearch.open}
        plots={plots}
        initialPlotId={pvSearch.plotId}
        onAdd={(plotId, pvNames) => {
          addSearchedPvs(plotId, pvNames);
          closePvSearch();
        }}
        onClose={closePvSearch}
      />

      {configStoreOpen && (
        <ConfigStoreModal
          open={configStoreOpen}
          plots={plots}
          theme={colorMode}
          onClose={() => setConfigStoreOpen(false)}
          onLoaded={applyWorkspace}
          onToast={showToast}
        />
      )}

      {elogConfig?.enabled && (
        <PostToElogModal
          open={elogModal.open}
          captured={elogModal.captured}
          defaultLogbookIds={elogConfig.defaultLogbookIds}
          buildConfigFile={buildElogConfigFile}
          onClose={() => setElogModal((p) => ({ ...p, open: false }))}
          onPosted={(entry) =>
            showToast({
              kind: 'success',
              title: 'Posted to E-Log',
              subtitle: `Entry ${entry.id} created`,
            })
          }
          onPostFailed={(message) =>
            showToast({ kind: 'error', title: 'E-Log post failed', subtitle: message })
          }
        />
      )}

      {toast &&
        createPortal(
          <div
            style={{ position: 'fixed', top: 56, right: 16, zIndex: 9999 }}
            role="status"
            aria-live="polite"
          >
            <ToastNotification
              key={toast.seq}
              kind={toast.kind}
              title={toast.title}
              subtitle={toast.subtitle}
              timeout={toast.timeout ?? (toast.kind === 'success' ? 5000 : 0)}
              onClose={() => {
                setToast(null);
                return true;
              }}
            />
          </div>,
          document.body
        )}
    </div>
  );
}
