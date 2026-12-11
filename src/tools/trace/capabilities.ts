// Trace's one capability record, computed once per tool and read by schemas
// and canvas actions, so no schema calls `isEmbedded()`.
//
// - `elog`: Canopy's e-log config says enabled (`useElogConfig`); while it is
//   still loading, or failed, Post to e-log is hidden. Standalone and embedded
//   alike: whether e-log is available is Canopy's config, not the embedding.
// - `configStore`: the build has Magpie's config store (`configStoreEnabled`,
//   VITE_CANOPY_CONFIG_STORE); without it the Config store action is hidden.
//
// Formulas need no flag: formula REST calls resolve against the Canopy base
// (`canopyConnection`), and embedded the host relays the Formula Engine's
// validate and evaluate POSTs, so standalone and embedded alike validate and
// draw formula curves.

import { useMemo } from 'react';
import { useElogConfig } from '../../hooks/useElogConfig';
import { configStoreEnabled } from '../../api/configStore';
import type { Capabilities } from '../../workbench/types';

export interface TraceCapabilities extends Capabilities {
  elog: boolean;
  configStore: boolean;
}

/** The record from its inputs; pure, so tests and non-React callers can build it. `configStore` defaults to on. */
export function traceCapabilities(inputs: {
  elog: boolean;
  configStore?: boolean;
}): TraceCapabilities {
  return { elog: inputs.elog, configStore: inputs.configStore ?? true };
}

/** The record for the mounted Trace tool; its identity changes only when the e-log config resolves. */
export function useTraceCapabilities(): TraceCapabilities {
  const elog = useElogConfig()?.enabled ?? false;
  return useMemo(() => traceCapabilities({ elog, configStore: configStoreEnabled() }), [elog]);
}
