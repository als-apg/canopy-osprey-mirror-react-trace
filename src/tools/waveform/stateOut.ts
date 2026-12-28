// The Waveform tool's state, reported back to the embedding host (the CANOPY
// workspace), through the context tools' publisher (../shared/publishQuery.ts).
//
// When the operator changes the state, the tool waits for the edits to
// settle, then writes the new query into its own URL (in place, page keys
// kept, so a tile reload reopens it) and posts
// `{type:'canopy:trace-query', query}` to the host. The opening state is
// never posted: the host already holds it.
//
// What is reported is what `serializeWaveformQuery` writes (with the
// `waveformLinkQuery` marker while this site's new views differ from the
// baseline), so a
// snapshot reference never leaves the page and Δ against a snapshot is
// not written: taking, dropping or restyling a snapshot changes no
// query and posts nothing.
//
// A page opened from a record reports its complete state instead
// (`serializeWaveformRecordQuery`), and the hook returns the report: the page
// shows what a reload will lose.
//
// Only while embedded: a standalone page leaves its URL alone.
//
// Drawings: the query comes from `serializeWaveformQueryWithShed`, with
// the bytes of the page keys this page carries as the drawing steps' reserve,
// so a link carrying drawings still fits once those keys are prepended. What
// the link could not carry is published to the plot's shed store (when one is
// given) for the drawing status line.

import { useMemo } from 'react';
import type { Catalog } from '../../annotations/catalog/types';
import type { ShedStore } from '../../annotations/host/shedStore';
import { pageKeyReserve, type RecordReport, usePublishedQuery } from '../shared/publishQuery';
import {
  serializeWaveformQueryWithShed,
  serializeWaveformRecordQuery,
  type WaveformShedQuery,
  type WaveformState,
  type WaveformView,
} from './query';
import { waveformLinkQuery } from './defaults';

/** What a page opened from a record shows beside its state. */
export interface WaveformRecordPage {
  /** What the record holds: one object for the life of the page. */
  record: WaveformView;
  held: WaveformView['held'];
  drawingsHidden: boolean;
  /**
   * Whether the view holds anything else that no query states: a recorded
   * curve, or a page setting without a key that is off its default.
   */
  unstated: boolean;
}

export interface WaveformStateOutOptions {
  /** The plot's drawing catalog; default WAVEFORM_CATALOG. */
  catalog?: Catalog;
  /** Where what the link could not carry is published. */
  shed?: ShedStore;
  /** Given once the record of a page opened from one is shown. */
  opened?: WaveformRecordPage;
}

/** The report of a page opened from a record: also the tool's answer to the open request. */
export function waveformRecordReport(
  state: WaveformState,
  { record, held, drawingsHidden, unstated }: WaveformRecordPage,
  catalog?: Catalog
): WaveformShedQuery & RecordReport {
  const { linkable, ...out } = serializeWaveformRecordQuery(
    { state, held, drawingsHidden },
    record,
    { catalog, reserve: pageKeyReserve() }
  );
  return { ...out, linkable: linkable && !unstated, live: state.pvs.length > 0 };
}

// Report the state to the host 500 ms after it last changed. The comparison
// is on the serialized query, so an edit that does not change it posts nothing.
// Returns the report of a page opened from a record, null on any other page.
export function useWaveformStateOut(
  state: WaveformState,
  opts: WaveformStateOutOptions = {}
): RecordReport | null {
  const { catalog, shed, opened } = opts;
  const { record, held = null, drawingsHidden = false, unstated = false } = opened ?? {};
  // Serialized once per state object, so a shedding warning is not repeated per render.
  const report = useMemo(
    () =>
      record === undefined
        ? null
        : waveformRecordReport(state, { record, held, drawingsHidden, unstated }, catalog),
    [state, record, held, drawingsHidden, unstated, catalog]
  );
  const out = useMemo(() => {
    if (report !== null) return report;
    const link = serializeWaveformQueryWithShed(state, { catalog, reserve: pageKeyReserve() });
    return { query: waveformLinkQuery(link.query), shed: link.shed };
  }, [report, state, catalog]);
  usePublishedQuery(out.query, out.shed, shed, report?.live);
  return report;
}
