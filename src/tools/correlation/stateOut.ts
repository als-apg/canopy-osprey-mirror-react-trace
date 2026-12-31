// The correlation plot's state, reported back to the embedding host (the
// CANOPY workspace) through the context tools' publisher
// (../shared/publishQuery.ts).
//
// When the operator changes a role (X, Y, density Y), the trigger, N, the
// lookback, the view, the Y layout or the statistics metrics (the metric list
// is part of the query), the plot waits for the edits to settle, then writes
// the new query into its own URL and posts `{type:'canopy:trace-query',
// query}` to the host.
//
// A page opened from a record reports its complete state instead
// (`serializeCorrelationRecordQuery`), and the hook returns the report: the
// page shows what a reload will lose.
//
// The drawings: the query is serialized with its shed counts, and the counts
// go to the plot's `ShedStore` (embedded or not) for the drawing status line.
// The drawing steps leave room for the page keys the publisher puts in front
// of the query, so the written URL reloads with the drawings the counts
// report.

import { useMemo } from 'react';
import type { Catalog } from '../../annotations/catalog/types';
import type { ShedStore } from '../../annotations/host/shedStore';
import { pageKeyReserve, type RecordReport, usePublishedQuery } from '../shared/publishQuery';
import {
  serializeCorrelationQueryWithShed,
  serializeCorrelationRecordQuery,
  type CorrelationRecord,
  type CorrelationSerialized,
  type CorrelationState,
} from './query';

/** What a page opened from a record shows beside its state. */
export interface CorrelationRecordPage {
  /** What the record holds: one object for the life of the page. */
  record: CorrelationRecord;
  drawingsHidden: boolean;
  /**
   * Whether the view holds anything else that no query states: a recorded set,
   * a cleared table, or a page setting without a key that is off its default.
   */
  unstated: boolean;
}

export interface CorrelationStateOutOptions {
  /** Receives the drawings' shed counts of every serialization. */
  shed?: ShedStore;
  /** The catalog the drawings are written against; default `CORRELATION_CATALOG`. */
  catalog?: Catalog;
  /** Given once the record of a page opened from one is shown. */
  opened?: CorrelationRecordPage;
}

/**
 * The report of a page opened from a record: also the tool's answer to the open
 * request. It is live while a Y collects, which takes an X.
 */
export function correlationRecordReport(
  state: CorrelationState,
  { record, drawingsHidden, unstated }: CorrelationRecordPage,
  catalog?: Catalog
): CorrelationSerialized & RecordReport {
  const { linkable, ...out } = serializeCorrelationRecordQuery({ state, drawingsHidden }, record, {
    catalog,
    reserve: pageKeyReserve(),
  });
  return { ...out, linkable: linkable && !unstated, live: state.x !== '' && state.ys.length > 0 };
}

// Report the state to the host 500 ms after it last changed. Returns the report
// of a page opened from a record, null on any other page.
export function useCorrelationStateOut(
  state: CorrelationState,
  opts: CorrelationStateOutOptions = {}
): RecordReport | null {
  const { shed, catalog, opened } = opts;
  const { record, drawingsHidden = false, unstated = false } = opened ?? {};
  // Serialized once per state object, so a warning is not repeated per render.
  const report = useMemo(
    () =>
      record === undefined
        ? null
        : correlationRecordReport(state, { record, drawingsHidden, unstated }, catalog),
    [state, record, drawingsHidden, unstated, catalog]
  );
  const out = useMemo(
    () =>
      report ?? serializeCorrelationQueryWithShed(state, { catalog, reserve: pageKeyReserve() }),
    [report, state, catalog]
  );
  usePublishedQuery(out.query, out.shed, shed, report?.live);
  return report;
}
