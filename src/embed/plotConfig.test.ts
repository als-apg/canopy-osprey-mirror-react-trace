// @vitest-environment jsdom
// The first plot's display configuration in the embed query: built sparse
// from a plot, read back leniently, applied on open, and round-tripped.
import { defaultMetrics } from '../statistics/model';
import { TRACE_METRICS } from '../tools/trace/metrics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setColorMode } from '@slaclab/canopy-shell/color-mode';
import { setHostSeries, setupColorMode, type HostSeries } from '../state/colorMode';
import type { Axis, Plot } from '../types';
import { colorForIndex, getPalette, DEFAULT_PALETTE_ID } from '../palettes';
import { buildInitialPlots } from './initialPlots';
import {
  PLOT_CONFIG_VERSION,
  PLOT_DEFAULTS,
  TRACE_DEFAULTS,
  applyPlotConfig,
  axesOnly,
  axisDefaults,
  axisTitle,
  newAxis,
  newFormula,
  newPlot,
  newTrace,
  unitAxis,
  parsePlotConfig,
  plotConfigOf,
  withoutDescriptions,
  type PlotConfig,
} from './plotConfig';
import { parseTraceQuery, serializeTraceQuery } from './query';

const palette = getPalette(DEFAULT_PALETTE_ID);
const A = 'TEST:BPM1:X';
const B = 'TEST:QF1:CURRENT';
const C = 'TEST:VAC:IG1';

afterEach(() => {
  vi.restoreAllMocks();
});

function opened(pvs: string[]): Plot {
  return buildInitialPlots(`?${pvs.map((p) => `pv=${p}`).join('&')}&range=-1h`, palette)[0];
}

function axis(id: string, over: Partial<Axis> = {}): Axis {
  return {
    id,
    name: 'Y-Axis 1',
    orientation: 'left',
    autoScale: true,
    logScale: false,
    visible: true,
    ...over,
  };
}

// The plot an operator might set up: a second log axis on the right with a
// fixed range, the current on it, a custom color and dashed line on C.
function customized(): Plot {
  const plot = opened([A, B, C]);
  return {
    ...plot,
    title: 'Test overview',
    showLegend: false,
    gridOpacity: 0.4,
    axes: [
      axis('y-axis-1', { name: 'Position', units: 'mm' }),
      axis('axis-7', {
        name: 'Current',
        orientation: 'right',
        autoScale: false,
        min: 0.001,
        max: 120,
        logScale: true,
        units: 'A',
      }),
    ],
    traces: plot.traces.map((t, i) =>
      i === 1
        ? { ...t, axisId: 'axis-7' }
        : i === 2
          ? { ...t, color: '#123456', lineStyle: 'dashed', lineWidth: 3, useArchive: false }
          : t
    ),
  };
}

describe('plotConfigOf', () => {
  it('is undefined for a plot as Trace opens it', () => {
    expect(plotConfigOf(opened([A, B, C]), palette)).toBeUndefined();
    expect(plotConfigOf(opened([]), palette)).toBeUndefined();
  });

  it('treats absent fields as defaults (a bare trace list)', () => {
    expect(plotConfigOf({ traces: [{ pvName: A }, { pvName: B }] }, palette)).toBeUndefined();
  });

  it('keeps only what differs, naming axes by index', () => {
    expect(plotConfigOf(customized(), palette)).toEqual({
      v: PLOT_CONFIG_VERSION,
      title: 'Test overview',
      showLegend: false,
      gridOpacity: 0.4,
      axes: [
        { name: 'Position', units: 'mm' },
        {
          name: 'Current',
          orientation: 'right',
          autoScale: false,
          logScale: true,
          min: 0.001,
          max: 120,
          units: 'A',
        },
      ],
      traces: [
        {},
        { axis: 1 },
        { color: '#123456', lineStyle: 'dashed', lineWidth: 3, useArchive: false },
      ],
    });
  });

  it('records a log scale or manual range on the single axis', () => {
    const plot = opened([A]);
    plot.axes = [axis('y-axis-1', { logScale: true, autoScale: false, min: -2, max: 2 })];
    expect(plotConfigOf(plot, palette)).toEqual({
      v: 1,
      axes: [{ logScale: true, autoScale: false, min: -2, max: 2 }],
    });
  });

  it('skips formula and blank traces so entries line up with the pv keys', () => {
    const plot = opened([A, B]);
    plot.traces = [
      { ...plot.traces[0], kind: 'formula', pvName: '', color: '#ffffff' },
      { ...plot.traces[1], pvName: ' ' },
      { ...plot.traces[0], visible: false },
    ];
    expect(plotConfigOf(plot, palette)?.traces).toEqual([{ visible: false }]);
  });

  it('trims trailing default trace entries', () => {
    const plot = opened([A, B, C]);
    plot.traces[0] = { ...plot.traces[0], visible: false };
    expect(plotConfigOf(plot, palette)?.traces).toEqual([{ visible: false }]);
  });

  it("compares colors with the plot's own palette, not a palette passed in", () => {
    const plot = opened([A]);
    const other = getPalette('matplotlib');
    expect(plotConfigOf(plot, other)).toBeUndefined();
    plot.traces[0] = { ...plot.traces[0], color: colorForIndex(other, 0) };
    expect(plotConfigOf(plot)?.traces).toEqual([{ color: colorForIndex(other, 0) }]);
  });
});

describe('palette', () => {
  const MPL = getPalette('matplotlib');

  function inMpl(pvs: string[]): Plot {
    const plot = opened(pvs);
    return {
      ...plot,
      palette: MPL.id,
      traces: plot.traces.map((t, i) => ({ ...t, color: colorForIndex(MPL, i) })),
    };
  }

  it('a non-default palette is stated and every curve colour written explicitly', () => {
    const plot = inMpl([A, B, C]);
    plot.traces[1] = { ...plot.traces[1], color: '#123456' };
    expect(plotConfigOf(plot)).toEqual({
      v: 1,
      palette: MPL.id,
      traces: [
        { color: colorForIndex(MPL, 0) },
        { color: '#123456' },
        { color: colorForIndex(MPL, 2) },
      ],
    });
  });

  it('no palette (automatic) is never stated; a stated default is written and round-trips', () => {
    expect(plotConfigOf(opened([A]))).toBeUndefined();
    const plot = { ...opened([A, B]), palette: DEFAULT_PALETTE_ID };
    // The default's own colours stay absent, as under no palette.
    expect(plotConfigOf(plot)).toEqual({ v: 1, palette: DEFAULT_PALETTE_ID });
    const query = serializeTraceQuery(plot.traces, plot.xAxis, plotConfigOf(plot));
    const [after] = buildInitialPlots(`?${query}`);
    expect(after.palette).toBe(DEFAULT_PALETTE_ID);
    expect(after.traces.map((t) => t.color)).toEqual(plot.traces.map((t) => t.color));
    expect(plotConfigOf(after)).toEqual(plotConfigOf(plot));
  });

  describe('under a host theme', () => {
    // Eight slots per mode, none of them a default colour.
    const SERIES: HostSeries = {
      light: [
        '#101010',
        '#202020',
        '#303030',
        '#404040',
        '#505050',
        '#606060',
        '#707070',
        '#808080',
      ],
      dark: [
        '#a1a1a1',
        '#b2b2b2',
        '#c3c3c3',
        '#d4d4d4',
        '#e5e5e5',
        '#f6f6f6',
        '#a7a7a7',
        '#b8b8b8',
      ],
    };
    const colours = (plot: Plot) => plot.traces.map((t) => t.color);
    const reopened = (plot: Plot): Plot =>
      buildInitialPlots(
        `?${serializeTraceQuery(plot.traces, plot.xAxis, plotConfigOf(plot))}`,
        palette
      )[0];

    beforeEach(() => {
      setHostSeries(SERIES);
      setColorMode('dark');
    });
    afterEach(() => {
      setHostSeries(null);
      window.localStorage.clear();
      setupColorMode();
    });

    it('a plot opens in the theme colours of the mode and writes none of them', () => {
      const plot = opened([A, B, C]);
      expect(plot.palette).toBeUndefined();
      expect(colours(plot)).toEqual(SERIES.dark.slice(0, 3));
      expect(plotConfigOf(plot)).toBeUndefined();
    });

    it('the config is the same in light and in dark, and the same as without a host', () => {
      const dark = { ...opened([A, B, C]), title: 'T' };
      dark.traces[1] = { ...dark.traces[1], color: '#123456' };
      const inDark = plotConfigOf(dark);
      setColorMode('light');
      const light = { ...opened([A, B, C]), title: 'T' };
      light.traces[1] = { ...light.traces[1], color: '#123456' };
      expect(colours(light)).toEqual([SERIES.light[0], '#123456', SERIES.light[2]]);
      expect(plotConfigOf(light)).toEqual(inDark);
      setHostSeries(null);
      const plain = { ...opened([A, B, C]), title: 'T' };
      plain.traces[1] = { ...plain.traces[1], color: '#123456' };
      expect(plotConfigOf(plain)).toEqual(inDark);
    });

    it('a user-set colour round-trips and does not follow the mode', () => {
      const plot = opened([A, B]);
      plot.traces[0] = { ...plot.traces[0], color: '#123456' };
      setColorMode('light');
      expect(colours(reopened(plot))).toEqual(['#123456', SERIES.light[1]]);
    });

    it('delete a curve, save in dark, reopen in light: the rest is still automatic', () => {
      const plot = opened([A, B, C]);
      const left = { ...plot, traces: plot.traces.slice(1) };
      // B and C keep their slots (1 and 2); on the wire they are the default's
      // colours of those slots, whatever the theme and the mode.
      expect(plotConfigOf(left)?.traces).toEqual([
        { color: colorForIndex(palette, 1) },
        { color: colorForIndex(palette, 2) },
      ]);
      setColorMode('light');
      const after = reopened(left);
      expect(after.palette).toBeUndefined();
      expect(colours(after)).toEqual([SERIES.light[1], SERIES.light[2]]);
      setColorMode('dark');
      expect(colours(reopened(after))).toEqual([SERIES.dark[1], SERIES.dark[2]]);
      // The same link opened without a host: the default's colours.
      const link = `?${serializeTraceQuery(left.traces, left.xAxis, plotConfigOf(left))}`;
      setHostSeries(null);
      expect(colours(buildInitialPlots(link, palette)[0])).toEqual([
        colorForIndex(palette, 1),
        colorForIndex(palette, 2),
      ]);
    });

    it('a stated default pins the built-in colours under the theme', () => {
      const plot = {
        ...opened([A, B]),
        palette: DEFAULT_PALETTE_ID,
      };
      plot.traces = plot.traces.map((t, i) => ({ ...t, color: colorForIndex(palette, i) }));
      expect(plotConfigOf(plot)).toEqual({ v: 1, palette: DEFAULT_PALETTE_ID });
      const after = reopened(plot);
      expect(after.palette).toBe(DEFAULT_PALETTE_ID);
      expect(colours(after)).toEqual([colorForIndex(palette, 0), colorForIndex(palette, 1)]);
    });

    it('a stated palette writes and reads its colours as before', () => {
      const plot = inMpl([A, B]);
      expect(plotConfigOf(plot)?.traces).toEqual([
        { color: colorForIndex(MPL, 0) },
        { color: colorForIndex(MPL, 1) },
      ]);
      expect(colours(reopened(plot))).toEqual([colorForIndex(MPL, 0), colorForIndex(MPL, 1)]);
    });
  });

  it('round-trips: the reopened plot has the palette and the colours', () => {
    const before = inMpl([A, B]);
    before.traces[0] = { ...before.traces[0], color: '#123456' };
    const query = serializeTraceQuery(before.traces, before.xAxis, plotConfigOf(before));
    const [after] = buildInitialPlots(`?${query}`);
    expect(after.palette).toBe(MPL.id);
    expect(after.traces.map((t) => t.color)).toEqual(before.traces.map((t) => t.color));
    expect(plotConfigOf(after)).toEqual(plotConfigOf(before));
  });

  it('an older reader (no palette key) still gets the right colours', () => {
    const config = plotConfigOf(inMpl([A, B]))!;
    const { palette: _dropped, ...older } = config;
    void _dropped;
    const plot = applyPlotConfig(opened([A, B]), older);
    expect(plot.traces.map((t) => t.color)).toEqual([colorForIndex(MPL, 0), colorForIndex(MPL, 1)]);
  });

  it('parses a known palette id and drops an unknown one with a warning', () => {
    expect(parsePlotConfig(JSON.stringify({ v: 1, palette: 'viridis' }))).toEqual({
      v: 1,
      palette: 'viridis',
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig(JSON.stringify({ v: 1, palette: 'nope' }))).toEqual({ v: 1 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('axesOnly keeps the palette', () => {
    const plot = inMpl([A, B]);
    plot.axes = [axis('a1'), axis('a2', { name: 'Two', orientation: 'right' })];
    expect(axesOnly(plotConfigOf(plot)!)?.palette).toBe(MPL.id);
  });
});

describe('opening palette', () => {
  const MPL = getPalette('matplotlib');
  const VIR = getPalette('viridis');
  const colours = (plot: Plot) => plot.traces.map((t) => t.color);

  it('the palette the plot config states wins over the fresh-tab palette', () => {
    const [plot] = buildInitialPlots(
      `?pv=${A}&pv=${B}&plot=${encodeURIComponent(JSON.stringify({ v: 1, palette: VIR.id }))}`,
      MPL
    );
    expect(plot.palette).toBe(VIR.id);
    expect(colours(plot)).toEqual([colorForIndex(VIR, 0), colorForIndex(VIR, 1)]);
  });

  it('with no plot key (a fresh tab), the fresh-tab (legacy key) palette', () => {
    const [plot] = buildInitialPlots(`?pv=${A}&pv=${B}&range=-1h`, MPL);
    expect(plot.palette).toBe(MPL.id);
    expect(colours(plot)).toEqual([colorForIndex(MPL, 0), colorForIndex(MPL, 1)]);
  });

  it('a plot key that states no palette opens the default, whatever the legacy key', () => {
    const [plot] = buildInitialPlots(
      `?pv=${A}&plot=${encodeURIComponent(JSON.stringify({ v: 1, title: 'T' }))}`,
      MPL
    );
    expect('palette' in plot).toBe(false);
    expect(colours(plot)).toEqual([colorForIndex(palette, 0)]);
  });

  it('an unreadable plot key still counts as present: default palette', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [plot] = buildInitialPlots(`?pv=${A}&plot=%7Bnot-json`, MPL);
    expect('palette' in plot).toBe(false);
    expect(colours(plot)).toEqual([colorForIndex(palette, 0)]);
  });

  it('otherwise the default', () => {
    const [plot] = buildInitialPlots(`?pv=${A}`);
    expect('palette' in plot).toBe(false);
    expect(colours(plot)).toEqual([colorForIndex(palette, 0)]);
  });
});

describe('parsePlotConfig', () => {
  it('reads a valid config unchanged', () => {
    const config = plotConfigOf(customized(), palette)!;
    expect(parsePlotConfig(JSON.stringify(config))).toEqual(config);
  });

  it('ignores unreadable JSON with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig('{"v":1,')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('ignores a newer version or a non-object with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig('{"v":2,"showLegend":false}')).toBeNull();
    expect(parsePlotConfig('[1]')).toBeNull();
    expect(parsePlotConfig('{"showLegend":false}')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('drops invalid fields with one warning naming them, keeping the rest', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const config = parsePlotConfig(
      JSON.stringify({
        v: 1,
        showLegend: 'no',
        gridOpacity: 3,
        axes: [{ name: 'I', min: 'low', logScale: true, orientation: 'up' }],
        traces: [{ axis: 4, color: 'red; x', lineWidth: 2.5 }, 'junk'],
        futureField: 1,
      })
    );
    expect(config).toEqual({
      v: 1,
      axes: [{ name: 'I', logScale: true }],
      traces: [{ lineWidth: 2.5 }, {}],
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    for (const field of [
      'showLegend',
      'gridOpacity',
      'axes[0].min',
      'axes[0].orientation',
      'traces[0].axis',
      'traces[0].color',
    ]) {
      expect(message).toContain(field);
    }
  });

  it('drops an empty or oversized axes list', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig('{"v":1,"axes":[]}')).toEqual({ v: 1 });
    const many = JSON.stringify({ v: 1, axes: Array.from({ length: 17 }, () => ({})) });
    expect(parsePlotConfig(many)).toEqual({ v: 1 });
  });

  it('accepts a trace axis only within the axes it names', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig('{"v":1,"traces":[{"axis":1}]}')?.traces).toEqual([{}]);
    expect(parsePlotConfig('{"v":1,"axes":[{},{}],"traces":[{"axis":1}]}')?.traces).toEqual([
      { axis: 1 },
    ]);
  });
});

describe('applyPlotConfig', () => {
  it('builds the axes with fresh ids and moves traces onto them', () => {
    const config = plotConfigOf(customized(), palette)!;
    const plot = applyPlotConfig(opened([A, B, C]), config);
    expect(plot.axes.map((a) => a.id)).toEqual(['y-axis-1', 'y-axis-2']);
    expect(plot.axes[1]).toMatchObject({
      name: 'Current',
      orientation: 'right',
      autoScale: false,
      logScale: true,
      min: 0.001,
      max: 120,
      visible: true,
    });
    expect(plot.traces.map((t) => t.axisId)).toEqual(['y-axis-1', 'y-axis-2', 'y-axis-1']);
    expect(plot.traces[2]).toMatchObject({ color: '#123456', lineStyle: 'dashed', lineWidth: 3 });
    expect(plot.traces[0].color).toBe(colorForIndex(palette, 0));
    expect(plot).toMatchObject({ title: 'Test overview', showLegend: false, gridOpacity: 0.4 });
  });

  it('names a default axis by its position when the config leaves the name out', () => {
    const plot = applyPlotConfig(opened([A]), { v: 1, axes: [{}, { logScale: true }] });
    expect(plot.axes.map((a) => a.name)).toEqual(['Y-Axis 1', 'Y-Axis 2']);
  });

  it('ignores trace entries beyond the PVs', () => {
    const plot = applyPlotConfig(opened([A]), { v: 1, traces: [{}, { visible: false }] });
    expect(plot.traces).toHaveLength(1);
  });
});

describe('axisTitle', () => {
  it('titles a plot= axis that states units and no name by its units', () => {
    const plot = applyPlotConfig(opened([A]), {
      v: 1,
      axes: [{}, { units: 'mA', autoScale: false, min: 0, max: 500 }, { name: 'Lifetime' }],
    });
    // The Label itself stays the default, so the query writes no name back.
    expect(plot.axes.map((a) => a.name)).toEqual(['Y-Axis 1', 'Y-Axis 2', 'Lifetime']);
    expect(plot.axes.map(axisTitle)).toEqual(['Y-Axis 1', 'mA', 'Lifetime']);
    expect(plotConfigOf(plot, palette)!.axes![1]).not.toHaveProperty('name');
  });

  it('prints Y-Axis n only with neither a label nor units', () => {
    expect(axisTitle(axis('a', { name: 'Y-Axis 6' }))).toBe('Y-Axis 6');
    expect(axisTitle(axis('a', { name: 'Y-Axis 6', units: '%/hour' }))).toBe('%/hour');
    expect(axisTitle(axis('a', { name: 'Y-Axis 6', unitLabel: 'percent' }))).toBe('percent');
  });

  it('prefers the Unit override on an automatic label, as on a stamped one', () => {
    expect(axisTitle(axis('a', { name: 'mA', units: 'mA' }))).toBe('mA');
    expect(axisTitle(axis('a', { name: 'mA', units: 'mA', unitLabel: 'A' }))).toBe('A');
    expect(axisTitle(axis('a', { name: 'Y-Axis 2', units: 'mA', unitLabel: 'A' }))).toBe('A');
  });

  it('shows a label the user set as written', () => {
    expect(axisTitle(axis('a', { name: 'Beam current', units: 'mA' }))).toBe('Beam current');
    expect(axisTitle(axis('a', { name: 'Y-Axis', units: 'mA' }))).toBe('Y-Axis');
  });
});

describe('round trip through the query', () => {
  it('reopens a customized plot with the same configuration', () => {
    const before = customized();
    const query = serializeTraceQuery(before.traces, before.xAxis, plotConfigOf(before, palette));
    const [after] = buildInitialPlots(`?${query}&theme=dark&embedded=true`, palette);
    expect(plotConfigOf(after, palette)).toEqual(plotConfigOf(before, palette));
    expect(parseTraceQuery(query).pvs).toEqual([A, B, C]);
  });

  it('keeps the bare form for an untouched plot', () => {
    const plot = opened([A, B]);
    expect(serializeTraceQuery(plot.traces, plot.xAxis, plotConfigOf(plot, palette))).toBe(
      `pv=${A}&pv=${B}&range=-1h`
    );
  });

  it('survives PV names and titles with query metacharacters', () => {
    const plot = opened(['A%26B', 'C']);
    plot.traces[0] = { ...plot.traces[0], pvName: 'X&Y=Z', displayName: '50% & "more" #1' };
    plot.title = 'a+b={c}';
    const config = plotConfigOf(plot, palette);
    const query = serializeTraceQuery(plot.traces, plot.xAxis, config);
    const parsed = parseTraceQuery(query);
    expect(parsed.pvs).toEqual(['X&Y=Z', 'C']);
    expect(parsed.plot).toEqual(config);
  });
});

describe('showRuler', () => {
  it('writes the key only when the ruler is off', () => {
    const plot = opened([A]);
    plot.axes = [axis('y-axis-1', { showRuler: true })];
    expect(plotConfigOf(plot, palette)).toBeUndefined();
    plot.axes = [axis('y-axis-1', { showRuler: false })];
    expect(plotConfigOf(plot, palette)).toEqual({ v: 1, axes: [{ showRuler: false }] });
  });

  it('reads the key, leaving it unset when absent and dropping a non-boolean', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const config = parsePlotConfig('{"v":1,"axes":[{},{"showRuler":false},{"showRuler":"no"}]}')!;
    expect(config.axes).toEqual([{}, { showRuler: false }, {}]);
    expect(String(warn.mock.calls[0][0])).toContain('axes[2].showRuler');
    const plot = applyPlotConfig(opened([A]), config);
    expect(plot.axes.map((a) => a.showRuler)).toEqual([undefined, false, undefined]);
    // The ruler is all it takes away: the axis stays visible.
    expect(plot.axes[1].visible).toBe(true);
  });

  it('survives the round trip through the query, per-axis ranges included', () => {
    const before = opened([A, B]);
    before.axes = [
      axis('y-axis-1', { autoScale: false, min: 0, max: 500 }),
      axis('axis-2', { autoScale: false, min: -1, max: 1, showRuler: false }),
    ];
    before.traces[1] = { ...before.traces[1], axisId: 'axis-2' };
    const query = serializeTraceQuery(before.traces, before.xAxis, plotConfigOf(before, palette));
    const [after] = buildInitialPlots(`?${query}`, palette);
    expect(after.axes.map((a) => a.showRuler)).toEqual([undefined, false]);
    expect(after.axes[1]).toMatchObject({ autoScale: false, min: -1, max: 1, visible: true });
    expect(after.traces[1].axisId).toBe(after.axes[1].id);
    expect(plotConfigOf(after, palette)).toEqual(plotConfigOf(before, palette));
  });
});

describe('statistics', () => {
  it('writes showStats only when on and the metric tokens only off the default', () => {
    const plot = opened([A]);
    expect(plotConfigOf(plot, palette)).toBeUndefined();
    plot.showStats = true;
    expect(plotConfigOf(plot, palette)).toEqual({ v: PLOT_CONFIG_VERSION, showStats: true });
    plot.showStats = undefined;
    plot.showDist = true;
    expect(plotConfigOf(plot, palette)).toEqual({ v: PLOT_CONFIG_VERSION, showDist: true });
    const withDist = applyPlotConfig(opened([A]), parsePlotConfig('{"v":1,"showDist":true}')!);
    expect(withDist.showDist).toBe(true);
    plot.showDist = undefined;
    plot.metrics = defaultMetrics(TRACE_METRICS).map((m) =>
      m.id === 'std' ? { ...m, strip: true } : m
    );
    plot.metrics.push({
      id: 'c1',
      label: 'drift',
      expr: 'slope(t,y)',
      unit: 'y/s',
      on: true,
      strip: false,
    });
    const config = plotConfigOf(plot, palette)!;
    expect(config.metrics).toEqual([
      'n',
      'mean',
      '~std',
      'min',
      'max',
      '-last',
      '-first',
      '-p2p',
      '-rms',
      '-median',
      '-slope',
      'drift=slope(t,y)=y/s',
    ]);
    const reopened = applyPlotConfig(opened([A]), parsePlotConfig(JSON.stringify(config))!);
    expect(reopened.metrics).toEqual(plot.metrics);
    expect(reopened.showStats).toBeUndefined();
  });

  it('a default list in the config leaves the plot without one; bad tokens are dropped', () => {
    const tokens = defaultMetrics(TRACE_METRICS).map((m) => (m.on ? m.id : `-${m.id}`));
    const config = parsePlotConfig(JSON.stringify({ v: 1, metrics: [...tokens, 'bogus'] }))!;
    expect(applyPlotConfig(opened([A]), config).metrics).toBeUndefined();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig(JSON.stringify({ v: 1, metrics: 'n' }))?.metrics).toBeUndefined();
    expect(warn.mock.calls[0]?.[0]).toContain('metrics');
    warn.mockRestore();
  });
});

describe('legend placement', () => {
  const read = (raw: object) =>
    applyPlotConfig(opened([A]), parsePlotConfig(JSON.stringify({ v: 1, ...raw }))!);
  const written = (raw: object) => plotConfigOf(read(raw), palette);

  // Every combination of the two keys: what the plot holds and what it writes back.
  it.each([
    ['neither key', {}, true, undefined, undefined],
    ['legend side', { legend: 'side' }, true, 'side', { v: 1, legend: 'side' }],
    ['legend bottom', { legend: 'bottom' }, true, undefined, undefined],
    ['legend off', { legend: 'off' }, false, 'off', { v: 1, showLegend: false, legend: 'off' }],
    [
      'showLegend false alone',
      { showLegend: false },
      false,
      undefined,
      { v: 1, showLegend: false },
    ],
    ['showLegend true alone', { showLegend: true }, true, undefined, undefined],
    [
      'off, restated for older readers',
      { legend: 'off', showLegend: false },
      false,
      'off',
      { v: 1, showLegend: false, legend: 'off' },
    ],
    [
      'legend wins: side over showLegend false',
      { legend: 'side', showLegend: false },
      true,
      'side',
      { v: 1, legend: 'side' },
    ],
    [
      'legend wins: bottom over showLegend false',
      { legend: 'bottom', showLegend: false },
      true,
      undefined,
      undefined,
    ],
    [
      'legend wins: off over showLegend true',
      { legend: 'off', showLegend: true },
      false,
      'off',
      { v: 1, showLegend: false, legend: 'off' },
    ],
    [
      'side, restated',
      { legend: 'side', showLegend: true },
      true,
      'side',
      { v: 1, legend: 'side' },
    ],
  ] as const)('%s', (_name, raw, showLegend, placement, config) => {
    const plot = read(raw);
    expect(plot.showLegend).toBe(showLegend);
    expect(plot.legendPlacement).toBe(placement);
    expect(plotConfigOf(plot, palette)).toEqual(config);
    // What is written reads back to the same plot and the same bytes.
    if (config !== undefined) {
      expect(JSON.stringify(written(config))).toBe(JSON.stringify(config));
    }
  });

  it('an older reader, which drops `legend`, still hides an off legend', () => {
    const config = written({ legend: 'off' })!;
    const { legend: _dropped, ...older } = config;
    void _dropped;
    expect(older).toEqual({ v: 1, showLegend: false });
    expect(applyPlotConfig(opened([A]), older).showLegend).toBe(false);
  });

  it('a plot that only states showLegend: false writes the key it always wrote', () => {
    expect(plotConfigOf({ ...opened([A]), showLegend: false }, palette)).toEqual({
      v: 1,
      showLegend: false,
    });
  });

  it('drops an unknown placement with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig('{"v":1,"legend":"top"}')).toEqual({ v: 1 });
    expect(String(warn.mock.calls[0][0])).toContain('legend');
  });
});

describe('rulers, colorRulers, tidyRulers', () => {
  it('writes each key only off its default', () => {
    const base = opened([A]);
    expect(plotConfigOf({ ...base, rulers: 'all' }, palette)).toBeUndefined();
    expect(
      plotConfigOf({ ...base, colorRulers: false, tidyRulers: false }, palette)
    ).toBeUndefined();
    expect(plotConfigOf({ ...base, rulers: 'focus' }, palette)).toEqual({ v: 1, rulers: 'focus' });
    expect(plotConfigOf({ ...base, colorRulers: true }, palette)).toEqual({
      v: 1,
      colorRulers: true,
    });
    expect(plotConfigOf({ ...base, tidyRulers: true }, palette)).toEqual({
      v: 1,
      tidyRulers: true,
    });
  });

  it('reads the keys, storing only "focus" and "on"', () => {
    const on = applyPlotConfig(
      opened([A]),
      parsePlotConfig('{"v":1,"rulers":"focus","colorRulers":true,"tidyRulers":true}')!
    );
    expect(on).toMatchObject({ rulers: 'focus', colorRulers: true, tidyRulers: true });
    const off = applyPlotConfig(
      opened([A]),
      parsePlotConfig('{"v":1,"rulers":"all","colorRulers":false,"tidyRulers":false}')!
    );
    for (const key of ['rulers', 'colorRulers', 'tidyRulers']) expect(off).not.toHaveProperty(key);
  });

  it('drops a wrong type or an unknown mode with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePlotConfig('{"v":1,"rulers":"one","colorRulers":"yes","tidyRulers":1}')).toEqual({
      v: 1,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    for (const key of ['rulers', 'colorRulers', 'tidyRulers']) {
      expect(String(warn.mock.calls[0][0])).toContain(key);
    }
  });

  it('round-trips all three through the query, to the same bytes', () => {
    const before: Plot = {
      ...opened([A, B]),
      rulers: 'focus',
      colorRulers: true,
      tidyRulers: true,
    };
    const query = serializeTraceQuery(before.traces, before.xAxis, plotConfigOf(before, palette));
    const [after] = buildInitialPlots(`?${query}`, palette);
    expect(after).toMatchObject({ rulers: 'focus', colorRulers: true, tidyRulers: true });
    expect(serializeTraceQuery(after.traces, after.xAxis, plotConfigOf(after, palette))).toBe(
      query
    );
  });
});

describe('curve description', () => {
  it('is written only when non-empty and read back onto the curve', () => {
    const before = opened([A, B]);
    before.traces[1] = { ...before.traces[1], description: 'Quad current, "QF1" & spare' };
    before.traces[0] = { ...before.traces[0], description: '' };
    const config = plotConfigOf(before, palette)!;
    expect(config).toEqual({
      v: 1,
      traces: [{}, { description: 'Quad current, "QF1" & spare' }],
    });
    const query = serializeTraceQuery(before.traces, before.xAxis, config);
    const [after] = buildInitialPlots(`?${query}`, palette);
    expect(after.traces.map((t) => t.description)).toEqual([
      undefined,
      'Quad current, "QF1" & spare',
    ]);
    expect(serializeTraceQuery(after.traces, after.xAxis, plotConfigOf(after, palette))).toBe(
      query
    );
  });

  it('drops a description over 200 characters or of the wrong type', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const config = parsePlotConfig(
      JSON.stringify({ v: 1, traces: [{ description: 'x'.repeat(201) }, { description: 3 }] })
    )!;
    expect(config.traces).toEqual([{}, {}]);
  });

  it('withoutDescriptions strips them and trims the entries they emptied', () => {
    expect(withoutDescriptions({ v: 1, traces: [{ axis: 1 }] })).toBeUndefined();
    expect(
      withoutDescriptions({
        v: 1,
        rulers: 'focus',
        traces: [{ axis: 1, description: 'a' }, { description: 'b' }],
      })
    ).toEqual({ v: 1, rulers: 'focus', traces: [{ axis: 1 }] });
    expect(withoutDescriptions({ v: 1, traces: [{ description: 'b' }] })).toEqual({ v: 1 });
  });
});

describe('a config with none of the new keys', () => {
  // The bytes a customized plot wrote before the ruler, legend and description keys existed.
  const BEFORE =
    '{"v":1,"title":"Test overview","showLegend":false,"gridOpacity":0.4,' +
    '"axes":[{"name":"Position","units":"mm"},{"name":"Current","orientation":"right",' +
    '"autoScale":false,"logScale":true,"min":0.001,"max":120,"units":"A"}],' +
    '"traces":[{},{"axis":1},{"color":"#123456","useArchive":false,"lineWidth":3,"lineStyle":"dashed"}]}';

  it('serializes to the same bytes as before', () => {
    expect(JSON.stringify(plotConfigOf(customized(), palette))).toBe(BEFORE);
  });

  it('re-serializes to the same bytes after a round trip', () => {
    const plot = applyPlotConfig(opened([A, B, C]), parsePlotConfig(BEFORE)!);
    expect(JSON.stringify(plotConfigOf(plot, palette))).toBe(BEFORE);
  });
});

describe('axesOnly', () => {
  it('keeps the ruler and legend layout beside the axes', () => {
    const config: PlotConfig = {
      ...plotConfigOf(customized(), palette)!,
      legend: 'off',
      rulers: 'focus',
      colorRulers: true,
      tidyRulers: true,
    };
    expect(axesOnly(config)).toEqual({
      v: 1,
      rulers: 'focus',
      legend: 'off',
      colorRulers: true,
      tidyRulers: true,
      showLegend: false,
      axes: config.axes,
      traces: [{}, { axis: 1 }],
    });
  });

  it('keeps the layout of a config that states no axes', () => {
    expect(axesOnly({ v: 1, title: 'T', legend: 'side', tidyRulers: true })).toEqual({
      v: 1,
      legend: 'side',
      tidyRulers: true,
    });
  });

  it('keeps the axes and each trace axis, nothing else', () => {
    const config = plotConfigOf(customized(), palette)!;
    expect(axesOnly(config)).toEqual({
      v: 1,
      axes: config.axes,
      traces: [{}, { axis: 1 }],
    });
  });

  it('is undefined without axes', () => {
    const config: PlotConfig = { v: 1, showLegend: false };
    expect(axesOnly(config)).toBeUndefined();
  });
});

// Every creation path spreads the tables, so a field added to a table reaches
// each new object; only identity fields and kind-specific overrides differ.
describe('creation builders', () => {
  it('a new axis is the axis defaults with its id', () => {
    expect(newAxis('a', 0)).toEqual({ id: 'a', ...axisDefaults(0) });
  });

  it('puts the second added axis on the right, the third on the left', () => {
    expect(newAxis('b', 1)).toEqual({ id: 'b', ...axisDefaults(1), orientation: 'right' });
    expect(newAxis('c', 2).orientation).toBe('left');
  });

  it('a unit-assigned axis carries the units and name of its PV', () => {
    expect(unitAxis('u', 1, 'mA')).toEqual({
      id: 'u',
      ...axisDefaults(1),
      orientation: 'right',
      name: 'mA',
      units: 'mA',
    });
    expect(unitAxis('v', 2, 'Torr').orientation).toBe('left');
  });

  it('a new plot is the plot defaults with its id, title and one default axis', () => {
    const plot = newPlot('p', 2);
    const { id, title, backgroundColor, xAxis, autoScroll, axes, traces, ...rest } = plot;
    const { title: _title, ...plotDefaults } = PLOT_DEFAULTS;
    void _title;
    expect(rest).toEqual(plotDefaults);
    expect({ id, title, backgroundColor, xAxis, autoScroll, traces }).toEqual({
      id: 'p',
      title: 'Plot 3',
      backgroundColor: undefined,
      xAxis: { timeRange: '-1h' },
      autoScroll: true,
      traces: [],
    });
    expect(axes).toEqual([{ id: 'p-axis-1', ...axisDefaults(0) }]);
  });

  it('a new trace is the trace defaults with its identity fields', () => {
    const data = [{ time: 1, value: 2 }];
    const trace = newTrace('t', 'TEST:X', 'ax', '#123456', data);
    const { id, pvName, axisId, color, data: d, ...rest } = trace;
    expect(rest).toEqual(TRACE_DEFAULTS);
    expect({ id, pvName, axisId, color, data: d }).toEqual({
      id: 't',
      pvName: 'TEST:X',
      axisId: 'ax',
      color: '#123456',
      data,
    });
  });

  it('a new formula is the trace defaults with its identity and formula fields', () => {
    const formula = newFormula('f', 'ax', '#abcdef');
    expect(formula).toEqual({
      ...TRACE_DEFAULTS,
      id: 'f',
      kind: 'formula',
      pvName: '',
      displayName: 'New Formula',
      axisId: 'ax',
      color: '#abcdef',
      useLive: false,
      useArchive: false,
      lineType: 'direct',
      expression: '',
      bindings: {},
      data: [],
    });
  });

  it('a new plot and trace report no plot config', () => {
    const plot = newPlot('p', 0);
    plot.traces = [newTrace('t', A, plot.axes[0].id, colorForIndex(palette, 0), [])];
    expect(plotConfigOf(plot, palette)).toBeUndefined();
  });
});

describe('crosshair and drag defaults', () => {
  it('opens a plot with the crosshair on (C5) and no stored drag mode (zoom)', () => {
    const plot = newPlot('p', 0);
    expect(PLOT_DEFAULTS.showCrosshair).toBe(true);
    expect(plot.showCrosshair).toBe(true);
    expect(plot.dragMode).toBeUndefined();
  });

  it('writes the crosshair only when off and the drag mode only as pan', () => {
    const base = opened([A]);
    expect(plotConfigOf(base, palette)).toBeUndefined();
    expect(plotConfigOf({ ...base, showCrosshair: false }, palette)).toEqual({
      v: PLOT_CONFIG_VERSION,
      showCrosshair: false,
    });
    expect(plotConfigOf({ ...base, dragMode: 'pan' }, palette)).toEqual({
      v: PLOT_CONFIG_VERSION,
      dragMode: 'pan',
    });
    // A stored zoom is the default: nothing to write.
    expect(plotConfigOf({ ...base, dragMode: 'zoom' }, palette)).toBeUndefined();
  });

  it('reads a link without the keys as the defaults: the crosshair on (C5)', () => {
    const plot = applyPlotConfig(opened([A]), parsePlotConfig('{"v":1,"title":"Old"}')!);
    expect(plot.showCrosshair).toBe(true);
    expect(plot.dragMode).toBeUndefined();
  });

  it('still reads an explicit crosshair and an old "zoom" drag mode', () => {
    const on = applyPlotConfig(
      { ...opened([A]), showCrosshair: false },
      parsePlotConfig('{"v":1,"showCrosshair":true}')!
    );
    expect(on.showCrosshair).toBe(true);
    const off = applyPlotConfig(opened([A]), parsePlotConfig('{"v":1,"showCrosshair":false}')!);
    expect(off.showCrosshair).toBe(false);
    const zoom = applyPlotConfig(opened([A]), parsePlotConfig('{"v":1,"dragMode":"zoom"}')!);
    expect(zoom).not.toHaveProperty('dragMode');
    const pan = applyPlotConfig(opened([A]), parsePlotConfig('{"v":1,"dragMode":"pan"}')!);
    expect(pan.dragMode).toBe('pan');
  });

  it('round-trips crosshair on and pan through the query', () => {
    const plot = { ...opened([A, B]), showCrosshair: true, dragMode: 'pan' as const };
    const query = serializeTraceQuery(plot.traces, plot.xAxis, plotConfigOf(plot, palette));
    const [back] = buildInitialPlots(`?${query}`, palette);
    expect(back.showCrosshair).toBe(true);
    expect(back.dragMode).toBe('pan');
  });
});
