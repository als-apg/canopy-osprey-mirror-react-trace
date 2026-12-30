// @vitest-environment jsdom
import { afterEach, describe, it, expect } from 'vitest';
import {
  PALETTES,
  DEFAULT_PALETTE_ID,
  THEME_PALETTE_ID,
  automaticPalette,
  automaticSlot,
  automaticWireColour,
  getPalette,
  colorForIndex,
  automaticCurves,
  curveColours,
  newCurveColours,
  hostPalette,
  isPaletteId,
  paletteOf,
  paletteSlot,
  recolourBySlot,
  storedPaletteId,
  withAutomaticColours,
  withPalette,
  type Palette,
} from './palettes';
import { setColorMode } from '@slaclab/canopy-shell/color-mode';
import { setHostSeries, setupColorMode, type HostSeries } from './state/colorMode';
import { LEGACY_PALETTE_KEY, readLegacyPaletteId } from './state/paletteStore';
import { buildInitialPlots } from './embed/initialPlots';
import { plotConfigOf } from './embed/plotConfig';
import { plotPaletteDot, type TraceDotModel, type TraceDotState } from './tools/trace/dots';
import type { ToolContext } from './workbench/types';

describe('getPalette', () => {
  it('returns the palette matching the id', () => {
    expect(getPalette('viridis').id).toBe('viridis');
  });

  it('falls back to the default palette for an unknown id', () => {
    expect(getPalette('does-not-exist').id).toBe(DEFAULT_PALETTE_ID);
  });

  it('always has a palette registered for the default id', () => {
    expect(PALETTES.some((p) => p.id === DEFAULT_PALETTE_ID)).toBe(true);
  });
});

describe('colorForIndex', () => {
  const palette: Palette = { id: 'test', label: 'Test', colors: ['#aaa', '#bbb', '#ccc'] };

  it('returns colors in order within range', () => {
    expect(colorForIndex(palette, 0)).toBe('#aaa');
    expect(colorForIndex(palette, 1)).toBe('#bbb');
    expect(colorForIndex(palette, 2)).toBe('#ccc');
  });

  it('cycles past the end of the palette', () => {
    expect(colorForIndex(palette, 3)).toBe('#aaa');
    expect(colorForIndex(palette, 4)).toBe('#bbb');
    expect(colorForIndex(palette, 7)).toBe('#bbb');
  });

  it('handles negative indices without throwing', () => {
    expect(colorForIndex(palette, -1)).toBe('#ccc');
  });

  it('returns a fallback color for an empty palette', () => {
    expect(colorForIndex({ id: 'empty', label: 'Empty', colors: [] }, 0)).toBe('#000000');
  });
});

describe('the colours of a plot that also draws recorded curves', () => {
  const palette: Palette = { id: 'test', label: 'Test', colors: ['#aaa', '#bbb', '#ccc', '#ddd'] };
  const none = undefined;

  it('are the palette in order without recorded curves, whatever is stated', () => {
    const five = [none, none, none, none, none];
    expect(curveColours(five, palette, [])).toEqual(['#aaa', '#bbb', '#ccc', '#ddd', '#aaa']);
    expect(curveColours(['#bbb', none], palette, [])).toEqual(['#bbb', '#bbb']);
  });

  it('are the first ones no recorded and no other curve has, whatever their hex case', () => {
    expect(curveColours([none, none], palette, ['#AAA', '#123456'])).toEqual(['#bbb', '#ccc']);
    // Also one that is stated after it.
    expect(curveColours([none, '#BBB', none], palette, ['#aaa'])).toEqual(['#ccc', '#BBB', '#ddd']);
  });

  it('are those of their places when none is left', () => {
    expect(curveColours([none, none, none], palette, ['#aaa', '#bbb'])).toEqual([
      '#ccc',
      '#ddd',
      '#ccc',
    ]);
  });

  it('are free for a new curve after another one was added, removed or recoloured', () => {
    const next = (...colours: string[]) =>
      newCurveColours(
        colours.map((color) => ({ color })),
        1,
        palette,
        ['#aaa']
      );
    expect(next()).toEqual(['#bbb']);
    expect(next('#bbb')).toEqual(['#ccc']);
    expect(next('#ccc')).toEqual(['#bbb']);
    expect(next('#ff0000')).toEqual(['#bbb']);
    expect(newCurveColours([{ color: '#ccc' }], 2, palette, ['#aaa'])).toEqual(['#bbb', '#ddd']);
  });

  it('need stating only where they would come back different', () => {
    const recorded = ['#aaa'];
    const automatic = (colours: string[]) => automaticCurves(colours, palette, recorded);
    expect(automatic(['#bbb', '#CCC'])).toEqual([true, true]);
    expect(automatic(['#ccc', '#bbb'])).toEqual([false, true]);
    expect(automatic(['#ff0000', '#bbb'])).toEqual([false, true]);
    for (const colours of [
      ['#ddd', '#bbb', '#ccc'],
      ['#bbb', '#bbb'],
      ['#aaa', '#ccc', '#bbb', '#ddd', '#bbb'],
    ]) {
      const left = automatic(colours);
      const own = colours.map((colour, i) => (left[i] ? undefined : colour));
      expect(curveColours(own, palette, recorded)).toEqual(colours);
    }
  });
});

const DEF = getPalette(DEFAULT_PALETTE_ID);
const MPL = getPalette('matplotlib');
const DIV = getPalette('diverging'); // five colours, fewer than the default

describe('palette ids', () => {
  it('knows the registered ids only', () => {
    expect(isPaletteId('viridis')).toBe(true);
    expect(isPaletteId('nope')).toBe(false);
    expect(isPaletteId(undefined)).toBe(false);
    expect(isPaletteId(3)).toBe(false);
  });

  it('stores a known id, the default included, and an unknown one as absent', () => {
    // A stated default pins the built-in colours; absent is the automatic palette.
    expect(storedPaletteId(DEFAULT_PALETTE_ID)).toBe(DEFAULT_PALETTE_ID);
    expect(storedPaletteId('nope')).toBeUndefined();
    expect(storedPaletteId(undefined)).toBeUndefined();
    expect(storedPaletteId('viridis')).toBe('viridis');
    // The theme palette's id is no stored value.
    expect(storedPaletteId(THEME_PALETTE_ID)).toBeUndefined();
  });

  it("resolves a plot's palette, absent meaning the automatic one (the default without a host)", () => {
    expect(paletteOf({}).id).toBe(DEFAULT_PALETTE_ID);
    expect(paletteOf(undefined).id).toBe(DEFAULT_PALETTE_ID);
    expect(paletteOf({ palette: 'viridis' }).id).toBe('viridis');
    expect(paletteOf({ palette: DEFAULT_PALETTE_ID }).id).toBe(DEFAULT_PALETTE_ID);
  });
});

// A host theme's series colours: eight slots, none of them a default colour.
const SERIES: HostSeries = {
  light: ['#101010', '#202020', '#303030', '#404040', '#505050', '#606060', '#707070', '#808080'],
  dark: ['#a1a1a1', '#b2b2b2', '#c3c3c3', '#d4d4d4', '#e5e5e5', '#f6f6f6', '#a7a7a7', '#b8b8b8'],
};

describe('the automatic palette', () => {
  afterEach(() => {
    setHostSeries(null);
    window.localStorage.clear();
    setupColorMode();
  });

  it('is the built-in default without host series colours', () => {
    expect(hostPalette()).toBeNull();
    expect(automaticPalette()).toBe(DEF);
    expect(automaticPalette(null, 'light')).toBe(DEF);
  });

  it("is the host theme's list for the colour mode once the host supplies one", () => {
    expect(automaticPalette(SERIES, 'light').colors).toEqual(SERIES.light);
    expect(automaticPalette(SERIES, 'dark').colors).toEqual(SERIES.dark);
    expect(automaticPalette(SERIES, 'dark').id).toBe(THEME_PALETTE_ID);
    // One object per series and mode: a change is seen by identity.
    expect(automaticPalette(SERIES, 'dark')).toBe(automaticPalette(SERIES, 'dark'));
    expect(automaticPalette(SERIES, 'dark')).not.toBe(automaticPalette(SERIES, 'light'));
  });

  it('follows the stored series and the current mode by default', () => {
    setHostSeries(SERIES);
    setColorMode('light');
    expect(paletteOf({}).colors).toEqual(SERIES.light);
    setColorMode('dark');
    expect(paletteOf(undefined).colors).toEqual(SERIES.dark);
    // A stated palette, the default included, does not follow.
    expect(paletteOf({ palette: DEFAULT_PALETTE_ID })).toBe(DEF);
    expect(paletteOf({ palette: MPL.id })).toBe(MPL);
  });

  it('knows an automatic colour by its slot in the default or either host list', () => {
    expect(automaticSlot(DEF.colors[3], null)).toBe(3);
    expect(automaticSlot(DEF.colors[3].toLowerCase(), SERIES)).toBe(3);
    expect(automaticSlot(SERIES.light[5], SERIES)).toBe(5);
    expect(automaticSlot(SERIES.dark[2].toUpperCase(), SERIES)).toBe(2);
    expect(automaticSlot('#123456', SERIES)).toBe(-1);
    // Without the host's lists its colours are any other colour.
    expect(automaticSlot(SERIES.dark[2], null)).toBe(-1);
  });

  describe('withAutomaticColours', () => {
    const plot = {
      traces: [{ color: DEF.colors[0] }, { color: '#123456' }, { color: DEF.colors[2] }, {}],
    };

    it('is the identity without a host', () => {
      expect(withAutomaticColours(plot)).toBe(plot);
    });

    it('brings automatic curves to the palette in force, by slot, in both modes', () => {
      const dark = withAutomaticColours(plot, automaticPalette(SERIES, 'dark'));
      expect(dark.traces.map((t) => t.color)).toEqual([
        SERIES.dark[0],
        '#123456',
        SERIES.dark[2],
        undefined,
      ]);
      setHostSeries(SERIES);
      const light = withAutomaticColours(dark, automaticPalette(SERIES, 'light'));
      expect(light.traces.map((t) => t.color)).toEqual([
        SERIES.light[0],
        '#123456',
        SERIES.light[2],
        undefined,
      ]);
      // And back to the default when the host's colours go.
      expect(withAutomaticColours(light, DEF).traces).toEqual(plot.traces);
      expect(withAutomaticColours(light, automaticPalette(SERIES, 'light'))).toBe(light);
    });

    it('keeps a slot the curve no longer sits at (a curve before it was removed)', () => {
      setHostSeries(SERIES);
      const removed = { traces: [{ color: SERIES.dark[1] }, { color: SERIES.dark[2] }] };
      const light = withAutomaticColours(removed, automaticPalette(SERIES, 'light'));
      expect(light.traces.map((t) => t.color)).toEqual([SERIES.light[1], SERIES.light[2]]);
    });

    it('cycles a default slot the host has no colour for', () => {
      const far = { traces: [{ color: DEF.colors[10] }] };
      const to = automaticPalette(SERIES, 'dark');
      expect(withAutomaticColours(far, to).traces[0].color).toBe(SERIES.dark[10 % 8]);
    });

    it('takes the slot from the palette in force until now when given', () => {
      const from: Palette = { id: 'theme', label: 'Theme', colors: ['#010101', '#020202'] };
      const old = { traces: [{ color: '#020202' }] };
      expect(withAutomaticColours(old, DEF, from).traces[0].color).toBe(DEF.colors[1]);
      // Without it the colour is in no automatic list: user-set.
      expect(withAutomaticColours(old, DEF)).toBe(old);
    });

    it('keeps the automatic curves beside recorded ones automatic, and off their colours', () => {
      const [light, dark] = [automaticPalette(SERIES, 'light'), automaticPalette(SERIES, 'dark')];
      // Recorded under the dark theme, and opened under the light one.
      const recorded = [SERIES.dark[0]];
      const plot = { traces: [{ color: SERIES.light[0] }, { color: '#123456' }] };
      const flipped = withAutomaticColours(plot, dark, light, recorded);
      expect(flipped.traces).toEqual([{ color: SERIES.dark[1] }, { color: '#123456' }]);
      expect(withAutomaticColours(flipped, light, dark, recorded).traces).toEqual(plot.traces);
    });

    it('leaves a plot that states a palette alone, the default included', () => {
      const to = automaticPalette(SERIES, 'dark');
      const pinned = { palette: DEFAULT_PALETTE_ID, traces: [{ color: DEF.colors[0] }] };
      expect(withAutomaticColours(pinned, to)).toBe(pinned);
      const mpl = { palette: MPL.id, traces: [{ color: DEF.colors[0] }] };
      expect(withAutomaticColours(mpl, to)).toBe(mpl);
    });
  });

  describe('automaticWireColour', () => {
    it('without a host: only the default colour of the own index is left out', () => {
      expect(automaticWireColour(DEF.colors[1], 1, null)).toBeUndefined();
      expect(automaticWireColour(DEF.colors[1], 0, null)).toBe(DEF.colors[1]);
      expect(automaticWireColour('#123456', 0, null)).toBe('#123456');
      // Today's rule is an exact match: another hex case is written.
      const lower = DEF.colors[1].toLowerCase();
      expect(automaticWireColour(lower, 1, null)).toBe(lower);
    });

    it('a host colour at its own index is left out, in either mode', () => {
      expect(automaticWireColour(SERIES.dark[1], 1, SERIES)).toBeUndefined();
      expect(automaticWireColour(SERIES.light[1], 1, SERIES)).toBeUndefined();
      // The index cycles through the host's list.
      expect(automaticWireColour(SERIES.dark[1], 9, SERIES)).toBeUndefined();
    });

    it("a host colour of another slot is written as the default's colour of that slot", () => {
      expect(automaticWireColour(SERIES.dark[2], 1, SERIES)).toBe(DEF.colors[2]);
      expect(automaticWireColour(SERIES.light[2], 1, SERIES)).toBe(DEF.colors[2]);
      expect(automaticWireColour('#123456', 1, SERIES)).toBe('#123456');
    });

    it('a slot the default does not have stays the host colour', () => {
      const long: HostSeries = {
        light: Array.from({ length: 14 }, (_, i) => `#0000${(i + 16).toString(16)}`),
        dark: Array.from({ length: 14 }, (_, i) => `#00${(i + 16).toString(16)}00`),
      };
      expect(automaticWireColour(long.dark[13], 0, long)).toBe(long.dark[13]);
    });
  });
});

describe('recolour by slot', () => {
  it('finds a colour slot case-insensitively, -1 outside the palette', () => {
    expect(paletteSlot(DEF.colors[2].toLowerCase(), DEF)).toBe(2);
    expect(paletteSlot('#123456', DEF)).toBe(-1);
  });

  it('maps old slot k to new slot k, modulo the new length', () => {
    expect(recolourBySlot(DEF.colors[1], DEF, MPL)).toBe(MPL.colors[1]);
    expect(DEF.colors.length).toBeGreaterThan(DIV.colors.length);
    const k = DIV.colors.length + 1;
    expect(recolourBySlot(DEF.colors[k], DEF, DIV)).toBe(DIV.colors[k % DIV.colors.length]);
  });

  it('leaves a colour outside the old palette alone (user-set)', () => {
    expect(recolourBySlot('#123456', DEF, MPL)).toBe('#123456');
    // A colour of the new palette that is not in the old one is user-set too.
    const onlyNew = MPL.colors.find((c) => paletteSlot(c, DEF) < 0)!;
    expect(recolourBySlot(onlyNew, DEF, DIV)).toBe(onlyNew);
  });

  it('withPalette stores the id, recolours palette curves and keeps the rest', () => {
    const plot: { palette?: string; traces: { color?: string }[] } = {
      traces: [{ color: DEF.colors[0] }, { color: '#123456' }, { color: DEF.colors[3] }, {}],
    };
    const next = withPalette(plot, MPL.id);
    expect(next.palette).toBe(MPL.id);
    expect(next.traces.map((t) => t.color)).toEqual([
      MPL.colors[0],
      '#123456',
      MPL.colors[3],
      undefined,
    ]);
    // Back to automatic: no palette stated.
    const back = withPalette(next, undefined);
    expect('palette' in back).toBe(false);
    expect(back.traces).toEqual(plot.traces);
    // The default is a pick like any other: stated, with the same colours.
    const pinned = withPalette(next, DEFAULT_PALETTE_ID);
    expect(pinned.palette).toBe(DEFAULT_PALETTE_ID);
    expect(pinned.traces).toEqual(plot.traces);
  });

  it('withPalette never gives a curve the colour of a recorded one', () => {
    const viridis = getPalette('viridis');
    const colours = (from: Palette, own: string[], to: string | undefined, recorded: string[]) =>
      withPalette(
        { palette: from.id, traces: own.map((color) => ({ color })) },
        to,
        recorded
      ).traces.map((t) => t.color);
    // Automatic before, automatic after.
    expect(
      colours(viridis, viridis.colors.slice(0, 2), DEFAULT_PALETTE_ID, [DEF.colors[0]])
    ).toEqual(DEF.colors.slice(1, 3));
    // Not automatic: by slot, but not onto the recorded colour. A user's colour stays.
    const recorded = [DEF.colors[3]];
    const own = [viridis.colors[4], viridis.colors[3], '#123456'];
    expect(colours(viridis, own, DEFAULT_PALETTE_ID, recorded)).toEqual([
      DEF.colors[4],
      DEF.colors[0],
      '#123456',
    ]);
  });

  it('withPalette is the identity when the palette does not change', () => {
    const plot = { palette: MPL.id, traces: [{ color: MPL.colors[0] }] };
    expect(withPalette(plot, MPL.id)).toBe(plot);
    const plain = { traces: [{ color: DEF.colors[0] }] };
    expect(withPalette(plain, undefined)).toBe(plain);
    expect(withPalette(plain, 'unknown')).toBe(plain);
    const pinned = { palette: DEFAULT_PALETTE_ID, traces: [{ color: DEF.colors[0] }] };
    expect(withPalette(pinned, DEFAULT_PALETTE_ID)).toBe(pinned);
  });

  it('withPalette states the default on a plot that stated none, colours unchanged', () => {
    const plain = { traces: [{ color: DEF.colors[0] }, { color: '#123456' }] };
    const pinned = withPalette(plain, DEFAULT_PALETTE_ID);
    expect(pinned).toEqual({ ...plain, palette: DEFAULT_PALETTE_ID });
  });

  it('withPalette moves between the theme palette and a stated one by slot', () => {
    setHostSeries(SERIES);
    setColorMode('dark');
    try {
      const themed: { palette?: string; traces: { color?: string }[] } = {
        traces: [{ color: SERIES.dark[0] }, { color: SERIES.dark[3] }],
      };
      const pinned = withPalette(themed, DEFAULT_PALETTE_ID);
      expect(pinned.palette).toBe(DEFAULT_PALETTE_ID);
      expect(pinned.traces.map((t) => t.color)).toEqual([DEF.colors[0], DEF.colors[3]]);
      const back = withPalette(pinned, undefined);
      expect('palette' in back).toBe(false);
      expect(back.traces).toEqual(themed.traces);
    } finally {
      setHostSeries(null);
      window.localStorage.clear();
      setupColorMode();
    }
  });
});

describe('legacy per-user palette key', () => {
  afterEach(() => window.localStorage.clear());

  it('reads a valid id and ignores an absent or unknown one', () => {
    expect(readLegacyPaletteId()).toBeUndefined();
    window.localStorage.setItem(LEGACY_PALETTE_KEY, 'bogus');
    expect(readLegacyPaletteId()).toBeUndefined();
    window.localStorage.setItem(LEGACY_PALETTE_KEY, MPL.id);
    expect(readLegacyPaletteId()).toBe(MPL.id);
  });

  it('a legacy-key user opens a fresh tab in it, resets to default, and the key is never written', () => {
    window.localStorage.setItem(LEGACY_PALETTE_KEY, MPL.id);
    const legacy = getPalette(readLegacyPaletteId() ?? DEFAULT_PALETTE_ID);
    const [opened] = buildInitialPlots('?pv=A&pv=B&range=-1h', legacy);
    expect(opened.palette).toBe(MPL.id);
    expect(opened.traces.map((t) => t.color)).toEqual([MPL.colors[0], MPL.colors[1]]);

    let state: TraceDotState = { plots: [opened], activePlotId: opened.id };
    const ctx = (): ToolContext<TraceDotState, TraceDotModel> => ({
      state,
      model: { palette: paletteOf(state.plots[0]) },
      update(fn) {
        state = fn(state);
      },
      selection: null,
      target: { level: 'tool', kind: 'trace', id: opened.id },
      capabilities: { elog: false },
      ui: {},
    });
    const dot = plotPaletteDot<TraceDotState, TraceDotModel>();
    expect(dot.modified(ctx())).toBe(true);
    dot.reset(ctx());
    const [reset] = state.plots;
    expect(reset.palette).toBeUndefined();
    expect(reset.traces.map((t) => t.color)).toEqual([DEF.colors[0], DEF.colors[1]]);
    expect(dot.modified(ctx())).toBe(false);
    // The reset view is the default: nothing about colour on the wire.
    expect(plotConfigOf(reset)).toBeUndefined();
    // The key is only read: still the user's old pick.
    expect(window.localStorage.getItem(LEGACY_PALETTE_KEY)).toBe(MPL.id);
  });
});
