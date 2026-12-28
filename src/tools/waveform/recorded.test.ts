// The curves of a record in the Waveform chart. Each record is one the tool
// built itself (`waveformPart`), opened again through `recordedCurves`; no
// service is behind any of these views.

import * as echarts from 'echarts';
import { describe, expect, it } from 'vitest';
import type { Annotation } from '../../annotations/model';
import { drawingThemeFor } from '../../annotationTheme';
import { recordedCurves, type RecordedCurve, type RecordedView } from '../../record/recordedCurves';
import type { ToolRecord } from '../../record/types';
import { waveformDrawingAxes, waveformHiddenReason, WAVEFORM_AXIS2_ID } from './drawings';
import { recordedExport, waveformCsv, type WaveformExport } from './export';
import { waveformMeasureRows, waveformSnapSeries, waveformSwatches } from './measure';
import {
  CANVAS_RECORDED_EMPTY,
  deriveWaveformModel,
  LENGTH_MISMATCH,
  waveformNotice,
  type WaveformModel,
  type WaveformRingSummary,
} from './model';
import {
  bandId,
  liveId,
  recordedId,
  refId,
  renderedXSource,
  trailId,
  waveformPlotOption,
  X_COLUMN,
  type WaveformPlotInput,
} from './plotOption';
import { defaultWaveformState, type WaveformState } from './query';
import { waveformPart, type WaveformShown } from './record/build';
import type { WaveformFrames } from './WaveformController';

const A = 'WF:A';
const B = 'WF:B';
const C = 'WF:C';
const S = 'WF:S';
const R = 'WF:R';
const ROOM = 50_000_000;
const T0 = Date.UTC(2026, 11, 21, 17, 2, 29);
/** What a label says of data that arrived at T0. */
const AT_T0 = '2026-12-21 17:02:29 UTC';
const SOURCE = '1-20261221-0001';

const f = (...values: number[]) => Float64Array.from(values);
const of = (n: number, fn: (i: number) => number) =>
  Float64Array.from({ length: n }, (_, i) => fn(i));

interface View {
  state?: Partial<WaveformState>;
  live?: Record<string, Float64Array>;
  trails?: Record<string, Float64Array[]>;
  held?: Record<string, Float64Array>;
  rolling?: Record<string, { mean: Float64Array; std: Float64Array }>;
  reference?: Float64Array;
  x?: Float64Array;
  egu?: Record<string, string>;
  recorded?: RecordedView;
  ring?: Partial<WaveformRingSummary>;
}

/** A view as the controller publishes it. A view without live curves has no frames and no metadata. */
function shownOf(v: View): WaveformShown {
  const live = v.live ?? {};
  const state: WaveformState = { ...defaultWaveformState(), pvs: Object.keys(live), ...v.state };
  const ring = (a: Float64Array | undefined): WaveformRingSummary => ({
    connected: true,
    length: a?.length ?? null,
    resetEpoch: 0,
    arrival: T0,
    ...v.ring,
  });
  const rings = Object.fromEntries(Object.entries(live).map(([pv, a]) => [pv, ring(a)]));
  if (v.x !== undefined) rings[state.xs] = ring(v.x);
  if (v.reference !== undefined) rings[R] = ring(v.reference);
  const entries = Object.entries(v.rolling ?? {});
  const model = deriveWaveformModel({
    state,
    rings,
    meta: Object.fromEntries(state.pvs.map((pv) => [pv, { egu: v.egu?.[pv] ?? 'mm' }])),
    metaTimedOut: false,
    metaExpired: { [R]: true },
    rolling: Object.fromEntries(entries.map(([pv]) => [pv, 5])),
    ...(v.recorded === undefined ? {} : { recorded: v.recorded }),
  });
  const now = { from: T0, to: T0 };
  const frames: WaveformFrames = {
    live: Object.fromEntries(
      Object.entries(live).map(([pv, frame]) => {
        const trails = v.trails?.[pv] ?? [];
        return [pv, { frame, time: now, trails, trailTimes: trails.map((_, k) => T0 - 1000 + k) }];
      })
    ),
    reference: v.reference ?? null,
    referenceTime: v.reference === undefined ? null : T0,
    x: v.x ?? null,
    time: state.pvs.length === 0 ? null : T0,
    rolling: Object.fromEntries(
      entries.map(([pv, r]) => [pv, { ...r, frames: 5, spanMs: 60_000 }])
    ),
    rollingTimes: Object.fromEntries(entries.map(([pv]) => [pv, { from: T0 - 60_000, to: T0 }])),
  };
  return {
    mode: 'live',
    state,
    model,
    frames,
    held: v.held === undefined ? null : { time: T0, live: v.held },
    drawingsHidden: false,
    theme: drawingThemeFor('dark'),
    pixelRatio: 1,
    channelInfo: (pv) => ({ connected: true, units: v.egu?.[pv] ?? 'mm' }),
    ...(v.recorded === undefined ? {} : { recorded: { ...v.recorded, statistics: [] } }),
  };
}

/** The view logged, and the record opened again. */
function reopened(v: View, show: 'live' | 'recorded', maxBytes = ROOM): RecordedView {
  const { tool, ...part } = waveformPart(shownOf(v), maxBytes);
  const record: ToolRecord = {
    ...part,
    format: 'canopy-screen-record',
    version: 1,
    kind: 'tool',
    origin: 'window',
    valueSource: 'live',
    target: null,
    capturedAt: new Date(T0).toISOString(),
    tool: { ...tool, title: 'Waveform' },
  };
  // As it comes back from a logbook.
  return recordedCurves(JSON.parse(JSON.stringify(record)) as ToolRecord, SOURCE, show);
}

/** The snapshots of a view opened from a record, with every element, as the state holds them. */
function returnedReference(view: RecordedView): WaveformState['reference'] {
  const frames = view.snapshots.map(({ channel, reference, i, ref }) => {
    const all = new Float64Array(reference.length ?? 0).fill(NaN);
    i.forEach((element, k) => (all[element] = ref[k] ?? NaN));
    return [channel, all];
  });
  return { kind: 'snapshot', time: T0, frames: Object.fromEntries(frames) };
}

const inputOf = (shown: WaveformShown): WaveformPlotInput => ({
  ...shown,
  frames: shown.held === null ? shown.frames : { ...shown.frames, held: shown.held.live },
  widthPx: Number.POSITIVE_INFINITY,
});

interface SeriesLike {
  id: string;
  name: string;
  datasetIndex: number;
  yAxisIndex?: number;
  lineStyle?: { type?: unknown };
}

function chart(v: View) {
  const input = inputOf(shownOf(v));
  const option = waveformPlotOption(input);
  const series = option.series as SeriesLike[];
  const datasets = [option.dataset].flat() as { source: Record<string, Float64Array> }[];
  const seriesOf = (id: string) => {
    const found = series.find((s) => s.id === id);
    if (found === undefined) throw new Error(`no series ${id} in ${series.map((s) => s.id)}`);
    return found;
  };
  return {
    option,
    model: input.model,
    ids: series.map((s) => s.id),
    series: seriesOf,
    y: (id: string) => Array.from(datasets[seriesOf(id).datasetIndex].source[id]),
    x: (id: string) => Array.from(datasets[seriesOf(id).datasetIndex].source[X_COLUMN]),
    legend: (option.legend as { data: string[] }).data,
    hover: (at: Record<string, number>) =>
      (option.tooltip as { formatter: (p: unknown) => string }).formatter(
        Object.entries(at).map(([seriesId, dataIndex]) => ({ seriesId, dataIndex }))
      ),
  };
}

/** The lines the chart draws for a view: the number of subpaths and the box of each path. */
function paths(v: View) {
  const c = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: 400 });
  c.setOption({ ...chart(v).option, legend: { show: false } });
  const svg = c.renderToSVGString();
  c.dispose();
  return [...svg.matchAll(/<path d="([^"]*)"([^>]*)>/g)].map(([, d, rest]) => ({ d, rest }));
}

const snapshot = (frames: Record<string, Float64Array>): WaveformState['reference'] => ({
  kind: 'snapshot',
  time: T0,
  frames,
});

const FRAME = f(3, 5, NaN, 9);
const SNAP = f(1, 2, 3, 4);

describe('a recorded curve', () => {
  const recorded = reopened({ live: { [A]: FRAME } }, 'recorded');
  const id = recordedId(liveId(A));

  it('is drawn without any live curve, as stored, with its gap', () => {
    const c = chart({ recorded });
    expect(c.ids).toEqual([id]);
    expect(c.x(id)).toEqual([0, 1, 2, 3]);
    expect(c.y(id)).toEqual([3, 5, NaN, 9]);
    expect(c.model.canvas).toEqual({ kind: 'ready' });
    expect(waveformNotice(c.model)).toBeNull();
  });

  it('stands beside a live curve of the same channel, each at its own length', () => {
    const c = chart({ recorded, live: { [A]: f(1, 2) } });
    expect(c.ids).toEqual([id, liveId(A)]);
    expect(c.y(id)).toEqual([3, 5, NaN, 9]);
    expect(c.y(liveId(A))).toEqual([1, 2]);
    expect(c.x(liveId(A))).toEqual([0, 1]);
    // The live columns stay in the first dataset, the shared one.
    expect(c.series(liveId(A)).datasetIndex).toBe(0);
  });

  it('says when it was recorded in the legend and the read-out, which gives its own x', () => {
    const many = reopened(
      { live: { [A]: of(8, (i) => i * 10) }, state: { elems: { first: 5 } } },
      'recorded'
    );
    const c = chart({ recorded: many, live: { [A]: f(1, 2) } });
    expect(c.legend).toEqual([A, `${A}, ${AT_T0}`]);
    const alone = c.hover({ [id]: 1 });
    expect(alone).toContain(`${A}, ${AT_T0}</span>: 60.00 mm`);
    expect(alone).toMatch(/margin-bottom:4px">6(\.0+)?</);
    expect(c.hover({ [liveId(A)]: 1 })).not.toContain(AT_T0);
  });

  it('keeps decimated points at the positions they were drawn at', () => {
    const wave = of(9000, (i) => Math.sin(i / 40));
    const live: View = { live: { [A]: wave } };
    const drawn = chart(live);
    const c = chart({ recorded: reopened(live, 'recorded') });
    expect(c.x(id)).toEqual(drawn.x(liveId(A)));
    expect(c.y(id)).toEqual(drawn.y(liveId(A)));
  });

  it('comes back as it is when the view is logged again', () => {
    const again = reopened({ recorded, live: { [B]: f(1, 2) } }, 'recorded');
    expect(again.curves[0]).toEqual(recorded.curves[0]);
    const c = chart({ recorded: again });
    expect(c.y(id)).toEqual([3, 5, NaN, 9]);
    expect(c.legend).toEqual([`${A}, ${AT_T0}`, `${B}, ${AT_T0}`]);
  });

  it('without data leaves a message, not a request for a PV', () => {
    const none = reopened({ live: { [A]: f() } }, 'recorded');
    expect(none.curves[0].columns).toBeNull();
    const c = chart({ recorded: none });
    expect(c.ids).toEqual([]);
    expect(c.model.canvas).toEqual({ kind: 'recorded-empty', message: CANVAS_RECORDED_EMPTY });
  });

  it('is drawn from a record that states no style', () => {
    const curve: RecordedCurve = { ...recorded.curves[0], look: {}, role: 'held' };
    const c = chart({ recorded: { curves: [curve], snapshots: [] } });
    expect(c.y(id)).toEqual([3, 5, NaN, 9]);
    expect(c.series(id).lineStyle?.type).toBe('dotted');
  });
});

describe('trails, a frozen shot and the line of a reference', () => {
  const view: View = {
    live: { [A]: f(4, 4) },
    trails: { [A]: [f(1, 1), f(2, 2)] },
    held: { [A]: f(7, 7) },
    state: { persist: 3, reference: snapshot({ [A]: f(1, 3) }) },
  };
  const line = recordedId(refId(A));
  const newest = recordedId(trailId(A, 1));

  it('are drawn behind their curve, and only the trails are kept out of the legend', () => {
    const c = chart({ recorded: reopened(view, 'recorded'), state: view.state });
    expect(c.ids[0]).toBe(line);
    expect(c.ids.at(-1)).toBe(recordedId(liveId(A)));
    expect(c.y(newest)).toEqual([2, 2]);
    expect(c.legend).toHaveLength(3);
    expect(c.legend).toContain(`${A}, held, ${AT_T0}`);
  });

  it('the line is not drawn while the reference is subtracted', () => {
    const state = { ...view.state, delta: true };
    const c = chart({ recorded: reopened(view, 'recorded'), state });
    expect(c.ids).not.toContain(line);
    expect(c.y(newest)).toEqual([1, -1]);
    expect(waveformNotice(c.model)).toBeNull();
  });
});

describe('switching the subtraction', () => {
  const id = recordedId(liveId(A));
  const reference = snapshot({ [A]: SNAP });

  it('off gives the captured frame back', () => {
    const recorded = reopened(
      { live: { [A]: f(0.3, 0.7, NaN, 9.1) }, state: { reference, delta: true } },
      'recorded'
    );
    const on = chart({ recorded, state: { reference, delta: true } });
    expect(on.y(id)[3]).toBeCloseTo(5.1);
    const off = chart({ recorded, state: { reference, delta: false } });
    const y = off.y(id);
    expect(y[0]).toBeCloseTo(0.3);
    expect(y[1]).toBeCloseTo(0.7);
    expect(y[2]).toBeNaN();
    expect(y[3]).toBeCloseTo(9.1);
  });

  it('on subtracts the kept reference from a curve that was drawn whole', () => {
    const recorded = reopened({ live: { [A]: FRAME }, state: { reference } }, 'recorded');
    expect(chart({ recorded, state: { reference } }).y(id)).toEqual([3, 5, NaN, 9]);
    expect(chart({ recorded, state: { reference, delta: true } }).y(id)).toEqual([2, 3, NaN, 5]);
  });

  it('changes nothing on a curve without a kept reference', () => {
    const recorded = reopened({ live: { [A]: FRAME } }, 'recorded');
    expect(chart({ recorded, state: { reference, delta: true } }).y(id)).toEqual([3, 5, NaN, 9]);
  });

  it('takes the ±kσ band along: around the reference, then around zero', () => {
    const rolling = { [A]: { mean: f(10, 20), std: f(1, 2) } };
    const state: Partial<WaveformState> = {
      reference: { kind: 'rolling', seconds: 60 },
      spread: 3,
    };
    const recorded = reopened({ live: { [A]: f(11, 19) }, rolling, state }, 'recorded');
    const [lo, hi] = [bandId(id, 'lo'), bandId(id, 'hi')];
    const off = chart({ recorded, state });
    expect([off.y(lo), off.y(hi)]).toEqual([
      [7, 14],
      [6, 12],
    ]);
    const on = chart({ recorded, state: { ...state, delta: true } });
    expect(on.y(id)).toEqual([1, -1]);
    expect([on.y(lo), on.y(hi)]).toEqual([
      [-3, -6],
      [6, 12],
    ]);
    const without = [{ spread: 0 }, { yScale: { log: true } }];
    for (const patch of without) {
      const c = chart({ recorded, state: { ...state, ...patch } });
      expect(c.ids).toEqual([recordedId(refId(A)), id]);
    }
  });
});

describe('a band whose lower edge is below zero', () => {
  it('is filled from the lower edge to the upper one', () => {
    const n = 3;
    const area = paths({
      live: { [A]: f(0, 0, 0) },
      rolling: { [A]: { mean: new Float64Array(n), std: new Float64Array(n).fill(1) } },
      state: {
        reference: { kind: 'rolling', seconds: 60 },
        delta: true,
        spread: 2,
        yScale: { auto: false, min: -4, max: 4 },
      },
    }).find(({ rest }) => rest.includes('fill-opacity="0.18"'));
    const ys = [...area!.d.matchAll(/[ML ]?(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));
    // The grid is 36 to 352 px high, so ±2 of ±4 is 115 and 273 px.
    expect(Math.min(...ys)).toBeCloseTo(115, 0);
    expect(Math.max(...ys)).toBeCloseTo(273, 0);
  });
});

describe('a snapshot that came back without all its elements', () => {
  const N = 8192;
  const id = liveId(A);
  const wave = of(N, (i) => 5 + Math.sin(i / 300));
  const captured: View = {
    live: { [A]: of(N, (i) => 5 + Math.cos(i / 300)) },
    state: { reference: snapshot({ [A]: wave }), delta: true },
  };
  const back = reopened(captured, 'live', 60_000);
  const { i: elements, ref } = back.snapshots[0];
  const live = of(N, (i) => i / 1000);
  // The ring of a view opened now is younger than the snapshot.
  const opened = (delta: boolean, extra: View = {}): View => ({
    live: { [A]: live },
    ring: { resetEpoch: T0 + 86_400_000 },
    recorded: back,
    ...extra,
    state: { reference: returnedReference(back), delta, ...extra.state },
  });

  it('draws the difference at exactly the elements it holds, and says so', () => {
    expect(elements.length).toBeGreaterThan(100);
    expect(elements.length).toBeLessThan(4096);
    const c = chart(opened(true));
    expect(c.x(id)).toEqual(elements);
    c.y(id).forEach((y, k) => expect(y).toBeCloseTo(live[elements[k]] - ref[k]!));
    expect(c.model.live[0].chip).toBe(`${elements.length} of ${N} elements`);
    expect(waveformNotice(c.model)).toContain(`holds ${elements.length} of ${N} elements`);
  });

  it('draws it as one connected line', () => {
    const color = '#123456';
    const lines = paths(opened(true, { state: { styles: { [A]: { color } } } })).filter(
      ({ rest }) => rest.includes(`stroke="${color}"`)
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].d.match(/M/g)).toHaveLength(1);
    expect(lines[0].d.length).toBeGreaterThan(elements.length);
  });

  it('breaks it only where the snapshot or the curve has a gap', () => {
    const [snapGap, liveGap] = [10, 20];
    const holed: RecordedView = {
      ...back,
      snapshots: [{ ...back.snapshots[0], ref: ref.map((v, k) => (k === snapGap ? null : v)) }],
    };
    const broken = live.map((v, i) => (i === elements[liveGap] ? NaN : v));
    const state = { reference: returnedReference(holed) };
    const y = chart(opened(true, { live: { [A]: broken }, recorded: holed, state })).y(id);
    expect(y.flatMap((v, k) => (Number.isNaN(v) ? [k] : []))).toEqual([snapGap, liveGap]);
  });

  it('is drawn whole without the subtraction, beside the snapshot at its elements', () => {
    const c = chart(opened(false, { state: { dec: 0 } }));
    expect(c.y(id)).toEqual(Array.from(live));
    expect(c.x(refId(A))).toEqual(elements);
    expect(c.y(refId(A))).toEqual(ref);
    expect(waveformNotice(c.model)).toBeNull();
  });

  it('is drawn at the positions of the X source, inside the element range', () => {
    const x = of(N, (i) => i * 2);
    const first = elements[50];
    const c = chart(opened(true, { x, state: { xs: S, elems: { first } } }));
    expect(c.x(id)).toEqual(elements.slice(50).map((element) => element * 2));
  });

  it('is recorded like that', () => {
    const { curves, columns } = waveformPart(shownOf(opened(true)), ROOM);
    const { data, counts, subtracted, reference } = curves[0];
    expect(counts).toEqual({ source: N, drawn: elements.length, kept: elements.length });
    expect(subtracted).toBe(true);
    expect(reference?.recorded?.source).toBe(SOURCE);
    expect(columns[data!.i!]).toEqual(elements);
    expect(columns[data!.ref!]).toEqual(ref);
  });

  it('is an ordinary snapshot when the record holds all of it', () => {
    const all = reopened(
      { live: { [A]: FRAME }, state: { reference: snapshot({ [A]: SNAP }) } },
      'live'
    );
    const state = { reference: returnedReference(all), delta: true };
    const c = chart({ live: { [A]: f(2, 2, 2, 2) }, recorded: all, state });
    expect(c.y(id)).toEqual([1, 0, -1, -2]);
    expect(c.series(id).datasetIndex).toBe(0);
    expect(c.model.live[0].chip).toBeNull();
  });
});

describe('a reference of another length', () => {
  const id = liveId(A);

  it('is not subtracted: the curve is drawn as it is, and the view says so', () => {
    const recorded = reopened(
      { live: { [A]: FRAME }, state: { reference: snapshot({ [A]: SNAP }) } },
      'live'
    );
    const state = { reference: returnedReference(recorded), delta: true };
    const c = chart({ live: { [A]: f(1, 2, 3) }, recorded, state });
    expect(c.y(id)).toEqual([1, 2, 3]);
    expect(c.model.live[0]).toMatchObject({ drawable: true, chip: LENGTH_MISMATCH });
    expect(waveformNotice(c.model)).toBe(
      `${A}: 3 elements; snapshot has 4. Drawn as it is, not subtracted`
    );
  });

  it('is the same for a live reference, for the trails and for the drawings’ curves', () => {
    const v: View = {
      live: { [A]: f(1, 2, 3) },
      trails: { [A]: [f(4, 4, 4)] },
      reference: f(1, 1),
      state: { reference: { kind: 'pv', pv: R }, delta: true, persist: 2 },
    };
    const c = chart(v);
    expect(c.y(id)).toEqual([1, 2, 3]);
    expect(c.y(trailId(A, 1))).toEqual([4, 4, 4]);
    expect(waveformSnapSeries(shownOf(v))[0].points.map(([, y]) => y)).toEqual([1, 2, 3]);
    expect(waveformPart(shownOf(v), ROOM).curves[0]).toMatchObject({
      subtracted: false,
      reference: { kind: 'channel', length: 2 },
    });
  });
});

describe('two units and an X source', () => {
  const x = f(0.5, 1.5, 2.5);
  const captured: View = {
    live: { [A]: f(1, 2, 3), [B]: f(10, 20, 30) },
    egu: { [A]: 'mm', [B]: 'V' },
    x,
    state: { xs: S, xLabel: 's (m)' },
  };
  const recorded = reopened(captured, 'recorded');
  const state: Partial<WaveformState> = { xs: S, xLabel: 's (m)' };
  const [a, b] = [recordedId(liveId(A)), recordedId(liveId(B))];
  const drawing: Annotation = {
    id: 'd1',
    kind: 'marker',
    points: [{ t: 1.5, v: 20 }],
    axisId: WAVEFORM_AXIS2_ID,
    color: '#ff0000',
    width: 1.5,
    text: '',
    xRef: `src:${S}`,
  };
  const hidden = (model: WaveformModel, delta = model.delta.on) =>
    waveformHiddenReason(
      drawing,
      renderedXSource(model, { x: null }),
      delta,
      undefined,
      model.unit2 !== null
    );

  it('come back with both axes, the positions and the drawing, without a service', () => {
    const c = chart({ recorded, state });
    expect([c.model.unit, c.model.unit2]).toEqual(['mm', 'V']);
    expect(c.model.xAxis).toMatchObject({ mode: 'source', label: 's (m)' });
    expect(c.x(a)).toEqual(Array.from(x));
    expect(c.x(b)).toEqual(Array.from(x));
    expect(c.series(a).yAxisIndex).toBeUndefined();
    expect(c.series(b).yAxisIndex).toBe(1);
    expect(hidden(c.model)).toBeNull();
    expect(waveformDrawingAxes(c.model).map((axis) => axis.units)).toEqual(['mm', 'V']);
    expect((c.option.xAxis as { name: string }).name).toBe('s (m)');
  });

  it('follow the X axis switch: on the element index each point is at its element', () => {
    const c = chart({ recorded, state: { ...state, xAxis: 'index' } });
    expect(c.x(a)).toEqual([0, 1, 2]);
    expect(hidden(c.model)).not.toBeNull();
  });

  it('keep their axes when a live curve is added, in whatever order units arrive', () => {
    const live = { [C]: f(4, 5, 6) };
    const inVolt = chart({ recorded, state, live, x, egu: { [C]: 'V' } });
    expect([inVolt.model.unit, inVolt.model.unit2]).toEqual(['mm', 'V']);
    expect(inVolt.series(liveId(C)).yAxisIndex).toBe(1);
    expect(inVolt.x(a)).toEqual(Array.from(x));
    const third = chart({ recorded, state, live, x, egu: { [C]: 'A' } });
    expect(third.model.live[0].status).toBe('refused');
    expect(third.ids).toEqual([a, b]);
  });

  it('a curve of the right axis stays there and leaves the left one to a live curve', () => {
    const only = { ...recorded, curves: recorded.curves.slice(1) };
    const alone = chart({ recorded: only, state }).model;
    expect([alone.unit, alone.unit2]).toEqual([null, 'V']);
    const { model } = chart({ recorded: only, state, live: { [A]: f(1, 2, 3) }, x });
    expect([model.unit, model.unit2]).toEqual(['mm', 'V']);
    expect(model.live[0].axis).toBe('y');
  });

  it('a curve recorded along another X, or in a third unit, is not drawn, and the view says why', () => {
    const plain = reopened({ live: { [C]: f(1, 2, 3) } }, 'recorded').curves;
    const { ids, model } = chart({
      recorded: { curves: plain, snapshots: [] },
      state,
      live: { [A]: f(1, 2, 3) },
      x,
    });
    expect(ids).toEqual([liveId(A)]);
    expect(waveformNotice(model)).toBe(
      `${C}, ${AT_T0} was recorded along the element index, not ${S}: not drawn`
    );
    const third = { ...recorded.curves[0], id: 'other', units: 'A' };
    const more = chart({ recorded: { curves: [...recorded.curves, third], snapshots: [] }, state });
    expect(more.ids).toEqual([a, b]);
    expect(waveformNotice(more.model)).toContain('is in A; the axes are mm and V.');
  });

  it('are what the magnet, the measure card and the style panel see', () => {
    const data = shownOf({ recorded, state });
    expect(waveformSnapSeries(data)[1]).toEqual({
      id: b,
      axisId: 'y2',
      points: [
        [0.5, 10],
        [1.5, 20],
        [2.5, 30],
      ],
    });
    const span = {
      ...drawing,
      kind: 'measure' as const,
      points: [
        { t: 1, v: 0 },
        { t: 3, v: 0 },
      ],
    };
    expect(waveformMeasureRows(span, data)[1]).toMatchObject({
      name: `${B}, ${AT_T0}`,
      axis: 'y2',
      n: 2,
      mean: 25,
    });
    expect(waveformSwatches(data).map((s) => s.name)).toEqual([`${A}, ${AT_T0}`, `${B}, ${AT_T0}`]);
  });

  it('are exported at their elements, with their time and positions', () => {
    const { state: s, model } = shownOf({ recorded, state });
    const data: WaveformExport = {
      time: T0,
      curves: [{ name: A, values: f(7) }],
      reference: null,
      x: null,
      range: null,
      delta: false,
      recorded: recordedExport(s, model),
    };
    const rows = waveformCsv(data).trim().split('\n').slice(3);
    expect(rows).toEqual([
      `element,${A},"s (m): ${A}, ${AT_T0}","${A}, ${AT_T0}","s (m): ${B}, ${AT_T0}","${B}, ${AT_T0}"`,
      '0,7,0.5,1,0.5,10',
      '1,,1.5,2,1.5,20',
      '2,,2.5,3,2.5,30',
    ]);
  });
});

describe('the export of a difference', () => {
  it('heads a recorded difference with Δ, and a curve that is not subtracted without it', () => {
    const reference = snapshot({ [A]: SNAP });
    const view: View = { live: { [A]: FRAME }, state: { reference, delta: true } };
    const { state, model } = shownOf({ recorded: reopened(view, 'recorded'), state: view.state });
    const csv = waveformCsv({
      time: T0,
      curves: [{ name: B, values: f(1), unsubtracted: true }],
      reference: null,
      x: null,
      range: null,
      delta: true,
      recorded: recordedExport(state, model),
    });
    expect(csv.split('\n').slice(3, 7)).toEqual([
      `element,${B},"Δ ${A}, ${AT_T0}"`,
      '0,1,2',
      '1,,3',
      '2,,',
    ]);
  });
});
