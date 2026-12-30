// Ported from Python `trace` config.json `color_palettes`.
// Keep ids in sync with the reference config so saved selections stay valid.
import { getColorMode, type ColorMode } from '@slaclab/canopy-shell/color-mode';
import { getHostSeries, type HostSeries } from './state/colorMode';

export interface Palette {
  id: string;
  label: string;
  colors: string[];
}

export const PALETTES: Palette[] = [
  {
    id: 'default',
    label: 'Default',
    colors: [
      '#008CF9',
      '#006E00',
      '#B80058',
      '#EBAC23',
      '#B24502',
      '#FF9287',
      '#5954D6',
      '#00C6F8',
      '#878500',
      '#00A76C',
      '#D163E6',
      '#00BBAD',
    ],
  },
  {
    id: 'matplotlib',
    label: 'Matplotlib',
    colors: [
      '#1f77b4',
      '#ff7f0e',
      '#2ca02c',
      '#d62728',
      '#9467bd',
      '#8c564b',
      '#e377c2',
      '#7f7f7f',
      '#bcbd22',
      '#17becf',
    ],
  },
  {
    id: 'light',
    label: 'Light',
    colors: [
      '#8dd3c7',
      '#bebada',
      '#fb8072',
      '#80b1d3',
      '#fdb462',
      '#b3de69',
      '#fccde5',
      '#d9d9d9',
      '#bc80bd',
      '#ccebc5',
      '#ffed6f',
    ],
  },
  {
    id: 'coolwarm',
    label: 'Coolwarm',
    colors: [
      '#364B9A',
      '#4A7BB7',
      '#6EA6CD',
      '#98CAE1',
      '#C2E4EF',
      '#EAECCC',
      '#FEDA8B',
      '#FDB366',
      '#F67E4B',
      '#DD3D2D',
      '#A50026',
    ],
  },
  {
    id: 'PRGn',
    label: 'PRGn',
    colors: [
      '#762a83',
      '#9970ab',
      '#c2a5cf',
      '#e7d4e8',
      '#d9f0d3',
      '#acd39e',
      '#5aae61',
      '#1b7837',
    ],
  },
  {
    id: 'rainbow',
    label: 'Rainbow',
    colors: ['#e8601c', '#f6c141', '#cae0ab', '#4eb265', '#5289c7', '#882e72', '#d1bbd7'],
  },
  {
    id: 'viridis',
    label: 'Viridis',
    colors: [
      '#fde725',
      '#addc30',
      '#5ec962',
      '#28ae80',
      '#21918c',
      '#2c728e',
      '#3b528b',
      '#472d7b',
      '#440154',
    ],
  },
  {
    id: 'cool',
    label: 'Cool',
    colors: ['#00FFFF', '#2AD5FF', '#55AAFF', '#807FFF', '#AA55FF', '#D52AFF', '#FF00FF'],
  },
  {
    id: 'java',
    label: 'Java',
    colors: [
      '#FF0000',
      '#0000FF',
      '#00FF00',
      '#FF00FF',
      '#000000',
      '#660099',
      '#FF6600',
      '#339999',
      '#999999',
    ],
  },
  {
    id: 'excel',
    label: 'Excel',
    colors: ['#4472C4', '#ED7D32', '#A5A5A5', '#FFBF00', '#5B9BD5', '#71AD47'],
  },
  {
    id: 'apple',
    label: 'Apple',
    colors: ['#64B2DF', '#9CE25A', '#FFE062', '#FFBF72', '#FE5F5E', '#9D44B9'],
  },
  {
    id: 'diverging',
    label: 'Diverging',
    colors: ['#003F5C', '#58508D', '#BC5090', '#FF6361', '#FFA600'],
  },
  {
    id: 'dark',
    label: 'Dark',
    colors: ['#005900', '#000078', '#490D00', '#8A034F', '#005A8A', '#443500'],
  },
];

export const DEFAULT_PALETTE_ID = 'default';

// Look up a palette by id, falling back to the default palette (and finally the
// first entry) so a stale/unknown id never yields `undefined`.
export function getPalette(id: string): Palette {
  return (
    PALETTES.find((p) => p.id === id) ??
    PALETTES.find((p) => p.id === DEFAULT_PALETTE_ID) ??
    PALETTES[0]
  );
}

// Cyclic color assignment: trace N gets colors[N % len]. Mirrors the Python
// default-palette behavior for new curves and the per-scope re-apply action.
export function colorForIndex(palette: Palette, index: number): string {
  if (palette.colors.length === 0) return '#000000';
  const i = ((index % palette.colors.length) + palette.colors.length) % palette.colors.length;
  return palette.colors[i];
}

const sameColour = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The colours of the curves of one plot, in their order: `own` has the ones
 * that are stated, and undefined for a curve whose colour is automatic. That is
 * the palette's colour at the curve's place. On a plot that also draws recorded
 * curves, in the colours `recorded`, it is the first one of the palette that
 * neither these nor another curve of the plot has, or that at its place when
 * none is left.
 */
export function curveColours(
  own: readonly (string | undefined)[],
  palette: Palette,
  recorded: readonly string[]
): string[] {
  const taken = [...recorded, ...own.filter((colour) => colour !== undefined)];
  return own.map((stated, index) => {
    if (stated !== undefined) return stated;
    const free =
      recorded.length === 0
        ? undefined
        : palette.colors.find((colour) => !taken.some((other) => sameColour(colour, other)));
    const colour = free ?? colorForIndex(palette, index);
    taken.push(colour);
    return colour;
  });
}

/** The colours of `count` curves added after `traces` (see {@link curveColours}). */
export function newCurveColours(
  traces: readonly { color?: string }[],
  count: number,
  palette: Palette,
  recorded: readonly string[]
): string[] {
  const own = [...traces.map(({ color }) => color), ...new Array<undefined>(count).fill(undefined)];
  return curveColours(own, palette, recorded).slice(traces.length);
}

/**
 * Per curve whether its colour, of those in `colours`, need not be stated:
 * `curveColours` gives it again from the others that are.
 */
export function automaticCurves(
  colours: readonly (string | undefined)[],
  palette: Palette,
  recorded: readonly string[]
): boolean[] {
  const own = new Array<string | undefined>(colours.length).fill(undefined);
  // Stating one colour can change what the others are given, so one at a time.
  for (;;) {
    const given = curveColours(own, palette, recorded);
    const at = colours.findIndex(
      (colour, i) => colour !== undefined && own[i] === undefined && !sameColour(colour, given[i])
    );
    if (at < 0) return own.map((colour) => colour === undefined);
    own[at] = colours[at];
  }
}

// ── Per-plot palette ─────────────────────────────────────────────────────────

/** True iff `id` names a known palette. */
export function isPaletteId(id: unknown): id is string {
  return typeof id === 'string' && PALETTES.some((p) => p.id === id);
}

/**
 * The value a plot stores for palette `id`: the id of a known palette, the
 * default included (a plot that states it is pinned to the built-in colours);
 * undefined, the automatic palette, for no id or an unknown one.
 */
export function storedPaletteId(id: string | undefined): string | undefined {
  return isPaletteId(id) ? id : undefined;
}

// ── The automatic palette ────────────────────────────────────────────────────
//
// A plot that states no palette follows the automatic one: the series colours
// of the embedding host's theme (state/colorMode, one list per colour mode)
// while the host supplies them, else the built-in default. The theme palette
// is no entry of `PALETTES` and its id is never stored.

/** The id the picker lists the host theme's palette under; never stored. */
export const THEME_PALETTE_ID = 'theme';

const themePalettes = new WeakMap<HostSeries, Record<ColorMode, Palette>>();

/**
 * The host theme's palette in `mode`, or null while the host supplies no
 * series colours. One object per series and mode, so it compares by identity.
 */
export function hostPalette(
  series: HostSeries | null = getHostSeries(),
  mode: ColorMode = getColorMode()
): Palette | null {
  if (series === null) return null;
  let byMode = themePalettes.get(series);
  if (byMode === undefined) {
    const of = (colors: readonly string[]): Palette => ({
      id: THEME_PALETTE_ID,
      label: 'Theme',
      colors: [...colors],
    });
    byMode = { light: of(series.light), dark: of(series.dark) };
    themePalettes.set(series, byMode);
  }
  return byMode[mode];
}

/** The automatic palette: the host theme's in `mode`, else the built-in default. */
export function automaticPalette(
  series: HostSeries | null = getHostSeries(),
  mode: ColorMode = getColorMode()
): Palette {
  return hostPalette(series, mode) ?? getPalette(DEFAULT_PALETTE_ID);
}

/** The palette a plot's curves follow: the one it states, else the automatic one. */
export function paletteOf(plot: { palette?: string } | undefined): Palette {
  const id = plot?.palette;
  return isPaletteId(id) ? getPalette(id) : automaticPalette();
}

function slotIn(colour: string, colors: readonly string[]): number {
  const c = colour.toLowerCase();
  return colors.findIndex((p) => p.toLowerCase() === c);
}

/** The slot (first index) of `colour` in `palette`, case-insensitive; -1 when absent. */
export function paletteSlot(colour: string, palette: Palette): number {
  return slotIn(colour, palette.colors);
}

/**
 * The slot of `colour` as an automatic colour: its index in the built-in
 * default, else in the host's light, else in the host's dark colours; -1 for
 * any other colour, which is user-set. A colour keeps its slot when the
 * automatic palette changes, whatever its curve's place in the list is by
 * then.
 */
export function automaticSlot(colour: string, series: HostSeries | null = getHostSeries()): number {
  const lists = [
    getPalette(DEFAULT_PALETTE_ID).colors,
    ...(series ? [series.light, series.dark] : []),
  ];
  for (const list of lists) {
    const slot = slotIn(colour, list);
    if (slot >= 0) return slot;
  }
  return -1;
}

/**
 * How the colour of the `index`-th curve of an automatic-palette plot is
 * written (the `plot=` query, a `.trc.json` file), so that what is written
 * depends on neither the theme nor the colour mode:
 *
 *   - the automatic colour of its own index: undefined, left out;
 *   - a host colour of another slot (a curve before it was removed): the
 *     built-in default's colour of that slot, which reads back as automatic at
 *     that slot under any theme. A slot the default does not have stays the
 *     host's colour;
 *   - any other colour, as it is.
 */
export function automaticWireColour(
  colour: string,
  index: number,
  series: HostSeries | null = getHostSeries()
): string | undefined {
  if (colour === colorForIndex(getPalette(DEFAULT_PALETTE_ID), index)) return undefined;
  const host = hostSlot(colour, series);
  if (host !== null && host.slot === index % host.list.length) return undefined;
  return themelessColour(colour, series);
}

/** Where the host's light, else its dark colours have `colour`; null, in neither. */
function hostSlot(
  colour: string,
  series: HostSeries | null
): { slot: number; list: readonly string[] } | null {
  for (const list of series === null ? [] : [series.light, series.dark]) {
    const slot = slotIn(colour, list);
    if (slot >= 0) return { slot, list };
  }
  return null;
}

/**
 * How a colour of an automatic-palette plot is written when it is stated: a
 * host colour as the built-in default's colour of its slot, any other as it is
 * (see {@link automaticWireColour}).
 */
export function themelessColour(
  colour: string,
  series: HostSeries | null = getHostSeries()
): string {
  const { colors } = getPalette(DEFAULT_PALETTE_ID);
  return colors[hostSlot(colour, series)?.slot ?? -1] ?? colour;
}

/**
 * `colour` moved from palette `from` to palette `to` by slot: a colour at
 * slot k of `from` becomes slot k (mod length) of `to`; any other colour is
 * user-set and stays.
 */
export function recolourBySlot(colour: string, from: Palette, to: Palette): string {
  const slot = paletteSlot(colour, from);
  return slot < 0 ? colour : colorForIndex(to, slot);
}

interface PalettedPlot {
  palette?: string;
  traces: readonly { color?: string }[];
}

/**
 * The colours `own` of a plot's curves when its palette becomes `to` instead of
 * `from`; `move` gives a colour its place in `to`. On a plot that also draws
 * curves in the colours `recorded`, the automatic colours of `from` become those
 * of `to` (see {@link curveColours}), and none moves onto a recorded colour.
 */
function movedColours(
  own: readonly (string | undefined)[],
  from: Palette,
  to: Palette,
  recorded: readonly string[],
  move: (colour: string) => string
): (string | undefined)[] {
  const moved = own.map((colour) => (colour === undefined ? undefined : move(colour)));
  if (recorded.length === 0) return moved;
  const automatic = automaticCurves(own, from, recorded);
  const stated = moved.map((colour, i) => {
    if (colour === undefined || automatic[i]) return undefined;
    const clashes = colour !== own[i] && recorded.some((other) => sameColour(colour, other));
    return clashes ? undefined : colour;
  });
  return curveColours(stated, to, recorded);
}

/**
 * `plot` with the colours of its automatic curves brought to `to`, the
 * automatic palette in force: what follows a host theme that arrives or a
 * colour mode that flips. A curve's slot is its colour's in `from` (the
 * automatic palette until now) when given, else `automaticSlot`; a colour with
 * no slot is user-set and stays. On a plot that also draws curves in the
 * colours `recorded`, the slots may be others (`movedColours`). A plot that
 * states a palette is left alone. Unchanged (same object) when no colour moves.
 */
export function withAutomaticColours<P extends PalettedPlot>(
  plot: P,
  to: Palette = automaticPalette(),
  from?: Palette,
  recorded: readonly string[] = []
): P {
  if (isPaletteId(plot.palette)) return plot;
  const own = plot.traces.map(({ color }) => color);
  const colours = movedColours(own, from ?? to, to, recorded, (colour) => {
    const known = from === undefined ? -1 : paletteSlot(colour, from);
    const slot = known >= 0 ? known : automaticSlot(colour);
    return slot < 0 ? colour : colorForIndex(to, slot);
  });
  let changed = false;
  const traces = plot.traces.map((t, i) => {
    const color = colours[i];
    // The same colour in another hex case is not a change.
    if (t.color === undefined || color === undefined || sameColour(color, t.color)) return t;
    changed = true;
    return { ...t, color };
  });
  return changed ? { ...plot, traces } : plot;
}

/**
 * `plot`, which follows the automatic palette and also draws curves in the
 * colours `recorded`, with a free colour (see {@link curveColours}) for each
 * curve in an automatic colour that a recorded one has. A record keeps only the
 * slot of such a colour, so this is what a plot read from one needs under
 * another theme. Unchanged (same object) when none clashes.
 */
export function withoutClashes<P extends PalettedPlot>(plot: P, recorded: readonly string[]): P {
  if (isPaletteId(plot.palette)) return plot;
  const own = plot.traces.map(({ color }) => color);
  const free = own.map(
    (colour) =>
      colour !== undefined &&
      automaticSlot(colour) >= 0 &&
      recorded.some((other) => sameColour(colour, other))
  );
  if (!free.includes(true)) return plot;
  const stated = own.map((colour, i) => (free[i] ? undefined : colour));
  const colours = curveColours(stated, automaticPalette(), recorded);
  const traces = plot.traces.map((t, i) => (free[i] ? { ...t, color: colours[i] } : t));
  return { ...plot, traces };
}

/**
 * `plot` switched to palette `id` (undefined = automatic): the stored id is
 * normalised and every curve still at a colour of the old palette is
 * recoloured by slot, or beside curves in the colours `recorded` as
 * `movedColours` says. Unchanged (same object) when the palette does not change.
 */
export function withPalette<P extends PalettedPlot>(
  plot: P,
  id: string | undefined,
  recorded: readonly string[] = []
): P {
  const next = storedPaletteId(id);
  const from = paletteOf(plot);
  const to = paletteOf({ palette: next });
  if (from.id === to.id && plot.palette === next) return plot;
  const own = plot.traces.map(({ color }) => color);
  const colours = movedColours(own, from, to, recorded, (c) => recolourBySlot(c, from, to));
  const out: P = {
    ...plot,
    traces: plot.traces.map((t, i) => (t.color === undefined ? t : { ...t, color: colours[i] })),
  };
  if (next === undefined) delete out.palette;
  else out.palette = next;
  return out;
}
