// The legend as a table next to the plot (`legend: "side"` in `plot=`),
// against the built Trace page.
//
// What is asserted:
//
//   * in a 1200 px panel the table sits beside the plot, 300 px wide, and the
//     chart takes the rest;
//   * in a 590 px panel it sits below the plot at the panel's width;
//   * a live value that grows from a short text to a long one changes the
//     table's value cell and neither the chart's box nor the table's.
//
// The panel is the plot's whole box: chart, table and status line. Its width
// is the viewport's less the workbench chrome, so each case sizes the viewport
// from a measurement instead of assuming the chrome's width.

import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test';

import { HARE_PATH, MOLE_PV, mockMole, pathEndsWith } from './mocks';
import { waitForWorkbench } from './workbench';

const HEIGHT = 800;
const TABLE_WIDTH = 300;

test.describe.configure({ timeout: 90_000 });

const PLOT = { v: 1, legend: 'side', showLegendValue: true };
const PAGE = `/?embedded=true&pv=${encodeURIComponent(MOLE_PV)}&range=-10m&plot=${encodeURIComponent(
  JSON.stringify(PLOT)
)}`;

/** A Hare that serves every PV as a scalar and sends a new value on request. */
interface ScalarHare {
  send(pv: string, value: number): void;
}

async function mockScalarHare(page: Page): Promise<ScalarHare> {
  let socket: WebSocketRoute | null = null;
  const dto = (pv: string, value: number) => ({
    pv,
    value,
    valueKind: 'scalar',
    severity: 'NO_ALARM',
    tsNs: Date.now() * 1_000_000,
    connected: true,
    error: null,
  });
  await page.routeWebSocket(pathEndsWith(HARE_PATH), (ws) => {
    socket = ws;
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw)) as { type: string; pvNames?: string[] };
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        return;
      }
      if (msg.type !== 'subscribe' || !msg.pvNames) return;
      const data: Record<string, unknown> = {};
      const meta: Record<string, unknown> = {};
      for (const pv of msg.pvNames) {
        data[pv] = dto(pv, 1);
        meta[pv] = {
          pv,
          valueKind: 'scalar',
          units: 'mA',
          precision: 1,
          description: null,
          enumChoices: null,
          displayLow: null,
          displayHigh: null,
          controlLow: null,
          controlHigh: null,
          warningLow: null,
          warningHigh: null,
          alarmLow: null,
          alarmHigh: null,
          writable: false,
          form: null,
        };
      }
      ws.send(JSON.stringify({ type: 'initial', data, meta, count: msg.pvNames.length }));
    });
  });
  return {
    send(pv, value) {
      if (socket === null) throw new Error('mockScalarHare: the page has not connected');
      socket.send(JSON.stringify({ type: 'diff', data: { [pv]: dto(pv, value) } }));
    },
  };
}

const wrapper = (page: Page): Locator => page.locator('[data-plot-id]').first();
/** The plot's whole box: the parent of the chart wrapper, the table and the status line. */
const panel = (page: Page): Locator => wrapper(page).locator('xpath=..');
const table = (page: Page): Locator => page.locator('[data-side-legend]').first();
const chart = (page: Page): Locator => wrapper(page).locator('[data-chart-host]');

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (b === null) throw new Error('element has no box');
  return b;
}

/** Opens the page with its panel `width` px wide. */
async function openWithPanel(page: Page, width: number): Promise<ScalarHare> {
  await page.setViewportSize({ width: 1600, height: HEIGHT });
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  const hare = await mockScalarHare(page);
  await mockMole(page);
  await page.goto(PAGE);
  await waitForWorkbench(page);
  await expect(table(page)).toBeVisible();
  const chrome = 1600 - (await box(panel(page))).width;
  await page.setViewportSize({ width: Math.round(width + chrome), height: HEIGHT });
  await expect.poll(async () => Math.round((await box(panel(page))).width)).toBe(width);
  return hare;
}

test('sits beside the plot in a 1200 px panel', async ({ page }) => {
  await openWithPanel(page, 1200);
  await expect(table(page)).toHaveAttribute('data-side-legend', 'beside');
  const [p, w, t] = [await box(panel(page)), await box(wrapper(page)), await box(table(page))];
  expect(Math.round(t.width)).toBe(TABLE_WIDTH);
  // To the right of the chart, on the same row, and together they fill the panel.
  expect(t.x).toBeGreaterThanOrEqual(w.x + w.width - 1);
  expect(Math.abs(t.y - w.y)).toBeLessThanOrEqual(1);
  expect(Math.round(w.width + t.width)).toBe(Math.round(p.width));
  await expect(table(page).locator('[data-legend-row]')).toHaveCount(1);
  await expect(table(page).locator('button')).toHaveText(MOLE_PV);
});

test('sits below the plot in a 590 px panel', async ({ page }) => {
  await openWithPanel(page, 590);
  await expect(table(page)).toHaveAttribute('data-side-legend', 'below');
  const [p, w, t] = [await box(panel(page)), await box(wrapper(page)), await box(table(page))];
  expect(Math.round(t.width)).toBe(Math.round(p.width));
  expect(Math.round(w.width)).toBe(Math.round(p.width));
  expect(t.y).toBeGreaterThanOrEqual(w.y + w.height - 1);
  // The chart keeps a usable height above it.
  expect(w.height).toBeGreaterThan(200);
});

test('a row is tall enough for the descenders and underscores of its name', async ({ page }) => {
  await openWithPanel(page, 1200);
  // The name clips what overflows it (it is cut with an ellipsis), so its box
  // has to hold the font's whole line: ascent and descent, where `_` is drawn.
  const name = table(page).locator('button').first();
  const measured = await name.evaluate((el) => {
    const style = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const m = ctx.measureText('SR01S___SEK____AC01 gjpqy');
    return {
      box: el.getBoundingClientRect().height,
      font: m.fontBoundingBoxAscent + m.fontBoundingBoxDescent,
      ink: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent,
      lineHeight: style.lineHeight,
    };
  });
  expect(measured.ink).toBeGreaterThan(0);
  expect(measured.box, JSON.stringify(measured)).toBeGreaterThanOrEqual(Math.ceil(measured.font));
});

for (const width of [1200, 590]) {
  test(`a live value update does not resize the chart (${width} px panel)`, async ({ page }) => {
    const hare = await openWithPanel(page, width);
    const value = table(page).locator('[data-legend-value]');
    await expect(value).toHaveText('1.0 mA');
    const before = { chart: await box(chart(page)), table: await box(table(page)) };

    hare.send(MOLE_PV, 123456789.5);
    await expect(value).toHaveText(/123456789\.5/);
    // The text is far longer than the cell: it is cut, not wrapped.
    const cut = await value.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(cut).toBe(true);

    expect(await box(chart(page))).toEqual(before.chart);
    expect(await box(table(page))).toEqual(before.table);
  });
}
