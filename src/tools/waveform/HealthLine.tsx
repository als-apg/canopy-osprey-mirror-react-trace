// The Waveform canvas health line: one line on the
// canvas for the Hare connection status, on Correlation's pattern. Per-PV
// status (disconnected, empty, refused, length mismatch) stays on the Outline
// rows; this line says whether the page's live data path is up, plus an
// optional page-wide notice (a history trimmed by the memory budget).
//
// The page connects when it first listens to a channel (hostCurves.ts:
// `withHostCurves`). Until then the status is `idle` and there is no
// connection to report: the line shows the notice alone, and nothing without
// one.

import type { HareConnectionStatus } from '@slaclab/canopy-client';

const HEALTH_TEXT: Readonly<Record<Exclude<HareConnectionStatus, 'idle'>, string>> = {
  connecting: 'Connecting to live data…',
  connected: 'Live data connected',
  disconnected: 'Live data connection lost — reconnecting…',
};

/** The line's text for a Hare connection status; null while the page has no connection. */
function healthText(status: HareConnectionStatus): string | null {
  return status === 'idle' ? null : HEALTH_TEXT[status];
}

export interface WaveformHealthLineProps {
  status: HareConnectionStatus;
  /** Shown after the connection text; null or absent for none. */
  notice?: string | null;
}

export function WaveformHealthLine({ status, notice }: WaveformHealthLineProps) {
  const parts = [healthText(status), notice].filter((part) => !!part);
  if (parts.length === 0) return null;
  return (
    <p
      className="waveform-health"
      data-kind={status}
      role="status"
      aria-label="Health"
      data-testid="waveform-health"
    >
      {parts.join(' · ')}
    </p>
  );
}
