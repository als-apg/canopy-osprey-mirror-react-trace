// An archive window with no sample in it still shows the PV's last archived
// value: one dashed line across the plot, read with the time it was archived.
//
// The mocked PV is a channel last archived twelve days ago: every binned
// answer is empty, and a raw one holds that sample only when asked for the
// last one before the window. A one-hour window is fetched binned, and Mole
// takes `includeLastBefore` for raw requests only, so there the page asks a
// second time, raw, over [start, start]. Hare never sends the PV a value, so
// Live is on with no live sample. The specs check that
//   - the page makes the raw request once per window start, and the curve
//     reads as a loaded binned archive with one point;
//   - a binned (one hour) and a raw (ten minutes) window draw the curve as
//     dashed strokes only, level and across the plot, with no marker, with
//     Live on and with Live off, and so does a window that ends in the past,
//     where the held point stays on the plot's left edge;
//   - the data tooltip gives the value with the time it was archived at and
//     how long ago that was, not an offset from the pointer;
//   - a Line curve with Break on gaps on draws nothing and reads no value.
//
// The chart is a canvas, so what it draws is read from its stroke and fill
// calls. Hare and Mole are the shared doubles; the data route for the PV is
// this spec's, registered after them so that it wins.

import { expect, test, type Locator, type Page } from '@playwright/test';

import { mockHare, mockMole, MOLE_PV } from './mocks';
import { openCard, openMore, panel, swatchHex, waitForWorkbench } from './workbench';

const DAY_MS = 86_400_000;
const LAST_VALUE = 42.5;
/** How the data tooltip dates a held value. */
const HELD_READING = /\(last archived \d{4}-\d{2}-\d{2} /;

/** One stroke or fill of a canvas: its colour, dash and box, in CSS px. */
interface Mark {
  kind: 'stroke' | 'fill';
  color: string;
  dash: number[];
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Records every stroke and fill per canvas; a clear starts the list afresh. */
async function recordMarks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Drawn = {
      kind: 'stroke' | 'fill';
      color: string;
      dash: number[];
      x0: number;
      x1: number;
      y0: number;
      y1: number;
    };
    type Ctx = CanvasRenderingContext2D;
    const drawn = new WeakMap<HTMLCanvasElement, Drawn[]>();
    const paths = new WeakMap<Ctx, { xs: number[]; ys: number[] }>();
    const proto = CanvasRenderingContext2D.prototype;
    const pathOf = (ctx: Ctx) => {
      let path = paths.get(ctx);
      if (path === undefined) paths.set(ctx, (path = { xs: [], ys: [] }));
      return path;
    };
    const add = (ctx: Ctx, x: number, y: number) => {
      const m = ctx.getTransform();
      const dpr = window.devicePixelRatio || 1;
      const path = pathOf(ctx);
      path.xs.push((m.a * x + m.c * y + m.e) / dpr);
      path.ys.push((m.b * x + m.d * y + m.f) / dpr);
    };
    const note = (ctx: Ctx, kind: 'stroke' | 'fill') => {
      const { xs, ys } = pathOf(ctx);
      if (xs.length === 0) return;
      let list = drawn.get(ctx.canvas);
      if (list === undefined) drawn.set(ctx.canvas, (list = []));
      list.push({
        kind,
        color: String(kind === 'stroke' ? ctx.strokeStyle : ctx.fillStyle),
        dash: ctx.getLineDash(),
        x0: Math.min(...xs),
        x1: Math.max(...xs),
        y0: Math.min(...ys),
        y1: Math.max(...ys),
      });
    };
    const beginPath = proto.beginPath;
    proto.beginPath = function () {
      paths.set(this, { xs: [], ys: [] });
      return beginPath.call(this);
    };
    const moveTo = proto.moveTo;
    proto.moveTo = function (x: number, y: number) {
      add(this, x, y);
      return moveTo.call(this, x, y);
    };
    const lineTo = proto.lineTo;
    proto.lineTo = function (x: number, y: number) {
      add(this, x, y);
      return lineTo.call(this, x, y);
    };
    const arc = proto.arc;
    proto.arc = function (x: number, y: number, r: number, ...rest: [number, number, boolean?]) {
      add(this, x - r, y - r);
      add(this, x + r, y + r);
      return arc.call(this, x, y, r, ...rest);
    };
    const bezierCurveTo = proto.bezierCurveTo;
    proto.bezierCurveTo = function (...args: [number, number, number, number, number, number]) {
      add(this, args[4], args[5]);
      return bezierCurveTo.apply(this, args);
    };
    const rect = proto.rect;
    proto.rect = function (x: number, y: number, w: number, h: number) {
      add(this, x, y);
      add(this, x + w, y + h);
      return rect.call(this, x, y, w, h);
    };
    const stroke = proto.stroke;
    proto.stroke = function (...args: []) {
      note(this, 'stroke');
      return stroke.apply(this, args);
    };
    const fill = proto.fill;
    proto.fill = function (...args: []) {
      note(this, 'fill');
      return fill.apply(this, args);
    };
    const clearRect = proto.clearRect;
    proto.clearRect = function (x: number, y: number, w: number, h: number) {
      drawn.set(this.canvas, []);
      return clearRect.call(this, x, y, w, h);
    };
    (window as unknown as { __drawnMarks: (c: HTMLCanvasElement) => Drawn[] }).__drawnMarks = (
      canvas
    ) => drawn.get(canvas) ?? [];
  });
}

const chartCanvas = (page: Page): Locator => page.locator('[data-plot-id] canvas');

/** The legend's row and the time axis take the chart's last pixels; the plot lies above. */
const BELOW_PLOT_PX = 60;

/** What the chart has drawn in `colour` inside the plot, and the chart's width. */
async function curveMarks(page: Page, colour: string): Promise<{ marks: Mark[]; width: number }> {
  const all = await chartCanvas(page).evaluateAll((canvases) =>
    canvases.map((c) => ({
      marks: (window as unknown as { __drawnMarks: (c: Element) => Mark[] }).__drawnMarks(c),
      width: c.getBoundingClientRect().width,
      height: c.getBoundingClientRect().height,
    }))
  );
  const width = Math.max(...all.map((c) => c.width));
  // A path of one point paints nothing: the held point's own series is one.
  const painted = (m: Mark) => m.x1 - m.x0 > 0.5 || m.y1 - m.y0 > 0.5;
  const marks = all.flatMap((c) =>
    c.marks.filter(
      (m) => painted(m) && m.color.toLowerCase() === colour && m.y1 < c.height - BELOW_PLOT_PX
    )
  );
  return { marks, width };
}

/**
 * How the curve is drawn: 'dashed across' when it is dashed strokes only,
 * level, from the left of the plot to its right; else what is wrong.
 */
async function drawnAs(page: Page, colour: string): Promise<string> {
  const { marks, width } = await curveMarks(page, colour);
  if (marks.length === 0) return 'nothing drawn';
  const solid = marks.filter((m) => m.kind === 'fill' || m.dash.length === 0);
  if (solid.length > 0) return `${solid.length} solid marks ${JSON.stringify(solid)}`;
  if (marks.some((m) => m.y1 - m.y0 > 0.5)) return 'not level';
  const span = Math.max(...marks.map((m) => m.x1)) - Math.min(...marks.map((m) => m.x0));
  return span > 0.75 * width ? 'dashed across' : `spans ${Math.round(span)} of ${width}`;
}

/**
 * Serve `MOLE_PV` as a channel last archived twelve days before the test:
 * nothing in any window, that sample as the last one before it. `asked`
 * collects the data requests.
 */
async function open(
  page: Page,
  range: string,
  asked: URLSearchParams[] = [],
  lastMs = Date.now() - 12 * DAY_MS
): Promise<number> {
  await page.setViewportSize({ width: 1400, height: 800 });
  await recordMarks(page);
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  await mockHare(page, { hold: new Set([MOLE_PV]) });
  await mockMole(page);
  await page.route(
    (url) => url.pathname.endsWith(`/mole/v1/data/${encodeURIComponent(MOLE_PV)}`),
    (route) => {
      const query = new URL(route.request().url()).searchParams;
      asked.push(query);
      const from = Number(query.get('from'));
      const to = Number(query.get('to'));
      const base = { pv: MOLE_PV, archiver: 'mock', from, to };
      if (query.get('binning')) {
        if (query.get('includeLastBefore')) {
          return route.fulfill({
            status: 400,
            json: { code: 'bad_request', detail: 'only supported in raw mode' },
          });
        }
        return route.fulfill({
          json: {
            ...base,
            mode: 'binned',
            binning: 'auto',
            binSizeNs: null,
            targetBuckets: Number(query.get('maxPoints')),
            points: [],
          },
        });
      }
      const last = { tsNs: lastMs * 1_000_000, value: LAST_VALUE, severity: 'NO_ALARM' };
      return route.fulfill({
        json: {
          ...base,
          mode: 'raw',
          decimated: false,
          samples: query.get('includeLastBefore') === 'true' ? [last] : [],
        },
      });
    }
  );

  await page.goto(`/?embedded=true&pv=${encodeURIComponent(MOLE_PV)}&range=${range}`);
  await waitForWorkbench(page);
  return lastMs;
}

/** The curve's card, open. */
async function curveCard(page: Page): Promise<Locator> {
  const curve = panel(page).locator('li[data-card-id]').first();
  await openCard(curve);
  return curve;
}

/** Flip the card's toggle `id` to `on`. */
async function setToggle(curve: Locator, id: string, on: boolean): Promise<void> {
  const field = curve.locator(`[data-field="${id}"]`);
  const toggle = field.locator('[role="switch"]');
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) {
    await field.locator(`label[for="${id}"]`).click();
  }
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
}

/** A time as the data tooltip prints it. */
function tooltipTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Point at the middle of the plot, arriving as a pointer does. */
async function hoverPlot(page: Page): Promise<void> {
  const box = await page.locator('[data-plot-id]').first().boundingBox();
  if (box === null) throw new Error('the plot has no box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x - 40, y - 30);
  await page.mouse.move(x, y, { steps: 4 });
}

test('a binned window with no sample holds the last archived value', async ({ page }) => {
  const asked: URLSearchParams[] = [];
  await open(page, '-1h', asked);

  const curve = await curveCard(page);
  await expect(curve.locator('output#archive-status')).toHaveText('Loaded (binned)');
  await expect(curve.locator('output#data-points')).toHaveText('1');

  const binned = asked.filter((q) => q.get('binning'));
  const edge = asked.filter((q) => !q.get('binning'));
  expect(binned.length).toBeGreaterThan(0);
  expect(binned.every((q) => q.get('includeLastBefore') === null)).toBe(true);
  expect(edge.length).toBeGreaterThan(0);
  for (const q of edge) {
    expect(q.get('includeLastBefore')).toBe('true');
    expect(q.get('to')).toBe(q.get('from'));
  }
  // One per window start asked about.
  expect(new Set(edge.map((q) => q.get('from'))).size).toBe(edge.length);
});

for (const { name, range, loaded } of [
  { name: 'binned', range: '-1h', loaded: 'Loaded (binned)' },
  { name: 'raw', range: '-10m', loaded: 'Loaded (raw)' },
]) {
  test(`a ${name} window with no sample is one dashed line, read with its own time`, async ({
    page,
  }) => {
    const lastMs = await open(page, range);
    const curve = await curveCard(page);
    await expect(curve.locator('output#archive-status')).toHaveText(loaded);
    await expect(curve.locator('output#data-points')).toHaveText('1');
    // Markers on: a held value must not show as a lone point.
    await setToggle(curve, 'show-symbols', true);
    const colour = await swatchHex(curve);
    const dashedAcross = () => drawnAs(page, colour);

    // Live is on, and has sent nothing.
    await expect(curve.locator('[data-field="use-live"] [role="switch"]')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await expect.poll(dashedAcross).toBe('dashed across');
    await setToggle(curve, 'use-live', false);
    await expect.poll(dashedAcross).toBe('dashed across');

    // The tooltip dates the value with the sample's time, not the plot edge's.
    await hoverPlot(page);
    const reading = page.getByText(HELD_READING).first();
    await expect(reading).toBeVisible();
    await expect(reading).toHaveText(
      new RegExp(`\\(last archived ${tooltipTime(lastMs)}, 12 d( \\d+ [hm])? ago\\)`)
    );
    await expect(page.getByText(`${LAST_VALUE}`).first()).toBeVisible();
  });
}

// A window that ends in the past keeps the held point on the plot's left edge,
// where a marker for it would show.
for (const { name, to, loaded } of [
  { name: 'binned', to: '2026-11-01T11:00', loaded: 'Loaded (binned)' },
  { name: 'raw', to: '2026-11-01T10:10', loaded: 'Loaded (raw)' },
]) {
  test(`a past ${name} window with no sample is one dashed line and no point`, async ({ page }) => {
    const lastMs = new Date('2026-10-20T08:31:00').getTime();
    await open(page, `custom&from=2026-11-01T10:00&to=${to}`, [], lastMs);
    const curve = await curveCard(page);
    await expect(curve.locator('output#archive-status')).toHaveText(loaded);
    await setToggle(curve, 'show-symbols', true);
    const colour = await swatchHex(curve);
    await expect.poll(() => drawnAs(page, colour)).toBe('dashed across');

    await hoverPlot(page);
    await expect(page.getByText(HELD_READING).first()).toHaveText(
      /\(last archived 2026-10-20 08:31:00, \d+ d( \d+ h)? ago\)/
    );
  });
}

test('with Break on gaps on, a window with no sample stays blank', async ({ page }) => {
  await open(page, '-1h');
  const curve = await curveCard(page);
  await expect(curve.locator('output#data-points')).toHaveText('1');
  const colour = await swatchHex(curve);
  await expect.poll(async () => (await curveMarks(page, colour)).marks.length).toBeGreaterThan(0);

  // A Step curve holds each value, so the switch is a Line curve's.
  await curve.locator('#line-type').selectOption('direct');
  await openMore(curve);
  await setToggle(curve, 'break-on-gaps', true);

  // No held line and no extension: nothing in the curve's colour in the plot.
  await expect.poll(async () => (await curveMarks(page, colour)).marks.length).toBe(0);
  // Nor is there a value to read: the pointer brings up no held reading.
  await hoverPlot(page);
  await expect.poll(async () => (await curveMarks(page, colour)).marks.length).toBe(0);
  await expect(page.getByText(HELD_READING)).toHaveCount(0);
  await expect(page.getByText(`${LAST_VALUE}`)).toHaveCount(0);
});
