// Where the drawing rail sits on a plot: its left inset and the x of its
// right edge, in wrapper px, and how its buttons are split into columns when
// the plot is too short for one. The rail floats over the plot's left gutter
// and never leaves the plot's box, so a plot widens that gutter by what the
// rail covers (Trace: components/plotOption `plotLayout`; Waveform:
// tools/waveform/plotOption `waveformGridLeft`).

/** The rail's left inset from the plot's left edge, and its least distance from the top and bottom edges. */
export const RAIL_LEFT = 2;
/** The rail's border, on every side (DrawingRail's styles). */
const RAIL_BORDER = 1;
/** The space inside the border, on every side. */
const RAIL_PADDING = 2;
/** A button's width and height. */
export const RAIL_BUTTON = 24;
/** Between two neighbours in a column, and between two columns. */
export const RAIL_GAP = 2;
/** A separator's height: its 1 px rule and 2 px above and below. */
export const RAIL_SEPARATOR = 5;

/**
 * The x of the rail's right edge with `columns` columns of buttons: the inset,
 * then its border, its padding, the columns with the gap between them, its
 * padding and its border.
 */
export function railRight(columns = 1): number {
  const n = Math.max(1, Math.floor(columns));
  const inner = n * RAIL_BUTTON + (n - 1) * RAIL_GAP;
  return RAIL_LEFT + RAIL_BORDER + RAIL_PADDING + inner + RAIL_PADDING + RAIL_BORDER;
}

/** The x of the right edge of a rail of one column. */
export const RAIL_RIGHT = railRight(1);

/** One entry of the rail, top to bottom: a button, or the separator between two groups. */
export type RailEntry = 'button' | 'separator';

/** The columns of `entries` (as indices) when no column may be taller than `room` px. */
function fill(entries: readonly RailEntry[], room: number): number[][] {
  const columns: number[][] = [[]];
  let used = 0;
  // A separator is placed with the button after it, so no column starts or
  // ends with one.
  let separator: number | null = null;
  entries.forEach((entry, i) => {
    if (entry === 'separator') {
      separator = i;
      return;
    }
    let column = columns[columns.length - 1];
    const first = column.length === 0;
    const lead = first || separator === null ? 0 : RAIL_SEPARATOR + RAIL_GAP;
    const height = (first ? 0 : RAIL_GAP) + lead + RAIL_BUTTON;
    if (!first && used + height > room) {
      column = [i];
      columns.push(column);
      used = RAIL_BUTTON;
    } else {
      if (lead > 0 && separator !== null) column.push(separator);
      column.push(i);
      used += height;
    }
    separator = null;
  });
  return columns;
}

/**
 * The rail's columns in a plot `available` px high: each column lists the
 * indices of its `entries`, top to bottom. One column while the plot has room
 * for it, or is not measured (0). In a shorter plot the entries wrap onto as
 * few columns as fit between the top and bottom insets, about equally tall; a
 * separator at a column break is dropped. A plot too short for one button
 * still gets one button per column.
 */
export function railColumns(entries: readonly RailEntry[], available: number): number[][] {
  if (!(available > 0)) return fill(entries, Number.POSITIVE_INFINITY);
  const room = available - 2 * (RAIL_LEFT + RAIL_BORDER + RAIL_PADDING);
  const wrapped = fill(entries, room);
  if (wrapped.length === 1) return wrapped;
  // The same number of columns, at the least height that still gives it.
  let low = RAIL_BUTTON;
  let high = Math.max(low, Math.floor(room));
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (fill(entries, mid).length <= wrapped.length) high = mid;
    else low = mid + 1;
  }
  const balanced = fill(entries, low);
  return balanced.length === wrapped.length ? balanced : wrapped;
}
