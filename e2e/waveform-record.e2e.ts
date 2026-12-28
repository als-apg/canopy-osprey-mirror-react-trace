// Waveform views in a logbook, on the built page: the host (e2e/recordHost.ts)
// captures what the tool shows and opens the tool from such a record, as the
// CANOPY workspace does. Every record here is one the page itself gave.
//
// What is asserted, and why it matters:
//
//   * Show recorded draws exactly the points the record kept, and with the
//     subtraction off the values of the captured frame at these points;
//   * a live curve beside a recorded one is measured now and here, the
//     recorded one keeps its time, entry, target and numbers;
//   * a tab reloads from its record and the query it reported, with a rolling
//     mean and with a snapshot; what the operator replaced or released does not
//     come back;
//   * a snapshot that lost elements to the size limit still gives a live curve a
//     line, and names its first entry however often the view is logged;
//   * a query reported as `linkable` shows the view without the record;
//   * long arrays fit the size limit with their spikes;
//   * a recorded view needs no machine.
//
// Numbers are read from the CSV export, which holds what the chart draws, and
// "drawn" is read off the chart's canvas: a curve is pinned to pure red, which
// no theme uses, with legend and grid off. Hare sends a frame only when a spec
// asks for it (`hz: 0`), so the captured frame is known. A page's subscription
// starts at frame 0.

import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

import type { ToolRecord, ToolRecordCurve, ToolRecordTarget } from '../src/record/types';
import { installHost, invokeTool, type HostedTool } from './hostBar';
import { mockHare, waveformValue, type HareMock, type HareWaveform } from './mocks';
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

const PAGE = '/waveform.html';
const A = 'WF:REC:A';
const B = 'WF:REC:B';
const REF = 'WF:REC:REF';
const LONG = 'WF:REC:LONG';

const RING: ToolRecordTarget = { label: 'Ring', binding: 'ring' };
const SIMULATION: ToolRecordTarget = { label: 'Simulation', binding: 'simulation' };
const FIRST = '1-20261221-0001';
const SECOND = '2-20261222-0007';

const LENGTH = 40;
const LONG_LENGTH = 6000;
/** A difference below this is rounding. */
const ZERO = 1e-9;
/** Longer than the shortest step between two frames of a rolling mean over 60 s. */
const ROLLING_STEP_MS = 150;
/** How long a spec watches for something that must not happen. */
const QUIET_MS = 1_000;

const waveforms = (): Record<string, HareWaveform> => ({
  // The mean of frames 0 to 3 is a whole number at every element.
  [A]: { length: LENGTH, hz: 0, value: (i, frame) => i + 8 * frame * (((i * i) % 7) + 1) },
  [B]: { length: LENGTH, hz: 0, value: (i, frame) => 3 * i - frame },
  [REF]: { length: LENGTH, hz: 0, value: (i) => 2 * i },
  [LONG]: {
    length: LONG_LENGTH,
    hz: 0,
    value: (i, frame) => 10 * frame * Math.sin(i / 500) + Math.cos(i / 70),
  },
});

let hare: HareMock;

test.beforeEach(async ({ page }) => {
  await page.route(/\/(mole|hare|formula-engine|magpie|elog)\//, (route) =>
    route.fulfill({ status: 503 })
  );
  hare = await mockHare(page, { waveforms: waveforms() });
  await installHost(page);
});

test.afterEach(() => {
  hare.stop();
});

// ── The page ────────────────────────────────────────────────────────────────

/** A query with `keys`, its Live curve number `red` drawn in red with `style`. */
function query(keys: string, style: Record<string, unknown> = { lineWidth: 3 }): string {
  const plot = JSON.stringify({ v: 1, traces: [{ color: '#ff0000', ...style }] });
  return `${keys}&legend=0&grid=0&plot=${encodeURIComponent(plot)}`;
}

/** The numbers of frame `frame` of a channel. */
function frameOf(pv: string, frame: number): number[] {
  return waveformValue(waveforms()[pv], frame) as number[];
}

async function log(
  page: Page,
  { target = RING, maxBytes }: { target?: ToolRecordTarget; maxBytes?: number } = {}
): Promise<CapturedRecord> {
  return captureRecord(page, { title: 'Waveform', target, maxBytes });
}

/** Logs again and again until the view is the one the spec waits for: a sent frame takes a moment. */
async function logOnce(
  page: Page,
  check: (record: ToolRecord) => boolean,
  options: Parameters<typeof log>[1] = {}
): Promise<ToolRecord> {
  let record: ToolRecord | undefined;
  await expect
    .poll(
      async () => {
        ({ record } = await log(page, options));
        return check(record);
      },
      { message: 'the view the record is taken from' }
    )
    .toBe(true);
  return record!;
}

/**
 * Sends the next frames of A up to number `last`, each once the one before is
 * drawn, and logs the last. A rolling window takes no two frames closer together
 * than a 600th of itself.
 */
async function sendUpTo(page: Page, last: number): Promise<ToolRecord> {
  const drawsFrame = (n: number) =>
    logOnce(page, (r) => {
      const c = curve(r, `live:${A}`);
      if (c.data === null) return false;
      const { y, ref } = columnsOf(r, c);
      return y[1] + (c.subtracted ? ref[1] : 0) === frameOf(A, n)[1];
    });
  let record = await drawsFrame(0);
  for (let n = 1; n <= last; n++) {
    await page.waitForTimeout(ROLLING_STEP_MS);
    hare.sendFrame(A);
    record = await drawsFrame(n);
  }
  return record;
}

async function open(page: Page, opening: RecordOpening) {
  const { tool, opened } = await openFromRecord(page, PAGE, opening);
  await expect(tool.frame.getByTestId('waveform-app')).toBeVisible();
  return { tool, opened };
}

const mark = (tool: HostedTool) => tool.frame.getByTestId('waveform-record-mark');
const reloadLoss = (tool: HostedTool) => tool.frame.getByTestId('waveform-reload-loss');

/** Switches Subtract reference in the Outline. */
async function subtractReference(tool: HostedTool, on: boolean): Promise<void> {
  const field = tool.frame.locator('.wb-outline [data-field="subtract-reference"]');
  const toggle = field.locator('[role="switch"]');
  await expect(toggle).toHaveAttribute('aria-checked', String(!on));
  // Carbon's toggle label covers its switch button: the label is what a user clicks.
  await field.locator('label[for="subtract-reference"]').click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
}

async function addLiveCurve(tool: HostedTool, pv: string): Promise<void> {
  const input = tool.frame.locator('.wb-outline-add[data-section="live"] input');
  await input.fill(pv);
  await input.press('Enter');
  await expect(tool.frame.locator(`.wb-outline-row[data-row-id="live:${pv}"]`)).toBeVisible();
}

async function plotMenu(tool: HostedTool, item: string): Promise<void> {
  await tool.frame.locator('.waveform-plot__stage').click({ button: 'right' });
  await tool.frame.getByRole('menuitem', { name: item }).click();
}

// ── What the chart draws ────────────────────────────────────────────────────

/** Values by element. */
type Points = Map<number, number>;

/** The columns of the CSV export, by their header. An empty cell is no point. */
async function exported(page: Page): Promise<Map<string, Points>> {
  const download = page.waitForEvent('download');
  await invokeTool(page, 'export-csv');
  const text = await readFile(await (await download).path(), 'utf8');
  const [head, ...rows] = text.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
  const headers = [...head.matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)].map((m) => m[1] ?? m[2]);
  const cells = rows.map((row) => row.split(','));
  return new Map(
    headers.slice(1).map((header, k) => {
      const filled = cells.filter((row) => row[k + 1] !== '');
      return [header, new Map(filled.map((row) => [Number(row[0]), Number(row[k + 1])]))];
    })
  );
}

function columnsOf(record: ToolRecord, { data }: ToolRecordCurve) {
  if (data?.i === undefined) throw new Error('the curve has no elements');
  const read = (id: string | undefined) => (id === undefined ? [] : record.columns[id]) as number[];
  return { i: read(data.i), y: read(data.y), ref: read(data.ref) };
}

function curve(record: ToolRecord, id: string): ToolRecordCurve {
  const found = record.curves.find((c) => c.id === id);
  if (found === undefined) {
    throw new Error(`no curve ${id} among ${record.curves.map((c) => c.id).join(', ')}`);
  }
  return found;
}

/** The kept points of a curve. */
function pointsOf(record: ToolRecord, id: string): Points {
  const { i, y } = columnsOf(record, curve(record, id));
  return new Map(i.map((element, k) => [element, y[k]]));
}

function expectPoints(points: Points | undefined, expected: Points): void {
  expect([...(points ?? new Map<number, number>()).keys()]).toEqual([...expected.keys()]);
  const off = [...expected].filter(([i, v]) => !(Math.abs(points!.get(i)! - v) < ZERO));
  expect(off).toEqual([]);
}

interface Red {
  /** Pixels in red. */
  pixels: number;
  /** The columns between which they are, as parts of the canvas width. */
  from: number;
  to: number;
  /** Runs of columns with red, and the longest run without it between two of them. */
  runs: number;
  widestGap: number;
}

/** Where the chart's canvas is red. */
function red({ content }: HostedTool): Promise<Red> {
  return content.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="waveform-chart"] canvas'
    )!;
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
    const columns = new Array<boolean>(width).fill(false);
    let pixels = 0;
    for (let k = 0; k < width * height; k++) {
      // The canvas is transparent, and a band is drawn in its curve's colour with a low alpha.
      const [r, g, b, alpha] = data.subarray(4 * k, 4 * k + 4);
      if (r <= 200 || g >= 60 || b >= 60 || alpha <= 200) continue;
      pixels++;
      columns[k % width] = true;
    }
    const at = columns.flatMap((hit, x) => (hit ? [x] : []));
    const gaps = at.slice(1).map((x, k) => x - at[k] - 1);
    return {
      pixels,
      from: (at[0] ?? 0) / width,
      to: (at.at(-1) ?? 0) / width,
      runs: at.length === 0 ? 0 : 1 + gaps.filter((gap) => gap > 0).length,
      widestGap: Math.max(0, ...gaps),
    };
  });
}

// ── Show recorded ───────────────────────────────────────────────────────────

/** A minus its rolling mean over frames 0 to 3, logged with fewer points than were drawn. */
async function rollingMean(page: Page, extra = ''): Promise<CapturedRecord> {
  const points = { lineType: 'points', lineWidth: 3 };
  await openToolPage(page, PAGE, query(`pv=${A}&roll=60&delta=1${extra}`, points));
  const whole = await sendUpTo(page, 3);
  return log(page, { maxBytes: jsonBytes(whole) - 120 });
}

test('Show recorded draws exactly the kept points, and the captured frame with the subtraction off', async ({
  page,
}) => {
  const { record, image } = await rollingMean(page);
  expect(image.type).toBe('image/png');
  expect(Buffer.from(image.base64, 'base64').subarray(1, 4).toString()).toBe('PNG');
  const logged = curve(record, `live:${A}`);
  const { kept } = logged.counts;
  expect(logged.counts).toMatchObject({ source: LENGTH, drawn: LENGTH });
  expect(kept).toBeGreaterThan(5);
  expect(kept).toBeLessThan(LENGTH);
  expect(record.truncated?.droppedPoints).toBe(LENGTH - kept);
  const { i, ref } = columnsOf(record, logged);
  const mean = [0, 1, 2, 3].map((frame) => frameOf(A, frame));
  expect(ref).toEqual(i.map((element) => mean.reduce((sum, f) => sum + f[element], 0) / 4));

  const { tool, opened } = await open(page, { record, source: FIRST, show: 'recorded' });
  expect(opened).toMatchObject({ live: false, linkable: false });
  await expect(mark(tool)).toHaveText(/^Recorded data: .* UTC$/);
  const drawn = await exported(page);
  expect([...drawn.keys()]).toEqual([expect.stringMatching(/^Δ WF:REC:A, .* UTC$/)]);
  expectPoints([...drawn.values()][0], pointsOf(record, `live:${A}`));
  // Every point is a marker of its own.
  await expect.poll(async () => (await red(tool)).runs).toBe(kept);

  await subtractReference(tool, false);
  const frame = frameOf(A, 3);
  const switched = await exported(page);
  expect([...switched.keys()]).toEqual([expect.stringMatching(/^WF:REC:A, .* UTC$/)]);
  expectPoints([...switched.values()][0], new Map(i.map((element) => [element, frame[element]])));
  await expect.poll(async () => (await red(tool)).runs).toBe(kept);
});

test('a live curve beside a recorded one is logged with its own time, target and basis', async ({
  page,
}) => {
  const { record } = await rollingMean(page, '&stats=1');
  const first = {
    source: FIRST,
    target: RING,
    valueSource: 'live',
    capturedAt: record.capturedAt,
  };
  const { tool } = await open(page, { record, source: FIRST, show: 'recorded' });
  const added = Date.now();
  await addLiveCurve(tool, A);
  const live = `live:${A}-2`;
  const again = await logOnce(page, (r) => r.curves.some((c) => c.id === live && c.data !== null), {
    target: SIMULATION,
  });
  const logged = Date.now();

  expect(again.mode).toBe('recorded');
  expect(again.target).toEqual(SIMULATION);
  expect(again.curves.map((c) => c.id)).toEqual([`live:${A}`, live]);
  const [old, now] = again.curves;
  const before = curve(record, `live:${A}`);
  expect(old.recorded).toEqual(first);
  expect(old.time).toEqual(before.time);
  expect(old.counts).toEqual(before.counts);
  expect(old.reference).toEqual({ ...before.reference, recorded: first });
  expect(columnsOf(again, old)).toEqual(columnsOf(record, before));

  expect(now.recorded).toBeNull();
  expect(now.reference?.recorded).toBeNull();
  expect(now.counts).toEqual({ source: LENGTH, drawn: LENGTH, kept: LENGTH });
  const at = Date.parse((now.time as { at: string }).at);
  expect(at).toBeGreaterThanOrEqual(added);
  expect(at).toBeLessThanOrEqual(logged);

  // The numbers of the first capture stay; the live curve's are computed now.
  const of = (r: ToolRecord, id: string) => r.statistics.filter((s) => s.curve === id);
  expect(of(record, `live:${A}`).length).toBeGreaterThan(0);
  expect(of(again, `live:${A}`)).toEqual(of(record, `live:${A}`));
  expect(of(again, live).map((s) => s.basis)).toEqual(of(again, live).map(() => 'capture'));
  expect(of(again, live)).toHaveLength(of(record, `live:${A}`).length);

  // With the subtraction off nothing stored applies: the kept points give the numbers.
  await subtractReference(tool, false);
  const off = await logOnce(page, (r) => r.tool.settings.delta === false);
  expect(new Set(of(off, `live:${A}`).map((s) => s.basis))).toEqual(new Set(['kept']));
  expect(new Set(of(off, live).map((s) => s.basis))).toEqual(new Set(['capture']));
  expect(of(off, `live:${A}`)[0].value).toBe(before.counts.kept);
});

// ── Reload ──────────────────────────────────────────────────────────────────

/** What must be the same after a reload: settings, recorded curves and snapshots. */
function lasting({ tool, curves }: ToolRecord) {
  return {
    settings: tool.settings,
    recorded: curves.filter((c) => c.recorded !== null),
    snapshots: curves.map((c) => (c.reference?.kind === 'snapshot' ? c.reference : null)),
  };
}

for (const reference of ['rolling mean', 'snapshot'] as const) {
  for (const show of ['recorded', 'live'] as const) {
    test(`the view with a ${reference} returns after a reload (${show})`, async ({ page }) => {
      const rolling = reference === 'rolling mean';
      const keys = `pv=${A}&stats=1&persist=2${rolling ? '&roll=60&delta=1' : ''}`;
      const tool = await openToolPage(page, PAGE, query(keys));
      await sendUpTo(page, 0);
      if (!rolling) {
        await invokeTool(page, 'snapshot');
        await subtractReference(tool, true);
      }
      const record = await sendUpTo(page, 1);

      const opening = { record, source: FIRST, show };
      const { tool: opened } = await open(page, opening);
      // The operator changes the tab: the reload has to bring back that view.
      await addLiveCurve(opened, B);
      await subtractReference(opened, false);
      const reported = await reportedQuery(
        page,
        (q) => q.getAll('pv').includes(B) && q.get('delta') === '0'
      );
      expect(new URLSearchParams(reported).get('snap')).toBe(rolling ? null : '1');
      const complete = (r: ToolRecord) => r.curves.every((c) => c.data !== null);
      const before = await logOnce(page, complete);
      const marked = await mark(opened).allTextContents();
      const points = await exported(page);

      const { tool: reloaded, opened: reply } = await open(page, { ...opening, query: reported });
      expect(reply.query).toBe(reported);
      const after = await logOnce(page, complete);
      expect(lasting(after)).toEqual(lasting(before));
      expect(await mark(reloaded).allTextContents()).toEqual(marked);
      expect(await exported(page)).toEqual(points);
      await expect(reloadLoss(reloaded)).toHaveCount(0);

      // And the reference is there again: subtracting it gives the difference.
      await subtractReference(reloaded, true);
      const subtracted = await logOnce(page, (r) => r.tool.settings.delta === true);
      const [c] = subtracted.curves;
      const { i, ref } = columnsOf(subtracted, c);
      expect(c).toMatchObject({ id: `live:${A}`, subtracted: true });
      const zeroth = frameOf(A, 0);
      const mean = zeroth.map((v, k) => (v + frameOf(A, 1)[k]) / 2);
      const compared = rolling && show === 'recorded' ? mean : zeroth;
      expect(ref).toEqual(i.map((element) => compared[element]));
    });
  }
}

test('a new snapshot and a released shot do not bring the old ones back after a reload', async ({
  page,
}) => {
  const tool = await openToolPage(page, PAGE, query(`pv=${A}`));
  await logOnce(page, (r) => r.curves[0].data !== null);
  await invokeTool(page, 'snapshot');
  await subtractReference(tool, true);
  await plotMenu(tool, 'Freeze this shot');
  hare.sendFrame(A);
  const record = await logOnce(
    page,
    (r) => r.curves.length === 2 && columnsOf(r, r.curves[0]).y[0] === 8
  );
  expect(record.curves.map((c) => c.role)).toEqual(['curve', 'held']);

  const opening = { record, source: FIRST, show: 'live' as const };
  const { tool: opened, opened: reply } = await open(page, opening);
  const full = new URLSearchParams(reply.query);
  expect([full.get('snap'), full.get('held'), full.get('delta')]).toEqual(['1', '1', '1']);
  await expect(mark(opened)).toHaveText(/Recorded data: .* · Recorded snapshot: /);
  await logOnce(page, (r) => r.curves.every((c) => c.data !== null));

  await invokeTool(page, 'snapshot');
  await expect(reloadLoss(opened)).toHaveText(
    'Lost when this tab reloads: the new snapshot and its subtraction.'
  );
  await plotMenu(opened, 'Release frozen shot');
  await expect(mark(opened)).toHaveCount(0);
  const reported = await reportedQuery(page, (q) => !q.has('snap') && !q.has('held'));
  expect(new URLSearchParams(reported).get('delta')).not.toBe('1');

  const { tool: reloaded } = await open(page, { ...opening, query: reported });
  const after = await logOnce(page, (r) => r.curves[0].data !== null);
  expect(after.tool.settings.reference).toBeNull();
  expect(after.curves).toHaveLength(1);
  expect(after.curves[0]).toMatchObject({ role: 'curve', recorded: null, reference: null });
  await expect(mark(reloaded)).toHaveCount(0);
  const [[name, points]] = await exported(page);
  expect(name).toBe(A);
  expectPoints(points, new Map(frameOf(A, 0).entries()));
});

// ── A snapshot without all its elements ─────────────────────────────────────

test('a thinned snapshot gives a live curve a line, and names its first entry each time it is logged', async ({
  page,
}) => {
  const tool = await openToolPage(page, PAGE, query(`pv=${LONG}`));
  await logOnce(page, (r) => r.curves[0].data !== null);
  hare.sendFrame(LONG);
  const y = (r: ToolRecord) => pointsOf(r, `live:${LONG}`);
  const reads = (frame: number, minus = 0) => {
    const [now, then] = [frameOf(LONG, frame), frameOf(LONG, minus)];
    return (element: number) => now[element] - (minus === 0 ? 0 : then[element]);
  };
  await logOnce(page, (r) => [...y(r)].every(([i, v]) => v === reads(1)(i)));
  await invokeTool(page, 'snapshot');
  await subtractReference(tool, true);
  hare.sendFrame(LONG);
  await logOnce(page, (r) => {
    const { subtracted } = curve(r, `live:${LONG}`);
    return subtracted && [...y(r)].some(([, v]) => v !== 0);
  });
  const { record } = await log(page, { maxBytes: 60_000 });
  const { counts, reference } = curve(record, `live:${LONG}`);
  expect(counts).toMatchObject({ source: LONG_LENGTH, drawn: 4096 });
  expect(counts.kept).toBeLessThan(2000);
  expect(reference).toMatchObject({ kind: 'snapshot', length: LONG_LENGTH, recorded: null });

  // Once on another target, and from there once more.
  const first = { source: FIRST, target: RING, capturedAt: record.capturedAt };
  let [latest, source] = [record, FIRST];
  for (const next of [SECOND, '3-20261223-0002']) {
    const { tool: opened } = await open(page, { record: latest, source, show: 'live' });
    await logOnce(page, (r) => r.curves[0].data !== null);
    hare.sendFrame(LONG);
    hare.sendFrame(LONG);
    const difference = reads(2, 1);
    const shown = await logOnce(
      page,
      (r) => [...y(r)].every(([i, v]) => Math.abs(v - difference(i)) < ZERO),
      { target: SIMULATION }
    );

    // The line: at the elements of the snapshot, joined over the whole width.
    const drawn = (await exported(page)).get(`Δ ${LONG}`);
    expect([...drawn!.keys()]).toEqual([...y(latest).keys()]);
    const line = await red(opened);
    expect(line.widestGap).toBe(0);
    expect(line.to - line.from).toBeGreaterThan(0.8);
    expect(line.pixels).toBeGreaterThan(1000);

    const live = curve(shown, `live:${LONG}`);
    expect(shown.target).toEqual(SIMULATION);
    expect(live).toMatchObject({ recorded: null, subtracted: true });
    expect(live.reference).toMatchObject({ length: LONG_LENGTH, time: reference?.time });
    expect(live.reference?.recorded).toMatchObject(first);
    [latest, source] = [shown, next];
  }
});

// ── Links ───────────────────────────────────────────────────────────────────

for (const [name, reference] of [
  ['a Reference PV', `ref=${REF}`],
  ['a rolling mean', 'roll=60'],
] as const) {
  test(`the query of a linkable reply alone opens the view with ${name}`, async ({ page }) => {
    const keys = `pv=${A}&pv=${B}&${reference}&delta=1&avg=2&stats=1&elems=3:30&yauto=0&ymin=-90&ymax=60`;
    await openToolPage(page, PAGE, query(keys));
    const complete = (r: ToolRecord) => r.curves.length > 1 && r.curves.every((c) => c.data);
    const record = await logOnce(page, complete);

    const { opened } = await open(page, { record, source: FIRST, show: 'live' });
    expect(opened).toMatchObject({ linkable: true, live: true });
    const reopened = await logOnce(page, complete);
    const values = await exported(page);
    const { image } = await log(page);

    const link = await openToolPage(page, PAGE, opened.query);
    const linked = await logOnce(page, complete);
    await expect(mark(link)).toHaveCount(0);
    expect(linked.tool.settings).toEqual(reopened.tool.settings);
    expect(linked.summary).toEqual(reopened.summary);
    expect(linked.curves.map((c) => [c.id, c.look])).toEqual(
      reopened.curves.map((c) => [c.id, c.look])
    );
    expect(await exported(page)).toEqual(values);
    expect((await log(page)).image.base64 === image.base64).toBe(true);
  });
}

// ── The size limit ──────────────────────────────────────────────────────────

test('eight long arrays fit the size limit, each with its spike and its counts', async ({
  page,
}) => {
  const SOURCE = 20_000;
  const DRAWN = 10_000;
  const spikes = Array.from({ length: 8 }, (_, k) => ({
    pv: `WF:REC:SPIKE:${k}`,
    element: 1234 + 2345 * k,
    height: k % 2 === 0 ? 50 + k : -50 - k,
  }));
  hare.stop();
  hare = await mockHare(page, {
    waveforms: Object.fromEntries(
      spikes.map(({ pv, element, height }, k) => [
        pv,
        {
          length: SOURCE,
          hz: 0,
          value: (i: number) => (i === element ? height : Math.sin(i / 37 + k) + Math.cos(i * k)),
        },
      ])
    ),
  });
  const pvs = spikes.map(({ pv }) => `pv=${pv}`).join('&');
  await openToolPage(page, PAGE, query(`${pvs}&dec=${DRAWN}`));
  const record = await logOnce(
    page,
    (r) => r.curves.length === 8 && r.curves.every((c) => c.data !== null)
  );

  const bytes = jsonBytes(record);
  expect(bytes).toBeLessThanOrEqual(MAX_RECORD_BYTES);
  // Points were dropped, and not many more than had to be.
  expect(bytes).toBeGreaterThan(0.9 * MAX_RECORD_BYTES);
  let dropped = 0;
  for (const { pv, element, height } of spikes) {
    const { counts } = curve(record, `live:${pv}`);
    const { i, y } = columnsOf(record, curve(record, `live:${pv}`));
    expect(counts).toEqual({ source: SOURCE, drawn: DRAWN, kept: y.length });
    expect(counts.kept).toBeLessThan(DRAWN);
    expect(y[i.indexOf(element)]).toBe(height);
    dropped += DRAWN - y.length;
  }
  expect(record.truncated?.droppedPoints).toBe(dropped);

  await open(page, { record, source: FIRST, show: 'recorded' });
  const drawn = await exported(page);
  expect(drawn.size).toBe(8);
  for (const [k, points] of [...drawn.values()].entries()) {
    expect(points.get(spikes[k].element)).toBe(spikes[k].height);
    expectPoints(points, pointsOf(record, `live:${spikes[k].pv}`));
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
  const keys = `pv=${A}&pv=${B}&ref=${REF}&delta=1&yauto=0&ymin=-60&ymax=120&stats=1`;
  const live = await openToolPage(page, PAGE, query(keys));
  const record = await logOnce(
    page,
    (r) => r.curves.length >= 2 && r.curves.every((c) => c.data !== null)
  );
  const logged = await red(live);
  expect(logged.pixels).toBeGreaterThan(1000);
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
    if (/^\/(__e2e|assets)\/|^\/waveform\.html$/.test(pathname)) return route.fallback();
    requests.push(`${request.method()} ${pathname}`);
    return route.abort('connectionrefused');
  });
  const { tool, opened } = await open(page, { record, source: FIRST, show: 'recorded' });
  expect(opened.live).toBe(false);
  await page.waitForTimeout(QUIET_MS);

  const drawn = [...(await exported(page)).values()];
  expect(drawn).toHaveLength(record.curves.length);
  record.curves.forEach((c, k) => expectPoints(drawn[k], pointsOf(record, c.id)));
  // As wide as the logged curve; the line above the canvas takes some of its height.
  const whole = await red(tool);
  expect([whole.from, whole.to]).toEqual([logged.from, logged.to]);
  expect(whole.widestGap).toBeLessThanOrEqual(1);
  expect(requests.filter((request) => !PAGE_START.includes(request))).toEqual([]);
});
