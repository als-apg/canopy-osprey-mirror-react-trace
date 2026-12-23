import { describe, expect, it } from 'vitest';
import * as echarts from 'echarts';
import { drawingThemeFor } from '../../annotationTheme';
import { codeFragment } from '../codeFragment';
import { deriveWaveformModel, type WaveformRingSummary } from './model';
import { defaultWaveformState, type WaveformState } from './query';
import {
  REF_ID,
  SAMPLING_FACTOR,
  WaveformPlotBuffers,
  bandId,
  decimateInto,
  liveId,
  refId,
  selectToolFragment,
  toolCodeFragment,
  trailId,
  heldId,
  waveformGridLeft,
  waveformPlotOption,
  type WaveformPlotFrames,
  type WaveformPlotInput,
} from './plotOption';
import { autoYColor } from '../shared/colors';

const A = 'WF:A';
const B = 'WF:B';
const R = 'WF:REF';
const XS = 'WF:S';

interface SeriesLike {
  id?: string;
  type?: string;
  name?: string;
  color?: string;
  step?: string | false;
  large?: boolean;
  largeThreshold?: number;
  barGap?: string;
  sampling?: string;
  connectNulls?: boolean;
  encode?: { x?: string; y?: string };
  datasetIndex?: number;
  yAxisIndex?: number;
  lineStyle?: { type?: string | number[]; width?: number; opacity?: number };
  areaStyle?: { opacity?: number };
  itemStyle?: { opacity?: number };
}

interface DatasetLike {
  dimensions: string[];
  source: Record<string, Float64Array>;
}

function ramp(n: number, scale = 1, offset = 0): Float64Array {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = offset + i * scale;
  return out;
}

function ring(
  length: number | null,
  extra: Partial<WaveformRingSummary> = {}
): WaveformRingSummary {
  return { connected: true, length, resetEpoch: 0, arrival: length === null ? null : 1, ...extra };
}

function state(patch: Partial<WaveformState> = {}): WaveformState {
  return { ...defaultWaveformState(), pvs: [A], ...patch };
}

interface Build {
  state?: Partial<WaveformState>;
  frames?: Partial<WaveformPlotFrames>;
  widthPx?: number;
  buffers?: WaveformPlotBuffers;
  rings?: Record<string, WaveformRingSummary>;
  railRight?: number;
  chartSize?: { width: number; height: number };
  /** EGU by PV; absent = no metadata (every curve on the left axis, no unit). */
  egu?: Record<string, string>;
}

function input(b: Build = {}): WaveformPlotInput {
  const s = state(b.state);
  const live = b.frames?.live ?? { [A]: { frame: ramp(8) } };
  const rings: Record<string, WaveformRingSummary> = {};
  for (const pv of s.pvs) rings[pv] = ring(live[pv]?.frame.length ?? null);
  if (s.reference?.kind === 'pv') rings[s.reference.pv] = ring(b.frames?.reference?.length ?? null);
  if (s.xs !== '') rings[s.xs] = ring(b.frames?.x?.length ?? null);
  Object.assign(rings, b.rings);
  const rolling = b.frames?.rolling;
  const counts =
    rolling === undefined
      ? undefined
      : Object.fromEntries(Object.entries(rolling).map(([pv, r]) => [pv, r?.frames ?? 0]));
  const meta = Object.fromEntries(Object.entries(b.egu ?? {}).map(([pv, egu]) => [pv, { egu }]));
  const model = deriveWaveformModel({
    state: s,
    rings,
    meta,
    metaTimedOut: true,
    ...(counts !== undefined ? { rolling: counts } : {}),
  });
  return {
    state: s,
    model,
    frames: {
      live,
      reference: b.frames?.reference ?? null,
      x: b.frames?.x ?? null,
      ...(rolling !== undefined ? { rolling } : {}),
      ...(b.frames?.held !== undefined ? { held: b.frames.held } : {}),
    },
    widthPx: b.widthPx ?? 2000,
    theme: drawingThemeFor('dark'),
    ...(b.buffers ? { buffers: b.buffers } : {}),
    ...(b.railRight !== undefined ? { railRight: b.railRight } : {}),
    ...(b.chartSize ? { chartSize: b.chartSize } : {}),
    // 10 px per character, so a test knows every entry's width.
    measureText: (text) => text.length * 10,
  };
}

function series(b: Build = {}): SeriesLike[] {
  return waveformPlotOption(input(b)).series as SeriesLike[];
}

function dataset(b: Build = {}): DatasetLike {
  const raw = waveformPlotOption(input(b)).dataset;
  return (Array.isArray(raw) ? raw[0] : raw) as unknown as DatasetLike;
}

function column(b: Build, id: string): Float64Array {
  return dataset(b).source[id];
}

describe('a frozen shot (Freeze this shot)', () => {
  it('draws dotted in the curve’s colour, under the live curve, never in the legend', () => {
    const held = ramp(8, 2);
    const b: Build = { frames: { live: { [A]: { frame: ramp(8) } }, held: { [A]: held } } };
    const all = series(b);
    expect(all.map((s) => s.id)).toEqual([heldId(A), liveId(A)]);
    const frozen = all[0];
    expect(frozen.lineStyle?.type).toBe('dotted');
    expect(frozen.color).toBe(all[1].color);
    expect(column(b, heldId(A))).toBe(held);
    const legend = waveformPlotOption(input(b)).legend as { data: string[] };
    expect(legend.data).toEqual([A]);
  });
});

describe('series ids (stable: pv, trail index, ref)', () => {
  it('ids a live curve by PV, its trails by age and a PV reference as ref', () => {
    const t1 = ramp(8, 1, 1);
    const t2 = ramp(8, 1, 2);
    const ids = series({
      state: { pvs: [A], persist: 3, reference: { kind: 'pv', pv: R } },
      frames: { live: { [A]: { frame: ramp(8), trails: [t2, t1] } }, reference: ramp(8) },
    }).map((s) => s.id);
    expect(ids).toEqual([REF_ID, trailId(A, 2), trailId(A, 1), liveId(A)]);
  });

  it('ids each snapshot entry by its curve', () => {
    const ids = series({
      state: {
        pvs: [A, B],
        reference: { kind: 'snapshot', frames: { [A]: ramp(8), [B]: ramp(8) }, time: 5 },
      },
      frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) } } },
    }).map((s) => s.id);
    expect(ids).toEqual([refId(A), refId(B), liveId(A), liveId(B)]);
  });

  it('the id set is the same publish after publish', () => {
    const b: Build = {
      state: { pvs: [A, B] },
      frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) } } },
    };
    expect(series(b).map((s) => s.id)).toEqual(series(b).map((s) => s.id));
  });
});

describe('data: one dataset of columns, no per-point tuples', () => {
  it('holds a shared x column and one Float64Array per series, encoded by id', () => {
    const ds = dataset({
      state: { pvs: [A, B] },
      frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) } } },
    });
    expect(ds.dimensions).toEqual(['x', liveId(A), liveId(B)]);
    for (const col of Object.values(ds.source)) expect(col).toBeInstanceOf(Float64Array);
    const s = series({
      state: { pvs: [A, B] },
      frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) } } },
    });
    for (const one of s) {
      expect(one.encode).toEqual({ x: 'x', y: one.id });
      expect((one as { data?: unknown }).data).toBeUndefined();
    }
  });

  it('passes the live frame and the trails by identity (the ring arrays)', () => {
    const frame = ramp(8);
    const t1 = ramp(8, 2);
    const b: Build = { state: { persist: 2 }, frames: { live: { [A]: { frame, trails: [t1] } } } };
    expect(column(b, liveId(A))).toBe(frame);
    expect(column(b, trailId(A, 1))).toBe(t1);
  });

  it('draws at most persist − 1 trails, the newest ones', () => {
    const trails = [ramp(8, 1), ramp(8, 2), ramp(8, 3)];
    const b: Build = {
      state: { persist: 3 },
      frames: { live: { [A]: { frame: ramp(8), trails } } },
    };
    expect(column(b, trailId(A, 1))).toBe(trails[2]);
    expect(column(b, trailId(A, 2))).toBe(trails[1]);
    expect(dataset(b).source[trailId(A, 3)]).toBeUndefined();
  });

  it('draws no trails at persistence 1', () => {
    const ids = series({
      state: { persist: 1 },
      frames: { live: { [A]: { frame: ramp(8), trails: [ramp(8)] } } },
    }).map((s) => s.id);
    expect(ids).toEqual([liveId(A)]);
  });

  it('fades older trails', () => {
    const s = series({
      state: { persist: 3 },
      frames: { live: { [A]: { frame: ramp(8), trails: [ramp(8), ramp(8)] } } },
    });
    const op = (id: string) => s.find((x) => x.id === id)!.lineStyle!.opacity!;
    expect(op(trailId(A, 2))).toBeLessThan(op(trailId(A, 1)));
    expect(op(trailId(A, 1))).toBeLessThan(1);
  });

  it('the index x column is the element numbers', () => {
    expect(Array.from(column({}, 'x'))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('NaN passes through; lines break', () => {
  it('keeps a NaN element and never connects nulls', () => {
    const frame = ramp(8);
    frame[3] = NaN;
    const b: Build = { frames: { live: { [A]: { frame } } } };
    expect(Number.isNaN(column(b, liveId(A))[3])).toBe(true);
    for (const s of series(b)) expect(s.connectNulls).not.toBe(true);
  });
});

describe('minmax sampling', () => {
  const n = 5000;
  it('is on when the array is ≥ 2.5× the device-pixel width and has no NaN', () => {
    const b: Build = {
      state: { dec: 0 },
      frames: { live: { [A]: { frame: ramp(n) } } },
      widthPx: Math.floor(n / SAMPLING_FACTOR),
    };
    expect(SAMPLING_FACTOR).toBe(2.5);
    expect(series(b)[0].sampling).toBe('minmax');
  });

  it('is off when the array is shorter than 2.5× the width', () => {
    const b: Build = {
      state: { dec: 0 },
      frames: { live: { [A]: { frame: ramp(n) } } },
      widthPx: n / SAMPLING_FACTOR + 1,
    };
    expect(series(b)[0].sampling).toBeUndefined();
  });

  it('is off when the frame has a dead element, so the gap shows', () => {
    const frame = ramp(n);
    frame[100] = NaN;
    const b: Build = { state: { dec: 0 }, frames: { live: { [A]: { frame } } }, widthPx: 100 };
    expect(series(b)[0].sampling).toBeUndefined();
  });
});

describe('axes', () => {
  it('Live-axis scale: automatic by default', () => {
    const y = waveformPlotOption(input()).yAxis as {
      type: string;
      min?: number;
      max?: number;
      scale: boolean;
    };
    expect(y.type).toBe('value');
    expect(y.min).toBeUndefined();
    expect(y.max).toBeUndefined();
    expect(y.scale).toBe(true);
  });

  it('Live-axis scale: min/max when auto is off, log when set', () => {
    const y = waveformPlotOption(
      input({ state: { yScale: { auto: false, min: -2, max: 5, log: true } } })
    ).yAxis as {
      type: string;
      min?: number;
      max?: number;
    };
    expect(y).toMatchObject({ type: 'log', min: -2, max: 5 });
  });

  it('Live-axis scale: min/max ignored while auto', () => {
    const y = waveformPlotOption(input({ state: { yScale: { min: -2, max: 5 } } })).yAxis as {
      min?: number;
    };
    expect(y.min).toBeUndefined();
  });

  it('X axis from a usable X source uses its column and title', () => {
    const xs = ramp(8, 0.5, 10);
    const b: Build = { state: { xs: XS, xLabel: 's' }, frames: { x: xs } };
    expect(column(b, 'x')).toBe(xs);
    expect((waveformPlotOption(input(b)).xAxis as { name: string }).name).toBe('s');
  });

  it('X axis on index when the mode is index, even with an X source', () => {
    const b: Build = { state: { xs: XS, xAxis: 'index' }, frames: { x: ramp(8, 0.5, 10) } };
    expect(Array.from(column(b, 'x'))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect((waveformPlotOption(input(b)).xAxis as { name: string }).name).toBe('Element');
  });

  it('legend, grid and crosshair follow the Appearance toggles', () => {
    const o = waveformPlotOption(input({ state: { legend: false, grid: false, crosshair: true } }));
    expect((o.legend as { show: boolean }).show).toBe(false);
    expect((o.yAxis as { splitLine: { show: boolean } }).splitLine.show).toBe(false);
    expect((o.xAxis as { axisPointer: { show: boolean } }).axisPointer.show).toBe(true);
  });

  it('the left gutter starts past the drawing rail', () => {
    const left = (b: Build) => (waveformPlotOption(input(b)).grid as { left: number }).left;
    expect(left({})).toBe(64);
    expect(left({ railRight: 0 })).toBe(64);
    // One column of buttons ends at 32, two at 58: the tick labels keep 56 px.
    expect(left({ railRight: 32 })).toBe(88);
    expect(left({ railRight: 58 })).toBe(114);
    expect(waveformGridLeft(32)).toBe(88);
  });

  describe('the legend above the plot', () => {
    interface LegendLike {
      type: string;
      width?: number;
      top: number;
    }
    // Two entries: 32 px of icon and gap each, 80 px of text, 8 px between.
    const two: Build = {
      state: { pvs: ['WF:AAAAA', 'WF:BBBBB'] },
      frames: { live: { 'WF:AAAAA': { frame: ramp(8) }, 'WF:BBBBB': { frame: ramp(8) } } },
    };
    const top = (b: Build) => (waveformPlotOption(input(b)).grid as { top: number }).top;
    const legend = (b: Build) => waveformPlotOption(input(b)).legend as LegendLike;

    it('is one row at ECharts’ own width while the chart is not measured', () => {
      expect(top(two)).toBe(36);
      expect(legend(two)).toMatchObject({ type: 'plain', top: 4 });
      expect(legend(two).width).toBeUndefined();
    });

    it('is no wider than what keeps it clear of the rail on both sides', () => {
      const size = { width: 500, height: 400 };
      expect(legend({ ...two, chartSize: size, railRight: 32 }).width).toBe(500 - 2 * 40);
      expect(legend({ ...two, chartSize: size, railRight: 58 }).width).toBe(500 - 2 * 66);
      expect(legend({ ...two, chartSize: size }).width).toBe(500 - 2 * 5);
    });

    it('pushes the grid down a row for each row it wraps onto', () => {
      // 232 px hold both entries (112 + 8 + 112); 231 px wrap the second.
      const fits = { ...two, railRight: 32, chartSize: { width: 232 + 80, height: 400 } };
      const wraps = { ...two, railRight: 32, chartSize: { width: 231 + 80, height: 400 } };
      expect(top(fits)).toBe(36);
      expect(top(wraps)).toBe(36 + 22);
      expect(legend(wraps).type).toBe('plain');
    });

    it('pages on one row when its rows would take more than their share of the height', () => {
      const short = { ...two, railRight: 32, chartSize: { width: 231 + 80, height: 100 } };
      expect(legend(short).type).toBe('scroll');
      expect(top(short)).toBe(36);
    });

    it('pages when an entry is wider than the room clear of the rail', () => {
      // An entry is 112 px; with a rail the legend's width is the chart's less 80.
      const at = (width: number) =>
        legend({ ...two, railRight: 32, chartSize: { width, height: 400 } }).type;
      expect(at(112 + 80)).toBe('plain');
      expect(at(111 + 80)).toBe('scroll');
    });

    it('gives the Y axis unit a band of its own under a legend that reaches over it', () => {
      // The unit "V" (10 px) is centred on the grid's left edge, 88 px in with
      // a rail: a row of 232 px clears it in a chart of 232 + 2 × (88 + 5 + 8).
      const unit: Build = {
        ...two,
        railRight: 32,
        rings: { 'WF:AAAAA': ring(8), 'WF:BBBBB': ring(8) },
      };
      const withUnit = (width: number): WaveformPlotInput => {
        const base = input({ ...unit, chartSize: { width, height: 400 } });
        return { ...base, model: { ...base.model, unit: 'V' } };
      };
      const topOf = (i: WaveformPlotInput) => (waveformPlotOption(i).grid as { top: number }).top;
      expect(topOf(withUnit(232 + 2 * 101))).toBe(36);
      expect(topOf(withUnit(232 + 2 * 101 - 1))).toBe(36 + 16);
      // Wrapped rows reach over the unit: a row's pitch per extra row, then the band.
      expect(topOf(withUnit(231 + 80))).toBe(36 + 22 + 16);
      // No unit, no band.
      expect(top({ ...two, railRight: 32, chartSize: { width: 231 + 80, height: 400 } })).toBe(58);
    });

    it('leaves the grid alone when the legend is off', () => {
      const off: Build = {
        ...two,
        state: { ...two.state, legend: false },
        railRight: 32,
        chartSize: { width: 200, height: 400 },
      };
      expect(top(off)).toBe(36);
    });
  });

  it('the tooltip works without the crosshair, and hides on its own toggle', () => {
    type Pointer = { axisPointer: { show: boolean; type: string } };
    const on = waveformPlotOption(input({ state: { crosshair: false, tooltip: true } }));
    expect((on.xAxis as Pointer).axisPointer).toMatchObject({ show: true, type: 'none' });
    expect((on.tooltip as { showContent: boolean }).showContent).toBe(true);
    const off = waveformPlotOption(input({ state: { crosshair: true, tooltip: false } }));
    expect((off.xAxis as Pointer).axisPointer).toMatchObject({ show: true, type: 'line' });
    expect((off.tooltip as { showContent: boolean }).showContent).toBe(false);
  });
});

describe('hover read-out', () => {
  const rollingRef = { kind: 'rolling' as const, seconds: 60 };
  // Two curves on two axes, persistence 4, a frozen shot, a rolling
  // reference with its ±3σ band: fifteen series.
  const b: Build = {
    state: { pvs: [A, B], persist: 4, reference: rollingRef, spread: 3, xs: XS },
    frames: {
      x: ramp(8, 324 / 7),
      live: {
        [A]: { frame: ramp(8, 0.0123456789, -0.083), trails: [ramp(8), ramp(8), ramp(8)] },
        [B]: { frame: ramp(8, 14.2136, 0.004), trails: [ramp(8), ramp(8), ramp(8)] },
      },
      held: { [A]: ramp(8) },
      rolling: {
        [A]: { mean: ramp(8, 0.01, -0.08), std: ramp(8, 0, 0.01), frames: 5, spanMs: 4000 },
        [B]: { mean: ramp(8, 14, 0.5), std: ramp(8, 0, 0.2), frames: 5, spanMs: 4000 },
      },
    },
    egu: { [A]: 'V', [B]: 'V·ns' },
  };
  type Pointer = { axisPointer: { show: boolean; triggerTooltip?: boolean } };
  type Quiet = SeriesLike & { tooltip?: { show: boolean } };

  it('is triggered by the X axis alone, so the box reads at one x', () => {
    const two = waveformPlotOption(input(b));
    expect((two.xAxis as Pointer).axisPointer.triggerTooltip).toBeUndefined();
    const axes = two.yAxis as Pointer[];
    expect(axes.map((a) => a.axisPointer.triggerTooltip)).toEqual([false, false]);
    // The crosshair's horizontal line stays.
    expect(axes.every((a) => a.axisPointer.show)).toBe(true);
    const one = waveformPlotOption(input());
    expect((one.yAxis as Pointer).axisPointer).toMatchObject({ show: true, triggerTooltip: false });
  });

  it('keeps trails and a frozen shot out of the tooltip', () => {
    const s = series(b) as Quiet[];
    const quiet = s.filter((x) => x.tooltip?.show === false).map((x) => x.id);
    expect(quiet.sort()).toEqual(
      [
        bandId(A, 'lo'),
        bandId(A, 'hi'),
        bandId(B, 'lo'),
        bandId(B, 'hi'),
        ...[1, 2, 3].flatMap((age) => [trailId(A, age), trailId(B, age)]),
        heldId(A),
      ].sort()
    );
    const points = series({ ...b, state: { ...b.state, styles: { [A]: { lineType: 'points' } } } });
    expect((points as Quiet[]).find((x) => x.id === trailId(A, 1))?.tooltip).toEqual({
      show: false,
    });
  });

  it('prints one row per curve and one per reference, however many shots are overlaid', () => {
    const option = waveformPlotOption(input(b));
    const format = (option.tooltip as { formatter: (params: unknown) => string }).formatter;
    // Every series at element 3, as an unfiltered axis tooltip would hand them over.
    const params = (option.series as SeriesLike[]).map((x) => ({ seriesId: x.id, dataIndex: 3 }));
    expect(params.length).toBe(15);
    const lines = format(params)
      .replace(/<br\/>/g, '\n')
      .replace(/<\/div>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .split('\n')
      .filter((line) => line !== '');
    expect(lines).toEqual([
      '138.86',
      `${A}: -0.04596 V`,
      `${B}: 42.64 V·ns`,
      `${A} (rolling 60 s): -0.05000 V`,
      `${B} (rolling 60 s): 42.50 V·ns`,
    ]);
  });

  it('reads a PV reference in its axis’s unit', () => {
    const option = waveformPlotOption(
      input({
        state: { pvs: [A], reference: { kind: 'pv', pv: R } },
        frames: { live: { [A]: { frame: ramp(8, 0.5) } }, reference: ramp(8, 0.25) },
        egu: { [A]: 'mA', [R]: 'mA' },
      })
    );
    const format = (option.tooltip as { formatter: (params: unknown) => string }).formatter;
    const html = format([
      { seriesId: REF_ID, dataIndex: 4 },
      { seriesId: liveId(A), dataIndex: 4 },
    ]);
    expect(html).toContain(`${A}</span>: 2.000 mA`);
    expect(html).toContain(`${R}</span>: 1.000 mA`);
    expect(html.indexOf(`${A}<`)).toBeLessThan(html.indexOf(`${R}<`));
  });
});

describe('element range and decimation', () => {
  it('the element range applies to every series and the x column', () => {
    const frame = ramp(10);
    const xs = ramp(10, 1, 100);
    const t1 = ramp(10, 2);
    const b: Build = {
      state: { xs: XS, persist: 2, elems: { first: 2, last: 5 } },
      frames: { live: { [A]: { frame, trails: [t1] } }, x: xs },
    };
    expect(Array.from(column(b, 'x'))).toEqual([102, 103, 104, 105]);
    expect(Array.from(column(b, liveId(A)))).toEqual([2, 3, 4, 5]);
    expect(Array.from(column(b, trailId(A, 1)))).toEqual([4, 6, 8, 10]);
    // a view on the ring's storage, never a copy
    expect(column(b, liveId(A)).buffer).toBe(frame.buffer);
  });

  it('the index column starts at the first element of the range', () => {
    expect(Array.from(column({ state: { elems: { first: 6 } } }, 'x'))).toEqual([6, 7]);
  });

  it('decimation caps drawn points after the range', () => {
    const n = 10_000;
    const b: Build = {
      state: { dec: 256, elems: { first: 1000 } },
      frames: { live: { [A]: { frame: ramp(n) } } },
    };
    const y = column(b, liveId(A));
    const x = column(b, 'x');
    expect(y.length).toBeLessThanOrEqual(256);
    expect(x.length).toBe(y.length);
    expect(x[0]).toBe(1000);
    expect(y[0]).toBe(1000);
    expect(x[x.length - 1]).toBe(n - 1);
    expect(y[y.length - 1]).toBe(n - 1);
  });

  it('decimation keeps the extremes and a dead element as a gap', () => {
    const frame = ramp(1000, 0);
    frame[500] = 99;
    frame[700] = NaN;
    const y = column({ state: { dec: 256 }, frames: { live: { [A]: { frame } } } }, liveId(A));
    expect(Math.max(...Array.from(y).filter(Number.isFinite))).toBe(99);
    expect(Array.from(y).some(Number.isNaN)).toBe(true);
  });

  it('decimation off (0) or under the cap draws every element', () => {
    const frame = ramp(5000);
    expect(column({ state: { dec: 0 }, frames: { live: { [A]: { frame } } } }, liveId(A))).toBe(
      frame
    );
    expect(column({ state: { dec: 5000 }, frames: { live: { [A]: { frame } } } }, liveId(A))).toBe(
      frame
    );
  });

  it('decimateInto writes bucket extremes in element order', () => {
    const src = new Float64Array([0, 5, 1, 1, -3, 2, 0, 0]);
    const xs = new Float64Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const outY = new Float64Array(4);
    const outX = new Float64Array(4);
    decimateInto(src, xs, 2, outY, outX);
    expect(Array.from(outY)).toEqual([0, 5, -3, 2]);
    expect(Array.from(outX)).toEqual([0, 3, 4, 7]);
  });
});

describe('line types and bars', () => {
  it('maps line, step and points', () => {
    const s = series({
      state: { pvs: [A, B, R], styles: { [B]: { lineType: 'step' }, [R]: { lineType: 'points' } } },
      frames: {
        live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) }, [R]: { frame: ramp(8) } },
      },
    });
    expect(s[0]).toMatchObject({ type: 'line' });
    expect(s[0].step).toBeFalsy();
    expect(s[1]).toMatchObject({ type: 'line', step: 'middle' });
    expect(s[2]).toMatchObject({ type: 'scatter' });
  });

  it('draws each dash with Trace’s pattern for the same wire value', () => {
    const styles = {
      [A]: { lineStyle: 'dotted' as const },
      [B]: { lineStyle: 'dashDot' as const },
      [R]: { lineStyle: 'dashDotDot' as const },
    };
    const s = series({
      state: { pvs: [A, B, R, XS], styles },
      frames: {
        live: {
          [A]: { frame: ramp(8) },
          [B]: { frame: ramp(8) },
          [R]: { frame: ramp(8) },
          [XS]: { frame: ramp(8) },
        },
      },
    });
    expect(s.map((x) => x.lineStyle?.type)).toEqual([
      'dotted',
      [10, 4, 2, 4],
      [10, 4, 2, 4, 2, 4],
      'solid',
    ]);
  });

  it('bars overlay in one column per element, in large mode, with no trails', () => {
    const s = series({
      state: {
        pvs: [A, B],
        persist: 4,
        styles: { [A]: { lineType: 'bars' }, [B]: { lineType: 'bars' } },
      },
      frames: {
        live: {
          [A]: { frame: ramp(8), trails: [ramp(8), ramp(8)] },
          [B]: { frame: ramp(8), trails: [ramp(8)] },
        },
      },
    });
    expect(s.map((x) => x.id)).toEqual([liveId(A), liveId(B)]);
    for (const bar of s) expect(bar).toMatchObject({ type: 'bar', large: true, barGap: '-100%' });
  });

  it('colours: pinned style, else the automatic colour by position', () => {
    const s = series({
      state: { pvs: [A, B], styles: { [B]: { color: '#123456' } } },
      frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) } } },
    });
    expect(s[0].color).toBe(autoYColor(0));
    expect(s[1].color).toBe('#123456');
  });

  it('hidden curves are not drawn', () => {
    const ids = series({
      state: { pvs: [A, B], hidden: { [B]: true } },
      frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) } } },
    }).map((s) => s.id);
    expect(ids).toEqual([liveId(A)]);
  });
});

describe('reference', () => {
  it('draws dashed by default', () => {
    const s = series({
      state: { reference: { kind: 'pv', pv: R } },
      frames: { reference: ramp(8) },
    });
    expect(s[0]).toMatchObject({ id: REF_ID, type: 'line' });
    expect(s[0].lineStyle!.type).toBe('dashed');
    expect(s[0].areaStyle).toBeUndefined();
  });

  it('draws as a band', () => {
    const s = series({
      state: { reference: { kind: 'pv', pv: R }, drawAs: 'band' },
      frames: { reference: ramp(8) },
    });
    expect(s[0].areaStyle).toBeDefined();
  });

  it('Δ subtracts the reference and does not draw it', () => {
    const b: Build = {
      state: { reference: { kind: 'pv', pv: R }, delta: true },
      frames: { live: { [A]: { frame: ramp(8, 2) } }, reference: ramp(8) },
    };
    expect(series(b).map((s) => s.id)).toEqual([liveId(A)]);
    expect(Array.from(column(b, liveId(A)))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('Δ against a snapshot subtracts each curve’s own entry, re-using buffers', () => {
    const frame = ramp(8, 3);
    const buffers = new WaveformPlotBuffers();
    const b: Build = {
      state: { reference: { kind: 'snapshot', frames: { [A]: frame }, time: 5 }, delta: true },
      frames: { live: { [A]: { frame } } },
      buffers,
    };
    const first = column(b, liveId(A));
    expect(Array.from(first)).toEqual(new Array(8).fill(0));
    expect(column(b, liveId(A))).toBe(first);
  });

  it('Δ keeps NaN where either side is NaN', () => {
    const ref = ramp(8);
    ref[2] = NaN;
    const b: Build = {
      state: { reference: { kind: 'pv', pv: R }, delta: true },
      frames: { live: { [A]: { frame: ramp(8) } }, reference: ref },
    };
    expect(Number.isNaN(column(b, liveId(A))[2])).toBe(true);
  });
});

describe('rolling reference and the spread band', () => {
  const mean = ramp(8, 1, 10);
  const std = Float64Array.from({ length: 8 }, () => 0.5);
  const rollingFrames = { [A]: { mean, std, frames: 5, spanMs: 4000 } };
  const rollingRef = { kind: 'rolling' as const, seconds: 60 };

  it('draws each curve’s rolling mean dashed, named "(rolling 60 s)", with its ±1σ band stacked behind', () => {
    const b: Build = {
      state: { reference: rollingRef },
      frames: { live: { [A]: { frame: ramp(8, 1, 10.2) } }, rolling: rollingFrames },
    };
    const s = series(b);
    expect(s.map((x) => x.id)).toEqual([refId(A), bandId(A, 'lo'), bandId(A, 'hi'), liveId(A)]);
    expect(s[0]).toMatchObject({ name: `${A} (rolling 60 s)`, color: autoYColor(0) });
    expect(s[0].lineStyle!.type).toBe('dashed');
    expect(s[1]).toMatchObject({ type: 'line', stack: `band:${A}`, silent: true });
    expect(s[1].areaStyle).toBeUndefined();
    expect(s[2].areaStyle).toBeDefined();
    expect(Array.from(column(b, bandId(A, 'lo')))).toEqual(Array.from(mean, (m) => m - 0.5));
    expect(Array.from(column(b, bandId(A, 'hi')))).toEqual(new Array(8).fill(1));
    const option = waveformPlotOption(input(b));
    expect((option.legend as { data: string[] }).data).toEqual([`${A} (rolling 60 s)`, A]);
  });

  it('in Δ the band sits around zero, scaled by Spread band; none at 0', () => {
    const b: Build = {
      state: { reference: rollingRef, delta: true, spread: 2 },
      frames: { live: { [A]: { frame: ramp(8, 1, 10.2) } }, rolling: rollingFrames },
    };
    expect(series(b).map((x) => x.id)).toEqual([bandId(A, 'lo'), bandId(A, 'hi'), liveId(A)]);
    expect(Array.from(column(b, bandId(A, 'lo')))).toEqual(new Array(8).fill(-1));
    expect(Array.from(column(b, bandId(A, 'hi')))).toEqual(new Array(8).fill(2));
    expect(column(b, liveId(A))[0]).toBeCloseTo(0.2, 12);
    const off: Build = { ...b, state: { ...b.state, spread: 0 } };
    expect(series(off).map((x) => x.id)).toEqual([liveId(A)]);
  });

  it('under decimation the band top is the decimated upper edge; no band on a log axis', () => {
    const n = 5000;
    const live = ramp(n, 0.001, 10);
    const sigma = Float64Array.from({ length: n }, (_, i) => 0.1 + 0.05 * Math.sin(i / 7));
    const b: Build = {
      state: { reference: rollingRef, dec: 256 },
      frames: {
        live: { [A]: { frame: live } },
        rolling: { [A]: { mean: live, std: sigma, frames: 5, spanMs: 1 } },
      },
    };
    const lo = column(b, bandId(A, 'lo'));
    const hi = column(b, bandId(A, 'hi'));
    expect(lo.length).toBe(256);
    const upper = new Float64Array(256);
    const x = ramp(n);
    decimateInto(
      Float64Array.from(live, (v, i) => v + sigma[i]),
      x,
      128,
      upper,
      null
    );
    for (let i = 0; i < 256; i++) {
      expect(hi[i]).toBeGreaterThanOrEqual(0);
      expect(lo[i] + hi[i]).toBeCloseTo(upper[i], 9);
    }
    const log: Build = { ...b, state: { ...b.state, yScale: { log: true } } };
    expect(series(log).map((s) => s.id)).toEqual([refId(A), liveId(A)]);
  });

  it('a curve without a window yet draws neither a reference nor a band; a snapshot frozen from one keeps its band', () => {
    const empty: Build = {
      state: { reference: rollingRef },
      frames: { live: { [A]: { frame: ramp(8) } }, rolling: {} },
    };
    expect(series(empty).map((x) => x.id)).toEqual([liveId(A)]);
    const frozen: Build = {
      state: {
        reference: {
          kind: 'snapshot',
          frames: { [A]: mean },
          spread: { [A]: std },
          time: 1,
          rolling: 60,
        },
      },
      frames: { live: { [A]: { frame: ramp(8) } } },
    };
    const s = series(frozen);
    expect(s.map((x) => x.id)).toEqual([refId(A), bandId(A, 'lo'), bandId(A, 'hi'), liveId(A)]);
    expect(s[0].name).toBe(`${A} (snapshot of rolling 60 s)`);
  });
});

describe('the right y axis (a second unit)', () => {
  interface YAxisLike {
    type: string;
    name: string;
    position?: string;
    min?: number;
    max?: number;
    splitLine: { show: boolean };
    axisLine?: { show: boolean; lineStyle: { color: string } };
    axisLabel: { color: string };
    nameTextStyle: { color: string };
  }
  const C = 'WF:C';
  const theme = drawingThemeFor('dark');
  const two: Build = {
    state: { pvs: [A, B] },
    frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8, 2) } } },
    egu: { [A]: 'V', [B]: 'V·s' },
  };
  const yAxes = (b: Build) => waveformPlotOption(input(b)).yAxis as YAxisLike[];
  const byId = (b: Build) => new Map(series(b).map((x) => [x.id, x]));

  it('is absent with one unit: one yAxis object, no yAxisIndex, the plain right inset', () => {
    const one: Build = { ...two, egu: { [A]: 'V', [B]: 'V' } };
    const o = waveformPlotOption(input(one));
    expect(Array.isArray(o.yAxis)).toBe(false);
    expect((o.yAxis as YAxisLike).name).toBe('V');
    expect(series(one).every((x) => x.yAxisIndex === undefined)).toBe(true);
    expect((o.grid as { right: number }).right).toBe(24);
  });

  it('carries the second unit on the right, with its curves on axis 1', () => {
    const o = waveformPlotOption(input(two));
    const [left, right] = yAxes(two);
    expect(left.name).toBe('V');
    expect(left.position).toBeUndefined();
    expect(right).toMatchObject({ name: 'V·s', position: 'right', type: 'value' });
    expect(byId(two).get(liveId(A))?.yAxisIndex).toBeUndefined();
    expect(byId(two).get(liveId(B))?.yAxisIndex).toBe(1);
    expect((o.grid as { right: number }).right).toBe(64);
  });

  it('draws grid lines from the left axis only', () => {
    const [left, right] = yAxes(two);
    expect(left.splitLine.show).toBe(true);
    expect(right.splitLine.show).toBe(false);
  });

  it('scales each axis from its own state: yScale left, y2Scale right', () => {
    const b: Build = {
      ...two,
      state: {
        ...two.state,
        yScale: { auto: false, min: -1, max: 1 },
        y2Scale: { auto: false, min: 0, max: 8, log: true },
      },
    };
    const [left, right] = yAxes(b);
    expect(left).toMatchObject({ type: 'value', min: -1, max: 1 });
    expect(right).toMatchObject({ type: 'log', min: 0, max: 8 });
    const auto = yAxes({ ...two, state: { ...two.state, y2Scale: { min: 0, max: 8 } } })[1];
    expect(auto.min).toBeUndefined();
  });

  it("colours an axis with its one curve's colour, and keeps the theme's on a shared one", () => {
    const [left, right] = yAxes(two);
    expect(left.axisLine).toEqual({ show: true, lineStyle: { color: autoYColor(0) } });
    expect(left.axisLabel.color).toBe(autoYColor(0));
    expect(right.nameTextStyle.color).toBe(autoYColor(1));
    const shared: Build = {
      state: { pvs: [A, C, B] },
      frames: {
        live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8) }, [C]: { frame: ramp(8) } },
      },
      egu: { [A]: 'V', [C]: 'V', [B]: 'V·s' },
    };
    const [l2, r2] = yAxes(shared);
    expect(l2.axisLabel.color).toBe(theme.axisLabel);
    expect(l2.axisLine?.lineStyle.color).toBe(theme.axisLine);
    expect(r2.axisLabel.color).toBe(autoYColor(2));
  });

  it('draws a PV reference of the second unit, and a snapshot entry, on the right axis', () => {
    const ref: Build = {
      state: { pvs: [A], reference: { kind: 'pv', pv: R } },
      frames: { live: { [A]: { frame: ramp(8) } }, reference: ramp(8) },
      egu: { [A]: 'V', [R]: 'V·s' },
    };
    expect(byId(ref).get(REF_ID)?.yAxisIndex).toBe(1);
    const snap: Build = {
      ...two,
      state: {
        ...two.state,
        reference: { kind: 'snapshot', frames: { [A]: ramp(8), [B]: ramp(8) }, time: 0 },
      },
    };
    expect(byId(snap).get(refId(A))?.yAxisIndex).toBeUndefined();
    expect(byId(snap).get(refId(B))?.yAxisIndex).toBe(1);
  });

  it('draws no spread band on a log axis, and only on that axis', () => {
    const rolling: Build = {
      ...two,
      state: { ...two.state, reference: { kind: 'rolling', seconds: 60 }, y2Scale: { log: true } },
      frames: {
        ...two.frames,
        rolling: {
          [A]: { mean: ramp(8), std: ramp(8, 0, 1), frames: 4, spanMs: 3000 },
          [B]: { mean: ramp(8), std: ramp(8, 0, 1), frames: 4, spanMs: 3000 },
        },
      },
    };
    const ids = series(rolling).map((x) => x.id);
    expect(ids).toContain(bandId(A, 'lo'));
    expect(ids).not.toContain(bandId(B, 'lo'));
  });

  it("gives the right axis's unit a band when the legend reaches over it", () => {
    // Units "V" (10 px, left, centred 64 px in) and "V·s" (30 px, right,
    // centred 64 px in from the right): the right one reaches 64 + 15 px in.
    // Two entries: 2 × 32 px of icon and gap, 40 px of text, 8 px between.
    const top = (width: number) =>
      (
        waveformPlotOption(input({ ...two, chartSize: { width, height: 400 } })).grid as {
          top: number;
        }
      ).top;
    const row = 2 * 32 + 2 * 40 + 8;
    expect(top(row + 2 * (79 + 8))).toBe(36);
    expect(top(row + 2 * (79 + 8) - 1)).toBe(36 + 16);
  });
});

describe('chart source', () => {
  const b: Build = {
    state: { pvs: [A, B], persist: 2, reference: { kind: 'pv', pv: R }, xs: XS },
    frames: {
      live: { [A]: { frame: ramp(8), trails: [ramp(8)] }, [B]: { frame: ramp(8) } },
      reference: ramp(8),
      x: ramp(8),
    },
  };

  it('tool: the option without series', () => {
    const tool = selectToolFragment(input(b)) as Record<string, unknown>;
    expect(tool.series).toBeUndefined();
    expect(tool.xAxis).toBeDefined();
    expect(toolCodeFragment(input(b))).not.toMatch(/series/);
  });

  it('prints through codeFragment with data elided', () => {
    expect(toolCodeFragment(input(b))).toBe(codeFragment(selectToolFragment(input(b))));
    expect(toolCodeFragment(input(b))).toMatch(/points \*\//);
  });
});

describe('axis tick labels', () => {
  // The text of every label ECharts draws for this build, rendered server-side.
  function labels(b: Build, width = 660): string[] {
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height: 360 });
    chart.setOption(waveformPlotOption({ ...input(b), chartSize: { width, height: 360 } }));
    const svg = chart.renderToSVGString();
    chart.dispose();
    return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  }
  const hostBase = (end: number): Build => ({
    state: { xs: XS },
    frames: { x: ramp(8, end / 7), live: { [A]: { frame: ramp(8, 0.1) } } },
  });

  it('ends an X axis on a host time base at the ticks’ precision', () => {
    const text = labels(hostBase(699.9999847891354));
    expect(text).toContain('700');
    expect(text.some((t) => t.includes('699.99'))).toBe(false);
    const short = labels(hostBase(29.882864254153574));
    expect(short).toContain('30');
    expect(short.some((t) => t.includes('29.88'))).toBe(false);
  });

  it('rounds both ends of a zoomed X axis and a zoomed left and right Y axis', () => {
    const zoom = { auto: false, min: 0.9001429396966795, max: 1.4123456789 };
    const text = labels({
      state: { pvs: [A, B], xs: XS, xScale: zoom, yScale: zoom, y2Scale: zoom },
      frames: {
        x: ramp(8, 0.25),
        live: { [A]: { frame: ramp(8, 0.25) }, [B]: { frame: ramp(8, 0.25) } },
      },
      egu: { [A]: 'V', [B]: 'A' },
    });
    expect(text.filter((t) => t === '0.9').length).toBe(3);
    expect(text.some((t) => /\d\.\d{4,}/.test(t))).toBe(false);
  });

  // A time base of 0 to 324 with ticks every 50, on two axes as the host
  // draws it: the grid is the chart's width less 64 px on each side. The
  // curves run from 1 to 1.7, so no Y label reads like an X label.
  const offGrid = (start: number, end: number): Build => ({
    state: { pvs: [A, B], xs: XS },
    frames: {
      x: ramp(8, (end - start) / 7, start),
      live: { [A]: { frame: ramp(8, 0.1, 1) }, [B]: { frame: ramp(8, 0.1, 1) } },
    },
    egu: { [A]: 'V', [B]: 'V·ns' },
  });

  it('drops the last tick’s label where the end’s label would meet it', () => {
    // 430 px: the end is 22 px from the tick at 300, less than a label's width.
    const narrow = labels(offGrid(0, 324), 430);
    expect(narrow).toContain('324');
    expect(narrow).not.toContain('300');
    expect(narrow).toContain('250');
    // 800 px: 50 px apart, room for both.
    const wide = labels(offGrid(0, 324), 800);
    expect(wide).toContain('324');
    expect(wide).toContain('300');
  });

  it('applies the same rule at the start of the axis', () => {
    const narrow = labels(offGrid(-12, 324), 430);
    expect(narrow).toContain('-12');
    expect(narrow).not.toContain('0');
    expect(narrow).toContain('50');
    const wide = labels(offGrid(-12, 324), 1000);
    expect(wide).toContain('-12');
    expect(wide).toContain('0');
  });

  it('keeps every label of an axis that ends on a tick, also on a narrow plot', () => {
    expect(labels(offGrid(0, 700), 430).filter((t) => /^\d+$/.test(t))).toEqual(
      expect.arrayContaining(['0', '100', '200', '300', '400', '500', '600', '700'])
    );
  });

  it('keeps the tick’s label where the end beside it prints none', () => {
    // 300.4 rounds to the tick at 300, so the end has no label of its own.
    for (const width of [430, 800]) {
      const text = labels(offGrid(0, 300.4), width);
      expect(text.filter((t) => t === '300').length).toBe(1);
      expect(text.some((t) => t.startsWith('300.'))).toBe(false);
    }
    const start = labels(offGrid(49.7, 324), 800);
    expect(start.filter((t) => t === '50').length).toBe(1);
  });

  it('prints a tiny right-axis tick in exponent form', () => {
    const text = labels({
      state: { pvs: [A, B] },
      frames: { live: { [A]: { frame: ramp(8) }, [B]: { frame: ramp(8, 1e-7) } } },
      egu: { [A]: 'V', [B]: 'A' },
    });
    expect(text).toContain('6e-7');
    expect(text.some((t) => t.startsWith('0.0000'))).toBe(false);
  });
});
