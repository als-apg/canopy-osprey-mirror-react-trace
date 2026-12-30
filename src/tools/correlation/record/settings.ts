// Correlation's settings in a record: the whole state as it is, however long,
// so that opening the record gives back every setting, drawing, note and
// metric. A zoom is in the axis scales. The lookback stays a span: the period
// the points cover is in the record's curves.

import type { CorrelationState } from '../query';

/** Counts up when a page with the previous settings can no longer be opened as it is. */
export const CORRELATION_SETTINGS_VERSION = 1;

export interface CorrelationSettings extends CorrelationState {
  /** Whether the drawings are hidden on the plot (Hide all). */
  drawingsHidden: boolean;
  /**
   * The Clear cut: rows up to this time, in ns since 1970 as the table states
   * it (`tsNs`), were cleared. Null without one.
   */
  cut: number | null;
}

export function correlationSettings(
  state: CorrelationState,
  drawingsHidden: boolean,
  cut: number | null
): CorrelationSettings {
  return { ...state, drawingsHidden, cut };
}
