// The room the legend below the plot takes, so the grid can leave it.
//
// ECharts wraps a horizontal legend onto as many rows as its entries need at
// the chart's width, and lays the grid out without looking at it. A grid with
// a fixed bottom inset is right for one row only: every further row is drawn
// over the time axis, then over the curves. So the rows are laid out here, by
// ECharts' own rule (`layout.box`: an entry that would end past the legend's
// inner width starts a new row) on the entries' measured text, and the grid's
// bottom inset grows by one row per extra row.
//
// The rows are computed from the texts and the chart's size, not read back
// from the drawn legend: they are known before the first frame, a resize or a
// new live value gives the new rows in the same render, and the choice between
// a wrapped and a scrolling legend is made before either is drawn. Reading the
// drawn legend's box would take a second layout after every change of text,
// and a scrolling legend has no wrapped height to read.
//
// An entry's drawn box depends on its series' icon (a line's stroke reaches
// 1 px past the icon; an outlined symbol is 2 px taller than a filled one),
// so an entry is taken at its widest and a row at its tallest. The rows
// counted here are then never fewer than the rows drawn, and the room left is
// never less than the legend takes: where the two differ the legend has a few
// pixels to spare. (The rows cannot be forced on the chart instead: a legend's
// `data` takes row breaks, but ECharts drops all but the first as duplicate
// names.)
//
// The numbers are ECharts' legend defaults (LegendModel.defaultOption, v6),
// which the option does not override.

/** The legend's distance from the chart's bottom edge (`legend.bottom`, plotOption.ts). */
export const LEGEND_BOTTOM = 8;
/** The legend's text size (`legend.textStyle.fontSize`, plotOption.ts). */
export const LEGEND_FONT_SIZE = 11;
/** Space inside the legend's box, on every side. */
export const LEGEND_PADDING = 5;
/**
 * An entry without its text, at its widest: the 25 px icon, 1 px of a line
 * icon's stroke before it, the 5 px gap to the text, and 1 px for the
 * fractions of measured text.
 */
const ENTRY_CHROME = 32;
/** A row at its tallest: the icon's box, which no icon or 11 px text is taller than. */
const ROW_HEIGHT = 14;
/** Between two entries, and between two rows. */
const ITEM_GAP = 8;

/** What each row after the first adds to the legend's height: a row and the gap above it. */
export const LEGEND_ROW_PITCH = ROW_HEIGHT + ITEM_GAP;

/**
 * The share of the chart's height a wrapped legend may take. A taller one
 * becomes one row that pages (`type: 'scroll'`) and leaves the plot its room.
 */
export const LEGEND_MAX_SHARE = 0.35;

/** How the legend below the plot is laid out. */
export interface LegendLayout {
  /** The rows the legend is laid out on; 1 when it scrolls. */
  rows: number;
  /** The legend is one row with a pager instead of wrapped rows. */
  scroll: boolean;
  /** What the legend adds to the one-row bottom inset of the grid, in px. */
  extraInset: number;
}

/** One row: the layout of a legend that fits, that is off, or that is not measured. */
export const ONE_ROW_LEGEND: LegendLayout = { rows: 1, scroll: false, extraInset: 0 };

/**
 * The rows a legend of entries with texts `textWidths` px wide wraps onto in a
 * chart `chartWidth` px wide. An entry starts a new row when it would end past
 * the legend's inner width; an entry wider than a whole row still takes one
 * row. No entries, or a chart that is not laid out (0), is one row.
 */
export function legendRowCount(textWidths: readonly number[], chartWidth: number): number {
  if (!(chartWidth > 0)) return 1;
  const maxWidth = chartWidth - 2 * LEGEND_PADDING;
  let rows = 1;
  let x = 0;
  for (const textWidth of textWidths) {
    const width = ENTRY_CHROME + textWidth;
    if (x > 0 && x + width > maxWidth) {
      rows += 1;
      x = 0;
    }
    x += width + ITEM_GAP;
  }
  return rows;
}

/** The width of entries with texts `textWidths` px wide on one row, the gaps between them included. */
export function legendRowWidth(textWidths: readonly number[]): number {
  const entries = textWidths.reduce((sum, textWidth) => sum + ENTRY_CHROME + textWidth, 0);
  return entries + Math.max(0, textWidths.length - 1) * ITEM_GAP;
}

/** The height of the legend's box with `rows` rows, its padding included. */
export function legendHeight(rows: number): number {
  return 2 * LEGEND_PADDING + rows * ROW_HEIGHT + (rows - 1) * ITEM_GAP;
}

/** What `rows` rows add to the grid's one-row bottom inset: nothing for one, a row's pitch for each further. */
export function legendExtraInset(rows: number): number {
  return Math.max(0, rows - 1) * LEGEND_ROW_PITCH;
}

/**
 * The layout of the legend below a chart `width` x `height` px whose entries'
 * texts are `textWidths` px wide. The rows it wraps onto each add their pitch
 * to the grid's inset, so the legend's box always ends above the time axis.
 * Wrapped rows that would take more than `LEGEND_MAX_SHARE` of the chart's
 * height become one scrolling row instead. A height that is not known (0)
 * caps nothing.
 */
export function legendLayout(
  textWidths: readonly number[],
  width: number,
  height: number
): LegendLayout {
  const rows = legendRowCount(textWidths, width);
  if (rows === 1) return ONE_ROW_LEGEND;
  if (height > 0 && legendHeight(rows) > LEGEND_MAX_SHARE * height) {
    return { rows: 1, scroll: true, extraInset: 0 };
  }
  return { rows, scroll: false, extraInset: legendExtraInset(rows) };
}

/** Measures `text` in the CSS `font`, in px; null where there is no canvas to measure on. */
export type TextMeasurer = (text: string, font: string) => number | null;

let measureContext: CanvasRenderingContext2D | null | undefined;

/**
 * `text`'s width on a canvas, which is how ECharts measures what it draws.
 * Null without a 2D context (jsdom, a server).
 */
export const measureCanvasText: TextMeasurer = (text, font) => {
  if (measureContext === undefined) {
    try {
      measureContext =
        typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    } catch {
      measureContext = null;
    }
  }
  if (!measureContext) return null;
  measureContext.font = font;
  return measureContext.measureText(text).width;
};

/**
 * The widths of the legend's entry `texts` in the family the chart draws them
 * in (`fontFamily`, ECharts' own default until the host font has loaded) at
 * `fontSize` px. Null when they cannot be measured.
 */
export function legendTextWidths(
  texts: readonly string[],
  fontFamily: string | undefined,
  measure: TextMeasurer = measureCanvasText,
  fontSize: number = LEGEND_FONT_SIZE
): number[] | null {
  const font = `${fontSize}px ${fontFamily ?? 'sans-serif'}`;
  const widths: number[] = [];
  for (const text of texts) {
    const width = measure(text, font);
    if (width === null) return null;
    widths.push(width);
  }
  return widths;
}
