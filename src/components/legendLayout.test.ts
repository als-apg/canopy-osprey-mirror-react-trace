// The rows of the legend below the plot and what they add to the grid's
// bottom inset. An entry is its text and 32 px of icon and gaps; 8 px lie
// between entries and between rows; a row is 14 px tall; the box has 5 px of
// padding around. A 400 px chart leaves entries 390 px.
import { describe, expect, it } from 'vitest';
import {
  LEGEND_MAX_SHARE,
  LEGEND_ROW_PITCH,
  ONE_ROW_LEGEND,
  legendExtraInset,
  legendHeight,
  legendLayout,
  legendRowCount,
  legendRowWidth,
  legendTextWidths,
} from './legendLayout';

/** The texts of `n` entries `entryWidth` px wide each. */
const entries = (n: number, entryWidth = 100): number[] => Array<number>(n).fill(entryWidth - 32);

describe('legendRowCount', () => {
  it('is one row for no entries and for a chart that is not laid out', () => {
    expect(legendRowCount([], 400)).toBe(1);
    expect(legendRowCount(entries(50), 0)).toBe(1);
  });

  it('keeps entries that fit on one row', () => {
    // Three entries of 100 px and two gaps: 316 of 390 px.
    expect(legendRowCount(entries(3), 400)).toBe(1);
  });

  it('wraps at the entry that would end past the inner width, not at its gap', () => {
    // Two entries of 191 px and one gap are exactly 390 px: they fit.
    expect(legendRowCount(entries(2, 191), 400)).toBe(1);
    // One pixel more does not.
    expect(legendRowCount([191 - 32, 192 - 32], 400)).toBe(2);
  });

  it('starts a row at each entry that does not fit', () => {
    // 100 px entries, 108 px a step: three to a row of 390 px.
    expect(legendRowCount(entries(4), 400)).toBe(2);
    expect(legendRowCount(entries(6), 400)).toBe(2);
    expect(legendRowCount(entries(7), 400)).toBe(3);
    expect(legendRowCount(entries(10), 400)).toBe(4);
  });

  it('gives an entry wider than the chart one row of its own', () => {
    expect(legendRowCount([900], 400)).toBe(1);
    expect(legendRowCount([900, 900, 50], 400)).toBe(3);
  });

  it('wraps onto more rows as the chart narrows', () => {
    const widths = entries(10, 140);
    const rows = [1600, 1400, 800, 590, 300, 280].map((w) => legendRowCount(widths, w));
    expect(rows).toEqual([1, 2, 2, 4, 5, 10]);
  });
});

describe('legendRowWidth', () => {
  it('is the entries side by side: 32 px of icon and gap each, 8 px between', () => {
    expect(legendRowWidth([])).toBe(0);
    expect(legendRowWidth([80])).toBe(112);
    expect(legendRowWidth([80, 80])).toBe(232);
  });

  it('is the least inner width that keeps the entries on one row', () => {
    const widths = [80, 40, 61.5];
    const width = legendRowWidth(widths);
    expect(legendRowCount(widths, width + 10)).toBe(1);
    expect(legendRowCount(widths, width + 10 - 1)).toBe(2);
  });
});

describe('the inset as a function of rows', () => {
  it('adds nothing for one row, so a legend that fits keeps the inset it had', () => {
    expect(legendExtraInset(1)).toBe(0);
    expect(ONE_ROW_LEGEND.extraInset).toBe(0);
  });

  it('adds one row and its gap for each further row', () => {
    expect(LEGEND_ROW_PITCH).toBe(22);
    expect([2, 3, 5].map(legendExtraInset)).toEqual([22, 44, 88]);
  });

  it("grows by exactly what the legend's box grows by", () => {
    expect(legendHeight(1)).toBe(24);
    for (const rows of [2, 3, 4, 5, 9]) {
      expect(legendHeight(rows) - legendHeight(1)).toBe(legendExtraInset(rows));
    }
  });
});

describe('legendLayout', () => {
  it('is the one-row layout when the entries fit', () => {
    expect(legendLayout(entries(3), 400, 300)).toBe(ONE_ROW_LEGEND);
  });

  it('wraps and deepens the inset by the further rows', () => {
    expect(legendLayout(entries(10), 400, 600)).toEqual({
      rows: 4,
      scroll: false,
      extraInset: 66,
    });
  });

  it('scrolls on one row when the rows would take more than their share of the chart', () => {
    // Four rows are 90 px.
    const height = 90 / LEGEND_MAX_SHARE;
    expect(legendLayout(entries(10), 400, Math.ceil(height)).scroll).toBe(false);
    expect(legendLayout(entries(10), 400, Math.floor(height) - 1)).toEqual({
      rows: 1,
      scroll: true,
      extraInset: 0,
    });
  });

  it('caps nothing while the height is not known', () => {
    expect(legendLayout(entries(40), 400, 0)).toMatchObject({ rows: 14, scroll: false });
  });
});

describe('legendTextWidths', () => {
  it('measures each text at the legend size in the chart family', () => {
    const fonts: string[] = [];
    const widths = legendTextWidths(['ab', 'abcd'], 'IBM Plex Sans', (text, font) => {
      fonts.push(font);
      return text.length * 6;
    });
    expect(widths).toEqual([12, 24]);
    expect(fonts).toEqual(['11px IBM Plex Sans', '11px IBM Plex Sans']);
  });

  it("measures in ECharts' default family until the chart family has loaded", () => {
    const fonts: string[] = [];
    legendTextWidths(['a'], undefined, (_, font) => (fonts.push(font), 1));
    expect(fonts).toEqual(['11px sans-serif']);
  });

  it('measures at another size when given one', () => {
    const fonts: string[] = [];
    legendTextWidths(['a'], 'IBM Plex Sans', (_, font) => (fonts.push(font), 1), 12);
    expect(fonts).toEqual(['12px IBM Plex Sans']);
  });

  it('is null where text cannot be measured', () => {
    expect(legendTextWidths(['a', 'b'], undefined, () => null)).toBeNull();
  });
});
