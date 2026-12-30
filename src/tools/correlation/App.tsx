// The Correlation tool root on the workbench.
//
//   - State: parsed once from the page URL (query.ts) and held here, the
//     tool's owner. Every write goes through edit.ts — `update(fn)` commits
//     `apply(prev, fn)`, so each change ends in the normalizer and no caller
//     holds a non-canonical state. The embedded host is told of changes
//     (stateOut.ts). The colour mode is Trace's (state/colorMode.ts), so an embedding
//     host's theme messages reach this page the same way.
//   - Data: the PV tracker (pvs.ts) follows the state's roles and the Formula Engine
//     table (useTable.ts) is subscribed from state and the tracker's model;
//     Pause freezes the frame the canvas is handed.
//   - Workbench: `WorkbenchLayout` with Correlation's definition (X / Y /
//     Trigger, the add rows probing through the tracker, `pendingTrigger` in
//     the `ui` record) and the model `{ pvs, unitsOf, fragmentInput }`; the
//     canvas is its child slot. The view controls (View, Density Y, Y layout)
//     are Properties › View fields.
//   - Drawings: the app keeps one record
//     `{state, drawingHistory}`; `writeApp` is its only setState, `update`
//     runs edit.ts's normalizer under the drawing history transform, and
//     `undo` pops the ring (one document-level undo listener). The drawing
//     selection is the workbench `SelectionStore` App creates; hide-all is
//     the `ui` record's `drawingsHidden`; the link's shed counts reach the
//     status line through a `ShedStore`. The model carries the drawn X for
//     the workbench; the canvas stamps it on new drawings (`xRef`).
//   - Canvas: the health line (with a suffix for the points a log axis
//     leaves out), the chart, the readout and the strips. It
//     registers the actions bar's list (tools/correlation/actions.ts): Pause
//     (a pressed toggle), Clear, Export CSV / PNG (disabled until a frame
//     exists), Post to e-log under the `elog` capability, and the
//     standard actions.
//   - Record: `CorrelationApp` answers the host's two requests (record/
//     messages.ts): the capture (record/build.ts), the record's part and the
//     picture of the table on screen, and the opening of a record
//     (record/open.ts). A page the host opens with a record draws nothing
//     before that arrives; its recorded sets are drawn beside the table, and
//     it listens and collects only while it has a live Y.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Theme } from '@carbon/react';
import { useColorMode, useHostTheme } from '@slaclab/canopy-shell';
import type ReactECharts from 'echarts-for-react';
import { CORRELATION_CATALOG } from '../../annotations/catalog';
import {
  popRecordHistory,
  withRecordHistory,
  type DrawingHistoryState,
  type HistoryTag,
} from '../../annotations/history';
import { createShedStore } from '../../annotations/host/shedStore';
import { UndoKeyListener } from '../../annotations/host/UndoKeyListener';
import { useDrawingDocument } from '../../annotations/host/useDrawingDocument';
import { drawingThemeFor, type ChartDrawingTheme } from '../../annotationTheme';
import type { PvSearch } from '../../pvSearch';
import { registerRecordTool, type Captured, type CaptureRequest } from '../../record/messages';
import { supportedTool } from '../../record/supported';
import { useHostThemeId } from '../../state/colorMode';
import { pageConfigFile, useChartElogPost } from '../chartElogPost';
import { useStandardActionsOptions } from '../standardActionsOptions';
import {
  useCorrelationCanvasActions,
  type CorrelationActionsOptions,
  type CorrelationCapabilities,
} from './actions';
import {
  useCorrelationDefinition,
  useCorrelationUi,
  type CorrelationToolModel,
  type CorrelationUi,
} from './tool';
import { createSelectionStore } from '../../workbench/selection';
import { useContextMenuWriters } from '../../workbench/contextMenu/context';
import { correlationMenuWriters, type CorrelationMenuInput } from './menu';
import { WorkbenchLayout } from '../../workbench/WorkbenchLayout';
import { apply } from './edit';
import { downloadCsv } from './export';
import { HealthBar } from './HealthBar';
import { logAxisNote, withHealthSuffix, type HealthLine, type HealthPVSource } from './health';
import { fitLogOf, recordedStatistics, withFits } from './metrics';
import { logAxisOmitted, type CorrelationRecorded } from './plotOption';
import {
  CorrelationCanvas,
  correlationPlotInput,
  downloadChartPng,
  useCorrelationFrame,
} from './Plot';
import { useCorrelationPvs } from './pvs';
import { DEFAULT_DT_S, serializeCorrelationQuery, type CorrelationState } from './query';
import { initialCorrelationState } from './defaults';
import { correlationPart, correlationPicture, type CorrelationOnScreen } from './record/build';
import {
  engineOnUse,
  isDrawn,
  isFromRecord,
  newestRecorded,
  openCorrelation,
  openCut,
  recordedUnits,
  recordMark,
  recordPage,
  type OpenedCorrelation,
} from './record/open';
import { correlationRecordReport, useCorrelationStateOut } from './stateOut';
import { yColumns } from './stats';
import { defaultFormulaEngineFactory, useTable, type FormulaEngineFactory } from './useTable';
import './correlation.css';
import { chartPngSource } from '../shared/chartImage';
import { type MetaPVService } from '../shared/pvTracker';
import { reloadLoss } from '../shared/publishQuery';

/** What the page gives its record tool. */
export interface CorrelationTool {
  /** The record's part and its picture, of the table on screen. */
  capture(request: CaptureRequest): Promise<Captured>;
}

export interface CorrelationAppProps {
  /** The instance's Hare service: PV metadata and per-PV status. */
  hare: MetaPVService & HealthPVSource;
  /** Builds the instance's Formula Engine service; the SDK's by default. */
  createFormulaEngine?: FormulaEngineFactory;
  /** The add rows' PV search; the workbench default when absent. */
  search?: PvSearch;
  /** Receives the page's tool once it is mounted; the same object for as long as it stays. */
  onTool?: (tool: CorrelationTool) => void;
}

const NOT_DRAWN = 'The chart is not drawn yet.';
const NOT_FROM_RECORD = 'This tab was not opened from a record.';

/** Why Export is disabled before the first frame. */
export const NO_FRAME_REASON = 'Nothing to export yet';
const LIVE_ONLY_REASON = 'Only live points are exported';

/** What the health line says while recorded sets are shown and no Y is live. */
const NOT_COLLECTING = 'not collecting: add a Y for live points';

/** That line, with the points a log axis leaves out. */
function notCollecting(note: string | null): HealthLine {
  const suffixes = note === null ? [] : [note];
  const line = [NOT_COLLECTING, ...suffixes].join(' · ');
  return { kind: 'none', text: NOT_COLLECTING, suffixes, retry: false, line };
}

/** `state` as the services see it while nothing is collected: without a channel. */
const withoutChannels = (state: CorrelationState): CorrelationState => ({
  ...state,
  x: '',
  ys: [],
  trigger: { mode: 'timer', dtS: DEFAULT_DT_S },
});

/** Registers Correlation's actions in the workbench's actions bar from inside the canvas. */
function CorrelationCanvasActions({ options }: { options: CorrelationActionsOptions }) {
  useCorrelationCanvasActions(options);
  return null;
}

/** The app record: the tool's state and its drawing ring, never serialized. */
interface CorrelationAppRecord {
  state: CorrelationState;
  drawingHistory: DrawingHistoryState;
}

/** The ring's one document: Correlation's drawing list. */
const DRAWINGS_DOC = 'correlation';

/** Registers Correlation's right-click writers with the workbench's menu host. */
function CorrelationMenu({ input }: { input: CorrelationMenuInput }) {
  useContextMenuWriters(correlationMenuWriters(input));
  return null;
}

/**
 * The tool on its page. It answers the host's two requests about records, and
 * waits for the record on a page the host opens with one.
 */
export function CorrelationApp({ onTool, ...props }: CorrelationAppProps) {
  const [fromRecord] = useState(isFromRecord);
  const [page, setPage] = useState<{ opened: OpenedCorrelation; n: number } | null>(null);
  const drawn = useRef<CorrelationTool | null>(null);
  const onToolRef = useRef(onTool);
  useLayoutEffect(() => {
    onToolRef.current = onTool;
  });
  const takeTool = useCallback((tool: CorrelationTool) => {
    drawn.current = tool;
    onToolRef.current?.(tool);
  }, []);
  useEffect(
    () =>
      registerRecordTool(
        supportedTool('correlation', {
          capture: (request) => {
            if (drawn.current === null) throw new Error(NOT_DRAWN);
            return drawn.current.capture(request);
          },
          open: (request) => {
            if (!fromRecord) throw new Error(NOT_FROM_RECORD);
            const opened = openCorrelation(request, window.location.search);
            setPage((prev) => ({ opened, n: (prev?.n ?? 0) + 1 }));
            const { state, drawingsHidden } = opened.view;
            const shown = recordPage(opened, openCut(opened, state), drawingsHidden);
            return correlationRecordReport(state, shown, CORRELATION_CATALOG);
          },
        })
      ),
    [fromRecord]
  );
  if (!fromRecord) return <CorrelationPage {...props} opened={null} onTool={takeTool} />;
  if (page === null) return null;
  return <CorrelationPage key={page.n} {...props} opened={page.opened} onTool={takeTool} />;
}

function CorrelationPage({
  hare,
  createFormulaEngine = defaultFormulaEngineFactory,
  search,
  onTool,
  opened,
}: CorrelationAppProps & {
  /** What the page shows of a record; null on an ordinary page. */
  opened: OpenedCorrelation | null;
}) {
  const [record, setRecord] = useState<CorrelationAppRecord>(() => ({
    state: opened?.view.state ?? initialCorrelationState(window.location.search),
    drawingHistory: { history: new Map() },
  }));
  const state = record.state;
  // The latest committed state, for "Attach config" between renders.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);
  const [paused, setPaused] = useState(false);
  const { colorMode, carbonTheme } = useColorMode();
  // The zone is the host-theme anchor, as in the main app (src/App.tsx).
  const { anchorRef, anchorProps } = useHostTheme<HTMLDivElement>(
    useHostThemeId() ?? colorMode,
    colorMode
  );
  // What the last link shed, for the drawing status line.
  const [shed] = useState(createShedStore);
  const standardOptions = useStandardActionsOptions(colorMode);

  // The record's only setState. `nowMs` is read outside the updater, so a
  // StrictMode double-invoke records one step; a write that changes the
  // drawing list's identity records an undo step.
  const writeApp = useCallback(
    (fn: (app: CorrelationAppRecord) => CorrelationAppRecord, tag?: HistoryTag) => {
      const nowMs = Date.now();
      setRecord((prev) => withRecordHistory(prev, fn(prev), tag, nowMs, DRAWINGS_DOC));
    },
    []
  );
  // The tool's one writer: over the latest state, so two updates in one tick
  // compose, and through edit.ts's normalizer (reference-preserving).
  const update = useCallback(
    (fn: (s: CorrelationState) => CorrelationState) =>
      writeApp((a) => {
        const next = apply(a.state, fn);
        return next === a.state ? a : { ...a, state: next };
      }),
    [writeApp]
  );
  // Undo the newest drawing edit.
  const undo = useCallback(
    () =>
      writeApp(
        (a) =>
          // The ring holds the lists it was given: the state's own arrays.
          popRecordHistory(a, DRAWINGS_DOC, (state, list) => ({ ...state, drawings: list })),
        'undo'
      ),
    [writeApp]
  );

  const ui = useCorrelationUi();
  const { setUi } = ui;
  // Before the first report, which says whether the drawings are hidden.
  useLayoutEffect(() => {
    if (opened?.view.drawingsHidden) setUi((prev) => ({ ...prev, drawingsHidden: true }));
  }, [opened, setUi]);

  // The page of a record needs no machine: it listens to a channel, also to its
  // X and its trigger, only while it has a live Y.
  const collects = opened === null || state.ys.length > 0;
  const collected = useMemo(() => (collects ? state : withoutChannels(state)), [collects, state]);
  const fromRecord = opened !== null;
  const engineFactory = useMemo(
    () => (fromRecord ? engineOnUse(createFormulaEngine) : createFormulaEngine),
    [fromRecord, createFormulaEngine]
  );
  const pvs = useCorrelationPvs(hare, collected);
  const { frame, health, retry } = useTable({
    state: collected,
    model: pvs.model,
    paused,
    hare,
    createFormulaEngine: engineFactory,
  });
  // The table keeps its last frame when its Ys are removed. Beside recorded sets
  // that would bring back the points of a removed Y once another one is added.
  const current =
    opened === null ||
    (frame !== null &&
      yColumns(frame.columnPvs).some((column) => state.ys.includes(frame.columnPvs[column])));
  const onScreen = useCorrelationFrame(
    current ? frame : null,
    state.metrics,
    state.readout,
    opened === null ? null : openCut(opened, opened.view.state)
  );
  const report = useCorrelationStateOut(state, {
    shed,
    catalog: CORRELATION_CATALOG,
    ...(opened === null ? {} : { opened: recordPage(opened, onScreen.cut, ui.drawingsHidden) }),
  });

  // Every recorded set, and those drawn, with their lines and statistics.
  const { fit, xScale, yScale } = state;
  const fitted = useMemo(
    () =>
      opened === null
        ? undefined
        : withFits(opened.curves, opened.fits, fit, fitLogOf({ xScale, yScale })),
    [opened, fit, xScale, yScale]
  );
  const recorded = useMemo<CorrelationRecorded | undefined>(
    () => fitted && { ...fitted, curves: fitted.curves.filter(isDrawn) },
    [fitted]
  );
  const recordedReadout = useMemo(
    () =>
      opened !== null && state.readout
        ? recordedStatistics(opened.curves, state.metrics, opened.stored)
        : [],
    [opened, state.readout, state.metrics]
  );
  // The X the canvas draws: the frame's X PV, else the state's.
  const drawnX = onScreen.shown?.columnPvs.x ?? state.x;

  const pvModel = pvs.model;
  const knownUnits = useMemo(() => recordedUnits(opened?.curves ?? []), [opened]);
  const unitsOf = useCallback(
    (pv: string) => {
      const info = [pvModel.x, ...pvModel.ys].find((i) => i?.pv === pv);
      // The page does not listen to it: only the record has a unit.
      return info ? info.units : (knownUnits.get(pv) ?? '');
    },
    [pvModel, knownUnits]
  );

  const chartTheme: ChartDrawingTheme = drawingThemeFor(colorMode);
  const chartRef = useRef<ReactECharts>(null);

  // ── Workbench ─────────────────────────────────────────────────────────────

  // The model the schemas and the binding read: the tracker's model, the
  // units and, for the Code tabs, the chart-option input of a state over the
  // frame on screen. Its identity follows the frame; the workbench re-renders
  // a pane only when what it shows changed (rate rule).
  const shown = onScreen.shown;
  const toolModel = useMemo<CorrelationToolModel>(
    () => ({
      pvs: pvModel,
      unitsOf,
      drawnX,
      recorded: recorded?.curves,
      fragmentInput: (s) =>
        correlationPlotInput(s, shown, {
          unitsOf,
          theme: chartTheme,
          width: chartRef.current?.getEchartsInstance()?.getWidth?.() ?? 0,
          recorded,
        }),
    }),
    [pvModel, unitsOf, shown, chartTheme, drawnX, recorded]
  );

  // ── Drawings ─────────────────────────────────────────────────────────

  const [selection] = useState(() => createSelectionStore());
  const drawingDocument = useDrawingDocument<CorrelationState, CorrelationUi>({
    list: state.drawings,
    update,
    undo,
    selection,
    ui,
    setUi: ui.setUi,
  });
  const drawing = useMemo(() => ({ document: drawingDocument, shed }), [drawingDocument, shed]);
  const definition = useCorrelationDefinition({
    state,
    model: toolModel,
    update,
    pvs,
    ui,
    search,
  });

  // What the chart was last drawn from. The plot sets the chart's option in an
  // effect, and a child's effects run before its parent's, so a capture's
  // record and picture are of one frame.
  const drawnRef = useRef<(CorrelationOnScreen & { background: string }) | null>(null);
  useEffect(() => {
    drawnRef.current = {
      mode: opened?.show === 'recorded' ? 'recorded' : paused ? 'paused' : 'live',
      state,
      frame: shown,
      cut: onScreen.cut,
      drawingsHidden: ui.drawingsHidden === true,
      unitsOf,
      channelInfo: (pv) => ({
        connected: hare.getSnapshot(pv)?.connected ?? null,
        units: hare.getMeta(pv)?.units || null,
      }),
      ...(fitted === undefined
        ? {}
        : {
            recorded: {
              ...fitted,
              statistics: recordedReadout.flatMap(({ cells }) => cells),
            },
          }),
      background: chartTheme.bg,
    };
  });
  const [recordTool] = useState<CorrelationTool>(() => ({
    capture: async ({ maxBytes }) => {
      const drawn = drawnRef.current;
      const chart = chartRef.current?.getEchartsInstance();
      if (drawn === null || !chart) throw new Error(NOT_DRAWN);
      const part = correlationPart(drawn, maxBytes);
      const image = await correlationPicture(chart, drawn.background, drawn.drawingsHidden);
      return { part, image };
    },
  }));
  useEffect(() => {
    onTool?.(recordTool);
  }, [onTool, recordTool]);

  // "Attach config": the page address that reopens this state.
  const buildConfigFile = useCallback(
    () => pageConfigFile(serializeCorrelationQuery(stateRef.current), 'correlation_config.txt'),
    []
  );
  // The logbook listing loaded ⇒ Post to e-log is shown.
  const elogPost = useChartElogPost({ id: 'correlation', title: 'Correlation', buildConfigFile });
  const elog = elogPost.elog;
  const capabilities = useMemo<CorrelationCapabilities>(() => ({ elog }), [elog]);

  // The health line, with the points a log axis leaves out of the frame on screen.
  const omitted = useMemo(
    () =>
      logAxisOmitted(
        correlationPlotInput(state, shown, { unitsOf, theme: chartTheme, width: 0, recorded })
      ),
    [state, shown, unitsOf, chartTheme, recorded]
  );
  const note = logAxisNote(omitted);
  const recordedOnly = !collects && opened !== null && opened.curves.length > 0;
  const shownHealth = recordedOnly ? notCollecting(note) : withHealthSuffix(health, note);

  const lastRecorded = useMemo(() => newestRecorded(opened?.drawn ?? []), [opened]);
  const disabled = {
    'export-csv': shown === null && (lastRecorded === null ? NO_FRAME_REASON : LIVE_ONLY_REASON),
    'export-png': shown === null && lastRecorded === null && NO_FRAME_REASON,
  };
  const togglePause = () => setPaused((p) => !p);
  const actionOptions: CorrelationActionsOptions = {
    handlers: {
      togglePause,
      clear: onScreen.clear,
      exportCsv: () => {
        if (shown !== null) downloadCsv(shown, onScreen.cut);
      },
      exportPng: () =>
        downloadChartPng(chartRef.current, shown ?? lastRecorded, chartTheme, ui.drawingsHidden),
      postElog: () => {
        const instance = chartRef.current?.getEchartsInstance();
        elogPost.post(instance && chartPngSource(instance, ui.drawingsHidden), chartTheme.bg);
      },
    },
    paused,
    capabilities,
    ...standardOptions,
    disabled,
  };
  // Under the host bar the host's tile bar reads the state.
  const recordedView = opened?.show === 'recorded' && !collects;
  const activity = recordedView ? 'recorded' : paused ? 'paused' : 'live';
  const hostState = standardOptions.hostBar === true ? activity : undefined;

  const mark = opened === null ? null : recordMark(opened);
  // No query has a Clear cut, and only the record's own is made again on a reload.
  const lostCut =
    opened !== null && onScreen.cut !== null && onScreen.cut !== openCut(opened, state);
  const loss =
    report === null
      ? null
      : reloadLoss(lostCut ? { ...report, lost: [...report.lost, 'the last Clear'] } : report);

  return (
    <Theme ref={anchorRef} {...anchorProps} theme={carbonTheme} style={{ height: '100%' }}>
      <main className="correlation-app" data-testid="correlation-app">
        <WorkbenchLayout
          definition={definition}
          state={state}
          model={toolModel}
          ui={ui}
          update={update}
          capabilities={capabilities}
          selection={selection}
          toolId="correlation"
          hostState={hostState}
        >
          <UndoKeyListener onUndo={undo} />
          <CorrelationCanvasActions options={actionOptions} />
          <CorrelationMenu
            input={{
              state,
              shown,
              pvs: pvModel,
              unitsOf,
              update,
              chart: () => chartRef.current?.getEchartsInstance() ?? null,
              background: chartTheme.bg,
              drawingsHidden: ui.drawingsHidden === true,
            }}
          />
          <div className="correlation-app__canvas">
            {mark !== null && (
              <div className="correlation-health" data-kind="none">
                <p
                  className="correlation-health__line"
                  role="note"
                  data-testid="correlation-record-mark"
                >
                  {mark}
                </p>
              </div>
            )}
            {loss !== null && (
              <div className="correlation-health" data-kind="stale">
                <p
                  className="correlation-health__line"
                  role="status"
                  data-testid="correlation-reload-loss"
                >
                  {loss}
                </p>
              </div>
            )}
            <HealthBar health={shownHealth} onRetry={retry} />
            <CorrelationCanvas
              state={state}
              frame={onScreen}
              unitsOf={unitsOf}
              chartTheme={chartTheme}
              chartRef={chartRef}
              recorded={recorded}
              recordedStatistics={recordedReadout}
              drawing={drawing}
              update={update}
            />
          </div>
        </WorkbenchLayout>
        {elogPost.modal}
      </main>
    </Theme>
  );
}
