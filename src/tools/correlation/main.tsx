// The correlation plot's app entry (correlation.html), a second page beside
// Trace's index.html in the same build. It opens with the state its URL query
// carries (query.ts) and, while embedded, reports state changes back to the
// host (stateOut.ts). The bridge is Trace's: same `canopy:trace-*` messages.
// The host can also capture the view for a record and open the page with one
// (record/messages.ts).

import '../../bootstrap';
// Before `startPage`: the host may send its record as soon as the page is ready.
import '../../record/messages';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HarePVService } from '@slaclab/canopy-client';
import { CanopyProvider } from '@slaclab/canopy-react';
import { canopyConnection } from '../../api/connection';
import { CorrelationApp } from './App';
import { hareOnUse } from './record/open';
import { hareServiceOptions } from '../shared/canopyServices';
import { startPage } from '../../site/load';

// The instance's one Hare connection, once per page (outside React so
// StrictMode's double mount does not open a second socket). It is opened when
// the page first listens to a channel, so a recorded view opens none.
const hare = hareOnUse(new HarePVService(hareServiceOptions()));

// The site defaults first (src/site), so the first render opens with them.
void startPage(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CanopyProvider connection={canopyConnection}>
        <CorrelationApp hare={hare} />
      </CanopyProvider>
    </StrictMode>
  )
);
