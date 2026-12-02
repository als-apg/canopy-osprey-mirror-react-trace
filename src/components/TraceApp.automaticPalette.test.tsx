// @vitest-environment jsdom
//
// The automatic palette in the mounted app: when the host's series colours
// arrive, and when the colour mode flips, the automatic curves of every plot
// follow by slot. A colour the user set and a plot that states a palette
// stay, and an embedded Trace posts no query for the recolouring.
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
import { DEFAULT_PALETTE_ID, getPalette } from '../palettes';
import { setHostSeries, setHostTheme, setupColorMode, type HostSeries } from '../state/colorMode';
import { patchCurve } from '../tools/trace/schema/curve';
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

const DEF = getPalette(DEFAULT_PALETTE_ID);
const USER = '#123456';
const SERIES: HostSeries = {
  light: ['#101010', '#202020', '#303030', '#404040'],
  dark: ['#a1a1a1', '#b2b2b2', '#c3c3c3', '#d4d4d4'],
};

// Three plots: an automatic one with a user-set colour in the middle, a
// second automatic one, and one that states the default palette.
function threePlots(): string {
  const axes = () => [axis('axis-1', 'Y')];
  return workspace([
    plot('plot-1', axes(), [
      pvTrace('trace-1', 'TEST:PV:1', { color: DEF.colors[0] }),
      pvTrace('trace-2', 'TEST:PV:2', { color: USER }),
      pvTrace('trace-3', 'TEST:PV:3', { color: DEF.colors[2] }),
    ]),
    plot('plot-2', axes(), [pvTrace('trace-4', 'TEST:PV:4', { color: DEF.colors[1] })]),
    plot('plot-3', axes(), [pvTrace('trace-5', 'TEST:PV:5', { color: DEF.colors[0] })], {
      palette: DEFAULT_PALETTE_ID,
    }),
  ]);
}

let post: ReturnType<typeof vi.spyOn>;

const queries = () =>
  post.mock.calls.filter(
    (call: unknown[]) => (call[0] as { type?: string } | null)?.type === 'canopy:trace-query'
  );

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, STATE_OUT_DEBOUNCE_MS + 100));
  });
}

const colours = () => currentPlots().map((p) => p.traces.map((t) => t.color));

beforeEach(async () => {
  resetHarness();
  window.history.replaceState(null, '', '/?embedded=true');
  setupColorMode();
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
  render(<TraceApp />, { wrapper: WithCanopy });
  await loadWorkspace(threePlots());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setHostSeries(null);
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  setupColorMode();
});

describe('the automatic palette in the app', () => {
  it('opens in the default colours while the host has sent none', () => {
    expect(colours()).toEqual([
      [DEF.colors[0], USER, DEF.colors[2]],
      [DEF.colors[1]],
      [DEF.colors[0]],
    ]);
  });

  it('recolours the automatic curves of every plot when the host colours arrive and when the mode flips, and posts no query', async () => {
    // Control: the load is an edit of plot 0, and the embedded app reports it.
    await settle();
    expect(queries().length).toBeGreaterThan(0);
    post.mockClear();

    act(() => setHostTheme(null, 'dark'));
    act(() => setHostSeries(SERIES));
    expect(colours()).toEqual([
      [SERIES.dark[0], USER, SERIES.dark[2]],
      [SERIES.dark[1]],
      // A stated default keeps the built-in colours.
      [DEF.colors[0]],
    ]);
    expect(currentPlots().map((p) => p.palette)).toEqual([
      undefined,
      undefined,
      DEFAULT_PALETTE_ID,
    ]);
    await settle();
    expect(queries()).toEqual([]);

    act(() => setHostTheme(null, 'light'));
    expect(colours()).toEqual([
      [SERIES.light[0], USER, SERIES.light[2]],
      [SERIES.light[1]],
      [DEF.colors[0]],
    ]);
    await settle();
    expect(queries()).toEqual([]);

    act(() => setHostTheme(null, 'dark'));
    expect(colours()[0]).toEqual([SERIES.dark[0], USER, SERIES.dark[2]]);
    await settle();
    expect(queries()).toEqual([]);

    // Control again: an edit after the recolouring is still reported.
    act(() => captured.layout!.update((s) => patchCurve(s, 'trace-1', { pvName: 'TEST:PV:9' })));
    await settle();
    expect(queries()).toHaveLength(1);
  });

  it('a workspace opened under the host theme takes its colours for the mode', async () => {
    // The fixture file's own theme is dark, which an import applies.
    act(() => setHostTheme(null, 'dark'));
    act(() => setHostSeries(SERIES));
    await loadWorkspace(threePlots());
    expect(colours()).toEqual([
      [SERIES.dark[0], USER, SERIES.dark[2]],
      [SERIES.dark[1]],
      [DEF.colors[0]],
    ]);
  });
});
