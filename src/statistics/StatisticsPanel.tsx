// The statistics panel every tool docks under its chart: the
// readout table, the distribution block (when the tool's Show
// distribution is on) and the strip charts, in one "Statistics" region.
// The curves a page has from a record are in a table of their own, where each
// number says what it was computed from. Rendered only while the tool's Show
// statistics is on and something is drawn; the chart above flexes to the
// remainder (statistics.css `stats-canvas`).

import { useMemo } from 'react';
import type { ChartTheme } from '@slaclab/canopy-charts';
import type { ToolRecordBasis } from '../record/types';
import { panelHasContent, shownRows, type MetricTable, type StatFrame } from './evaluate';
import { Distribution } from './Distribution';
import type { Metric, MetricCatalog } from './model';
import { Readout } from './Readout';
import { Strips } from './Strips';
import type { StripHistory } from './history';
import './statistics.css';

/** A recorded curve's row: one cell per metric that is on, the same metrics in every row. */
export interface RecordedRow {
  /** The curve's id in the record. */
  curve: string;
  label: string;
  color: string;
  cells: readonly { metric: string; text: string; basis: ToolRecordBasis }[];
}

export interface StatisticsPanelProps {
  /** The tool's Show statistics toggle. */
  show: boolean;
  catalog: MetricCatalog;
  metrics: readonly Metric[];
  table: MetricTable;
  strips: StripHistory;
  unitOf: (rowId: string, unit: string) => string;
  rowHeading?: string;
  chartTheme?: ChartTheme;
  /** The tool's Show distribution toggle; the block reads `frame`. */
  distribution?: boolean;
  frame?: StatFrame | null;
  /** The curves of a page opened from a record. */
  recorded?: readonly RecordedRow[];
}

const BASIS_TEXT = { capture: 'from the capture', kept: 'from kept points' } as const;

/** The numbers of the recorded curves, each with what it was computed from. */
function RecordedReadout({ rows }: { rows: readonly RecordedRow[] }) {
  return (
    <section
      className="stats-readout"
      aria-label="Statistics of recorded curves"
      data-testid="recorded-statistics"
    >
      <table>
        <thead>
          <tr>
            <th scope="col">Recorded curve</th>
            {rows[0].cells.map(({ metric }, k) => (
              <th key={k} scope="col">
                {metric}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ curve, label, color, cells }) => (
            <tr key={curve}>
              <th scope="row">
                <span className="stats-readout__swatch" style={{ color }} aria-hidden="true">
                  ●{' '}
                </span>
                {label}
              </th>
              {cells.map(({ text, basis }, k) => (
                <td key={k} data-basis={basis}>
                  {text}{' '}
                  <span style={{ display: 'block', color: 'var(--cds-text-secondary)' }}>
                    {BASIS_TEXT[basis]}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const NO_RECORDED: readonly RecordedRow[] = [];

export function StatisticsPanel({
  show,
  catalog,
  metrics,
  table,
  strips,
  unitOf,
  rowHeading,
  chartTheme,
  distribution = false,
  frame = null,
  recorded = NO_RECORDED,
}: StatisticsPanelProps) {
  const rows = useMemo(
    () => shownRows(table).map(({ id, label, color }) => ({ id, label, color })),
    [table]
  );
  const distributionShown = distribution && frame !== null && frame.rows.length > 0;
  const recordedShown = recorded.length > 0 && recorded[0].cells.length > 0;
  if (!show) return null;
  if (!panelHasContent(metrics, table) && !distributionShown && !recordedShown) return null;
  const valueUnitOf = (rowId: string) => unitOf(rowId, 'y');
  return (
    <section className="stats-panel" aria-label="Statistics" data-testid="stats-panel">
      <Readout table={table} metrics={metrics} unitOf={unitOf} rowHeading={rowHeading} />
      {recordedShown && <RecordedReadout rows={recorded} />}
      {distributionShown && (
        <Distribution frame={frame} unitOf={valueUnitOf} chartTheme={chartTheme} />
      )}
      <Strips
        catalog={catalog}
        history={strips}
        rows={rows}
        metrics={metrics}
        chartTheme={chartTheme}
      />
    </section>
  );
}
