// Correlation views in a logbook, on the built page: the host (e2e/recordHost.ts)
// captures what the tool shows and opens the tool from such a record, as the
// CANOPY workspace does. Every record here is one the page itself gave.
//
// What is asserted, and why it matters:
//
//   * a table too long for a record is thinned into the size limit, says how
//     many rows it had, and keeps its outlier;
//   * Show recorded has the fit and the statistics of the whole table, and says
//     so, also where only some of the rows are in the record;
//   * a live Y of a recorded pair is drawn beside it, also after a reload, and
//     logging both again changes nothing the first record says of its set but
//     the number of rows it still has;
//   * Reopen live has every setting back, hidden drawings included, over a
//     lookback that ends now;
//   * a paused, an empty and a density view show the same set after a reload
//     with a live Y;
//   * a drawing of the logged view stands on its recorded set;
//   * a recorded view needs no machine.
//
// The Formula Engine double is spec-local: the k-th row of a channel depends on
// the channel, on k and on `round`, which a spec counts up so that live rows
// differ from logged ones. Its last row is of the moment it is asked. What the
// chart says is read from its `fillText` calls, and what it draws from its
// pixels: a Y is pinned to pure red, which no theme uses. The recorded points
// themselves are read by logging the view again.

import { expect, test, type Page } from '@playwright/test';

import type { ToolRecord, ToolRecordCurve, ToolRecordTarget } from '../src/record/types';
import { installHost, invokeTool, type HostedTool } from './hostBar';
import { FORMULA_ENGINE_PATH, mockHare, pathEndsWith, type HareMock } from './mocks';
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

test.use({ viewport: { width: 1280, height: 800 } });
test.describe.configure({ timeout: 90_000 });

const PAGE = '/correlation.html';
const X = 'CR:REC:X';
const A = 'CR:REC:A';
const B = 'CR:REC:B';
const TRIGGER = 'CR:REC:TRIGGER';
const UNITS: Record<string, string> = { [X]: 'A', [A]: 'mm', [B]: 'mm' };

const RING: ToolRecordTarget = { label: 'Ring', binding: 'ring' };
const SIMULATION: ToolRecordTarget = { label: 'Simulation', binding: 'simulation' };
const FIRST = '1-20261221-0001';

const RED = '#ff0000';
/** How long a spec watches for something that must not happen. */
const QUIET_MS = 1_000;

// ── Formula Engine double ───────────────────────────────────────────────────

interface TableSpec {
  kind: string;
  columns: Record<string, string>;
  bindings: Record<string, string>;
  gridDtNs?: number;
  maxPoints: number;
}

interface Subscription {
  type: string;
  spec: TableSpec;
  t0Ns: number;
  t1Ns?: number;
}

const engine = {
  /** Every table subscription, in order. */
  asked: [] as Subscription[],
  /** Counted up by a spec for other rows. */
  round: 0,
  /** The rows of each answer; the lookback and N by default. */
  rows: undefined as number | undefined,
  /** The value of row `k` of a channel. */
  value: valueOf,
};

/** Rows of X and of a Y on a line with a wave of its own; both move on with `round`. */
function valueOf(pv: string, k: number, round: number): number {
  const x = 10 * Math.sin(k / 97) + 20 * round;
  if (pv === X) return x;
  const n = pv === A ? 1 : 2;
  return 2 * n * x + n + Math.cos(k * n) / 4;
}

/** Rows a table had before the ones it sends. */
const OLDER_ROWS = 1234;

/** The rows of `sub`, the newest of this moment, one each step of its grid. */
function answer({ spec, t0Ns }: Subscription) {
  const stepMs = (spec.gridDtNs ?? 1e9) / 1e6;
  const count = engine.rows ?? Math.min(spec.maxPoints, Math.floor(-t0Ns / 1e6 / stepMs));
  const rows = Array.from({ length: count }, (_, k) => k);
  const now = Date.now();
  const columns = Object.entries(spec.columns).map(([name, expression]) => {
    const pv = spec.bindings[expression.slice(1, -1)];
    return [name, rows.map((k) => engine.value(pv, k, engine.round))];
  });
  const input = { history: 'seeded', status: 'ok', lateAfterFinal: false };
  return {
    kind: 'table',
    table: {
      tsNs: rows.map((k) => (now - (count - 1 - k) * stepMs) * 1e6),
      columns: Object.fromEntries(columns),
      inputs: Object.fromEntries(Object.keys(spec.bindings).map((name) => [name, input])),
      totalRows: count === 0 ? 0 : count + OLDER_ROWS,
    },
  };
}

async function mockEngine(page: Page): Promise<void> {
  Object.assign(engine, { asked: [], round: 0, rows: undefined, value: valueOf });
  let counter = 0;
  await page.routeWebSocket(pathEndsWith(FORMULA_ENGINE_PATH), (socket) => {
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as Subscription;
      if (message.type !== 'subscribe' || message.spec?.kind !== 'table') return;
      engine.asked.push(message);
      const id = `table-${++counter}`;
      socket.send(JSON.stringify({ type: 'subscribed', id }));
      socket.send(JSON.stringify({ type: 'result', id, data: answer(message) }));
    });
  });
}

// ── The page ────────────────────────────────────────────────────────────────

let hare: HareMock;

test.beforeEach(async ({ page }) => {
  await page.route(/\/(mole|hare|formula-engine|magpie|elog)\//, (route) =>
    route.fulfill({ status: 503 })
  );
  hare = await mockHare(page, { units: (pv) => UNITS[pv] ?? null });
  await mockEngine(page);
  await recordCanvasText(page);
  await installHost(page);
});

test.afterEach(() => {
  hare.stop();
});

async function log(page: Page, target = RING): Promise<CapturedRecord> {
  return captureRecord(page, { title: 'Correlation', target });
}

const isLive = ({ recorded, data }: ToolRecordCurve) => recorded === null && data !== null;

/** Logs the view once `check` holds of it: a table takes a moment to be drawn. */
async function logOnce(
  page: Page,
  check: (record: ToolRecord) => boolean,
  target = RING
): Promise<ToolRecord> {
  let record: ToolRecord | undefined;
  await expect
    .poll(
      async () => {
        ({ record } = await log(page, target));
        return check(record);
      },
      { message: 'the view the record is taken from' }
    )
    .toBe(true);
  return record!;
}

async function open(page: Page, opening: RecordOpening) {
  const { tool, opened } = await openFromRecord(page, PAGE, opening);
  await expect(tool.frame.getByTestId('correlation-app')).toBeVisible();
  return { tool, opened };
}

const mark = (tool: HostedTool) => tool.frame.getByTestId('correlation-record-mark');
const reloadLoss = (tool: HostedTool) => tool.frame.getByTestId('correlation-reload-loss');
const recordedCells = (tool: HostedTool) =>
  tool.frame.getByTestId('recorded-statistics').locator('tbody tr');
const drawings = (tool: HostedTool) => tool.frame.locator('[data-annotation-kind]');
const hideAll = (tool: HostedTool) => tool.frame.locator('[data-drawing-toggle="hide"]');

async function addLiveY(tool: HostedTool, pv: string): Promise<void> {
  const input = tool.frame.locator('.wb-outline-add[data-section="y"] input');
  await input.fill(pv);
  await input.press('Enter');
  await expect(tool.frame.locator(`.wb-outline-row[data-row-id="y:${pv}"]`)).toBeVisible();
}

// ── What the chart draws ────────────────────────────────────────────────────

/** Keeps the texts each canvas shows; a clear starts its list afresh. */
async function recordCanvasText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const drawn = new WeakMap<HTMLCanvasElement, string[]>();
    const proto = CanvasRenderingContext2D.prototype;
    const { fillText, clearRect } = proto;
    proto.fillText = function (...args: Parameters<typeof fillText>) {
      drawn.set(this.canvas, [...(drawn.get(this.canvas) ?? []), String(args[0])]);
      return fillText.apply(this, args);
    };
    proto.clearRect = function (...args: Parameters<typeof clearRect>) {
      drawn.set(this.canvas, []);
      return clearRect.apply(this, args);
    };
    Object.assign(window, { __drawnText: (c: HTMLCanvasElement) => drawn.get(c) ?? [] });
  });
}

/** Every text on the chart: the legend, the names of the axes and their ticks. */
function texts({ content }: HostedTool): Promise<string[]> {
  return content.evaluate(() => {
    const canvases = document.querySelectorAll<HTMLCanvasElement>(
      '.correlation-plot__chart canvas'
    );
    const { __drawnText } = window as unknown as {
      __drawnText: (c: HTMLCanvasElement) => string[];
    };
    return [...canvases].flatMap(__drawnText);
  });
}

/** Waits until the chart shows `text`, whole. */
async function expectText(tool: HostedTool, text: string): Promise<void> {
  await expect.poll(() => texts(tool)).toContain(text);
}

interface Drawn {
  pixels: number;
  /** The columns between which they are, in CSS px. */
  from: number;
  to: number;
}

/** Where the chart is drawn in `color`. */
function drawnIn({ content }: HostedTool, color: string): Promise<Drawn> {
  return content.evaluate((hex) => {
    const target = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    const canvas = document.querySelector<HTMLCanvasElement>('.correlation-plot__chart canvas')!;
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
    const scale = canvas.clientWidth / width;
    let [pixels, from, to] = [0, width, 0];
    for (let k = 0; k < width * height; k++) {
      const [r, g, b, alpha] = data.subarray(4 * k, 4 * k + 4);
      const off = Math.abs(r - target[0]) + Math.abs(g - target[1]) + Math.abs(b - target[2]);
      if (off > 12 || alpha <= 100) continue;
      pixels++;
      from = Math.min(from, k % width);
      to = Math.max(to, k % width);
    }
    return { pixels, from: from * scale, to: to * scale };
  }, color);
}

// ── What a record says ──────────────────────────────────────────────────────

function curve(record: ToolRecord, id: string): ToolRecordCurve {
  const found = record.curves.find((c) => c.id === id);
  if (found === undefined) {
    throw new Error(`no curve ${id} among ${record.curves.map((c) => c.id).join(', ')}`);
  }
  return found;
}

/** The kept rows of a set. */
function rowsOf(record: ToolRecord, id: string) {
  const { data } = curve(record, id);
  if (data?.x === undefined || data.t === undefined) throw new Error(`the set ${id} has no rows`);
  const [x, t, y] = [data.x, data.t, data.y].map((column) => record.columns[column] as number[]);
  return { x, t, y };
}

const clock = (instant: string) => instant.slice(0, 19).replace('T', ' ');

/** The period of a set as its label has it. */
function periodOf({ time }: ToolRecordCurve): string {
  if (time === null || !('from' in time)) throw new Error('the set has no period');
  const [from, to] = [clock(time.from), clock(time.to)];
  return `${from} to ${from.slice(0, 10) === to.slice(0, 10) ? to.slice(11) : to} UTC`;
}

/** The legend entry of the recorded set `id` of `record`. */
const recordedEntry = (record: ToolRecord, id: string) =>
  `${id}, ${periodOf(curve(record, id))} vs ${X}`;

/** The first recorded set says where it was first logged, whatever happened since. */
const provenanceOf = ({ target, capturedAt }: ToolRecord) => ({
  source: FIRST,
  target,
  valueSource: 'live',
  capturedAt,
});

// ── A long table ────────────────────────────────────────────────────────────

test('a long table is thinned, shown as it was, and logged again beside its live points', async ({
  page,
}) => {
  const ROWS = 10_000;
  const ys = [A, ...Array.from({ length: 5 }, (_, k) => `CR:REC:Y${k}`)];
  const OUTLIER = { row: 4321, y: 200 };
  engine.value = (pv, k, round) => {
    const own = valueOf(pv, k, round) + ys.indexOf(pv) / 7;
    return pv === A && k === OUTLIER.row ? OUTLIER.y : own;
  };
  const roles = `x=${X}&${ys.map((pv) => `y=${pv}`).join('&')}`;
  const logging = await openToolPage(
    page,
    PAGE,
    `${roles}&n=${ROWS}&lookback=24h&readout=1&c1=%23ff0000`
  );
  const record = await logOnce(page, (r) => r.curves.every(isLive));
  const { image } = await log(page);
  expect(Buffer.from(image.base64, 'base64').subarray(1, 4).toString()).toBe('PNG');
  const screen = await logging.frame
    .getByTestId('stats-panel')
    .locator('tbody tr')
    .first()
    .locator('td')
    .allTextContents();
  expect(screen[0]).toBe(String(ROWS));

  // The budget and the counts.
  const bytes = jsonBytes(record);
  expect(bytes).toBeLessThanOrEqual(MAX_RECORD_BYTES);
  expect(bytes).toBeGreaterThan(0.9 * MAX_RECORD_BYTES);
  const before = curve(record, A);
  const { kept } = before.counts;
  expect(kept).toBeLessThan(ROWS);
  for (const pv of ys) {
    expect(curve(record, pv).counts).toEqual({ source: ROWS + OLDER_ROWS, drawn: ROWS, kept });
    // One table: the rows of all Ys are the same.
    expect(curve(record, pv).data).toMatchObject({ x: before.data?.x, t: before.data?.t });
  }
  expect(record.truncated).toEqual({
    maxBytes: expect.any(Number) as number,
    droppedPoints: ys.length * (ROWS - kept),
  });
  expect(rowsOf(record, A).y).toContain(OUTLIER.y);
  expect(rowsOf(record, A).y).toHaveLength(kept);

  // Show recorded: the numbers of the screen.
  const { tool, opened } = await open(page, { record, source: FIRST, show: 'recorded' });
  expect(opened).toMatchObject({ live: false, linkable: false });
  const period = periodOf(before);
  await expect(mark(tool)).toHaveText(`Recorded data: ${period}`);
  const cells = recordedCells(tool).first().locator('td');
  await expect(cells).toHaveText(screen.map((text) => `${text} from the capture`));
  const fit = record.fits.find((f) => f.curve === A)!;
  expect(fit.basis).toBe('capture');
  const fitEntry = `Fit from the capture: ${fit.text}, ${recordedEntry(record, A)}`;
  await expectText(tool, recordedEntry(record, A));
  await expectText(tool, fitEntry);

  // The live points of the same pair, and the same view after a reload.
  engine.round = 1;
  const added = Date.now();
  await addLiveY(tool, A);
  const live = `${A}-2`;
  const beside = (r: ToolRecord) => r.curves.some((c) => c.id === live && isLive(c));
  await logOnce(page, beside);
  const query = await reportedQuery(page, (q) => q.getAll('y').includes(A));
  const { tool: reloaded, opened: reply } = await open(page, {
    record,
    source: FIRST,
    show: 'recorded',
    query,
  });
  expect(reply).toMatchObject({ query, live: true, linkable: false });
  const again = await logOnce(page, beside, SIMULATION);
  const logged = Date.now();
  await expect(reloadLoss(reloaded)).toHaveCount(0);
  await expect(mark(reloaded)).toHaveText(`Recorded data: ${period}`);
  await expect(recordedCells(reloaded).first().locator('td')).toHaveText(
    screen.map((text) => `${text} from the capture`)
  );
  for (const text of [`${A} vs ${X}`, recordedEntry(record, A), fitEntry]) {
    await expectText(reloaded, text);
  }
  expect((await drawnIn(reloaded, RED)).pixels).toBeGreaterThan(200);

  // Logged again, the first record still speaks for its set.
  expect(jsonBytes(again)).toBeLessThanOrEqual(MAX_RECORD_BYTES);
  expect(again.target).toEqual(SIMULATION);
  expect(again.curves.map((c) => c.id)).toEqual([...ys, live]);
  const after = curve(again, A);
  expect(after.recorded).toEqual(provenanceOf(record));
  expect(after.time).toEqual(before.time);
  expect(after.counts).toEqual({ ...before.counts, kept: after.counts.kept });
  expect(after.counts.kept).toBeLessThan(kept);
  expect(rowsOf(again, A).y).toContain(OUTLIER.y);
  const of = (r: ToolRecord, id: string) => r.statistics.filter((s) => s.curve === id);
  expect(of(record, A).length).toBeGreaterThan(0);
  for (const pv of ys) {
    expect(of(again, pv)).toEqual(of(record, pv));
    expect(again.fits.filter((f) => f.curve === pv)).toEqual(
      record.fits.filter((f) => f.curve === pv)
    );
  }
  const now = curve(again, live);
  expect(now).toMatchObject({ recorded: null, counts: { drawn: ROWS } });
  const { to } = now.time as { to: string };
  expect(Date.parse(to)).toBeGreaterThanOrEqual(added);
  expect(Date.parse(to)).toBeLessThanOrEqual(logged);
  expect(new Set(of(again, live).map((s) => s.basis))).toEqual(new Set(['capture']));
});

// ── Reopen live ─────────────────────────────────────────────────────────────

/** An `ann=` value with an H-line of `pv` at `y` and a box from `a` to `b`. */
function drawingsOf(pv: string, y: number, a: [number, number], b: [number, number]): string {
  return JSON.stringify({
    r: [pv],
    b: [{ x: X }],
    d: [
      [0, [y], 0, null, '#123456'],
      [4, [...a, ...b], 0, null, '#123456', 'inside', '', 0],
    ],
  });
}

/** The settings, without the ids of the drawings, which no query has. */
function settingsOf({ tool: { settings } }: ToolRecord) {
  const { drawings: listed, ...rest } = settings as { drawings: { id: string }[] };
  return { ...rest, drawings: listed.map((a) => ({ ...a, id: '' })) };
}

test('Reopen live has every setting back, with the drawings hidden, up to now', async ({
  page,
}) => {
  const keys = new URLSearchParams({
    x: X,
    y: A,
    trig: TRIGGER,
    fire: 'rising',
    n: '500',
    lookback: '2h',
    axes: 'overlay',
    xl: 'Current',
    l1: 'Position',
    c2: '#ff8800',
    m1: 'diamond,8,0.5',
    hide: '2',
    cross: '1',
    fade: '1',
    drag: 'pan',
    xauto: '0',
    xmin: '-12',
    xmax: '40',
    yauto: '0',
    ymin: '-60',
    ymax: '80',
    ann: drawingsOf(A, 5, [-5, -10], [5, 10]),
  });
  keys.append('y', B);
  for (const m of ['mean', 'max', '~std', 'range=max(y)-min(y)=y']) keys.append('m', m);
  const tool = await openToolPage(page, PAGE, keys.toString());
  await expect(drawings(tool)).toHaveCount(2);
  await hideAll(tool).click();
  await expect(drawings(tool)).toHaveCount(0);
  const collected = (r: ToolRecord) => isLive(curve(r, A));
  const record = await logOnce(page, collected);
  expect(record.tool.settings).toMatchObject({
    drawingsHidden: true,
    lookback: '2h',
    n: 500,
    axes: 'overlay',
    hidden: { [B]: true },
    trigger: { mode: 'pv', pv: TRIGGER },
    fire: 'rising',
  });
  expect(record.tool.settings.drawings).toHaveLength(2);
  const [{ spec, t0Ns }] = engine.asked;

  engine.round = 1;
  let query: string | undefined;
  for (const opening of ['first', 'reload']) {
    const asked = engine.asked.length;
    const started = Date.now();
    const { tool: reopened, opened } = await open(page, {
      record,
      source: FIRST,
      show: 'live',
      query,
    });
    expect(opened, opening).toMatchObject({ live: true });
    if (query !== undefined) expect(opened.query).toBe(query);
    query = opened.query;
    const shown = await logOnce(page, collected);
    expect(settingsOf(shown), opening).toEqual(settingsOf(record));
    await expect(mark(reopened)).toHaveCount(0);
    await expect(drawings(reopened)).toHaveCount(0);

    // The same table over the same lookback, and nothing says where it ends.
    expect(engine.asked).toHaveLength(asked + 1);
    expect(engine.asked[asked]).toMatchObject({ spec, t0Ns });
    expect(t0Ns).toBe(-2 * 3600 * 1e9);
    expect(engine.asked[asked].t1Ns ?? 0).toBe(0);
    const set = curve(shown, A);
    expect(set.recorded).toBeNull();
    expect(Date.parse((set.time as { to: string }).to)).toBeGreaterThanOrEqual(started);
    expect(rowsOf(shown, A).x[0]).toBe(valueOf(X, 0, 1));

    await hideAll(reopened).click();
    await expect(drawings(reopened)).toHaveCount(2);
  }
});

test('Reopen live has every switch back', async ({ page }) => {
  const keys =
    `x=${X}&y=${A}&y=${B}&n=300&view=density&dy=${B}&xlog=1&ylog=1` +
    '&fit=0&legend=0&grid=0&tip=0&readout=1&dist=1&rail=0';
  await openToolPage(page, PAGE, keys);
  const collected = (r: ToolRecord) => r.curves.every(isLive);
  const record = await logOnce(page, collected);
  expect(record.tool.settings).toMatchObject({
    ...{ view: 'density', dy: B, fit: false, legend: false, grid: false, tooltip: false },
    ...{ readout: true, dist: true, drawingTools: false },
    ...{ xScale: { log: true }, yScale: { log: true } },
  });
  const { opened } = await open(page, { record, source: FIRST, show: 'live' });
  expect(opened).toMatchObject({ live: true, linkable: true });
  expect(settingsOf(await logOnce(page, collected))).toEqual(settingsOf(record));
  await open(page, { record, source: FIRST, show: 'live', query: opened.query });
  expect(settingsOf(await logOnce(page, collected))).toEqual(settingsOf(record));
});

// ── Views that are not a running scatter ────────────────────────────────────

interface View {
  name: string;
  keys: string;
  /** What the logged view is made of beside its keys. */
  prepare?: (page: Page) => Promise<void>;
  rows?: number;
  mode: ToolRecord['mode'];
  /** The set the view shows. */
  shown: string;
  /** What the legend says of it. */
  entry: (record: ToolRecord) => string;
}

const VIEWS: View[] = [
  {
    name: 'a paused table',
    keys: `y=${A}&c1=%23ff0000`,
    prepare: async (page) => {
      await logOnce(page, (r) => r.curves.every(isLive));
      await invokeTool(page, 'pause');
      await logOnce(page, (r) => r.mode === 'paused');
    },
    mode: 'paused',
    shown: A,
    entry: (record) => recordedEntry(record, A),
  },
  {
    name: 'an empty table',
    keys: `y=${A}`,
    rows: 0,
    mode: 'live',
    shown: A,
    entry: (record) => `${A}, no data at ${clock(record.capturedAt)} UTC vs ${X}`,
  },
  {
    name: 'a density view of the second Y',
    keys: `y=${A}&y=${B}&view=density&dy=${B}`,
    prepare: async (page) => void (await logOnce(page, (r) => r.curves.every(isLive))),
    mode: 'live',
    shown: B,
    entry: (record) => recordedEntry(record, B),
  },
];

for (const { name, keys, prepare, rows, mode, shown, entry } of VIEWS) {
  test(`${name} shows its set opened recorded, and after a reload with a live Y`, async ({
    page,
  }) => {
    engine.rows = rows;
    await openToolPage(page, PAGE, `x=${X}&n=300&${keys}`);
    await expect.poll(() => engine.asked.length).toBeGreaterThan(0);
    await prepare?.(page);
    const record = await logOnce(
      page,
      (r) => r.mode === mode && r.curves[0].counts.source !== null
    );
    const empty = rows === 0;
    if (empty) expect(curve(record, shown).data).toBeNull();
    const density = record.tool.settings.view === 'density';

    const same = async (tool: HostedTool) => {
      await expect(mark(tool)).toHaveText(
        empty ? 'Recorded view without data' : `Recorded data: ${periodOf(curve(record, shown))}`
      );
      await expectText(tool, entry(record));
      // The density view shows one set only.
      if (density) expect((await texts(tool)).filter((t) => t.includes(' vs '))).toHaveLength(2);
      const again = await logOnce(page, () => true);
      const { recorded, data, time, label } = curve(again, shown);
      expect(recorded).toEqual(provenanceOf(record));
      expect(time).toEqual(curve(record, shown).time);
      expect(label).toContain(shown);
      if (empty) expect(data).toBeNull();
      else expect(rowsOf(again, shown)).toEqual(rowsOf(record, shown));
      return again;
    };

    const { tool, opened } = await open(page, { record, source: FIRST, show: 'recorded' });
    expect(opened.live).toBe(false);
    expect((await same(tool)).mode).toBe('recorded');

    engine.rows = undefined;
    engine.round = 1;
    const { tool: reloaded, opened: reply } = await open(page, {
      record,
      source: FIRST,
      show: 'recorded',
      query: `${opened.query}&y=${A}`,
    });
    expect(reply.live).toBe(true);
    await logOnce(page, (r) => r.curves.some(isLive));
    const both = await same(reloaded);
    expect(both.curves.filter((c) => c.recorded === null).map((c) => c.channel)).toEqual([A]);
  });
}

// ── Drawings ────────────────────────────────────────────────────────────────

test('a drawing of the logged view stands on its recorded set', async ({ page }) => {
  const ann = encodeURIComponent(drawingsOf(B, 5, [-5, -10], [5, 10]));
  const keys = `x=${X}&y=${A}&y=${B}&n=300&axes=split&ann=${ann}`;
  const logging = await openToolPage(page, PAGE, keys);
  await expect(drawings(logging)).toHaveCount(2);
  const record = await logOnce(page, (r) => r.curves.every(isLive));

  let query: string | undefined;
  for (const opening of ['first', 'reload']) {
    const opened = await open(page, { record, source: FIRST, show: 'recorded', query });
    query = opened.opened.query;
    const { tool } = opened;
    await expectText(tool, recordedEntry(record, B));
    await expect(drawings(tool), opening).toHaveCount(2);
    // In the panel of its own Y.
    const panels = tool.frame.locator('svg[data-annotation-layer]');
    await expect(panels).toHaveCount(2);
    await expect(panels.nth(0).locator('[data-annotation-kind]')).toHaveCount(0);
    await expect(panels.nth(1).locator('[data-annotation-kind]')).toHaveCount(2);
  }
});

// ── Without services ────────────────────────────────────────────────────────

/** What every page asks of its host when it starts, with any view; none of it is a machine's. */
const PAGE_START = [
  'GET /magpie/v1/settings/trace', // the site defaults
  'GET /channels', // the names the search field suggests
  'GET /elog/v1/apps/trace/config', // whether Post to e-log is shown
  'GET /config.json',
];

test('a recorded view draws whole and asks no machine while every service is refused', async ({
  page,
}) => {
  const keys = `x=${X}&y=${A}&n=300&trig=${TRIGGER}&c1=%23ff0000&fit=0&legend=0`;
  const live = await openToolPage(page, PAGE, keys);
  const record = await logOnce(page, (r) => r.curves.every(isLive));
  await expectText(live, `${X} [A]`);
  const logged = await drawnIn(live, RED);
  expect(logged.pixels).toBeGreaterThan(200);
  hare.stop();

  const requests: string[] = [];
  await page.routeWebSocket(/.*/, async (socket) => {
    requests.push(socket.url());
    await socket.close();
  });
  await page.route(/.*/, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    // The page itself: its documents, scripts, styles and fonts.
    if (/^\/(__e2e|assets)\/|^\/correlation\.html$/.test(pathname)) return route.fallback();
    requests.push(`${request.method()} ${pathname}`);
    return route.abort('connectionrefused');
  });
  const { tool, opened } = await open(page, { record, source: FIRST, show: 'recorded' });
  expect(opened.live).toBe(false);
  await page.waitForTimeout(QUIET_MS);

  await expectText(tool, `${X} [A]`);
  await expect(mark(tool)).toHaveText(`Recorded data: ${periodOf(curve(record, A))}`);
  const { record: again } = await log(page);
  expect(rowsOf(again, A)).toEqual(rowsOf(record, A));
  // As wide as the logged set, up to the outline of a mark.
  await expect.poll(async () => (await drawnIn(tool, RED)).pixels).toBeGreaterThan(200);
  const whole = await drawnIn(tool, RED);
  expect(Math.abs(whole.from - logged.from)).toBeLessThanOrEqual(3);
  expect(Math.abs(whole.to - logged.to)).toBeLessThanOrEqual(3);
  expect(requests.filter((request) => !PAGE_START.includes(request))).toEqual([]);
});
