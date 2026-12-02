// @vitest-environment jsdom
//
// The curve in focus is session state of the app: every mount of a plot gets
// it through the channel, it moves on when its curve is hidden, and a change
// of focus touches no plot, so an embedded Trace posts no query for it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { WithCanopy } from '../test/canopy';
import {
  axis,
  captured,
  currentPlots,
  loadWorkspace,
  plot,
  pvTrace,
  resetHarness,
  workspace,
} from '../test/traceAppHarness';
import { STATE_OUT_DEBOUNCE_MS } from '../embed/stateOut';
import { patchCurve } from '../tools/trace/schema/curve';
import { focusedTrace } from './effectiveRulers';
import { annotationMountProps } from './PlotArea';
import { TraceApp } from './TraceApp';

vi.mock('./PlotArea', async (importOriginal) =>
  (await import('../test/traceAppHarness')).mocks.PlotArea(await importOriginal())
);
vi.mock('../workbench/WorkbenchLayout', async (importOriginal) =>
  (await import('../test/traceAppHarness')).mocks.WorkbenchLayout(await importOriginal())
);
vi.mock(
  '../hooks/useElogConfig',
  async () => (await import('../test/traceAppHarness')).mocks.useElogConfig
);
vi.mock('../io/download', async () => (await import('../test/traceAppHarness')).mocks.download);

const PLOT_ID = 'plot-1';

function twoCurves(): string {
  return workspace([
    plot(
      PLOT_ID,
      [axis('axis-1', 'Y'), axis('axis-2', 'Y2', { orientation: 'right' })],
      [pvTrace('trace-1', 'TEST:PV:1'), pvTrace('trace-2', 'TEST:PV:2', { axisId: 'axis-2' })],
      { rulers: 'focus' }
    ),
  ]);
}

let post: ReturnType<typeof vi.spyOn>;

/** The trace queries posted to the host so far. */
const queries = () =>
  post.mock.calls.filter(
    (call: unknown[]) => (call[0] as { type?: string } | null)?.type === 'canopy:trace-query'
  );

/** Let the query's debounce run out. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, STATE_OUT_DEBOUNCE_MS + 100));
  });
}

function plotArea() {
  if (!captured.plotArea) throw new Error('PlotArea has not rendered');
  return captured.plotArea;
}

beforeEach(async () => {
  resetHarness();
  window.history.replaceState(null, '', '/?embedded=true');
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
  render(<TraceApp />, { wrapper: WithCanopy });
  await loadWorkspace(twoCurves());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('the curve in focus', () => {
  it('starts with none named: the first drawn curve', () => {
    expect(plotArea().focusedTraceByPlot?.get(PLOT_ID)).toBeUndefined();
    expect(annotationMountProps(PLOT_ID, plotArea()).focusedTraceId).toBeNull();
    expect(focusedTrace(currentPlots()[0], null)?.id).toBe('trace-1');
  });

  it('reaches every mount of the plot through the channel', () => {
    act(() => plotArea().onFocusTrace?.(PLOT_ID, 'trace-2'));
    expect(plotArea().focusedTraceByPlot?.get(PLOT_ID)).toBe('trace-2');
    // The slice the tile, the fullscreen and the detached mount all take.
    const mount = annotationMountProps(PLOT_ID, plotArea());
    expect(mount.focusedTraceId).toBe('trace-2');
    act(() => mount.onFocusTrace?.('trace-1'));
    expect(plotArea().focusedTraceByPlot?.get(PLOT_ID)).toBe('trace-1');
    // Another plot's focus is its own.
    expect(annotationMountProps('plot-2', plotArea()).focusedTraceId).toBeNull();
  });

  it('posts no trace query when it changes, though a plot edit does', async () => {
    // Control: the load is an edit of plot 0, and the embedded app reports it.
    await settle();
    expect(queries().length).toBeGreaterThan(0);
    post.mockClear();

    const before = currentPlots();
    act(() => plotArea().onFocusTrace?.(PLOT_ID, 'trace-2'));
    expect(plotArea().focusedTraceByPlot?.get(PLOT_ID)).toBe('trace-2');
    // No plot changed: the very same array, so nothing to save or report.
    expect(currentPlots()).toBe(before);
    await settle();
    expect(queries()).toEqual([]);

    // Control again: an edit after the focus change is still reported.
    act(() => captured.layout!.update((s) => patchCurve(s, 'trace-2', { pvName: 'TEST:PV:3' })));
    await settle();
    expect(queries()).toHaveLength(1);
  });

  it('moves to the next drawn curve when the focused one is hidden', () => {
    act(() => plotArea().onFocusTrace?.(PLOT_ID, 'trace-2'));
    const stored = () => plotArea().focusedTraceByPlot?.get(PLOT_ID);
    expect(focusedTrace(currentPlots()[0], stored())?.id).toBe('trace-2');
    act(() => captured.layout!.update((s) => patchCurve(s, 'trace-2', { visible: false })));
    expect(focusedTrace(currentPlots()[0], stored())?.id).toBe('trace-1');
  });
});
