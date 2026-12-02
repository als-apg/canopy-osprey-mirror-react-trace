// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setColorMode } from '@slaclab/canopy-shell/color-mode';
import { DEFAULT_PALETTE_ID, getPalette } from '../palettes';
import { setHostSeries, setupColorMode, type HostSeries } from '../state/colorMode';
import { newPlot, newTrace } from '../embed/plotConfig';
import type { Plot } from '../types';
import { inferPaletteId, withFilePalette } from './paletteInference';

const DEF = getPalette(DEFAULT_PALETTE_ID);
const MPL = getPalette('matplotlib');
const JAVA = getPalette('java');

describe('inferPaletteId', () => {
  it('no colours imply the default', () => {
    expect(inferPaletteId([])).toBe(DEFAULT_PALETTE_ID);
  });

  it('takes the default first when it holds every colour (any hex case)', () => {
    expect(inferPaletteId([DEF.colors[0], DEF.colors[4].toLowerCase()])).toBe(DEFAULT_PALETTE_ID);
  });

  it('takes the first palette, in PALETTES order, holding every colour', () => {
    expect(inferPaletteId([MPL.colors[0], MPL.colors[1]])).toBe('matplotlib');
    // #FF00FF is in both cool and java; cool comes first.
    expect(inferPaletteId(['#FF00FF'])).toBe('cool');
    // With a java-only colour beside it, only java holds both.
    const javaOnly = JAVA.colors.find((c) => c.toLowerCase() !== '#ff00ff')!;
    expect(inferPaletteId(['#ff00ff', javaOnly])).toBe('java');
  });

  it('is undefined when no palette holds every colour', () => {
    expect(inferPaletteId(['#123456'])).toBeUndefined();
    expect(inferPaletteId([DEF.colors[0], '#123456'])).toBeUndefined();
  });
});

function filePlot(colours: string[], extra: Partial<Plot> = {}): Plot {
  const p = newPlot('p1', 0);
  return {
    ...p,
    traces: colours.map((c, i) => newTrace(`t${i}`, `PV:${i}`, p.axes[0].id, c, [])),
    ...extra,
  };
}

describe('withFilePalette (.trc.json opening palette)', () => {
  it('keeps the palette the file states', () => {
    const plot = filePlot([DEF.colors[0]], { palette: 'viridis' });
    expect(withFilePalette(plot)).toBe(plot);
  });

  it('infers it from the curve colours when the file states none', () => {
    expect(withFilePalette(filePlot([MPL.colors[2], MPL.colors[0]])).palette).toBe('matplotlib');
  });

  it('infers it when the stated palette is unknown', () => {
    expect(withFilePalette(filePlot([MPL.colors[2]], { palette: 'gone' })).palette).toBe(
      'matplotlib'
    );
  });

  it('an inferred default stays absent (automatic); a stated default is kept', () => {
    const inferred = withFilePalette(filePlot([DEF.colors[1]]));
    expect('palette' in inferred).toBe(false);
    const stated = filePlot([MPL.colors[1]], { palette: DEFAULT_PALETTE_ID });
    expect(withFilePalette(stated)).toBe(stated);
  });

  it('gives a curve the file states no colour for its palette colour by index', () => {
    const plot = filePlot([DEF.colors[0], '#123456', DEF.colors[2]]);
    const bare = {
      ...plot,
      traces: plot.traces.map((t, i) => (i === 2 ? { ...t, color: undefined as never } : t)),
    };
    expect(withFilePalette(bare).traces.map((t) => t.color)).toEqual([
      DEF.colors[0],
      '#123456',
      DEF.colors[2],
    ]);
  });

  describe('under a host theme', () => {
    const SERIES: HostSeries = {
      light: ['#101010', '#202020', '#303030'],
      dark: ['#a1a1a1', '#b2b2b2', '#c3c3c3'],
    };
    beforeEach(() => {
      setHostSeries(SERIES);
      setColorMode('light');
    });
    afterEach(() => {
      setHostSeries(null);
      window.localStorage.clear();
      setupColorMode();
    });

    it('default and host colours imply no palette and open in the theme colours', () => {
      const plot = withFilePalette(filePlot([DEF.colors[0], SERIES.dark[2], '#123456']));
      expect('palette' in plot).toBe(false);
      expect(plot.traces.map((t) => t.color)).toEqual([
        SERIES.light[0],
        SERIES.light[2],
        '#123456',
      ]);
    });

    it('a stated default keeps the built-in colours', () => {
      const stated = filePlot([DEF.colors[0]], { palette: DEFAULT_PALETTE_ID });
      expect(withFilePalette(stated)).toBe(stated);
    });

    it('another palette is still inferred from its colours', () => {
      const plot = withFilePalette(filePlot([MPL.colors[2], MPL.colors[0]]));
      expect(plot.palette).toBe('matplotlib');
      expect(plot.traces.map((t) => t.color)).toEqual([MPL.colors[2], MPL.colors[0]]);
    });
  });

  it('falls back to the default when no palette holds every colour', () => {
    const plot = withFilePalette(filePlot([MPL.colors[0], '#123456']));
    expect(plot.palette).toBeUndefined();
    // Colours are never rewritten on open.
    expect(plot.traces.map((t) => t.color)).toEqual([MPL.colors[0], '#123456']);
  });
});
