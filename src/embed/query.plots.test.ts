// The plots after the first and the formula curves in the query (`plots=`), and
// ranges as UTC instants: what is written reads back, what is malformed is
// dropped alone, and over 4 KB the first plot's drawings go before them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawingTuple } from '../annotations/config';
import { BUILTIN_CATALOG } from '../annotations/catalog';
import type { FormulaConfig, PlotConfig } from './plotConfig';
import {
  MAX_PLOTS,
  MAX_QUERY_BYTES,
  parseTraceQuery,
  parseTraceRecordQuery,
  serializeTraceQuery,
  type TraceQueryPlot,
} from './query';

const RANGE = { timeRange: '-1h' };
const FORMULA: FormulaConfig = { plot: 1, expression: '{a}-{b}', inputs: { a: 'X:B', b: 'X:C' } };
const SECOND: TraceQueryPlot = {
  pvs: ['X:B', 'X:C'],
  xAxis: {
    timeRange: 'custom',
    timeFrom: '2026-11-01T08:30:15Z',
    timeTo: '2026-11-01T09:30:15.250Z',
  },
  plot: { v: 1, title: 'Second', axes: [{ name: 'Volts', logScale: true }] },
};

const bytes = (s: string) => new TextEncoder().encode(s).length;
const json = (value: unknown) => encodeURIComponent(JSON.stringify(value));

function silenceWarn() {
  return vi.spyOn(console, 'warn').mockImplementation(() => {});
}

function notes(count: number, size: number): DrawingTuple[] {
  const { code } = BUILTIN_CATALOG.byKind('note')!;
  return Array.from({ length: count }, (_, i) => [code, [i, i], 0, null, '', 'x'.repeat(size)]);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plots=', () => {
  it('carries the plots after the first and every formula curve', () => {
    const warn = silenceWarn();
    const ownFormula = { ...FORMULA, plot: 0, at: 0, inputs: { a: 'X:A' }, color: '#123456' };
    const more = { plots: [SECOND], formulas: [ownFormula, FORMULA] };
    const q = serializeTraceQuery(['X:A'], RANGE, { v: 1, title: 'First' }, more);
    expect(parseTraceQuery(q)).toEqual({
      pvs: ['X:A'],
      xAxis: RANGE,
      plot: { v: 1, title: 'First' },
      ...more,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('is not written for one plot without a formula', () => {
    expect(serializeTraceQuery(['X:A'], RANGE, undefined, { plots: [], formulas: [] })).toBe(
      'pv=X:A&range=-1h'
    );
  });

  it('an entry has the range and settings a query has when it leaves them out', () => {
    expect(parseTraceQuery(`pv=X:A&plots=${json({ v: 1, plots: [{ pvs: ['X:B'] }] })}`)).toEqual({
      pvs: ['X:A'],
      xAxis: RANGE,
      plots: [{ pvs: ['X:B'], xAxis: RANGE }],
    });
  });

  it.each([
    ['unreadable', '{'],
    ['of another version', JSON.stringify({ v: 2, plots: [{ pvs: ['X:B'] }] })],
    ['no object', '[]'],
  ])('is ignored when it is %s, with one warning', (_label, value) => {
    const warn = silenceWarn();
    const q = `pv=X:A&range=-4h&plots=${encodeURIComponent(value)}`;
    expect(parseTraceQuery(q)).toEqual({ pvs: ['X:A'], xAxis: { timeRange: '-4h' } });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('drops only the malformed part, and keeps every plot in its place', () => {
    const warn = silenceWarn();
    const plots = [
      'no plot',
      { pvs: ['X:B', 5, ' '], range: 'yesterday', plot: { title: 'Kept', gridOpacity: 7 } },
      SECOND,
    ];
    const formulas = [
      { plot: 9, expression: '1', inputs: {} },
      { plot: -1, expression: '1', inputs: {} },
      { plot: 1, inputs: {} },
      { plot: 3, expression: '{a}', inputs: { a: 'X:B' }, lineWidth: 900 },
    ];
    const read = parseTraceQuery(`plots=${json({ v: 1, plots, formulas })}`);
    expect(read.plots?.[0]).toEqual({ pvs: [], xAxis: RANGE });
    expect(read.plots?.[1]).toEqual({
      pvs: ['X:B'],
      xAxis: RANGE,
      plot: { v: 1, title: 'Kept' },
    });
    expect(read.plots?.[2].pvs).toEqual(SECOND.pvs);
    expect(read.formulas).toEqual([{ plot: 3, expression: '{a}', inputs: { a: 'X:B' } }]);
    expect(warn).toHaveBeenCalled();
  });

  it.each([{ range: { toString: 1 } }, { range: ['-2h'] }, { range: 5 }])(
    'gives an entry whose range is no text the default range: %j',
    (entry) => {
      const warn = silenceWarn();
      const read = parseTraceQuery(`pv=X:A&plots=${json({ v: 1, plots: [entry] })}`);
      expect(read.pvs).toEqual(['X:A']);
      expect(read.plots).toEqual([{ pvs: [], xAxis: { timeRange: '-1h' } }]);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  );

  it('opens no more plots than a page can show, with two warnings for all of them', () => {
    const warn = silenceWarn();
    const plots = Array.from({ length: 1500 }, () => 0);
    const formulas = [{ plot: MAX_PLOTS, expression: '1', inputs: {} }];
    const read = parseTraceQuery(`plots=${json({ v: 1, plots })}`);
    expect(read.plots).toHaveLength(MAX_PLOTS - 1);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]).toEqual([
      `Trace query has 1501 plots; opening the first ${MAX_PLOTS}.`,
    ]);
    const some = `plots=${json({ v: 1, plots: plots.slice(0, 100), formulas })}`;
    expect(parseTraceQuery(some).formulas).toBeUndefined();
  });
});

describe('a range in UTC', () => {
  it.each([
    'pv=A&range=custom&from=2026-11-01T08:30:15Z&to=2026-11-01T09:30:15.250Z',
    'pv=A&range=custom&from=2026-09-30T10:00Z',
  ])('is carried as it is: %s', (q) => {
    const warn = silenceWarn();
    const { pvs, xAxis } = parseTraceQuery(q);
    expect(xAxis.timeFrom).toMatch(/Z$/);
    expect(serializeTraceQuery(pvs, xAxis)).toBe(q);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['2026-09-30Z', '2026-09-30T10Z', '2026-13-30T10:00:00Z', '2026-09-30T10:00:00ZZ'])(
    'is refused when it is malformed: %s',
    (from) => {
      silenceWarn();
      expect(parseTraceQuery(`pv=A&range=custom&from=${from}`).xAxis).toEqual(RANGE);
    }
  );
});

describe('a query with plots= over the limit', () => {
  const more = { plots: [SECOND], formulas: [FORMULA] };
  const config = (drawings: DrawingTuple[]): PlotConfig => ({ v: 1, title: 'First', drawings });

  it('gives up drawings of the first plot before its other plots', () => {
    const warn = silenceWarn();
    const drawings = notes(40, 150);
    const q = serializeTraceQuery(['X:A'], RANGE, config(drawings), more);
    expect(bytes(q)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    const read = parseTraceQuery(q);
    expect(read).toMatchObject(more);
    const kept = read.plot?.drawings ?? [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(drawings.slice(0, kept.length));
    expect(warn.mock.calls).toEqual([[`Trace query: kept ${kept.length} of 40 drawings.`]]);
  });

  it('gives up the drawings of the other plots before their curves', () => {
    const warn = silenceWarn();
    const plot = { ...SECOND.plot!, drawings: notes(40, 150) };
    const q = serializeTraceQuery(['X:A'], RANGE, config(notes(2, 10)), {
      ...more,
      plots: [{ ...SECOND, plot }],
    });
    expect(bytes(q)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(parseTraceQuery(q)).toEqual({
      pvs: ['X:A'],
      xAxis: RANGE,
      plot: config(notes(2, 10)),
      ...more,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('gives up the other plots before the PVs and settings of the first', () => {
    const warn = silenceWarn();
    const pvs = Array.from({ length: 200 }, (_, i) => `TEST:BPM:${i}:POSITION:X`);
    const q = serializeTraceQuery(['X:A'], RANGE, config(notes(2, 10)), {
      plots: [{ ...SECOND, pvs }],
    });
    expect(parseTraceQuery(q)).toEqual({
      pvs: ['X:A'],
      xAxis: RANGE,
      plot: config(notes(2, 10)),
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('opens on arrival without drawings, else without the other plots', () => {
    const warn = silenceWarn();
    const { v: _v, ...settings } = SECOND.plot!;
    void _v;
    const { timeRange: range, timeFrom: from, timeTo: to } = SECOND.xAxis;
    const entry = { range, from, to, pvs: SECOND.pvs };
    const open = (first: PlotConfig, plot: object, pvs = SECOND.pvs) =>
      parseTraceQuery(
        `pv=X:A&plot=${json(first)}&plots=${json({ v: 1, plots: [{ ...entry, pvs, plot }] })}`
      );
    const big = notes(40, 150);
    expect(open(config(big), settings).plots).toEqual([SECOND]);
    expect(open(config([]), { ...settings, drawings: big }).plots).toEqual([SECOND]);
    const many = Array.from({ length: 400 }, (_, i) => `TEST:BPM:${i}:X`);
    expect(open(config(notes(2, 10)), settings, many)).toEqual({
      pvs: ['X:A'],
      xAxis: RANGE,
      plot: config(notes(2, 10)),
    });
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

describe('the keys of a page opened from a record', () => {
  const extra = 'view=grid&active=1&win=0,2026-09-30T10:00:00Z,2026-09-30T10:05:00Z&dhide=0,1';

  it('are read there and ignored elsewhere', () => {
    const warn = silenceWarn();
    expect(parseTraceQuery(`pv=A&${extra}&keep=plot`)).toEqual({ pvs: ['A'], xAxis: RANGE });
    expect(parseTraceRecordQuery(`pv=A&${extra}&keep=plot`)).toEqual({
      pvs: ['A'],
      xAxis: RANGE,
      viewMode: 'grid',
      activePlot: 1,
      windows: new Map([
        [
          0,
          {
            fromNs: Date.parse('2026-09-30T10:00:00Z') * 1e6,
            toNs: Date.parse('2026-09-30T10:05:00Z') * 1e6,
          },
        ],
      ]),
      drawingsHidden: new Set([0, 1]),
      keep: new Set(['plot']),
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    'view=both',
    'active=x',
    'dhide=-1',
    'win=0,2026-09-30T10:00:00Z',
    'win=0,2026-09-30T10:00,2026-09-30T10:05',
    'win=0,2026-09-30T10:05:00Z,2026-09-30T10:00:00Z',
    'keep=range',
    'keep=pv',
  ])('an invalid value is dropped with one warning: %s', (part) => {
    const warn = silenceWarn();
    expect(parseTraceRecordQuery(`pv=A&${part}`)).toEqual(parseTraceRecordQuery('pv=A'));
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
