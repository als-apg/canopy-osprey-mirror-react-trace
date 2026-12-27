// Waveform's settings in a record: the whole state as it is, however long, so
// that opening the record gives back every setting, drawing, note and metric.
// A snapshot reference is stated by its time, its window and its style; its
// values are in the record's curves. `docs/waveform.md` has the state's fields.

import type { WaveformSnapshot, WaveformState } from '../query';

/** Counts up when a page with the previous settings can no longer be opened as it is. */
export const WAVEFORM_SETTINGS_VERSION = 1;

type SettingsReference =
  | Exclude<WaveformState['reference'], WaveformSnapshot>
  | Omit<WaveformSnapshot, 'frames' | 'spread'>;

export interface WaveformSettings extends Omit<WaveformState, 'reference'> {
  reference: SettingsReference;
  /** Whether the drawings are hidden on the plot (Hide all). */
  drawingsHidden: boolean;
}

function referenceSettings(reference: WaveformState['reference']): SettingsReference {
  if (reference?.kind !== 'snapshot') return reference;
  const { kind, time, style, rolling } = reference;
  return {
    kind,
    time,
    ...(style !== undefined ? { style } : {}),
    ...(rolling !== undefined ? { rolling } : {}),
  };
}

export function waveformSettings(state: WaveformState, drawingsHidden: boolean): WaveformSettings {
  return { ...state, reference: referenceSettings(state.reference), drawingsHidden };
}
