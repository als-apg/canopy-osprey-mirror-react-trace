// @vitest-environment jsdom
//
// Recorded sets in the correlation chart, beside the live table. Every set
// comes out of a record through `recordedCurves`, as on a page opened from one,
// and a view that is logged again goes through `writeCurves` first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import * as echarts from 'echarts';
import type { TableResultDTO } from '@slaclab/canopy-client';
import { drawingThemeFor } from '../../annotationTheme';
import { recordedCurves, writeCurves, type WritableCurve } from '../../record/recordedCurves';
import type { ToolRecord, ToolRecordFit } from '../../record/types';
import {
  correlationAxisPlacement,
  liveYOfLegend,
  logAxisOmitted,
  plotOption,
  type CorrelationLook,
  type CorrelationRecorded,
  type PlotOptionInput,
} from './plotOption';
import {
  defaultCorrelationState,
  recordedSet,
  type CorrelationAxes,
  type CorrelationState,
} from './query';
import type { CorrelationFrame } from './Plot';
import type { FrameLike } from './stats';
import { autoYColor } from '../shared/colors';

const { options } = vi.hoisted(() => ({ options: [] as Record<string, unknown>[] }));

vi.mock('echarts-for-react', async () => {
  const React = await import('react');
  class MockECharts extends React.Component<{
    className?: string;
    style?: { height?: number | string };
    option: Record<string, unknown>;
  }> {
    render() {
      const { className, style, option } = this.props;
      if (className === 'correlation-plot__chart') options.push(option);
      return React.createElement('div', { className, 'data-height': style?.height });
    }
  }
  return { default: MockECharts };
});

const { CorrelationCanvas, correlationPlotInput, useCorrelationFrame } = await import('./Plot');

const X = 'X:PV';
const X2 = 'X2:PV';
const Y1 = 'Y1:PV';
const Y2 = 'Y2:PV';
const T0 = Date.UTC(2026, 11, 21, 16, 10, 0);
/** What a label says of ten rows, one a second, from T0. */
const AT_T0 = '2026-12-21 16:10:00 to 16:10:09 UTC';
const SOURCE = '1-20261221-0001';
const ROOM = 1_000_000;

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const iso = (ms: number) => new Date(ms).toISOString();

/** A set as the tool writes it: `ys` over `xs`, a row a second from `from`. */
function set(
  channel: string,
  xs: (number | null)[],
  ys: (number | null)[] | null,
  over: Partial<Omit<WritableCurve, 'look'>> & { from?: number; look?: CorrelationLook } = {}
): WritableCurve {
  const { from = T0, look = {}, ...rest } = over;
  const t = xs.map((_, i) => from + i * 1000);
  return {
    id: channel,
    plot: 0,
    role: 'curve',
    parent: null,
    label: channel,
    channel,
    xChannel: { name: X, units: 'A' },
    expression: null,
    inputs: null,
    units: 'mm',
    time: ys === null ? null : { from: iso(t[0]), to: iso(t[t.length - 1]) },
    archivedUntil: null,
    subtracted: false,
    reference: null,
    shift: 0,
    look: { color: '#123456', ...look },
    recorded: null,
    counts: { source: ys?.length ?? 0, drawn: ys?.length ?? 0 },
    columns: ys === null ? null : { x: xs, t, y: ys },
    ...rest,
  };
}

/** The sets as a page has them that was opened from the record they were logged in. */
function logged(
  curves: readonly WritableCurve[],
  fits: readonly ToolRecordFit[] = [],
  source = SOURCE
): CorrelationRecorded {
  const written = writeCurves(curves, ROOM);
  if (written === null) throw new Error('the curves do not fit');
  const record: ToolRecord = {
    format: 'canopy-screen-record',
    version: 1,
    kind: 'tool',
    origin: 'window',
    valueSource: 'live',
    target: null,
    capturedAt: '2026-12-21T16:18:20.000Z',
    tool: { id: 'correlation', title: '', settingsVersion: 1, settings: {} },
    mode: 'live',
    summary: [],
    channels: [],
    curves: written.curves,
    columns: written.columns,
    statistics: [],
    fits: [...fits],
    stripCharts: false,
    truncated: null,
  };
  return { curves: recordedCurves(record, source, 'recorded').curves, fits };
}

const fitOf = (curve: string, over: Partial<ToolRecordFit> = {}): ToolRecordFit => ({
  curve,
  text: 'y = 2 x + 1, R² = 0.998',
  slope: 2,
  intercept: 1,
  r2: 0.998,
  basis: 'capture',
  ...over,
});

/** A live table: `x` and one column per Y. */
function frame(
  ys: Record<string, (number | null)[]>,
  { x = X, xs = range(10) }: { x?: string; xs?: number[] } = {}
): FrameLike {
  const names = Object.keys(ys);
  const tsNs = xs.map((_, i) => (T0 + 3_600_000 + i * 1000) * 1e6);
  const columnPvs: Record<string, string> = { x };
  const columns: Record<string, (number | null)[]> = { x: xs };
  names.forEach((pv, i) => {
    const column = names.length === 1 ? 'y' : `y${i + 1}`;
    columnPvs[column] = pv;
    columns[column] = ys[pv];
  });
  const table: TableResultDTO = { tsNs, columns, inputs: {}, totalRows: xs.length };
  return { table, columnPvs };
}

const UNITS: Record<string, string> = { [X]: 'A', [X2]: 'V', [Y1]: 'mm', [Y2]: 'mm' };

function input(over: Partial<PlotOptionInput>): PlotOptionInput {
  return {
    frame: null,
    view: 'scatter',
    axes: 'shared',
    densityPv: '',
    unitsOf: (pv) => UNITS[pv] ?? '',
    theme: drawingThemeFor('dark'),
    hidden: new Set(),
    width: 900,
    ...over,
  };
}

interface SeriesLike {
  type: string;
  name: string;
  color: string;
  symbol?: string;
  large?: boolean;
  itemStyle?: { color?: string; borderColor?: string; opacity?: number };
  xAxisIndex?: number;
  yAxisIndex?: number;
  data: number[][];
}
interface AxisLike {
  name: string;
  min?: number;
  max?: number;
}

type Option = ReturnType<typeof plotOption>;
const seriesOf = (o: Option, type: string) =>
  (o.series as unknown as SeriesLike[]).filter((s) => s.type === type);
const names = (o: Option, type: string) => seriesOf(o, type).map((s) => s.name);
const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [v as T]);
const legendOf = (o: Option) => (o.legend as { data: string[] }).data;

const RECORDED_Y1 = `${Y1}, ${AT_T0} vs ${X}`;
const line = (slope: number, offset = 0) => range(10).map((x) => slope * x + offset);

describe('a recorded set beside the live one of the same X and Y', () => {
  const recorded = logged([set(Y1, range(10), line(2, 1))], [fitOf(Y1)]);
  const both = input({ frame: frame({ [Y1]: line(3) }), recorded });

  it('draws both, each with its points', () => {
    const [live, old] = seriesOf(plotOption(both), 'scatter');
    expect(live.data).toEqual(range(10).map((x) => [x, 3 * x]));
    expect(old.data).toEqual(range(10).map((x) => [x, 2 * x + 1]));
  });

  it('tells them apart by mark, label and time', () => {
    const [live, old] = seriesOf(plotOption(both), 'scatter');
    expect(live.name).toBe(`${Y1} vs ${X}`);
    expect(old.name).toBe(RECORDED_Y1);
    expect(live.itemStyle?.color).toBeUndefined();
    expect(old.itemStyle).toMatchObject({ color: 'transparent', borderColor: '#123456' });
  });

  it('names the X axis once, as both are against the same X', () => {
    expect(list<AxisLike>(plotOption(both).xAxis)[0].name).toBe(`${X} [A]`);
  });

  it('opens the menu of the live Y from its legend entry, and none from a recorded one', () => {
    expect(liveYOfLegend(both, `${Y1} vs ${X}`)).toBe(Y1);
    expect(liveYOfLegend(both, RECORDED_Y1)).toBeNull();
    expect(liveYOfLegend(input({ frame: frame({ [Y1]: line(1) }) }), Y1)).toBe(Y1);
  });

  it('gives the legend a row for every entry and moves the plot below them', () => {
    const o = plotOption(both);
    expect(legendOf(o)).toHaveLength(3);
    const alone = plotOption(input({ frame: frame({ [Y1]: line(3) }) }));
    const top = (option: Option) => (option.grid as { top: number }).top;
    expect(top(o)).toBeGreaterThan(top(alone));
    expect(top(plotOption({ ...both, legend: false }))).toBe(top(alone));
  });

  it('draws two recorded sets of the pair with a mark each', () => {
    const later = set(Y1, range(10), line(3), { id: `${Y1}-2`, from: T0 + 3_600_000 });
    const twice = logged([...recorded.curves, later]);
    const marks = seriesOf(plotOption(input({ recorded: twice })), 'scatter');
    expect(new Set(marks.map((s) => s.symbol)).size).toBe(2);
    expect(new Set(marks.map((s) => s.name)).size).toBe(2);
  });

  it('keeps an ordinary view as it is', () => {
    const plain = input({ frame: frame({ [Y1]: line(3) }) });
    const o = plotOption({ ...plain, recorded: { curves: [], fits: [] } });
    expect(JSON.stringify(o)).toBe(JSON.stringify(plotOption(plain)));
    expect(names(o, 'scatter')).toEqual([Y1]);
  });
});

describe('a live set against another X', () => {
  const recorded = logged([set(Y1, range(10), line(2))]);
  const live = frame({ [Y1]: line(1) }, { x: X2 });
  const both = input({ frame: live, recorded });

  it('labels each set with its own X, and the axis with both', () => {
    const o = plotOption(both);
    expect(names(o, 'scatter')).toEqual([`${Y1} vs ${X2}`, RECORDED_Y1]);
    expect(list<AxisLike>(o.xAxis)[0].name).toBe(`${X2} [V] / ${X} [A]`);
  });

  it('names on the axis of a density view the X of its set alone', () => {
    const o = plotOption({ ...both, view: 'density', densityPv: recordedSet(Y1) });
    expect(list<AxisLike>(o.xAxis)[0].name).toBe(`${X} [A]`);
  });

  it.each([Y1, `${Y1} vs ${X2}`])('says the same after the view was logged again (%s)', (label) => {
    const second = set(Y1, range(10), line(1), {
      id: `${Y1}-2`,
      label,
      from: T0 + 3_600_000,
      xChannel: { name: X2, units: 'V' },
    });
    const again = logged([...recorded.curves, second], [], '2-20261221-0002');
    const o = plotOption(input({ recorded: again }));
    const [first, other] = names(o, 'scatter');
    expect(first).toBe(RECORDED_Y1);
    expect(other).toContain('2026-12-21 17:10:00');
    expect(other.split(` vs ${X2}`)).toHaveLength(2);
    expect(list<AxisLike>(o.xAxis)[0].name).toBe(`${X} [A] / ${X2} [V]`);
  });
});

describe('the fit of a recorded set', () => {
  // The capture fitted 4988 rows; the ten that are kept would give another line.
  const curve = set(Y1, range(10), line(5), { counts: { source: 4988, drawn: 4988 } });
  const recorded = logged([curve], [fitOf(Y1)]);

  it('is the stored one, over the X of the set, and says so', () => {
    const o = plotOption(input({ recorded }));
    const [fit] = seriesOf(o, 'line');
    expect(fit.data).toEqual([
      [0, 1],
      [9, 19],
    ]);
    expect(fit.name).toBe(`Fit from the capture: y = 2 x + 1, R² = 0.998, ${RECORDED_Y1}`);
    expect(legendOf(o)).toContain(fit.name);
  });

  it('says when it is from kept points', () => {
    const kept = { ...recorded, fits: [fitOf(Y1, { basis: 'kept' })] };
    const o = plotOption(input({ recorded: kept }));
    expect(seriesOf(o, 'line')[0].name).toMatch(/^Fit from kept points: /);
  });

  it('leaves the live set its own', () => {
    const o = plotOption(input({ frame: frame({ [Y1]: line(3) }), recorded }));
    const [live, stored] = seriesOf(o, 'line');
    expect(live.name).toBe(`${Y1} vs ${X}`);
    expect(live.data[1][1]).toBeCloseTo(27, 9);
    expect(stored.data[1]).toEqual([9, 19]);
  });

  it('is not made up when the record has none, and follows the fit switch', () => {
    const line = (r: CorrelationRecorded, fit = true) =>
      seriesOf(plotOption(input({ recorded: r, fit })), 'line');
    expect(line({ ...recorded, fits: [] })).toEqual([]);
    expect(line({ ...recorded, fits: [fitOf(Y1, { slope: null })] })).toEqual([]);
    expect(line(recorded, false)).toEqual([]);
  });

  it('is the same line on log axes, where it is a curve', () => {
    const positive = logged([set(Y1, [1, 10, 100], [3, 21, 201])], [fitOf(Y1)]);
    const log = { log: true };
    const o = plotOption(input({ recorded: positive, xScale: log, yScale: log }));
    const [{ data }] = seriesOf(o, 'line');
    expect(data.length).toBeGreaterThan(10);
    for (const [x, y] of data) expect(y / (2 * x + 1)).toBeCloseTo(1, 9);
    expect(data[data.length - 1][0]).toBe(100);
  });

  it('that was made on log axes is straight there', () => {
    const look = { fitLog: { x: true, y: true } };
    const power = logged(
      [set(Y1, [1, 10, 100], [10, 1000, 100_000], { look })],
      [fitOf(Y1, { slope: 2, intercept: 1 })]
    );
    const log = { log: true };
    const [onLog] = seriesOf(
      plotOption(input({ recorded: power, xScale: log, yScale: log })),
      'line'
    );
    expect(onLog.data).toHaveLength(2);
    expect(onLog.data[1][1]).toBeCloseTo(100_000, 6);
    const [onLinear] = seriesOf(plotOption(input({ recorded: power })), 'line');
    for (const [x, y] of onLinear.data) expect(y / (10 * x ** 2)).toBeCloseTo(1, 9);
  });
});

describe('ranges', () => {
  const recorded = logged([
    set(
      Y1,
      range(10).map((i) => 100 + i),
      line(1, 500)
    ),
    set(Y2, range(10), line(1)),
  ]);
  const live = frame({ [Y1]: line(1) });

  /** The extent ECharts gives an axis. */
  function extents(o: Option, axis: 'xAxis' | 'yAxis'): [number, number] {
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 900, height: 500 });
    chart.setOption(o);
    const model = (
      chart as unknown as {
        getModel(): {
          getComponent(
            type: string,
            i: number
          ): { axis: { scale: { getExtent(): [number, number] } } };
        };
      }
    ).getModel();
    const extent = model.getComponent(axis, 0).axis.scale.getExtent();
    chart.dispose();
    return extent;
  }

  it('an automatic axis covers the live and the recorded points', () => {
    const o = plotOption(input({ frame: live, recorded }));
    const [x0, x1] = extents(o, 'xAxis');
    const [y0, y1] = extents(o, 'yAxis');
    expect([x0 <= 0, x1 >= 109]).toEqual([true, true]);
    expect([y0 <= 0, y1 >= 509]).toEqual([true, true]);
  });

  it('a fixed range holds for both', () => {
    const o = plotOption(
      input({ frame: live, recorded, xScale: { auto: false, min: 2, max: 50 } })
    );
    expect(extents(o, 'xAxis')).toEqual([2, 50]);
  });

  it('split panels share the X range of all sets', () => {
    const o = plotOption(input({ frame: live, recorded, axes: 'split' }));
    for (const a of list<AxisLike>(o.xAxis)) expect(a).toMatchObject({ min: 0, max: 109 });
  });

  it('a log axis counts the recorded points it leaves out', () => {
    const only = input({ recorded, xScale: { log: true } });
    expect(logAxisOmitted(only)).toBe(1);
    expect(logAxisOmitted({ ...only, frame: live })).toBe(2);
    expect(logAxisOmitted({ ...only, view: 'density', densityPv: recordedSet(Y1) })).toBe(0);
  });
});

describe('axes and panels', () => {
  const recorded = logged([
    set(Y1, range(10), line(1)),
    set(Y2, range(10), line(2), { units: 'mrad' }),
  ]);

  it.each<[CorrelationAxes, number]>([
    ['shared', 1],
    ['overlay', 2],
    ['split', 2],
  ])('sets of one channel share theirs (%s)', (axes, count) => {
    const over = input({ frame: frame({ [Y1]: line(3) }), recorded, axes });
    const o = plotOption(over);
    expect(list(o.yAxis)).toHaveLength(count);
    const [live, sameChannel, other] = seriesOf(o, 'scatter');
    expect(sameChannel.yAxisIndex).toBe(live.yAxisIndex);
    expect(other.yAxisIndex ?? 0).toBe(count - 1);
    const placed = [Y1, recordedSet(Y1), recordedSet(Y2)].map(
      (id) => correlationAxisPlacement(over, id)?.yAxisIndex
    );
    expect(placed).toEqual([0, 0, count - 1]);
    // The channel names its recorded set too: a drawing of it stands there.
    expect(correlationAxisPlacement(over, Y2)).toEqual(
      correlationAxisPlacement(over, recordedSet(Y2))
    );
    const density = { ...over, view: 'density' as const, densityPv: recordedSet(Y2) };
    expect(correlationAxisPlacement(density, Y2)).not.toBeNull();
    expect(correlationAxisPlacement(density, Y1)).toBeNull();
  });

  it('a shared Y axis names the units of the recorded sets', () => {
    expect(list<AxisLike>(plotOption(input({ recorded })).yAxis)[0].name).toBe('mm / mrad');
  });

  it('needs no live table for the names of its axes', () => {
    const o = plotOption(input({ recorded, axes: 'split' }));
    expect(list<AxisLike>(o.xAxis).map((a) => a.name)).toEqual([`${X} [A]`, `${X} [A]`]);
    expect(list<AxisLike>(o.yAxis).map((a) => a.name)).toEqual(['mm', 'mrad']);
    expect(list<{ text: string }>(o.title).map((t) => t.text)).toEqual([Y1, Y2]);
  });
});

describe('a density view', () => {
  const thinned = { counts: { source: 4988, drawn: 4988 } };
  const recorded = logged([
    set(Y1, range(10), line(1), thinned),
    set(Y2, range(10), line(2), thinned),
  ]);
  const density = (over: Partial<PlotOptionInput>) =>
    names(plotOption(input({ view: 'density', recorded, ...over })), 'custom');

  it('shows the recorded second Y that `dy` names, also beside a live one of its name', () => {
    const state = { ...defaultCorrelationState(), view: 'density' as const, dy: recordedSet(Y2) };
    const dyOf = (s: CorrelationState, f: FrameLike | null) =>
      names(
        plotOption(
          correlationPlotInput(s, f, {
            unitsOf: () => '',
            theme: drawingThemeFor('dark'),
            width: 900,
            recorded,
          })
        ),
        'custom'
      );
    const expected = [expect.stringMatching(/^Y2:PV, 2026-12-21 16:10:00/)];
    expect(dyOf(state, null)).toEqual(expected);
    expect(dyOf({ ...state, x: X, ys: [Y2] }, frame({ [Y2]: line(1) }))).toEqual(expected);
  });

  it('says that it is from kept points when rows were dropped, and only then', () => {
    const [name] = density({ densityPv: recordedSet(Y2) });
    expect(name).toContain('density from kept points (10 of 4988)');
    const whole = logged([set(Y1, range(10), line(1))]);
    expect(density({ recorded: whole, densityPv: recordedSet(Y1) })).toEqual([RECORDED_Y1]);
  });

  it('shows the live Y that `dy` names, and without a choice the first set', () => {
    const live = frame({ [Y1]: line(1), [Y2]: line(2) });
    expect(density({ frame: live, densityPv: Y2 })).toEqual([`${Y2} vs ${X}`]);
    expect(density({ densityPv: '' })[0]).toMatch(/^Y1:PV, 2026-12-21/);
  });
});

describe('fade older points', () => {
  it('fades the live points and leaves the recorded ones', () => {
    const recorded = logged([set(Y1, range(10), line(1), { look: { opacity: 0.5 } })]);
    const o = plotOption(input({ frame: frame({ [Y1]: line(3) }), recorded, fade: true }));
    const marks = seriesOf(o, 'scatter');
    const old = marks.filter((s) => s.name === RECORDED_Y1);
    expect(marks.length).toBeGreaterThan(2);
    expect(old).toHaveLength(1);
    expect(old[0].itemStyle?.opacity).toBe(0.5);
    expect(old[0].data).toHaveLength(10);
  });
});

describe('a recorded Y without data', () => {
  const recorded = logged([
    set(Y1, [], null, { look: { color: undefined } }),
    set(Y2, range(10), line(1)),
  ]);

  it.each<CorrelationAxes>(['shared', 'overlay', 'split'])(
    'is listed as such and draws nothing (%s)',
    (axes) => {
      const o = plotOption(input({ recorded: { ...recorded, fits: [fitOf(Y1)] }, axes }));
      const [empty, drawn] = seriesOf(o, 'scatter');
      expect(empty.data).toEqual([]);
      expect(empty.name).toBe(`${Y1}, no data at 2026-12-21 16:18:20 UTC vs ${X}`);
      expect(empty.color).toBe(autoYColor(0));
      expect(drawn.data).toHaveLength(10);
      expect(seriesOf(o, 'line')).toEqual([]);
    }
  );

  it('has an empty density', () => {
    const o = plotOption(input({ recorded, view: 'density', densityPv: recordedSet(Y1) }));
    expect(seriesOf(o, 'custom')[0].data).toEqual([]);
  });
});

describe('the canvas', () => {
  const recorded = logged([set(Y1, range(10), line(2))]);
  const LIVE = frame({ [Y1]: line(3) });
  const NO_UNITS = () => '';
  let onScreen: CorrelationFrame;

  function Harness({ state, live }: { state: CorrelationState; live: FrameLike | null }) {
    const current = useCorrelationFrame(live, state.metrics);
    onScreen = current;
    return (
      <CorrelationCanvas
        state={state}
        frame={current}
        recorded={recorded}
        unitsOf={NO_UNITS}
        chartTheme={drawingThemeFor('dark')}
      />
    );
  }
  const drawn = () =>
    (options[options.length - 1].series as SeriesLike[])
      .filter((s) => s.type === 'scatter')
      .map((s) => [s.name, s.data.length]);

  beforeEach(() => {
    options.length = 0;
  });
  afterEach(cleanup);

  it('Clear empties the live table and leaves the recorded points', () => {
    const state = { ...defaultCorrelationState(), x: X, ys: [Y1] };
    render(<Harness state={state} live={LIVE} />);
    expect(drawn()).toEqual([
      [`${Y1} vs ${X}`, 10],
      [RECORDED_Y1, 10],
    ]);
    act(() => onScreen.clear());
    expect(drawn()).toEqual([
      [`${Y1} vs ${X}`, 0],
      [RECORDED_Y1, 10],
    ]);
  });

  it('draws the recorded sets without a live table, a split view in its own height', () => {
    const state: CorrelationState = { ...defaultCorrelationState(), axes: 'split' };
    const { container } = render(<Harness state={state} live={null} />);
    expect(drawn()).toEqual([[RECORDED_Y1, 10]]);
    const chart = container.querySelector('.correlation-plot__chart');
    expect(Number(chart?.getAttribute('data-height'))).toBeGreaterThan(0);
  });
});
