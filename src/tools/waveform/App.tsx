// The Waveform tool root on the workbench.
//
//   - State: parsed once from the page URL (query.ts) and held here. Every
//     write goes through edit.ts — `update(fn)` commits `apply(prev, fn)`, so
//     each change ends in the normalizer and no caller holds a non-canonical
//     state. The embedded host is told of changes (stateOut.ts).
//   - Data: one `WaveformController` per mounted root, fed the page's Hare
//     service. It follows the state (listeners, rings, the forced publish on a
//     reference change), the page's visibility (hidden publishes nothing) and
//     Pause; the canvas reads its `frames` and `model`. StrictMode's double
//     mount disposes the controller and `setState` revives it.
//   - Workbench: `WorkbenchLayout` with Waveform's definition (Live /
//     Reference / X axis PV, the add rows probing over the same service) and
//     the model `{ waveform, fragmentInput }`; the canvas is its child slot.
//     The layout re-renders the properties panel only when what it shows
//     changed, so a stream of frames with unchanged status commits none of it.
//   - Canvas: the Plot draws live arrays, the reference, Δ, persistence,
//     averaging and statistics from state, model and frames alone, with the
//     health line for the Hare connection. It registers the actions bar's
//     list (tools/waveform/actions.ts): Pause, Snapshot → reference (one
//     click, replaces any reference, Δ re-zeroes on the forced publish),
//     Export CSV / PNG, Post to e-log under the `elog` capability, and
//     the standard actions.
//   - `onTool` hands the caller the tool's handle (update, the Snapshot
//     action, Pause, the capture for a record).
//   - Drawings: the app keeps one record `{state, drawingHistory}`;
//     `writeApp` is its only setState. `update` applies `apply` then the
//     drawing-history transform, `undo` pops the ring (⌘Z, one listener). The
//     selection is a `SelectionStore` handed to the layout; Hide all is the
//     `ui` record's `drawingsHidden`; the link's shed counts go to a
//     `ShedStore` the canvas status line reads.
//   - Records: the host captures the view, and opens the page with a record
//     (`fromrecord=1`; record/open.ts). Such a page draws nothing before the
//     record arrives. Then a line above the canvas gives the time of the
//     recorded data, and a table under it their statistics, each saying whether
//     it is from the capture or from the kept points. A recorded view listens
//     to no channel until it has a live curve.

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Theme } from '@carbon/react';
import type { HareConnectionStatus } from '@slaclab/canopy-client';
import { useColorMode, useHostTheme } from '@slaclab/canopy-shell';
import type { EChartsType } from 'echarts';
import { drawingThemeFor, type ChartDrawingTheme } from '../../annotationTheme';
import { useHostThemeId } from '../../state/colorMode';
import { pageConfigFile, useChartElogPost } from '../chartElogPost';
import { useStandardActionsOptions } from '../standardActionsOptions';
import {
  useWaveformCanvasActions,
  type WaveformActionsOptions,
  type WaveformCapabilities,
} from './actions';
import {
  createWaveformProbe,
  useWaveformDefinition,
  type WaveformToolModel,
  type WaveformUiRecord,
} from './tool';
import { WorkbenchLayout } from '../../workbench/WorkbenchLayout';
import { useContextMenuWriters } from '../../workbench/contextMenu/context';
import { waveformMenuWriters, type HeldShot, type WaveformMenuInput } from './menu';
import { createSelectionStore } from '../../workbench/selection';
import { WAVEFORM_CATALOG } from '../../annotations/catalog';
import {
  popRecordHistory,
  withRecordHistory,
  type DrawingHistoryState,
  type HistoryTag,
} from '../../annotations/history';
import { createShedStore } from '../../annotations/host/shedStore';
import { UndoKeyListener } from '../../annotations/host/UndoKeyListener';
import { useDrawingDocument } from '../../annotations/host/useDrawingDocument';
import { apply, setSnapshot } from './edit';
import {
  downloadWaveformCsv,
  downloadWaveformPng,
  recordedExport,
  waveformPngSource,
  type WaveformExport,
  type WaveformExportColumn,
} from './export';
import { deltaFrame } from './frames';
import { registerRecordTool, type Captured, type CaptureRequest } from '../../record/messages';
import { supportedTool } from '../../record/supported';
import { waveformPart, waveformPicture, type WaveformShown } from './record/build';
import {
  isFromRecord,
  openWaveform,
  recordedOf,
  recordMark,
  recordPage,
  type OpenedWaveform,
} from './record/open';
import { recordedStatistics, type RecordedStatistics } from './metrics';
import { reloadLoss } from '../shared/publishQuery';
import { referenceFor } from './reference';
import type { WaveformModel } from './model';
import { WaveformPlot } from './Plot';
import { renderedXSource, type WaveformPlotInput } from './plotOption';
import { serializeWaveformQuery, type WaveformState } from './query';
import { initialWaveformState, waveformLinkQuery } from './defaults';
import { useWaveformStateOut, waveformRecordReport } from './stateOut';
import {
  WaveformController,
  type WaveformControllerOptions,
  type WaveformFrames,
  type WaveformPVService,
} from './WaveformController';

/** How often the health line re-reads the Hare connection status. */
export const HARE_STATUS_POLL_MS = 1000;

/** The page's Hare service as the root uses it: listeners, metadata and status. */
export interface WaveformHare extends WaveformPVService {
  readonly status: HareConnectionStatus;
}

/** The tool's handle: the state's one writer and the canvas actions. */
export interface WaveformTool {
  /** The latest committed state. */
  getState(): WaveformState;
  /** Commit `fn` over the latest state through edit.ts (normalized). */
  update(fn: (s: WaveformState) => WaveformState): void;
  /** Snapshot → reference; false when no curve has a published frame. */
  takeSnapshot(): boolean;
  /** Pause freezes the published frames; ingest continues. */
  setPaused(paused: boolean): void;
  /** The view for a record: the tool's fields and the picture, both of the last drawn frame. */
  capture(request: CaptureRequest): Promise<Captured>;
}

export interface WaveformAppProps {
  /** The page's one Hare service (created outside React by the entry). */
  hare: WaveformHare;
  /** Controller scheduling and clock; the browser's by default (tests fake them). */
  controllerOptions?: Omit<WaveformControllerOptions, 'service' | 'visible'>;
  /** Receives the tool's handle once, on mount. */
  onTool?: (tool: WaveformTool) => void;
}

/** The app record: the state and its drawing ring, never serialized. */
interface WaveformAppRecord {
  state: WaveformState;
  drawingHistory: DrawingHistoryState;
}

/** The one drawing document's id in the history ring. */
const DRAWING_DOC = 'waveform';

/** The PNG background per colour mode, as Trace's captures. */
function pngBackground(colorMode: 'light' | 'dark'): string {
  return colorMode === 'dark' ? '#161616' : '#ffffff';
}

export const NO_FRAME_REASON = 'Nothing published yet';
export const NO_SNAPSHOT_REASON = 'No live curve has data yet';
const NOT_DRAWN = 'The chart is not drawn yet.';
const NOT_FROM_RECORD = 'This tab was not opened from a record.';

function pageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

/** A curve's export name: its pinned Label, else the PV. */
function curveName(state: WaveformState, pv: string): string {
  return state.styles[pv]?.label ?? pv;
}

/**
 * What the canvas published, as the CSV export reads it: the drawn Live
 * curves in colour order (Δ when Δ is drawn), the PV reference as its own
 * column, the X source when it places the elements, and the curves of a record.
 */
function waveformExportOf(
  state: WaveformState,
  model: WaveformModel,
  frames: WaveformFrames,
  now: number
): WaveformExport {
  const delta = model.delta.on;
  const ref = state.reference;
  const curves: WaveformExportColumn[] = [];
  for (const row of model.live) {
    if (!row.drawable || row.hidden) continue;
    const frame = frames.live[row.pv]?.frame;
    if (frame === undefined) continue;
    const name = curveName(state, row.pv);
    if (row.unsubtracted) {
      curves.push({ name, values: frame, unsubtracted: true });
      continue;
    }
    let values: Float64Array | null = frame;
    if (delta) {
      const against = referenceFor(state, frames, row.pv)?.values ?? null;
      values = against ? deltaFrame(frame, against) : null;
    }
    if (values !== null) curves.push({ name, values });
  }
  const refRow = model.reference;
  const reference =
    ref?.kind === 'pv' &&
    refRow !== null &&
    refRow.drawable &&
    !refRow.hidden &&
    frames.reference !== null
      ? { name: curveName(state, ref.pv), values: frames.reference }
      : null;
  const x =
    state.xs === ''
      ? null
      : {
          name: model.xAxis.label,
          values: frames.x,
          usable: model.xAxis.mode === 'source' && (model.x?.usable ?? false),
        };
  const recorded = recordedExport(state, model);
  return {
    time: frames.time ?? now,
    curves,
    reference,
    x,
    range: state.elems,
    delta,
    ...(recorded.length > 0 ? { recorded } : {}),
  };
}

/** Registers Waveform's right-click writers with the workbench's menu host. */
function WaveformMenu({ input }: { input: WaveformMenuInput }) {
  useContextMenuWriters(waveformMenuWriters(input));
  return null;
}

/** Registers Waveform's actions in the workbench's actions bar from inside the canvas. */
function WaveformCanvasActions({ options }: { options: WaveformActionsOptions }) {
  useWaveformCanvasActions(options);
  return null;
}

const Canvas = memo(WaveformPlot);

const BASIS_TEXT = { capture: 'from the capture', kept: 'from kept points' } as const;

/** The statistics of the recorded curves, each with what it was computed from. */
function RecordedReadout({ rows }: { rows: readonly RecordedStatistics[] }) {
  if (rows.length === 0 || rows[0].cells.length === 0) return null;
  return (
    <section
      className="stats-panel"
      aria-label="Statistics of recorded curves"
      data-testid="waveform-recorded-statistics"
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
 * The tool on its page. It answers the host's two requests about records, and
 * waits for the record on a page the host opens with one.
 */
export function WaveformApp({ onTool, ...props }: WaveformAppProps) {
  const [fromRecord] = useState(isFromRecord);
  const [page, setPage] = useState<{ opened: OpenedWaveform; n: number } | null>(null);
  const drawn = useRef<WaveformTool | null>(null);
  const onToolRef = useRef(onTool);
  useLayoutEffect(() => {
    onToolRef.current = onTool;
  });
  const takeTool = useCallback((tool: WaveformTool) => {
    drawn.current = tool;
    onToolRef.current?.(tool);
  }, []);
  useEffect(
    () =>
      registerRecordTool(
        supportedTool('waveform', {
          capture: (request) => {
            if (drawn.current === null) throw new Error(NOT_DRAWN);
            return drawn.current.capture(request);
          },
          open: (request) => {
            if (!fromRecord) throw new Error(NOT_FROM_RECORD);
            const opened = openWaveform(request, window.location.search);
            setPage((prev) => ({ opened, n: (prev?.n ?? 0) + 1 }));
            const { state, held, drawingsHidden } = opened.view;
            const shown = recordPage(opened, held, drawingsHidden);
            return waveformRecordReport(state, shown, WAVEFORM_CATALOG);
          },
        })
      ),
    [fromRecord]
  );
  if (!fromRecord) return <WaveformPage {...props} opened={null} onTool={takeTool} />;
  if (page === null) return null;
  return <WaveformPage key={page.n} {...props} opened={page.opened} onTool={takeTool} />;
}

function WaveformPage({
  hare,
  controllerOptions,
  onTool,
  opened,
}: WaveformAppProps & {
  /** What the page shows of a record; null on an ordinary page. */
  opened: OpenedWaveform | null;
}) {
  const [record, setRecord] = useState<WaveformAppRecord>(() => ({
    state: opened?.view.state ?? initialWaveformState(window.location.search),
    drawingHistory: { history: new Map() },
  }));
  const state = record.state;
  // The latest committed state, for the handle's reads between renders.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);
  const { colorMode, carbonTheme } = useColorMode();
  // The root is the host-theme anchor, as in the main app (src/App.tsx).
  const { anchorRef, anchorProps } = useHostTheme<HTMLDivElement>(
    useHostThemeId() ?? colorMode,
    colorMode
  );
  // Freeze this shot: held beside the live curves until released; never saved.
  // The shot of a record is among its curves, until it is released or replaced.
  const [held, setHeld] = useState<HeldShot | null>(opened?.view.held ?? null);
  const recorded = opened === null ? undefined : recordedOf(opened, held);
  const [ui, setUi] = useState<WaveformUiRecord>(() =>
    opened?.view.drawingsHidden ? { drawingsHidden: true } : {}
  );
  const drawingsHidden = ui.drawingsHidden === true;

  const [shed] = useState(() => createShedStore());
  const report = useWaveformStateOut(state, {
    shed,
    catalog: WAVEFORM_CATALOG,
    ...(opened === null ? {} : { opened: recordPage(opened, held, drawingsHidden) }),
  });
  const standardOptions = useStandardActionsOptions(colorMode);

  // One controller per mounted root; the options are read at construction.
  const [controller] = useState(
    () => new WaveformController({ ...controllerOptions, service: hare, visible: pageVisible() })
  );
  // A recorded view needs no machine: it listens to a channel, also to its
  // reference and its X source, only once it has a live curve.
  const listens = opened?.show !== 'recorded' || state.pvs.length > 0;
  useEffect(() => {
    controller.setRecorded(recorded);
    controller.setPageWanted(listens);
    controller.setState(state);
  }, [controller, recorded, listens, state]);
  useEffect(() => () => controller.dispose(), [controller]);

  useEffect(() => {
    const onVisibility = () => controller.setVisible(pageVisible());
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [controller]);

  const frames = useSyncExternalStore(controller.subscribeFrames, controller.getFrames);
  const model = useSyncExternalStore(controller.subscribeModel, controller.getModel);

  // The SDK reports status only to its constructor's callback: poll it.
  const subscribeStatus = useCallback((onChange: () => void) => {
    const timer = window.setInterval(onChange, HARE_STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, []);
  const status = useSyncExternalStore(subscribeStatus, () => hare.status);

  // The record's only writer. `nowMs` is read outside the updater, so a
  // StrictMode double-invoke records one step.
  const writeApp = useCallback(
    (fn: (app: WaveformAppRecord) => WaveformAppRecord, tag?: HistoryTag) => {
      const nowMs = Date.now();
      setRecord((prev) => withRecordHistory(prev, fn(prev), tag, nowMs, DRAWING_DOC));
    },
    []
  );
  // Over the latest state, so two updates in one tick compose.
  const update = useCallback(
    (fn: (s: WaveformState) => WaveformState) =>
      writeApp((app) => {
        const next = apply(app.state, fn);
        return next === app.state ? app : { ...app, state: next };
      }),
    [writeApp]
  );
  const undo = useCallback(
    () =>
      writeApp(
        (app) =>
          popRecordHistory(app, DRAWING_DOC, (state, list) =>
            apply(state, (s) => ({ ...s, drawings: list }))
          ),
        'undo'
      ),
    [writeApp]
  );

  // ── Drawings ──────────────────────────────────────────────────────────────

  const [selection] = useState(() => createSelectionStore());
  const drawingDocument = useDrawingDocument({
    list: state.drawings,
    update,
    undo,
    selection,
    ui,
    setUi,
  });

  // Pause: the controller freezes at once; the toggle's pressed state follows.
  const [paused, setPausedState] = useState(false);
  const setPaused = useCallback(
    (next: boolean) => {
      controller.setPaused(next);
      setPausedState(next);
    },
    [controller]
  );

  const snapshotNow = useCallback((): boolean => {
    const snap = controller.captureSnapshot();
    if (snap === null) return false;
    // Replaces any reference; the reference change forces one publish, so
    // Δ re-zeroes on this click.
    update((s) => setSnapshot(s, snap));
    return true;
  }, [controller, update]);
  const chartTheme: ChartDrawingTheme = drawingThemeFor(colorMode);
  const chartRef = useRef<EChartsType | null>(null);
  const onChart = useCallback((chart: EChartsType | null) => {
    chartRef.current = chart;
  }, []);

  const plotFrames = useMemo(
    () => (held === null ? frames : { ...frames, held: held.live }),
    [frames, held]
  );

  const readout = useMemo(
    () => (opened !== null && state.stats ? recordedStatistics(state, model, opened.stored) : []),
    [opened, state, model]
  );

  // What the chart was last drawn from. The plot sets the chart's option in an
  // effect, and a child's effects run before its parent's, so a capture's
  // record and picture are of one frame.
  const shownRef = useRef<(WaveformShown & { background: string }) | null>(null);
  useEffect(() => {
    shownRef.current = {
      mode: opened?.show === 'recorded' ? 'recorded' : paused ? 'paused' : 'live',
      state,
      model,
      frames,
      held,
      drawingsHidden,
      theme: chartTheme,
      pixelRatio: window.devicePixelRatio || 1,
      channelInfo: (pv) => controller.channelInfo(pv),
      ...(recorded === undefined
        ? {}
        : { recorded: { ...recorded, statistics: readout.flatMap(({ cells }) => cells) } }),
      background: pngBackground(colorMode),
    };
  });
  const capture = useCallback(async ({ maxBytes }: CaptureRequest): Promise<Captured> => {
    const [chart, shown] = [chartRef.current, shownRef.current];
    if (chart === null || shown === null) throw new Error(NOT_DRAWN);
    const part = waveformPart(shown, maxBytes);
    return { part, image: await waveformPicture(chart, shown.background, shown.drawingsHidden) };
  }, []);

  const tool = useMemo<WaveformTool>(
    () => ({
      getState: () => stateRef.current,
      update,
      takeSnapshot: () => snapshotNow(),
      setPaused,
      capture,
    }),
    [snapshotNow, update, setPaused, capture]
  );
  // The row's Snapshot → reference: the same capture, no return value.
  const takeSnapshot = useCallback(() => void snapshotNow(), [snapshotNow]);
  const onToolRef = useRef(onTool);
  useLayoutEffect(() => {
    onToolRef.current = onTool;
  });
  useEffect(() => {
    onToolRef.current?.(tool);
  }, [tool]);

  // ── Workbench ─────────────────────────────────────────────────────────────

  // The add rows' probe: the waveform kind rule over the page's service.
  const [probe] = useState(() => createWaveformProbe(hare));
  useEffect(() => () => probe.dispose(), [probe]);
  const renderedX = renderedXSource(model, frames);
  const definition = useWaveformDefinition({
    state,
    update,
    probe,
    drawings: state.drawings,
    renderedX,
    delta: model.delta.on,
    ui,
    setUi,
  });

  // The model the schemas read: the derived model and, for the Code tabs, the
  // chart-option input of a state over the latest published frames. Its
  // identity follows the frames; the workbench re-renders a pane only when
  // what it shows changed (rate rule).
  const toolModel = useMemo<WaveformToolModel>(
    () => ({
      waveform: model,
      fragmentInput: (s): WaveformPlotInput => {
        const css = chartRef.current?.getWidth?.() ?? 0;
        const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
        return {
          state: s,
          model,
          frames,
          widthPx: css > 0 ? css * dpr : Number.POSITIVE_INFINITY,
          theme: chartTheme,
        };
      },
    }),
    [model, frames, chartTheme]
  );

  // "Attach config": the page address that reopens this state.
  const buildConfigFile = useCallback(
    () =>
      pageConfigFile(
        waveformLinkQuery(serializeWaveformQuery(stateRef.current)),
        'waveform_config.txt'
      ),
    []
  );
  // The logbook listing loaded ⇒ Post to e-log is shown.
  const elogPost = useChartElogPost({ id: 'waveform', title: 'Waveform', buildConfigFile });
  const elog = elogPost.elog;
  const capabilities = useMemo<WaveformCapabilities>(() => ({ elog }), [elog]);

  const hasFrame = frames.time !== null || model.recorded?.some((r) => r.at !== null) === true;
  const hasLiveFrame = Object.values(frames.live).some((f) => f !== undefined);
  const snapshotDisabled = hasLiveFrame ? false : NO_SNAPSHOT_REASON;
  const actionOptions: WaveformActionsOptions = {
    handlers: {
      togglePause: () => setPaused(!paused),
      snapshot: takeSnapshot,
      exportCsv: () =>
        downloadWaveformCsv(waveformExportOf(stateRef.current, model, frames, Date.now())),
      exportPng: () => {
        const chart = chartRef.current;
        if (chart === null) return;
        downloadWaveformPng(
          chart,
          pngBackground(colorMode),
          frames.time ?? Date.now(),
          drawingsHidden
        );
      },
      // The drawings ride along unless hidden.
      postElog: () => {
        const chart = chartRef.current;
        elogPost.post(chart && waveformPngSource(chart, drawingsHidden), pngBackground(colorMode));
      },
    },
    paused,
    capabilities,
    ...standardOptions,
    disabled: {
      snapshot: snapshotDisabled,
      'export-csv': hasFrame ? false : NO_FRAME_REASON,
      'export-png': hasFrame ? false : NO_FRAME_REASON,
    },
  };
  // Under the host bar the host's tile bar reads the state.
  const activity = !listens ? 'recorded' : paused ? 'paused' : 'live';
  const hostState = standardOptions.hostBar === true ? activity : undefined;

  const canvas = (
    <Canvas
      state={state}
      model={model}
      frames={plotFrames}
      hare={status}
      chartTheme={chartTheme}
      onChart={onChart}
      drawingDocument={drawingDocument}
      shed={shed}
      update={update}
    />
  );
  const mark =
    opened !== null && recorded !== undefined
      ? recordMark(opened, recorded, state.reference)
      : null;
  const loss = report === null ? null : reloadLoss(report);

  return (
    <Theme ref={anchorRef} {...anchorProps} theme={carbonTheme} style={{ height: '100%' }}>
      <main className="waveform-app" data-testid="waveform-app" style={{ height: '100%' }}>
        <WorkbenchLayout
          definition={definition}
          state={state}
          model={toolModel}
          ui={ui}
          selection={selection}
          update={update}
          capabilities={capabilities}
          toolId="waveform"
          hostState={hostState}
        >
          <WaveformCanvasActions options={actionOptions} />
          <WaveformMenu
            input={{
              state,
              model,
              frames,
              update,
              takeSnapshot: snapshotNow,
              snapshotDisabled,
              held,
              setHeld,
              chart: () => chartRef.current,
              background: pngBackground(colorMode),
              drawingsHidden,
            }}
          />
          {opened === null ? (
            canvas
          ) : (
            <div className="stats-canvas">
              {mark !== null && (
                <p
                  className="waveform-health"
                  data-kind="idle"
                  role="note"
                  data-testid="waveform-record-mark"
                >
                  {mark}
                </p>
              )}
              {loss !== null && (
                <p
                  className="waveform-health"
                  data-kind="disconnected"
                  role="status"
                  data-testid="waveform-reload-loss"
                >
                  {loss}
                </p>
              )}
              <div className="stats-canvas__stage">
                <div className="stats-canvas__fill">{canvas}</div>
              </div>
              <RecordedReadout rows={readout} />
            </div>
          )}
          <UndoKeyListener onUndo={undo} />
        </WorkbenchLayout>
        {elogPost.modal}
      </main>
    </Theme>
  );
}
