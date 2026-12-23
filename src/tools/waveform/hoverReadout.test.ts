import { describe, expect, it } from 'vitest';
import { readoutFormatter, readoutXText, type ReadoutRow } from './hoverReadout';

const MUTED = '#888888';

function row(id: string, name: string, values: number[], unit = '', color = '#112233'): ReadoutRow {
  return { id, name, color, unit, values: Float64Array.from(values) };
}

/** The text of the box: its header, then one line per row. */
function text(html: string): string[] {
  return html
    .replace(/<br\/>/g, '\n')
    .replace(/<\/div>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .filter((line) => line !== '');
}

/** What ECharts hands an axis tooltip: one entry per series at the cursor. */
function at(index: number, ...ids: string[]) {
  return ids.map((seriesId) => ({ seriesId, dataIndex: index, axisValue: 123.456 }));
}

describe('readoutXText', () => {
  it('reads like the axis ticks, two decimals finer', () => {
    // 0 to 324: ticks every 50, no decimals.
    expect(readoutXText(178.2223456789, { min: 0, max: 324 })).toBe('178.22');
    expect(readoutXText(178, { min: 0, max: 324 })).toBe('178');
    // 0 to 0.5: ticks every 0.1.
    expect(readoutXText(0.123456789, { min: 0, max: 0.5 })).toBe('0.123');
    expect(readoutXText(1234.5678, { min: 0, max: 4096 })).toBe('1,234.57');
  });

  it('prints the value itself without an extent', () => {
    expect(readoutXText(12.5)).toBe('12.5');
  });
});

describe('readoutFormatter', () => {
  const x = Float64Array.from([0, 60.9375000001, 121.875]);
  const rows = [
    row('live:A', 'KI-1', [0, -0.0831234567891, 1], 'V'),
    row('live:B', '∫ KI-1', [0, 99.4987654321, 1], 'V·ns'),
    row('ref:A', 'KI-1 (rolling 60 s)', [0, -0.0819876543211, 1], 'V'),
  ];
  const format = readoutFormatter({ rows, x, xExtent: { min: 0, max: 324 }, muted: MUTED });

  it('prints one header and one row per series, at four significant digits with the unit', () => {
    expect(text(format(at(1, 'ref:A', 'live:A', 'live:B')))).toEqual([
      '60.94',
      'KI-1: -0.08312 V',
      '∫ KI-1: 99.50 V·ns',
      'KI-1 (rolling 60 s): -0.08199 V',
    ]);
  });

  it('has no row for a series that is not one of its own', () => {
    const html = format(at(1, 'live:A', 'trail:1:A', 'trail:2:A', 'held:A', 'band:hi:A'));
    expect(text(html)).toEqual(['60.94', 'KI-1: -0.08312 V']);
  });

  it('leaves out a row ECharts has no element for, and says nothing without any', () => {
    expect(text(format(at(2, 'live:B')))).toEqual(['121.88', '∫ KI-1: 1.000 V·ns']);
    expect(format(at(1, 'trail:1:A'))).toBe('');
    expect(format([])).toBe('');
  });

  it('prints a dead element as a dash and a unitless curve without a unit', () => {
    const f = readoutFormatter({
      rows: [row('live:A', 'A', [NaN]), row('live:B', 'B', [2.5])],
      x: Float64Array.from([7]),
      muted: MUTED,
    });
    expect(text(f(at(0, 'live:A', 'live:B')))).toEqual(['7', 'A: –', 'B: 2.500']);
  });

  it('escapes a name and keeps a colour that is not a literal out of the style', () => {
    const f = readoutFormatter({
      rows: [row('live:A', '<img src=x onerror=1>', [1], '<b>', 'red;background:url(x)')],
      x: Float64Array.from([0]),
      muted: MUTED,
    });
    const html = f(at(0, 'live:A'));
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('url(');
    expect(html).toContain('&lt;img src=x onerror=1&gt;');
  });

  it('colours a row in its curve’s colour and the header in the muted one', () => {
    const html = format(at(1, 'live:A'));
    expect(html).toContain('<span style="color:#112233">KI-1</span>');
    expect(html).toContain(`<div style="color:${MUTED};margin-bottom:4px">60.94</div>`);
  });
});
