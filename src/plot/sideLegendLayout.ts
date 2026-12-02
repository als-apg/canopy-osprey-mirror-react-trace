// Where the side legend (SideLegend.tsx) goes: beside the plot, or below it
// in a narrow panel.

/** The table's width beside the plot, in CSS pixels. */
export const SIDE_LEGEND_WIDTH = 300;
/** A panel narrower than this stacks the table below the plot. */
export const SIDE_LEGEND_STACK_BELOW = 720;

/**
 * Whether the table goes below the plot: the measured panel is narrower than
 * `SIDE_LEGEND_STACK_BELOW`. A panel not measured yet (0) keeps it beside.
 */
export function sideLegendStacks(panelWidth: number): boolean {
  return panelWidth > 0 && panelWidth < SIDE_LEGEND_STACK_BELOW;
}

/**
 * A stacked table this wide or wider gives each row one line: swatch, name,
 * description, value and range. The value and the range then have the room
 * they have on the second line beside the plot (300 px less the swatch column
 * and the cell padding), and the name keeps about 180 px, room for a PV name
 * of some 25 characters. Narrower, a row keeps its two lines.
 */
export const SIDE_LEGEND_ONE_LINE_MIN = 480;

/** Whether a stacked table in a panel `panelWidth` px wide gives each row one line. */
export function sideLegendOneLine(panelWidth: number): boolean {
  return sideLegendStacks(panelWidth) && panelWidth >= SIDE_LEGEND_ONE_LINE_MIN;
}
