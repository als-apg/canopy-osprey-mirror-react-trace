// Y colours: one function builds the PV -> colour map that the plot and the
// statistics rows (Strips, Readout, Distribution) all draw with. A Y's colour
// is its pinned `colors` record, else `autoYColor(position in state.ys)` — the
// position in the state, never in a table frame's columns, so a Y the server
// refuses (absent from the frame) never recolours a neighbour.
//
// Beside recorded sets an automatic colour skips those of other channels, so
// that two channels on one plot are told apart. The live Y of a recorded
// channel can have its colour: a filled mark and a solid line beside a hollow
// mark and a dashed line.

import type { RecordedCurve } from '../../record/recordedCurves';
import { autoYColor, Y_COLORS } from '../shared/colors';
import type { CorrelationLook } from './plotOption';
import type { CorrelationState } from './query';

/** The automatic colour of the Y at `index`: from its own place on, the first one not `taken`. */
function freeColor(index: number, taken: ReadonlySet<string>): string {
  const colors = Y_COLORS.map((_, k) => autoYColor(index + k));
  return colors.find((color) => !taken.has(color.toLowerCase())) ?? colors[0];
}

/**
 * Every Y PV's colour, in `state.ys` order: its pinned colour, else its
 * automatic one, beside the sets of `recorded` that are drawn.
 */
export function yColorMap(
  state: Pick<CorrelationState, 'ys' | 'colors'>,
  recorded: readonly RecordedCurve[] = []
): Map<string, string> {
  const drawn = recorded.flatMap(({ channel, look }) => {
    const { color, hidden } = look as CorrelationLook;
    return color === undefined || hidden === true ? [] : [{ channel, color: color.toLowerCase() }];
  });
  const map = new Map<string, string>();
  const automatic = (pv: string, i: number): string => {
    if (drawn.length === 0) return autoYColor(i);
    const others = drawn.filter(({ channel }) => channel !== pv).map(({ color }) => color);
    return freeColor(i, new Set([...others, ...[...map.values()].map((c) => c.toLowerCase())]));
  };
  state.ys.forEach((pv, i) => {
    if (map.has(pv)) return;
    const pinned = Object.prototype.hasOwnProperty.call(state.colors, pv)
      ? state.colors[pv]
      : undefined;
    map.set(pv, pinned ?? automatic(pv, i));
  });
  return map;
}
