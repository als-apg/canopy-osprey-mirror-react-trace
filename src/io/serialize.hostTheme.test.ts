// @vitest-environment jsdom
// `.trc.json` under a host theme: an automatic-palette plot saves its
// automatic colours independent of the theme and the colour mode, and opens
// in the automatic palette in force. Without a host the file is written as
// it always was.
import { afterEach, describe, expect, it } from 'vitest';
import { setColorMode } from '@slaclab/canopy-shell/color-mode';
import { DEFAULT_PALETTE_ID, colorForIndex, getPalette } from '../palettes';
import { buildInitialPlots } from '../embed/initialPlots';
import { setHostSeries, setupColorMode, type HostSeries } from '../state/colorMode';
import type { Plot } from '../types';
import { withFilePalette } from './paletteInference';
import { deserializeWorkspace, serializeWorkspace } from './serialize';

const DEF = getPalette(DEFAULT_PALETTE_ID);
const MPL = getPalette('matplotlib');
const SERIES: HostSeries = {
  light: ['#101010', '#202020', '#303030', '#404040'],
  dark: ['#a1a1a1', '#b2b2b2', '#c3c3c3', '#d4d4d4'],
};

const opened = (): Plot => buildInitialPlots('?pv=A&pv=B&pv=C&range=-1h')[0];
const colours = (plot: Plot) => plot.traces.map((t) => t.color);
const save = (plot: Plot): string => serializeWorkspace({ theme: 'dark', plots: [plot] });
const wireColours = (text: string): unknown[] =>
  (JSON.parse(text) as { plots: { traces: { color?: string }[] }[] }).plots[0].traces.map(
    (t) => t.color
  );
// What "Open" does with a native file.
const open = (text: string): Plot => deserializeWorkspace(text).plots.map(withFilePalette)[0];

afterEach(() => {
  setHostSeries(null);
  window.localStorage.clear();
  setupColorMode();
});

describe('.trc.json without a host theme', () => {
  it('writes every curve colour, as before, and reads them back', () => {
    const plot = opened();
    plot.traces[1] = { ...plot.traces[1], color: '#123456' };
    const text = save(plot);
    expect(wireColours(text)).toEqual([DEF.colors[0], '#123456', DEF.colors[2]]);
    const after = open(text);
    expect(after.palette).toBeUndefined();
    expect(colours(after)).toEqual(colours(plot));
    // A second save is the same file but for its timestamp.
    const strip = (t: string) => ({ ...JSON.parse(t), savedAt: '' });
    expect(strip(save(after))).toEqual(strip(text));
  });

  it('a stated default round-trips', () => {
    const plot = { ...opened(), palette: DEFAULT_PALETTE_ID };
    const after = open(save(plot));
    expect(after.palette).toBe(DEFAULT_PALETTE_ID);
    expect(colours(after)).toEqual(colours(plot));
  });
});

describe('.trc.json under a host theme', () => {
  it('saves the same file in light and in dark', () => {
    setHostSeries(SERIES);
    setColorMode('dark');
    const dark = opened();
    dark.traces[1] = { ...dark.traces[1], color: '#123456' };
    expect(colours(dark)).toEqual([SERIES.dark[0], '#123456', SERIES.dark[2]]);
    const inDark = wireColours(save(dark));
    setColorMode('light');
    const light = opened();
    light.traces[1] = { ...light.traces[1], color: '#123456' };
    expect(wireColours(save(light))).toEqual(inDark);
    // An automatic colour at its own index is left out; the user's is written.
    expect(inDark).toEqual([undefined, '#123456', undefined]);
  });

  it('delete a curve, save in dark, reopen in light: the rest is still automatic', () => {
    setHostSeries(SERIES);
    setColorMode('dark');
    const plot = opened();
    const left = { ...plot, traces: plot.traces.slice(1) };
    const text = save(left);
    // B and C keep slots 1 and 2: written as the default's colours there.
    expect(wireColours(text)).toEqual([DEF.colors[1], DEF.colors[2]]);
    setColorMode('light');
    const light = open(text);
    expect(light.palette).toBeUndefined();
    expect(colours(light)).toEqual([SERIES.light[1], SERIES.light[2]]);
    setColorMode('dark');
    expect(colours(open(save(light)))).toEqual([SERIES.dark[1], SERIES.dark[2]]);
    // The same file opened without a host: the default's colours.
    setHostSeries(null);
    const plain = open(text);
    expect(plain.palette).toBeUndefined();
    expect(colours(plain)).toEqual([DEF.colors[1], DEF.colors[2]]);
  });

  it('a user-set colour comes back as set, whatever the mode', () => {
    setHostSeries(SERIES);
    setColorMode('dark');
    const plot = opened();
    plot.traces[0] = { ...plot.traces[0], color: '#123456' };
    setColorMode('light');
    expect(colours(open(save(plot)))).toEqual(['#123456', SERIES.light[1], SERIES.light[2]]);
  });

  it('a stated palette, the default included, is written with all its colours', () => {
    setHostSeries(SERIES);
    setColorMode('dark');
    const base = opened();
    const pinned: Plot = {
      ...base,
      palette: DEFAULT_PALETTE_ID,
      traces: base.traces.map((t, i) => ({ ...t, color: colorForIndex(DEF, i) })),
    };
    expect(wireColours(save(pinned))).toEqual(DEF.colors.slice(0, 3));
    const after = open(save(pinned));
    expect(after.palette).toBe(DEFAULT_PALETTE_ID);
    expect(colours(after)).toEqual(DEF.colors.slice(0, 3));

    const mpl: Plot = {
      ...base,
      palette: MPL.id,
      traces: base.traces.map((t, i) => ({ ...t, color: colorForIndex(MPL, i) })),
    };
    expect(wireColours(save(mpl))).toEqual(MPL.colors.slice(0, 3));
    expect(colours(open(save(mpl)))).toEqual(MPL.colors.slice(0, 3));
  });

  it('a file saved without a host opens in the theme colours', () => {
    const text = save(opened());
    setHostSeries(SERIES);
    setColorMode('light');
    expect(colours(open(text))).toEqual(SERIES.light.slice(0, 3));
  });
});
