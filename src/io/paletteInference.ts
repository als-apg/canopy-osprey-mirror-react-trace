// The palette a saved `.trc.json` plot opens with when it states none:
// the one its curve colours imply. Files written before palettes were per
// plot carry curve colours from whatever palette the user had picked; the
// first of DEFAULT, then the rest in `PALETTES` order, that contains every
// curve colour is taken to be it. Colours that are all automatic ones (the
// built-in default's, or the host theme's in either mode) imply no palette:
// the plot follows the automatic one. Reads the host's series colours
// (through palettes.ts) and nothing else; no side effects.

import {
  DEFAULT_PALETTE_ID,
  PALETTES,
  automaticSlot,
  colorForIndex,
  isPaletteId,
  paletteOf,
  paletteSlot,
  storedPaletteId,
  withAutomaticColours,
} from '../palettes';
import type { Plot } from '../types';

/**
 * The id of the first palette (DEFAULT first, then `PALETTES` order) that
 * contains every colour in `colours` (case-insensitive); undefined when none
 * does. No colours imply the default.
 */
export function inferPaletteId(colours: readonly string[]): string | undefined {
  const ordered = [
    ...PALETTES.filter((p) => p.id === DEFAULT_PALETTE_ID),
    ...PALETTES.filter((p) => p.id !== DEFAULT_PALETTE_ID),
  ];
  return ordered.find((p) => colours.every((c) => paletteSlot(c, p) >= 0))?.id;
}

/**
 * The palette a file that states none opens in, from its curve colours:
 * undefined (automatic) when every colour is an automatic one or no palette
 * holds them all, else the palette they imply. The default is never implied
 * as a stated palette: only a file that states it pins the built-in colours.
 */
function impliedPaletteId(colours: readonly string[]): string | undefined {
  if (colours.every((c) => automaticSlot(c) >= 0)) return undefined;
  const inferred = inferPaletteId(colours);
  return inferred === DEFAULT_PALETTE_ID ? undefined : inferred;
}

/**
 * `plot` as a `.trc.json` file opens it: in the palette the file states when
 * it names a known palette (the default included), else the one its curve
 * colours imply, else the automatic one. A curve the file gives no colour
 * (an automatic colour saved under a host theme) takes its palette's colour
 * for its index, and under the automatic palette every automatic colour is
 * brought to the palette in force, by slot. Any other colour is kept as
 * written. Unchanged (same object) when nothing of that applies.
 */
export function withFilePalette(plot: Plot): Plot {
  const stated = isPaletteId(plot.palette) ? plot.palette : undefined;
  const colours = plot.traces.flatMap((t) => (t.color === undefined ? [] : [t.color]));
  const palette = storedPaletteId(stated ?? impliedPaletteId(colours));
  let out = plot;
  if (palette !== plot.palette) {
    out = { ...plot };
    if (palette === undefined) delete out.palette;
    else out.palette = palette;
  }
  if (out.traces.some((t) => t.color === undefined)) {
    const own = paletteOf(out);
    out = {
      ...out,
      traces: out.traces.map((t, i) =>
        t.color === undefined ? { ...t, color: colorForIndex(own, i) } : t
      ),
    };
  }
  return withAutomaticColours(out);
}
