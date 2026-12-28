// The Waveform tool's app entry (waveform.html), the third page beside
// Trace's index.html and correlation.html in the same build. It opens with the
// state its URL query carries (query.ts) and, while embedded, reports state
// changes back to the host (stateOut.ts) over Trace's bridge, and draws the
// curves the host posts to it (hostCurves.ts). The host can also capture the
// view for a record and open the page with one (record/messages.ts).

import '../../bootstrap';
// Before `startPage`: the host may send its record as soon as the page is ready.
import '../../record/messages';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HarePVService } from '@slaclab/canopy-client';
import { CanopyProvider } from '@slaclab/canopy-react';
import { canopyConnection } from '../../api/connection';
import { WaveformApp } from './App';
import { hareServiceOptions } from '../shared/canopyServices';
import { HostCurveSource, installHostFrames, withHostCurves } from './hostCurves';
import { startPage } from '../../site/load';

// The page's one Hare service, made once (outside React so StrictMode's
// double mount does not open a second socket). It is not connected here:
// `withHostCurves` connects it when the page first listens to a channel, so a
// page whose curves all come from the host (`host:<id>`) opens no connection.
const hare = new HarePVService(hareServiceOptions());

// The curves the embedding page supplies itself: heard from the first message
// on, so a frame the host posts before the first render is kept.
const hostCurves = new HostCurveSource();
installHostFrames(hostCurves);
const service = withHostCurves(hare, hostCurves);

// The site defaults first (src/site), so the first render opens with them.
void startPage(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CanopyProvider connection={canopyConnection}>
        <WaveformApp hare={service} />
      </CanopyProvider>
    </StrictMode>
  )
);
