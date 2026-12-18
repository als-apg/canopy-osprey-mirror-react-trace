// The drawing rail's metrics: its right edge by column count, and the columns
// its entries wrap onto in a plot too short for one.
import { describe, expect, it } from 'vitest';
import {
  RAIL_BUTTON,
  RAIL_GAP,
  RAIL_LEFT,
  RAIL_RIGHT,
  RAIL_SEPARATOR,
  railColumns,
  railRight,
  type RailEntry,
} from './railMetrics';

/** The built-in rail: groups of 3, 2, 2, 2, 2 and 1 buttons, a separator between groups. */
const ENTRIES: RailEntry[] = [3, 2, 2, 2, 2, 1].flatMap((n, i) => [
  ...(i > 0 ? (['separator'] as const) : []),
  ...Array.from({ length: n }, () => 'button' as const),
]);

/** The rail's border and padding, top and bottom. */
const CHROME = 2 * (1 + 2);

/** The height of one column of `entries`, the gaps between its entries included. */
function columnHeight(column: readonly number[]): number {
  const sizes = column.map((i) => (ENTRIES[i] === 'button' ? RAIL_BUTTON : RAIL_SEPARATOR));
  return sizes.reduce((sum, size) => sum + size, 0) + (column.length - 1) * RAIL_GAP;
}

const ONE_COLUMN = columnHeight(ENTRIES.map((_, i) => i)) + CHROME + 2 * RAIL_LEFT;

describe('railRight', () => {
  it('is the edge of one column of buttons, and 26 px further per extra column', () => {
    expect(railRight()).toBe(32);
    expect(RAIL_RIGHT).toBe(32);
    expect(railRight(2)).toBe(58);
    expect(railRight(3)).toBe(84);
    expect(railRight(0)).toBe(32);
  });
});

describe('railColumns', () => {
  it('is one column in a plot that is not measured', () => {
    expect(railColumns(ENTRIES, 0)).toEqual([ENTRIES.map((_, i) => i)]);
  });

  it('is one column while the plot has room for it between its insets', () => {
    expect(railColumns(ENTRIES, ONE_COLUMN)).toHaveLength(1);
    expect(railColumns(ENTRIES, 2000)).toHaveLength(1);
    expect(railColumns(ENTRIES, ONE_COLUMN - 1)).toHaveLength(2);
  });

  it.each([ONE_COLUMN - 1, 300, 260, 200, 150, 100, 60, 34])(
    'in a plot %i px high no column is taller than the plot, and no button is lost',
    (available) => {
      const columns = railColumns(ENTRIES, available);
      for (const column of columns) {
        expect(columnHeight(column) + CHROME + 2 * RAIL_LEFT).toBeLessThanOrEqual(available);
        expect(ENTRIES[column[0]]).toBe('button');
        expect(ENTRIES[column[column.length - 1]]).toBe('button');
      }
      const buttons = columns.flat().filter((i) => ENTRIES[i] === 'button');
      expect(buttons).toEqual(ENTRIES.flatMap((e, i) => (e === 'button' ? [i] : [])));
    }
  );

  it('uses as few columns as fit, about equally tall', () => {
    const columns = railColumns(ENTRIES, 260);
    expect(columns).toHaveLength(2);
    const [a, b] = columns.map(columnHeight);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(RAIL_BUTTON + RAIL_SEPARATOR + 2 * RAIL_GAP);
  });

  it('gives a plot too short for one button a column per button', () => {
    const columns = railColumns(ENTRIES, 10);
    expect(columns).toHaveLength(12);
    expect(columns.every((column) => column.length === 1)).toBe(true);
  });
});
