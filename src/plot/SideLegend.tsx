// The legend as a table beside (or below) the plot: one row per curve with its
// swatch, name, description, latest value and Y range. A row puts its curve in
// focus, by a click or by Enter/Space on its name.
//
// The table has a fixed width and a fixed layout, and its cells never wrap, so
// a value that changes length never resizes the chart next to it.
//
// No colour literals here: the colours come from the chart theme the plot
// already renders with, and each swatch from its curve.
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import { SIDE_LEGEND_WIDTH } from './sideLegendLayout';

export interface SideLegendRow {
  id: string;
  name: string;
  /** The curve's colour, for the swatch. */
  color: string;
  /** The latest value with its units; absent when there is none to show. */
  value?: string;
  /** The Y range: "min … max" of a fixed axis, "auto" of an auto-scaled one. */
  range: string;
  description?: string;
}

export interface SideLegendTheme {
  /** Row text. */
  text: string;
  /** Descriptions and ranges. */
  muted: string;
  /** The rule between the plot and the table, and the focus mark. */
  line: string;
  background: string;
}

export interface SideLegendProps {
  rows: readonly SideLegendRow[];
  /** The row of the curve in focus. */
  focusedId?: string;
  /** Puts a row's curve in focus. */
  onFocus?: (id: string) => void;
  /** A right-click on a row. */
  onMenu?: (id: string, event: MouseEvent) => void;
  theme: SideLegendTheme;
  /** Below the plot at the panel's full width, instead of beside it. */
  stacked?: boolean;
}

const ELLIPSIS: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};
const FONT_SIZE = 12;
// The line box of every row text, stated here and not inherited: the cells
// clip what overflows them, and a line as tall as the font size alone (a page
// with `line-height: 1`) cuts off descenders and the underscores of a PV name.
const LINE_HEIGHT = 16;
const CELL: CSSProperties = { padding: '3px 6px', verticalAlign: 'top', ...ELLIPSIS };
// Stacked, the table takes at most this share of the plot's height.
const STACKED_MAX_HEIGHT = '40%';

export function SideLegend({
  rows,
  focusedId,
  onFocus,
  onMenu,
  theme,
  stacked = false,
}: SideLegendProps) {
  const onKey = (id: string) => (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    onFocus?.(id);
  };
  return (
    <div
      data-side-legend={stacked ? 'below' : 'beside'}
      style={{
        boxSizing: 'border-box',
        flex: '0 0 auto',
        width: stacked ? '100%' : SIDE_LEGEND_WIDTH,
        maxHeight: stacked ? STACKED_MAX_HEIGHT : '100%',
        overflowX: 'hidden',
        overflowY: 'auto',
        background: theme.background,
        color: theme.text,
        fontSize: FONT_SIZE,
        lineHeight: `${LINE_HEIGHT}px`,
        // Beside the plot its parent is a two-column grid: the table takes the
        // second column over every row, next to the chart and what is under it.
        ...(stacked
          ? { borderTop: `1px solid ${theme.line}` }
          : { gridColumn: 2, gridRow: '1 / -1', borderLeft: `1px solid ${theme.line}` }),
      }}
    >
      <table
        aria-label="Legend"
        style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse' }}
      >
        <colgroup>
          <col style={{ width: 22 }} />
          <col />
          <col style={{ width: 84 }} />
          <col style={{ width: 76 }} />
        </colgroup>
        <tbody>
          {rows.map((row) => {
            const focused = row.id === focusedId;
            return (
              <tr
                key={row.id}
                data-legend-row={row.id}
                data-focused={focused ? 'true' : undefined}
                onClick={() => onFocus?.(row.id)}
                onContextMenu={onMenu ? (e) => onMenu(row.id, e) : undefined}
                style={{
                  cursor: onFocus ? 'pointer' : undefined,
                  boxShadow: focused ? `inset 2px 0 0 ${theme.text}` : undefined,
                }}
              >
                <td style={{ ...CELL, paddingRight: 0 }}>
                  <span
                    aria-hidden="true"
                    data-legend-swatch=""
                    style={{
                      display: 'inline-block',
                      width: 12,
                      height: 3,
                      verticalAlign: 'middle',
                      background: row.color,
                    }}
                  />
                </td>
                <td style={CELL}>
                  <button
                    type="button"
                    aria-pressed={focused}
                    title={row.name}
                    onKeyDown={onKey(row.id)}
                    style={{
                      display: 'block',
                      width: '100%',
                      padding: 0,
                      margin: 0,
                      border: 0,
                      background: 'none',
                      color: 'inherit',
                      font: 'inherit',
                      fontWeight: focused ? 600 : 400,
                      textAlign: 'left',
                      cursor: 'inherit',
                      ...ELLIPSIS,
                    }}
                  >
                    {row.name}
                  </button>
                  {row.description ? (
                    <div
                      data-legend-description=""
                      title={row.description}
                      style={{ color: theme.muted, ...ELLIPSIS }}
                    >
                      {row.description}
                    </div>
                  ) : null}
                </td>
                <td
                  data-legend-value=""
                  style={{ ...CELL, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                >
                  {row.value ?? ''}
                </td>
                <td
                  data-legend-range=""
                  title={row.range}
                  style={{ ...CELL, textAlign: 'right', color: theme.muted }}
                >
                  {row.range}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
