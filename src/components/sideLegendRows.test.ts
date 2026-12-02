// The rows of the side legend, and what the chart's own legend does while the
// side legend stands in for it.
import { describe, expect, it } from 'vitest';
import { AlarmSeverity, type PVData } from '@slaclab/canopy-client';
import { drawingThemeFor } from '../annotationTheme';
import { newFormula, newPlot, newTrace } from '../embed/plotConfig';
import type { LiveSeriesResult } from '../hooks/useLiveSeries';
import type { Axis, Plot, PVTrace } from '../types';
import { TIDY_TICK_CHARS, buildPlotOption, formatTidyTick, legendValueText } from './plotOption';
import { AUTO_RANGE, axisRangeText, sideLegendRows, sideLegendValue } from './sideLegendRows';

const T0 = Date.UTC(2026, 9, 14, 12, 0, 0);

const AUTO: Axis = {
  id: 'axis-1',
  name: 'Current',
  orientation: 'left',
  autoScale: true,
  logScale: false,
  visible: true,
};
const FIXED: Axis = { ...AUTO, id: 'axis-2', name: 'Charge', autoScale: false, min: 480, max: 502 };

function curve(id: string, pv: string, axisId: string, over: Partial<PVTrace> = {}): PVTrace {
  return { ...newTrace(id, pv, axisId, '#0f62fe', []), useLive: true, ...over };
}

function plotWith(traces: PVTrace[], over: Partial<Plot> = {}): Plot {
  return { ...newPlot('plot-1', 0), traces, axes: [AUTO, FIXED], showLegend: true, ...over };
}

function live(displayValue: string, value = 1): LiveSeriesResult {
  const latest: PVData = {
    value,
    displayValue,
    severity: AlarmSeverity.NO_ALARM,
    connected: true,
    timestamp: T0,
    units: 'mA',
    precision: 3,
    lowerLimit: 0,
    upperLimit: 0,
  };
  return {
    status: 'connected',
    connected: true,
    severity: 'NO_ALARM',
    latest,
    error: null,
    points: [{ time: T0, value, severity: 'NO_ALARM' }],
    breaks: [],
  };
}

describe('axisRangeText', () => {
  it('prints a fixed range as "min … max"', () => {
    expect(axisRangeText(FIXED)).toBe('480 … 502');
    expect(axisRangeText({ autoScale: false, min: -0.0025, max: -0.0005 })).toContain(' … ');
  });

  it('prints each bound as a tidy tick would, six characters at most', () => {
    expect(axisRangeText({ autoScale: false, min: 5020.1234, max: 5100.5678 })).toBe('5020 … 5101');
    expect(axisRangeText({ autoScale: false, min: 0.1234567, max: 1234567 })).toBe(
      '0.1235 … 1.23e6'
    );
    expect(axisRangeText({ autoScale: false, min: 1e-11, max: 1e-6 })).toBe('1e-11 … 1e-6');
  });

  it('prints "auto" for an auto-scaled axis, a half-set range or no axis', () => {
    expect(AUTO_RANGE).toBe('auto');
    expect(axisRangeText(AUTO)).toBe('auto');
    // Auto-scale wins over limits left behind from a manual range.
    expect(axisRangeText({ autoScale: true, min: 0, max: 1 })).toBe('auto');
    expect(axisRangeText({ autoScale: false, min: 0 })).toBe('auto');
    expect(axisRangeText(undefined)).toBe('auto');
  });
});

describe('sideLegendRows', () => {
  const a = curve('t1', 'TEST:A', AUTO.id, { color: '#aa0000' });
  const b = curve('t2', 'TEST:B', FIXED.id, { color: '#00aa00', description: 'Booster charge' });

  it('lists the visible curves in list order with name, colour and range', () => {
    const hidden = curve('t3', 'TEST:C', AUTO.id, { visible: false });
    expect(sideLegendRows(plotWith([a, hidden, b]), new Map())).toEqual([
      { id: 't1', name: 'TEST:A', color: '#aa0000', range: 'auto' },
      {
        id: 't2',
        name: 'TEST:B',
        color: '#00aa00',
        range: '480 … 502',
        description: 'Booster charge',
      },
    ]);
  });

  it('names a curve as the legend below the plot does', () => {
    const named = curve('t1', 'TEST:A', AUTO.id, { displayName: 'Beam current' });
    const formula = { ...newFormula('f1', AUTO.id, '#abcdef'), displayName: 'Sum' };
    const rows = sideLegendRows(plotWith([named, formula]), new Map());
    expect(rows.map((r) => r.name)).toEqual(['Beam current', 'Sum']);
  });

  it('fills the value only with Live value on', () => {
    const results = new Map([
      ['t1', live('1.235 mA', 1.235)],
      ['t2', live('499.8 mA', 499.8)],
    ]);
    const off = sideLegendRows(plotWith([a, b]), results);
    expect(off.map((r) => r.value)).toEqual([undefined, undefined]);
    const on = sideLegendRows(plotWith([a, b], { showLegendValue: true }), results);
    expect(on.map((r) => r.value)).toEqual(['1.235 mA', '499.8 mA']);
  });

  it('prints a number as a tidy tick would, not at the PV’s precision, with its units', () => {
    const value = (v: number, units: string, display: string) =>
      sideLegendValue(a, { ...live(display, v), latest: { ...live(display, v).latest!, units } });
    expect(value(0.658234567, '%/hour', '0.6582346 %/hour')).toBe('0.6582 %/hour');
    expect(value(5.5529123, 'hours', '5.5529123 hours')).toBe('5.553 hours');
    expect(value(123456789.5, 'mA', '123456789.5 mA')).toBe('1.23e8 mA');
    expect(value(-0.00012345, 'mm', '-0.00012345 mm')).toBe('-1e-4 mm');
    expect(value(0, '', '0')).toBe('0');
    for (const v of [0.658234567, 5.5529123, 123456789.5, 5020.1234, 1e-9]) {
      expect(formatTidyTick(v).length).toBeLessThanOrEqual(TIDY_TICK_CHARS);
      expect(value(v, 'mA', String(v))).toBe(`${formatTidyTick(v)} mA`);
    }
  });

  it('prints a value that is not a number as the legend below the plot does', () => {
    const text = { ...live('Open'), latest: { ...live('Open').latest!, value: 'Open', units: '' } };
    expect(sideLegendValue(a, text)).toBe('Open');
    expect(sideLegendValue(a, text)).toBe(legendValueText(a, text));
    // No live value to show: none here either.
    expect(sideLegendValue(a, undefined)).toBeNull();
    expect(sideLegendValue(a, { ...live('1 mA'), connected: false })).toBeNull();
  });

  it('leaves the value out where the legend below would: no live value to show', () => {
    const archiveOnly = curve('t2', 'TEST:B', FIXED.id, { useLive: false, useArchive: true });
    const formula = newFormula('f1', AUTO.id, '#abcdef');
    const plot = plotWith([a, archiveOnly, formula], { showLegendValue: true });
    const results = new Map([
      ['t2', live('2 mA')],
      ['f1', live('3 mA')],
    ]);
    // t1 has no result yet, t2 does not read live, f1 is a formula.
    expect(sideLegendRows(plot, results).map((r) => r.value)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('leaves an empty description out', () => {
    const blank = curve('t1', 'TEST:A', AUTO.id, { description: '' });
    expect(sideLegendRows(plotWith([blank]), new Map())[0]).not.toHaveProperty('description');
  });
});

describe('the chart legend under a side legend', () => {
  const traces = [curve('t1', 'TEST:A', AUTO.id), curve('t2', 'TEST:B', FIXED.id)];
  const legendOf = (plot: Plot) =>
    buildPlotOption({
      plot,
      archiveResults: new Map(),
      liveResults: new Map(),
      formulaResults: new Map(),
      theme: drawingThemeFor('dark'),
    }).legend as { show: boolean; data: string[] };
  const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

  it('is hidden, and keeps its entries for a capture to show', () => {
    const legend = legendOf(plotWith(traces, { legendPlacement: 'side' }));
    expect(legend.show).toBe(false);
    expect(legend.data).toEqual(['TEST:A', 'TEST:B']);
  });

  it('differs from the legend below the plot in nothing but `show` and drawing every curve', () => {
    const below = legendOf(plotWith(traces));
    const side = legendOf(plotWith(traces, { legendPlacement: 'side' }));
    expect(below.show).toBe(true);
    // No click on the table hides a curve, so every visible one is drawn
    // (plotOption.legendSelected.test.ts).
    const { selected, ...rest } = side as typeof side & { selected?: unknown };
    expect(selected).toEqual({ 'TEST:A': true, 'TEST:B': true });
    expect(plain({ ...rest, show: true })).toEqual(plain(below));
  });

  it('stays hidden with the legend off, whatever placement is stored', () => {
    expect(legendOf(plotWith(traces, { showLegend: false })).show).toBe(false);
    expect(legendOf(plotWith(traces, { showLegend: false, legendPlacement: 'side' })).show).toBe(
      false
    );
  });
});
