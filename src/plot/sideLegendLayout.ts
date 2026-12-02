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
