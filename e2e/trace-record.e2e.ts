// The Data Browser's views in a logbook, on the built page: the host
// (e2e/recordHost.ts) captures what the plots show and opens the page from such
// a record, as the CANOPY workspace does. Every record here is one the page
// itself gave.
//
// What is asserted, and why it matters:
//
//   * Show recorded brings back both plots of a grid with their curves, a
//     formula, a zoomed window, a hidden drawing and the statistics, and draws
//     the points of the record where they were, in any time zone;
//   * a live curve and a live formula beside recorded ones are laid over the
//     recorded period, return when the tab loads again, and are logged with
//     their own time and shift, while the recorded ones keep their first entry,
//     time and counts, also when points are dropped;
//   * another range in the query replaces the zoomed window of a tab;
//   * Reopen live asks for the recorded period when the range is fixed, and for
//     the present when it is relative, with what was recorded before inside;
//   * long curves fit the size limit with their spikes;
//   * a recorded view needs no service.
//
// The archive is a function of time (`SIGNALS`), so what a curve must be is
// known for every instant. "Drawn" is read off the chart's canvas: each curve
// has a colour of its own on a fixed Y axis, and its ink has to be where its
// points are, and nowhere else. Views are captured in one time zone, and a
// second page opens them in another.

import { expect, test as base, type Locator, type Page } from '@playwright/test';

import type { ToolRecord, ToolRecordCurve, ToolRecordTarget } from '../src/record/types';
import { installHost, invokeTool, messagesOfType, type HostedTool } from './hostBar';
import { mockFormulaEngineRest, mockHare, mockMole, type FormulaEngineRestMock } from './mocks';
import {
  captureRecord,
  jsonBytes,
  MAX_RECORD_BYTES,
  openFromRecord,
  openToolPage,
  reportedQuery,
  type CapturedRecord,
  type RecordOpening,
} from './recordHost';

const VIEWPORT = { width: 1600, height: 900 };
/** Eight hours behind UTC in November. */
const HOME_ZONE = 'America/Los_Angeles';
/** Five and a half hours ahead of it. */
const AWAY_ZONE = 'Asia/Kolkata';

/** `away` is a page of a reader in another time zone. */
const test = base.extend<{ away: Page }>({
  away: async ({ browser, baseURL }, provide) => {
    const context = await browser.newContext({
      baseURL,
      viewport: VIEWPORT,
      timezoneId: AWAY_ZONE,
    });
    await provide(await context.newPage());
    await context.close();
  },
});

test.use({ viewport: VIEWPORT, timezoneId: HOME_ZONE });
test.describe.configure({ timeout: 90_000 });

const PAGE = '/index.html';
const A = 'TR:REC:A';
const B = 'TR:REC:B';
const C = 'TR:REC:C';
const D = 'TR:REC:D';

const RING: ToolRecordTarget = { label: 'Ring', binding: 'ring' };
const SIMULATION: ToolRecordTarget = { label: 'Simulation', binding: 'simulation' };
const FIRST = '1-20261221-0001';
const SECOND = '2-20261222-0007';
const THIRD = '3-20261223-0002';

const RED = '#ff0000';
const GREEN = '#00aa00';
const BLUE = '#0000ff';
const ORANGE = '#ff8800';

const SECOND_MS = 1_000;
const MINUTE = 60 * SECOND_MS;
const HOUR = 60 * MINUTE;
/** `AWAY_ZONE` is ahead of UTC by this, all year. */
const AWAY_OFFSET = 5.5 * HOUR;
const DAY = 24 * HOUR;

/** The recorded period: 09:00 at home. */
const FROM = Date.UTC(2026, 10, 10, 17, 0);
const iso = (ms: number): string => new Date(ms).toISOString();

function groupedBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

// ── The machine ─────────────────────────────────────────────────────────────

interface Signal {
  /** Between two archived samples. */
  stepMs: number;
  value: (ms: number) => number;
}

const wave = (centre: number, periodMs: number) => (ms: number) => centre + Math.sin(ms / periodMs);

const SIGNALS: Record<string, Signal> = {
  [A]: { stepMs: 5 * SECOND_MS, value: wave(5, 97_000) },
  [B]: { stepMs: 5 * SECOND_MS, value: wave(8.5, 61_000) },
  // Up and down from one sample to the next, so that its bins have a band.
  [C]: {
    stepMs: 5 * SECOND_MS,
    value: (ms) => 5 + 0.7 * Math.sin(ms / 700_000) + ((ms / 5_000) % 2 === 0 ? 0.4 : -0.4),
  },
  // Fewer samples than the plot has px over two hours: the chart then draws every one.
  [D]: { stepMs: 20 * SECOND_MS, value: wave(7.5, 400_000) },
};

/** One data request of the page. */
interface Asked {
  pv: string;
  fromMs: number;
  toMs: number;
}

interface Machine {
  engine: FormulaEngineRestMock;
  asked: Asked[];
}

/** The archive's answer for `signal`: samples, or bins of as many as it takes. */
function answer({ stepMs, value }: Signal, query: URLSearchParams): object {
  const [fromMs, toMs] = [query.get('from'), query.get('to')].map((ns) => Number(ns) / 1e6);
  const last = Math.min(toMs, Date.now());
  const samples: { ms: number; value: number }[] = [];
  const first = Math.ceil(fromMs / stepMs) * stepMs;
  const before = query.get('includeLastBefore') === 'true' && first > fromMs ? stepMs : 0;
  for (let ms = first - before; ms <= last; ms += stepMs) samples.push({ ms, value: value(ms) });
  const window = { from: Number(query.get('from')), to: Number(query.get('to')) };
  if (query.get('binning') === null) {
    return {
      ...window,
      mode: 'raw',
      decimated: false,
      samples: samples.map((s) => ({
        tsNs: s.ms * 1e6,
        value: s.value,
        severity: 'NO_ALARM',
        source: 'archive',
      })),
    };
  }
  const maxPoints = Number(query.get('maxPoints'));
  const binMs = Math.max(1, Math.ceil((toMs - fromMs) / maxPoints / stepMs)) * stepMs;
  const bins = groupedBy(samples, (s) => Math.floor(s.ms / binMs) * binMs);
  return {
    ...window,
    mode: 'binned',
    binning: 'auto',
    binSizeNs: null,
    targetBuckets: maxPoints,
    points: [...bins].map(([ms, of]) => ({
      tsNs: Math.max(ms, fromMs) * 1e6,
      binNs: binMs * 1e6,
      mean: of.reduce((sum, s) => sum + s.value, 0) / of.length,
      stdDev: 0,
      min: Math.min(...of.map((s) => s.value)),
      max: Math.max(...of.map((s) => s.value)),
      count: of.length,
      severity: 'NO_ALARM',
    })),
  };
}

/** The services `page` finds, and the host that frames the tool on it. */
async function install(
  page: Page,
  { signals = SIGNALS, silent = false }: { signals?: Record<string, Signal>; silent?: boolean } = {}
): Promise<Machine> {
  await page.route(/\/(mole|hare|formula-engine|magpie|elog)\//, (route) =>
    route.fulfill({ status: 503 })
  );
  const names = new Set(Object.keys(signals));
  await mockHare(page, { hold: silent ? names : undefined });
  await mockMole(page);
  const engine = await mockFormulaEngineRest(page);
  const asked: Asked[] = [];
  await page.route(/\/mole\/v1\/data\//, (route) => {
    const url = new URL(route.request().url());
    const pv = decodeURIComponent(url.pathname.split('/data/')[1]);
    if (!names.has(pv)) return route.fallback();
    const query = url.searchParams;
    asked.push({
      pv,
      fromMs: Math.round(Number(query.get('from')) / 1e6),
      toMs: Math.round(Number(query.get('to')) / 1e6),
    });
    const archiver = query.get('archiver') ?? 'mock';
    return route.fulfill({ json: { pv, archiver, ...answer(signals[pv], query) } });
  });
  await installHost(page);
  return { engine, asked };
}

// ── The page ────────────────────────────────────────────────────────────────

const line = (color: string) => ({
  color,
  lineType: 'direct',
  showExtensionLine: false,
});
const plotConfig = (more: object) => ({
  v: 1,
  axes: [{ min: 0, max: 10, autoScale: false }],
  // A live curve's shift follows the present this often.
  refreshIntervalS: 60,
  ...more,
});
/** A drawing across the plot at the value `v`. */
const hline = (v: number) => [0, [v], 0, null];

const json = (value: unknown): string => encodeURIComponent(JSON.stringify(value));

/** Twenty minutes of samples with a formula, over two hours of bins. */
const VIEW = [
  `pv=${A}&pv=${B}`,
  // Wall time of the browser that opens it.
  'range=custom&from=2026-11-10T09:00&to=2026-11-10T09:20',
  `plot=${json(
    plotConfig({ showStats: true, traces: [line(RED), line(BLUE)], drawings: [hline(6.5)] })
  )}`,
  `plots=${json({
    v: 1,
    plots: [
      {
        range: 'custom',
        from: '2026-11-10T09:00',
        to: '2026-11-10T11:00',
        pvs: [C],
        plot: plotConfig({
          legend: 'side',
          traces: [{ ...line(ORANGE), optimizedDataBins: 240 }],
          drawings: [hline(5)],
        }),
      },
    ],
    formulas: [{ plot: 0, expression: '{a} * 2', inputs: { a: A }, ...line(GREEN) }],
  })}`,
].join('&');

async function log(
  page: Page,
  { target = RING, maxBytes }: { target?: ToolRecordTarget; maxBytes?: number } = {}
): Promise<CapturedRecord> {
  return captureRecord(page, { title: 'Data Browser', target, maxBytes });
}

/** Logs again and again until the view is the one the spec waits for. */
async function logOnce(page: Page, check: (record: ToolRecord) => boolean): Promise<ToolRecord> {
  let record: ToolRecord | undefined;
  await expect
    .poll(
      async () => {
        ({ record } = await log(page));
        return check(record);
      },
      { message: 'the view the record is taken from' }
    )
    .toBe(true);
  return record!;
}

async function open(page: Page, opening: RecordOpening) {
  const { tool, opened } = await openFromRecord(page, PAGE, opening);
  await expect(tool.frame.locator('.trace-app')).toBeVisible();
  return { tool, opened };
}

const plots = (tool: HostedTool): Locator => tool.frame.locator('[data-plot-id]');
const plotAt = (tool: HostedTool, n: number): Locator => plots(tool).nth(n);
const hlines = (tool: HostedTool, n: number): Locator =>
  plotAt(tool, n).locator('[data-annotation-kind="hline"]');
const mark = (tool: HostedTool) => tool.frame.getByTestId('trace-record-mark');
const reloadLoss = (tool: HostedTool) => tool.frame.getByTestId('trace-reload-loss');
const outline = (tool: HostedTool) => tool.frame.locator('.wb-outline');

/** The strip's Hide all of a plot. */
async function hideDrawings(tool: HostedTool, n: number, hidden: boolean): Promise<void> {
  const toggle = plotAt(tool, n).locator('[data-drawing-toggle="hide"]');
  await expect(toggle).toHaveAttribute('aria-pressed', String(!hidden));
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', String(hidden));
}

/** Zooms into the time axis of a plot with the wheel, then takes the pointer off it. */
async function zoomIn(page: Page, tool: HostedTool, n: number): Promise<void> {
  const box = await plotAt(tool, n).locator('svg[data-annotation-layer]').boundingBox();
  await page.mouse.move(box!.x + box!.width * 0.6, box!.y + box!.height * 0.3);
  await page.mouse.wheel(0, -300);
  await page.mouse.move(VIEWPORT.width - 4, 4);
}

/** Adds a live curve to the plot in front. */
async function addLiveCurve(tool: HostedTool, pv: string): Promise<void> {
  const input = outline(tool).locator('.wb-outline-add input').first();
  await input.fill(pv);
  await input.press('Enter');
  await expect(outline(tool).locator('.wb-outline-row__name', { hasText: pv })).toBeVisible();
}

/** Adds a formula of its one live curve to the plot in front. */
async function addFormula(tool: HostedTool, expression: string): Promise<void> {
  await tool.frame.getByRole('button', { name: /^add formula/i }).click();
  await tool.frame.locator('#formula-expression').fill(expression);
  await tool.frame.locator('#formula-bind-x1').selectOption({ index: 1 });
  await expect(tool.frame.locator('.trace-formula__valid')).toHaveText('Valid');
}

/** What the tab last told the host about live curves. */
const reportedLive = async (page: Page) =>
  (await messagesOfType(page, 'canopy:trace-query')).at(-1)?.live;

// ── Records ─────────────────────────────────────────────────────────────────

/** The part of `tool.settings` these specs read (src/io/recordSettings.ts). */
interface Settings {
  workspace: {
    savedAt?: string;
    plots: {
      axes: { min: number; max: number }[];
      traces: unknown[];
      xAxis: object;
      annotations?: { id: string }[];
    }[];
  };
  view: string;
  active: number;
  plotViews: { window: { from: string; to: string }; moved: boolean; drawingsHidden: boolean }[];
}

const settingsOf = (record: ToolRecord) => record.tool.settings as unknown as Settings;

/** The settings without the live curves, the time they were saved and the ids of the drawings. */
function withoutCurves(record: ToolRecord) {
  const { workspace: saved, ...view } = settingsOf(record);
  return {
    ...view,
    workspace: {
      ...saved,
      savedAt: undefined,
      plots: saved.plots.map((p) => ({
        ...p,
        traces: [],
        annotations: p.annotations?.map((drawing) => ({ ...drawing, id: undefined })),
      })),
    },
  };
}

interface Window {
  from: number;
  to: number;
}

function windowOf(record: ToolRecord, n: number): Window {
  const { from, to } = settingsOf(record).plotViews[n].window;
  return { from: Date.parse(from), to: Date.parse(to) };
}

/** The columns of a curve by their use. */
function columnsOf(record: ToolRecord, { id, data }: ToolRecordCurve) {
  if (data?.t === undefined) throw new Error(`curve ${id} has no data`);
  const read = (use: 't' | 'y' | 'lo' | 'hi') =>
    data[use] === undefined ? undefined : (record.columns[data[use]] as number[]);
  return { t: read('t')!, y: read('y')!, lo: read('lo'), hi: read('hi') };
}

/** The curve of a channel or an expression that was recorded in `source`; null, a live one. */
function curve(record: ToolRecord, of: string, source: string | null = null): ToolRecordCurve {
  const found = record.curves.filter(
    (c) => (c.channel ?? c.expression) === of && (c.recorded?.source ?? null) === source
  );
  if (found.length !== 1) throw new Error(`${found.length} curves of ${of} from ${source}`);
  return found[0];
}

const spanOf = ({ time }: ToolRecordCurve): Window => {
  if (time === null || !('from' in time)) throw new Error('the curve covers no period');
  return { from: Date.parse(time.from), to: Date.parse(time.to) };
};

/** Whether every curve has data. */
const complete = (record: ToolRecord) => record.curves.every((c) => c.data !== null);

const utc = (ms: number): string => iso(ms).slice(0, 19).replace('T', ' ');
/** A period as the page writes it: the date once when it is the same. */
function periodText({ from, to }: Window): string {
  const [a, b] = [utc(from), utc(to)];
  return `${a} to ${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b} UTC`;
}

/** What every later record says of the curves of `record`, which the host calls `source`. */
function asRecorded(record: ToolRecord, source: string) {
  const { target, valueSource, capturedAt } = record;
  return record.curves.map((c) => ({
    ...c,
    label: c.recorded === null ? `${c.label}, ${periodText(spanOf(c))}` : c.label,
    recorded: c.recorded ?? { source, target, valueSource, capturedAt },
    data: columnsOf(record, c),
  }));
}

/** The recorded curves of `record` in the same form. */
const recordedIn = (record: ToolRecord) =>
  record.curves
    .filter((c) => c.recorded !== null)
    .map((c) => ({ ...c, data: columnsOf(record, c) }));

/** The archived points of a curve, samples or bins of one sample each, are those of its signal. */
function expectSignal(record: ToolRecord, c: ToolRecordCurve, signals = SIGNALS): void {
  const { t, y } = columnsOf(record, c);
  const until = Date.parse(c.archivedUntil!);
  const { value } = signals[c.channel!];
  const archived = t.filter((ms) => ms <= until);
  expect(archived.length).toBeGreaterThan(5);
  expect(archived.filter((ms, k) => Math.abs(y[k] - value(ms)) > 1e-9)).toEqual([]);
}

// ── What the chart draws ────────────────────────────────────────────────────

/** From the top down, in px of the plot's grid. */
type Extent = [top: number, bottom: number];

interface Ink {
  width: number;
  height: number;
  /** Per colour, for each px column of the grid its runs of ink, smoothed edges included. */
  runs: Record<string, Extent[][]>;
  /** The same without the smoothed edges, whose mixed colour may be that of something else. */
  pure: Record<string, Extent[][]>;
}

/** Where plot `n` has ink in `colours`; its hidden drawings are shown to find its grid. */
async function inkOf(tool: HostedTool, n: number, colours: readonly string[]): Promise<Ink> {
  const layer = plotAt(tool, n).locator('svg[data-annotation-layer]');
  const hidden =
    (await plotAt(tool, n).locator('[data-drawing-toggle="hide"]').getAttribute('aria-pressed')) ===
    'true';
  if (hidden) await hideDrawings(tool, n, false);
  await expect(layer).toBeAttached();
  const ink = await plotAt(tool, n).evaluate((plot, colours) => {
    const grid = plot.querySelector('svg[data-annotation-layer]')!.getBoundingClientRect();
    const canvas = plot.querySelector('canvas')!;
    const box = canvas.getBoundingClientRect();
    if (canvas.width !== Math.round(box.width)) throw new Error('the canvas is scaled');
    const [width, height] = [Math.round(grid.width), Math.round(grid.height)];
    const { data } = canvas
      .getContext('2d')!
      .getImageData(
        Math.round(grid.left - box.left),
        Math.round(grid.top - box.top),
        width,
        height
      );
    // The most frequent colour is the empty plot's.
    const pixels = new Map<string, number>();
    for (let at = 0; at < data.length; at += 4) {
      const pixel = data.slice(at, at + 3).join();
      pixels.set(pixel, (pixels.get(pixel) ?? 0) + 1);
    }
    const empty = [...pixels]
      .reduce((a, b) => (b[1] > a[1] ? b : a))[0]
      .split(',')
      .map(Number);
    const runsWithin = (tolerance: number) => (colour: string) => {
      const wanted = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
      // A dark colour is near the empty plot's, which is no ink.
      const contrast = Math.max(...wanted.map((v, k) => Math.abs(v - empty[k])));
      const most = Math.min(tolerance, contrast / 2);
      const hit = (x: number, y: number) => {
        const at = 4 * (y * width + x);
        return data[at + 3] > 200 && wanted.every((v, k) => Math.abs(data[at + k] - v) <= most);
      };
      const columns = Array.from({ length: width }, (_, x) => {
        const found: [number, number][] = [];
        for (let y = 0; y < height; y++) {
          if (!hit(x, y)) continue;
          const last = found.at(-1);
          if (last !== undefined && last[1] === y - 1) last[1] = y;
          else found.push([y, y]);
        }
        return found;
      });
      return [colour, columns] as const;
    };
    return {
      width,
      height,
      runs: Object.fromEntries(colours.map(runsWithin(90))),
      pure: Object.fromEntries(colours.map(runsWithin(30))),
    };
  }, colours);
  if (hidden) await hideDrawings(tool, n, true);
  return ink;
}

/** A curve in px of the grid. */
interface Line {
  points: [x: number, y: number][];
  stepped: boolean;
  /** Where the dashes after its last point end. */
  dashedTo: number;
}

/** Curve `c` where `window` puts it. */
function lineOf(
  record: ToolRecord,
  c: ToolRecordCurve,
  window: Window,
  { width, height }: Ink
): Line {
  const { min, max } = settingsOf(record).workspace.plots[c.plot].axes[0];
  const { t, y } = columnsOf(record, c);
  const { held, lineType, extension } = c.look as {
    held?: string;
    lineType: string;
    extension: boolean;
  };
  const times = held === undefined ? t : [Date.parse(held), ...t.slice(1)];
  const xOf = (ms: number) =>
    ((ms + c.shift * 1000 - window.from) / (window.to - window.from)) * width;
  const points = times.map((ms, k): [number, number] => [
    xOf(ms),
    ((max - y[k]) / (max - min)) * height,
  ]);
  const dashedTo = extension ? width : points.at(-1)![0];
  return { points, stepped: lineType === 'step', dashedTo };
}

/** What `line` reaches between two columns; null where it is not. */
function reach({ points, stepped }: Line, from: number, to: number): Extent | null {
  const [first, last] = [points[0][0], points.at(-1)![0]];
  if (to < first || from > last) return null;
  const at = (x: number): number => {
    const next = points.findIndex(([px]) => px >= x);
    if (next <= 0) return points[Math.max(next, 0)][1];
    const [[x0, y0], [x1, y1]] = [points[next - 1], points[next]];
    if (x1 === x) return y1;
    return stepped ? y0 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  };
  const ys = [
    at(Math.max(from, first)),
    at(Math.min(to, last)),
    ...points.filter(([x]) => x >= from && x <= to).map(([, y]) => y),
  ];
  // A step has both its levels at the time of a sample.
  if (stepped) {
    points.forEach(([x], k) => {
      if (k > 0 && x >= from && x <= to) ys.push(points[k - 1][1]);
    });
  }
  return [Math.min(...ys), Math.max(...ys)];
}

/** Half a line's width and its smoothing, in px. */
const EDGE = 2.5;

/** What `line` reaches where its ink can be in column `x`: a steep line is wide sideways. */
const inkReach = (line: Line, x: number) => reach(line, x - EDGE, x + 1 + EDGE);

/**
 * Plot `n` draws the curves `record` has for it, each where its points are in
 * `window`, and nothing else in their colours.
 */
async function expectPlotDrawn(
  tool: HostedTool,
  record: ToolRecord,
  n: number,
  window: Window
): Promise<void> {
  const curves = record.curves.filter((c) => c.plot === n && c.data !== null);
  expect(curves.length).toBeGreaterThan(0);
  const byColour = groupedBy(curves, (c) => String(c.look.color).toLowerCase());
  const ink = await inkOf(tool, n, [...byColour.keys()]);
  const wrong: string[] = [];
  const all = new Map(curves.map((c) => [c.id, lineOf(record, c, window, ink)]));
  for (const [colour, of] of byColour) {
    const lines = of.map((c) => all.get(c.id)!);
    const seen = lines.map(() => 0);
    ink.runs[colour].forEach((runs, x) => {
      const near = lines.map((l) => reach(l, x - 1, x + 2));
      lines.forEach((l, k) => {
        const exact = reach(l, x, x + 1);
        const inside = l.points[0][0] <= x - 1 && l.points.at(-1)![0] >= x + 2;
        if (exact === null || !inside || exact[1] < EDGE || exact[0] > ink.height - EDGE) return;
        seen[k]++;
        const [top, bottom] = near[k]!;
        // Where two curves cross, one covers the other.
        const crossed = [...all.values()].some((other) => {
          const there = other === l ? null : inkReach(other, x);
          return there !== null && there[1] >= top - 2 * EDGE && there[0] <= bottom + 2 * EDGE;
        });
        if (crossed) return;
        if (!runs.some((r) => r[1] >= top - EDGE && r[0] <= bottom + EDGE)) {
          wrong.push(`${of[k].label}: no ink at column ${x}, ${top} to ${bottom}`);
        }
      });
      const allowed = [
        ...lines.map((l) => inkReach(l, x)).filter((r) => r !== null),
        // Dashes at the last value.
        ...lines
          .filter((l) => x >= l.points.at(-1)![0] - 1 && x <= l.dashedTo)
          .map((l): Extent => [l.points.at(-1)![1], l.points.at(-1)![1]]),
      ];
      for (const y of ink.pure[colour][x].flat()) {
        if (!allowed.some(([top, bottom]) => y >= top - EDGE && y <= bottom + EDGE)) {
          wrong.push(`${colour}: ink at column ${x}, ${y}`);
        }
      }
    });
    // A curve that is all outside the window would pass without a look.
    of.forEach((c, k) => expect(seen[k], `columns with ${c.label}`).toBeGreaterThan(20));
  }
  expect(wrong).toEqual([]);
}

/** The page draws every curve of `record` where its points are, in the windows of its plots. */
async function expectDrawn(tool: HostedTool, record: ToolRecord): Promise<void> {
  for (const n of new Set(record.curves.map((c) => c.plot))) {
    await expect(() => expectPlotDrawn(tool, record, n, windowOf(record, n))).toPass({
      timeout: 15_000,
    });
  }
}

/** Logs the view until it is `check`ed and drawn as logged: a live curve moves on. */
async function logDrawn(
  page: Page,
  tool: HostedTool,
  check: (record: ToolRecord) => boolean
): Promise<ToolRecord> {
  let record: ToolRecord | undefined;
  await expect(async () => {
    ({ record } = await log(page));
    expect(check(record)).toBe(true);
    for (const n of new Set(record.curves.map((c) => c.plot))) {
      await expectPlotDrawn(tool, record, n, windowOf(record, n));
    }
  }).toPass({ timeout: 30_000 });
  return record!;
}

/** Whether plot 2 has the band of C half way between its line and its upper edge, and not above. */
async function bandAt(tool: HostedTool, record: ToolRecord): Promise<boolean[]> {
  const c = curve(record, C);
  const { t, y, hi } = columnsOf(record, c);
  const { width, height } = await inkOf(tool, 1, []);
  const window = windowOf(record, 1);
  const { min, max } = settingsOf(record).workspace.plots[1].axes[0];
  const spots = [40, 100, 180].map((k) => ({
    x: ((t[k] - window.from) / (window.to - window.from)) * width,
    band: ((max - (y[k] + hi![k]) / 2) / (max - min)) * height,
    above: ((max - hi![k] - 0.3) / (max - min)) * height,
  }));
  await hideDrawings(tool, 1, false);
  const found = await plotAt(tool, 1).evaluate((plot, spots) => {
    const grid = plot.querySelector('svg[data-annotation-layer]')!.getBoundingClientRect();
    const canvas = plot.querySelector('canvas')!;
    const box = canvas.getBoundingClientRect();
    // The band is orange on a grey plot: only there is more red than blue.
    const orange = (x: number, y: number) => {
      const [r, , b] = canvas
        .getContext('2d')!
        .getImageData(
          Math.round(grid.left - box.left + x),
          Math.round(grid.top - box.top + y),
          1,
          1
        ).data;
      return r - b > 20;
    };
    return spots.map(({ x, band, above }) => orange(x, band) && !orange(x, above));
  }, spots);
  await hideDrawings(tool, 1, true);
  return found;
}

// ── The recorded view ───────────────────────────────────────────────────────

const FORMULA = '{a} * 2';
const PLOT_1: Window = { from: FROM, to: FROM + 20 * MINUTE };
const PLOT_2: Window = { from: FROM, to: FROM + 2 * HOUR };

/** Logs `VIEW` as a grid, plot 2 in front with its drawing hidden, plot 1 zoomed in. */
async function gridView(page: Page): Promise<CapturedRecord> {
  const tool = await openToolPage(page, PAGE, VIEW);
  await invokeTool(page, 'view-mode');
  await expect(plots(tool)).toHaveCount(2);
  await expect(hlines(tool, 1)).toHaveCount(1);
  await hideDrawings(tool, 1, true);
  await zoomIn(page, tool, 0);
  const shown = await logOnce(
    page,
    (r) => settingsOf(r).plotViews[0].moved && r.curves.length === 4 && complete(r)
  );
  // The view the other specs compare with is what they think it is.
  const { view, active, plotViews } = settingsOf(shown);
  expect([view, active]).toEqual(['grid', 1]);
  expect(plotViews.map((p) => [p.moved, p.drawingsHidden])).toEqual([
    [true, false],
    [false, true],
  ]);
  const zoomed = windowOf(shown, 0);
  expect(zoomed.from).toBeGreaterThan(PLOT_1.from + MINUTE);
  expect(zoomed.to).toBeLessThan(PLOT_1.to - MINUTE);
  expect(windowOf(shown, 1)).toEqual(PLOT_2);
  await expectDrawn(tool, shown);
  const logged = await log(page);
  expect(logged.record.curves).toEqual(shown.curves);
  return logged;
}

test('Show recorded brings back the grid, the zoom, the hidden drawing and every curve in another time zone', async ({
  page,
  away,
}) => {
  await install(page);
  const { record, image } = await gridView(page);
  expect(image.type).toBe('image/png');
  expect(Buffer.from(image.base64, 'base64').subarray(1, 4).toString()).toBe('PNG');
  for (const pv of [A, B]) expectSignal(record, curve(record, pv));
  for (const { counts } of record.curves) expect(counts.kept).toBe(counts.drawn);
  expect(curve(record, FORMULA).inputs).toEqual({ a: A });
  // Bins of six samples each, with their edges.
  const { counts } = curve(record, C);
  expect(counts.source).toBeGreaterThan(5 * counts.drawn);
  const bins = columnsOf(record, curve(record, C));
  expect(bins.t.slice(0, 200).filter((_, k) => !(bins.hi![k] - bins.lo![k] > 0.7))).toEqual([]);

  const machine = await install(away);
  const { tool, opened } = await open(away, { record, source: FIRST, show: 'recorded' });
  expect(opened).toMatchObject({ live: false, linkable: false });
  await expect(mark(tool)).toHaveText(`Recorded data: ${periodText(PLOT_2)}`);
  await expect(reloadLoss(tool)).toHaveCount(0);

  // The arrangement: both plots at once, plot 2 in front, its drawing hidden.
  await expect(plots(tool)).toHaveCount(2);
  await expect(hlines(tool, 0)).toHaveCount(1);
  await expect(hlines(tool, 1)).toHaveCount(0);
  await expect(outline(tool).locator('.wb-outline-row__name')).toHaveText(['H-line 5']);

  // The range of plot 2, in the time of this browser.
  const local = (ms: number) =>
    new Date(ms + AWAY_OFFSET).toISOString().slice(0, ms % MINUTE === 0 ? 16 : 19);
  await tool.frame.locator('[data-section="axes"] .wb-plot-section__head').click();
  await expect(tool.frame.locator('#time-from')).toHaveValue(local(PLOT_2.from));
  await expect(tool.frame.locator('#time-to')).toHaveValue(local(PLOT_2.to));

  // The curves of the record where it had them, and the band around the bins.
  await expectDrawn(tool, record);
  expect(await bandAt(tool, record)).toEqual([true, true, true]);

  // The statistics as they were, though the page has none of the data behind them.
  const table = tool.frame.getByTestId('trace-recorded-statistics');
  const cells = table.locator('td[data-basis="capture"]');
  await expect(cells).toHaveText(record.statistics.map(({ text }) => `${text} from the capture`));
  await expect(table.locator('td')).toHaveCount(record.statistics.length);
  expect(record.statistics.length).toBeGreaterThan(3);

  // And all of it goes into the next record.
  const { record: again } = await log(away, { target: SIMULATION });
  expect(again.mode).toBe('recorded');
  expect(withoutCurves(again)).toEqual(withoutCurves(record));
  expect(settingsOf(again).workspace.plots.map((p) => p.traces)).toEqual([[], []]);
  expect(settingsOf(again).workspace.plots.map((p) => p.annotations?.length)).toEqual([1, 1]);
  expect(recordedIn(again)).toEqual(asRecorded(record, FIRST));
  expect(again.curves).toHaveLength(4);
  expect(again.statistics).toEqual(record.statistics);

  // Nothing was asked for, up to the report that comes after a page asks.
  await reportedQuery(away, () => true);
  expect([machine.asked, machine.engine.evaluated]).toEqual([[], []]);
  // The hidden drawing is there when it is shown again.
  await hideDrawings(tool, 1, false);
  await expect(hlines(tool, 1)).toHaveCount(1);
});

test('a live curve and a live formula beside the recorded ones return when the tab loads again', async ({
  page,
}) => {
  const machine = await install(page);
  const { record } = await gridView(page);
  const opening = { record, source: FIRST, show: 'recorded' as const };
  machine.asked.length = 0;
  const evaluated = machine.engine.evaluated.length;
  const openedAt = Date.now();
  const { tool, opened } = await open(page, opening);
  expect(opened.live).toBe(false);
  await expect.poll(() => reportedLive(page)).toBe(false);

  await addLiveCurve(tool, D);
  await addFormula(tool, '{x1} * 2');
  const withBoth = (r: ToolRecord) => r.curves.length === 6 && complete(r);
  const before = await logDrawn(page, tool, withBoth);
  await expect.poll(() => reportedLive(page)).toBe(true);

  // Both are measured now, over as long as the window of plot 2 shows, and nothing else is.
  const loggedAt = Date.now();
  const formulas = machine.engine.evaluated.slice(evaluated);
  expect(new Set(machine.asked.map(({ pv }) => pv))).toEqual(new Set([D]));
  expect(new Set(formulas.map(({ spec }) => spec.bindings.x1))).toEqual(new Set([D]));
  const whole = [
    ...machine.asked.map(({ fromMs, toMs }) => [fromMs, toMs]),
    ...formulas.map(({ t0Ns, t1Ns }) => [Math.round(t0Ns / 1e6), Math.round(t1Ns / 1e6)]),
    // Between two bins the page asks for the value its curve starts from.
  ].filter(([from, to]) => to > from);
  expect(whole.length).toBeGreaterThanOrEqual(2);
  for (const [from, to] of whole) {
    expect(to - from).toBe(2 * HOUR);
    expect(to).toBeGreaterThanOrEqual(openedAt);
    expect(to).toBeLessThanOrEqual(loggedAt);
  }

  const live = (r: ToolRecord) =>
    r.curves
      .filter((c) => c.recorded === null)
      .map(({ plot, label, channel, expression, inputs, look }) => ({
        plot,
        label,
        channel,
        expression,
        inputs,
        color: look.color,
      }));
  expect(live(before)).toEqual([
    expect.objectContaining({ plot: 1, channel: D }),
    expect.objectContaining({ plot: 1, expression: '{x1} * 2', inputs: { x1: D } }),
  ]);
  // No two curves of the plot look the same.
  const colours = before.curves.filter((c) => c.plot === 1).map((c) => c.look.color);
  expect(new Set(colours).size).toBe(colours.length);
  await expect(reloadLoss(tool)).toHaveCount(0);

  // The drawings of plot 2 were shown for a look at its curves, and are hidden again.
  const reported = await reportedQuery(page, (q) => {
    const others = q.get('plots') ?? '';
    return others.includes(D) && others.includes('{x1} * 2') && q.get('dhide') === '1';
  });
  const { tool: reloaded, opened: reply } = await open(page, { ...opening, query: reported });
  expect(reply).toMatchObject({ live: true, linkable: false });
  const after = await logDrawn(page, reloaded, withBoth);
  expect(live(after)).toEqual(live(before));
  expect(recordedIn(after)).toEqual(asRecorded(record, FIRST));
  expect(recordedIn(after)).toEqual(recordedIn(before));
  const { plotViews, view, active } = settingsOf(after);
  expect({ plotViews, view, active }).toEqual({
    plotViews: settingsOf(record).plotViews,
    view: 'grid',
    active: 1,
  });
});

test('a recorded view with live curves is logged thinned, each curve with its own time, shift and entry', async ({
  page,
  away,
}) => {
  await install(page);
  const { record: first } = await gridView(page);

  await install(away);
  const openedAt = Date.now();
  const { tool } = await open(away, { record: first, source: FIRST, show: 'recorded' });
  await addLiveCurve(tool, D);
  await addFormula(tool, '{x1} * 2');
  const whole = await logDrawn(away, tool, (r) => r.curves.length === 6 && complete(r));
  const maxBytes = Math.round(0.6 * jsonBytes(whole));
  const { record: second } = await log(away, { target: SIMULATION, maxBytes });
  const loggedAt = Date.now();

  expect(jsonBytes(second)).toBeLessThanOrEqual(maxBytes);
  expect(jsonBytes(second)).toBeGreaterThan(0.8 * maxBytes);
  expect([second.mode, second.target]).toEqual(['recorded', SIMULATION]);
  const dropped = second.curves.reduce((n, c, k) => {
    expect(c.counts.kept).toBe(columnsOf(second, c).t.length);
    const had = c.recorded === null ? c.counts.drawn : first.curves[k].counts.kept;
    return n + had - c.counts.kept;
  }, 0);
  expect(second.truncated).toMatchObject({ droppedPoints: dropped });
  expect(dropped).toBeGreaterThan(100);

  // The recorded ones: first entry, target, time and counts, and points they had.
  for (const [k, before] of asRecorded(first, FIRST).entries()) {
    const c = second.curves[k];
    const { counts, data, ...same } = before;
    expect(c).toMatchObject({ ...same, shift: 0 });
    expect(c.recorded!.target).toEqual(RING);
    expect(c.counts).toMatchObject({ source: counts.source, drawn: counts.drawn });
    const had = new Map(data.t.map((ms, i) => [ms, data.y[i]]));
    const { t, y } = columnsOf(second, c);
    expect(y).toEqual(t.map((ms) => had.get(ms)));
  }
  expect(curve(second, A, FIRST).counts.kept).toBeLessThan(curve(first, A).counts.kept);

  // The live ones: now, at the shift that puts the present where the record ends.
  const [d, f] = [curve(second, D), curve(second, '{x1} * 2')];
  expectSignal(second, d);
  expect(second.channels).toContainEqual(
    expect.objectContaining({ name: D, role: 'curve', connected: true })
  );
  for (const c of [d, f]) {
    expect([c.recorded, c.plot]).toEqual([null, 1]);
    const present = PLOT_2.to - c.shift * 1000;
    expect(present).toBeGreaterThanOrEqual(openedAt);
    expect(present).toBeLessThanOrEqual(loggedAt);
    const { from, to } = spanOf(c);
    expect(from).toBeGreaterThanOrEqual(present - 2 * HOUR);
    expect(to).toBeLessThanOrEqual(present);
    expect(to - from).toBeGreaterThan(HOUR);
  }
  expect(d.shift).toBe(f.shift);

  // Opened and logged once more, both are recorded, and still lie over the period of the first.
  const { tool: twice, opened } = await open(away, {
    record: second,
    source: SECOND,
    show: 'recorded',
  });
  expect(opened.live).toBe(false);
  await expectDrawn(twice, second);
  const { record: third } = await log(away);
  expect(recordedIn(third)).toEqual(asRecorded(second, SECOND));
  expect(third.curves.map((c) => c.recorded!.source)).toEqual([
    ...first.curves.map(() => FIRST),
    SECOND,
    SECOND,
  ]);
  expect(curve(third, D, SECOND).recorded!.target).toEqual(SIMULATION);
  await expect(
    twice.frame.getByText(new RegExp(`^${D}, .* UTC, shifted by −\\d+ d`)).first()
  ).toBeVisible();

  // Reopen live, with the fixed range: they are in the window here too.
  const { tool: live } = await open(away, { record: third, source: THIRD, show: 'live' });
  const reopened = await logDrawn(away, live, (r) => r.curves.length === 6 && complete(r));
  expect(recordedIn(reopened)).toEqual(recordedIn(third));
  expect(windowOf(reopened, 1)).toEqual(PLOT_2);
});

test('another range in the query replaces the window of a zoomed tab', async ({ page }) => {
  await install(page);
  const { record } = await gridView(page);
  const { tool, opened } = await open(page, { record, source: FIRST, show: 'recorded' });
  expect(windowOf((await log(page)).record, 0)).toEqual(windowOf(record, 0));
  await expectDrawn(tool, record);

  // Wider than the zoomed window on one side, narrower on the other.
  const next: Window = { from: FROM - 5 * MINUTE, to: FROM + 12 * MINUTE };
  const query = new URLSearchParams(opened.query);
  expect(query.getAll('win')).toHaveLength(1);
  query.delete('win');
  query.set('range', 'custom');
  query.set('from', iso(next.from));
  query.set('to', iso(next.to));
  const { tool: changed, opened: reply } = await open(page, {
    record,
    source: FIRST,
    show: 'recorded',
    query: query.toString(),
  });
  expect(new URLSearchParams(reply.query).has('win')).toBe(false);
  const { record: shown } = await log(page);
  expect(settingsOf(shown).plotViews).toEqual([
    {
      ...settingsOf(record).plotViews[0],
      window: { from: iso(next.from), to: iso(next.to) },
      moved: false,
    },
    settingsOf(record).plotViews[1],
  ]);
  // The same points, on the new axis.
  await expect(() => expectPlotDrawn(changed, record, 0, next)).toPass({ timeout: 15_000 });
  await expectDrawn(changed, shown);
});

test('Reopen live with a fixed range asks for that period, and keeps its arrangement when it loads again', async ({
  page,
  away,
}) => {
  await install(page);
  const { record } = await gridView(page);

  const machine = await install(away);
  const opening = { record, source: FIRST, show: 'live' as const };
  let query: string | undefined;
  // The first opening, and the reload.
  for (const again of [false, true]) {
    machine.asked.length = 0;
    const evaluated = machine.engine.evaluated.length;
    const { tool, opened } = await open(away, { ...opening, query });
    expect(opened).toMatchObject({ live: true, linkable: false });
    if (again) expect(opened.query).toBe(query);
    query = opened.query;
    await expect(plots(tool)).toHaveCount(2);
    const shown = await logDrawn(away, tool, (r) => r.curves.length === 4 && complete(r));
    await expect(hlines(tool, 0)).toHaveCount(1);
    await expect(hlines(tool, 1)).toHaveCount(0);
    await expect(mark(tool)).toHaveCount(0);

    const zoomed = windowOf(record, 0);
    const period = (pv: string, { from, to }: Window): Asked => ({ pv, fromMs: from, toMs: to });
    expect(machine.asked.toSorted((a, b) => a.pv.localeCompare(b.pv))).toEqual([
      period(A, zoomed),
      period(B, zoomed),
      period(C, PLOT_2),
    ]);
    const formulas = machine.engine.evaluated.slice(evaluated);
    expect(formulas).toHaveLength(1);
    expect(formulas[0].spec).toMatchObject({ expression: FORMULA, bindings: { a: A } });
    expect([formulas[0].t0Ns, formulas[0].t1Ns].map((ns) => Math.round(ns / 1e6))).toEqual([
      zoomed.from,
      zoomed.to,
    ]);

    expect(shown.curves.every((c) => c.recorded === null && c.shift === 0)).toBe(true);
    for (const pv of [A, B]) expectSignal(shown, curve(shown, pv));
    // After the reload the settings also state what is at its default.
    expect(withoutCurves(shown)).toMatchObject(withoutCurves(record));
  }
});

test('Reopen live with a relative range shows the present, with the curves compared before inside', async ({
  page,
  away,
}) => {
  // Other values since then, so that the two times of one channel are told apart.
  const signals = {
    [A]: {
      stepMs: 20 * SECOND_MS,
      value: (ms: number) => (ms < FROM + DAY ? 3 : 7) + Math.sin(ms / 600_000),
    },
  };
  const RANGE = 2 * HOUR;
  const at = FROM + RANGE;
  await page.clock.install({ time: at });
  await install(page, { signals, silent: true });
  const query = `pv=${A}&range=-2h&plot=${json(plotConfig({ traces: [line(RED)] }))}`;
  await openToolPage(page, PAGE, query);
  const logged = await logOnce(page, complete);
  // The host of that day.
  const first = { ...logged, capturedAt: iso(await page.evaluate(() => Date.now())) };
  const { from, to } = spanOf(first.curves[0]);
  expect(to).toBeGreaterThan(at - MINUTE);
  expect(to - from).toBeGreaterThan(RANGE - MINUTE);

  // A view that compares that day with today, zoomed in.
  const machine = await install(away, { signals, silent: true });
  const { tool: comparing } = await open(away, { record: first, source: FIRST, show: 'recorded' });
  await addLiveCurve(comparing, A);
  await zoomIn(away, comparing, 0);
  const second = await logDrawn(
    away,
    comparing,
    (r) => r.curves.length === 2 && complete(r) && settingsOf(r).plotViews[0].moved
  );
  expect(curve(second, A, FIRST).shift).toBe(0);

  machine.asked.length = 0;
  const openedAt = Date.now();
  const { tool, opened } = await open(away, { record: second, source: SECOND, show: 'live' });
  expect(opened.live).toBe(true);
  await expect(mark(tool)).toHaveText(`Recorded data: ${periodText({ from, to })}`);
  const shown = await logDrawn(away, tool, (r) => r.curves.length === 2 && complete(r));
  const loggedAt = Date.now();

  // The present, with the whole range: the zoom was one into that day.
  expect(shown.mode).toBe('live');
  const window = windowOf(shown, 0);
  expect(settingsOf(shown).plotViews[0].moved).toBe(false);
  expect(window.to - window.from).toBe(RANGE);
  expect(window.to).toBeGreaterThanOrEqual(openedAt - SECOND_MS);
  expect(window.to).toBeLessThanOrEqual(loggedAt);
  expect(machine.asked.length).toBeGreaterThan(0);
  for (const { fromMs, toMs } of machine.asked) {
    expect(fromMs).toBeGreaterThanOrEqual(openedAt - RANGE - SECOND_MS);
    expect(toMs).toBeLessThanOrEqual(loggedAt);
  }
  const live = curve(shown, A);
  expect(live.shift).toBe(0);
  expectSignal(shown, live, signals);

  // The curve of that day ends where the window ends, and is otherwise what it was.
  const compared = curve(shown, A, FIRST);
  expect(to + compared.shift * 1000).toBe(window.to);
  expect({ ...recordedIn(shown)[0], shift: 0 }).toEqual(asRecorded(first, FIRST)[0]);
});

test('long curves fit the size limit, each with its spike and its counts', async ({ page }) => {
  const colours = [RED, GREEN, BLUE, ORANGE, '#ff00ff', '#00ffff'];
  const HALF_HOUR = 30 * MINUTE;
  /** Samples in a bin of plot 2: a day in at most 5000 bins. */
  const PER_BIN = 18;
  const BIN = PER_BIN * SECOND_MS;
  // In plot 1 every sample is drawn.
  const dense = colours.map((_, k) => {
    const base = 0.5 + 0.8 * k;
    const at = FROM + (k + 1) * 4 * MINUTE;
    const height = 6 + 0.4 * k;
    const value = (ms: number) => (ms === at ? height : base + 0.1 * Math.sin(ms / 7_000 + k));
    return { pv: `TR:REC:DENSE:${k}`, stepMs: 250, at, height, value };
  });
  // In plot 2 one sample of a bin is high, and the others so much lower that mean
  // and minimum are those of any bin: only the upper edge of the band shows it.
  const binned = [0, 1].map((k) => {
    const base = 2 + 3 * k;
    const at = Math.floor((FROM + (k + 1) * 7 * HOUR) / BIN) * BIN;
    const slow = (ms: number) => base + 0.1 * Math.sin(ms / 9_000_000);
    const UP = 4;
    const DOWN = 0.4;
    const value = (ms: number) => {
      const nth = (ms - at) / SECOND_MS;
      if (nth === 0) return slow(ms) + UP;
      if (nth > 1 && nth < PER_BIN) return slow(ms) - (UP - DOWN) / (PER_BIN - 2);
      return slow(ms) + ((ms / SECOND_MS) % 2 === 0 ? DOWN : -DOWN);
    };
    const height = value(at);
    return { pv: `TR:REC:BINNED:${k}`, stepMs: SECOND_MS, at, height, value };
  });
  const spikes = [...dense, ...binned];
  await install(page, { signals: Object.fromEntries(spikes.map((s) => [s.pv, s])), silent: true });
  const query = [
    ...dense.map(({ pv }) => `pv=${pv}`),
    `range=custom&from=${iso(FROM)}&to=${iso(FROM + HALF_HOUR)}`,
    `plot=${json(plotConfig({ traces: colours.map(line) }))}`,
    `plots=${json({
      v: 1,
      plots: [
        {
          range: 'custom',
          from: iso(FROM),
          to: iso(FROM + DAY),
          pvs: binned.map(({ pv }) => pv),
          plot: plotConfig({ traces: [line(RED), line(BLUE)] }),
        },
      ],
    })}`,
  ].join('&');
  await openToolPage(page, PAGE, query);
  const record = await logOnce(page, (r) => r.curves.length === 8 && complete(r));

  const bytes = jsonBytes(record);
  expect(bytes).toBeLessThanOrEqual(MAX_RECORD_BYTES);
  // Points were dropped, and not many more than had to be.
  expect(bytes).toBeGreaterThan(0.9 * MAX_RECORD_BYTES);
  let dropped = 0;
  for (const { pv, at, height } of spikes) {
    const c = curve(record, pv);
    const { t, y, hi } = columnsOf(record, c);
    expect(c.counts.kept).toBe(t.length);
    expect(c.counts.kept).toBeLessThan(c.counts.drawn);
    dropped += c.counts.drawn - t.length;
    if (hi === undefined) {
      expect(c.counts).toMatchObject({ source: 7201, drawn: 7201 });
      expect(y[t.indexOf(at)]).toBe(height);
    } else {
      const n = t.indexOf(at);
      expect(c.counts).toMatchObject({ source: DAY / SECOND_MS + 1, drawn: DAY / BIN + 1 });
      expect(hi[n]).toBe(height);
      expect(height - y[n]).toBeGreaterThan(3.8);
    }
  }
  expect(record.truncated?.droppedPoints).toBe(dropped);

  // And they are drawn from the record.
  const { tool } = await open(page, { record, source: FIRST, show: 'recorded' });
  await expect(async () => {
    const { width, height: rows, runs } = await inkOf(tool, 0, colours);
    const tops = dense.map(({ at, height }, k) => {
      const x = Math.round(((at - FROM) / HALF_HOUR) * width);
      const top = Math.min(...runs[colours[k]].slice(x - 2, x + 3).flat(2));
      return Math.abs(top - (1 - height / 10) * rows);
    });
    expect(tops.filter((off) => !(off < 4))).toEqual([]);
  }).toPass({ timeout: 15_000 });
  const { record: again } = await log(page);
  for (const { pv, height } of spikes) {
    const { y, hi } = columnsOf(again, curve(again, pv, FIRST));
    expect(Math.max(...(hi ?? y).filter((v) => v !== null))).toBe(height);
  }
});

// ── Without services ────────────────────────────────────────────────────────

/** What every page asks of its host when it starts, with any view; none of it is a machine's. */
const PAGE_START = [
  'GET /magpie/v1/settings/trace', // the site defaults
  'GET /channels', // the names the search field suggests
  'GET /elog/v1/apps/trace/config', // whether Post to E-Log is shown
  'GET /config.json',
];

test('a recorded view draws whole and asks nothing while every service is refused', async ({
  page,
}) => {
  await install(page);
  const { record } = await gridView(page);

  const requests: string[] = [];
  await page.routeWebSocket(/.*/, async (socket) => {
    requests.push(socket.url());
    await socket.close();
  });
  await page.route(/.*/, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    // The page itself: its documents, scripts, styles and fonts.
    if (/^\/(__e2e|assets)\/|^\/index\.html$/.test(pathname)) return route.fallback();
    requests.push(`${request.method()} ${pathname}`);
    return route.abort('connectionrefused');
  });
  const { tool, opened } = await open(page, { record, source: FIRST, show: 'recorded' });
  expect(opened.live).toBe(false);
  await expectDrawn(tool, record);
  await expect(mark(tool)).toBeVisible();
  // The report comes after the time in which a page asks for another window.
  await reportedQuery(page, () => true);
  await expectDrawn(tool, record);
  expect(requests.filter((request) => !PAGE_START.includes(request))).toEqual([]);
});
