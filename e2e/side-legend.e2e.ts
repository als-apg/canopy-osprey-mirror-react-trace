// The legend as a table next to the plot (`legend: "side"` in `plot=`),
// against the built Trace page.
//
// What is asserted:
//
//   * in a 1200 px panel the table sits beside the plot, 300 px wide, and the
//     chart takes the rest;
//   * in a 590 px panel it sits below the plot at the panel's width;
//   * a row's line holds the descenders and underscores of its name;
//   * a live value of many digits changes the table's value text and neither
//     the chart's box nor the table's;
//   * of a row's texts only the name is cut: the value with its unit and the
//     range are drawn whole, beside the plot on a second line with the
//     description, below it in a 590 px panel on the row's one line;
//   * in a 590 px window, ten curves on nine axes: the table is below the
//     plot with every row whole, and the chart is drawn at the panel's width,
//     with the Properties panel open, after it is collapsed, when the page
//     loads with it collapsed, and in a wide window narrowed after load. With
//     the panel collapsed (over 480 px) a row is one line, the values and the
//     ranges are aligned columns and all ten rows are in view without
//     scrolling; with it open (under 300 px) a row is two lines and the table
//     scrolls.
//
// The panel is the plot's whole box: chart, table and status line. Its width
// is the viewport's less the workbench chrome, so each case sizes the viewport
// from a measurement instead of assuming the chrome's width.

import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test';

import { HARE_PATH, MOLE_PV, mockMole, pathEndsWith } from './mocks';
import { seedArrangement, sidebar, waitForWorkbench } from './workbench';

const HEIGHT = 800;
const TABLE_WIDTH = 300;

test.describe.configure({ timeout: 90_000 });

const PLOT = { v: 1, legend: 'side', showLegendValue: true };
const pageOf = (plot: object): string =>
  `/?embedded=true&pv=${encodeURIComponent(MOLE_PV)}&range=-10m&plot=${encodeURIComponent(
    JSON.stringify(plot)
  )}`;

/** A Hare that serves every PV as a scalar and sends a new value on request. */
interface ScalarHare {
  send(pv: string, value: number): void;
}

async function mockScalarHare(page: Page, units = 'mA'): Promise<ScalarHare> {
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
          units,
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

/**
 * Whether all of `target`'s text is drawn: none of it overflows its own box,
 * and the box lies inside the table's (which clips what leaves it sideways).
 */
async function shownWhole(target: Locator): Promise<boolean> {
  return target.evaluate((el) => {
    const own = el.getBoundingClientRect();
    const outer = el.closest('[data-side-legend]')!.getBoundingClientRect();
    return (
      el.scrollWidth <= el.clientWidth &&
      own.width > 0 &&
      own.left >= outer.left &&
      own.right <= outer.right
    );
  });
}

/** Opens the page with its panel `width` px wide. */
async function openWithPanel(
  page: Page,
  width: number,
  options: { plot?: object; units?: string } = {}
): Promise<ScalarHare> {
  await page.setViewportSize({ width: 1600, height: HEIGHT });
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  const hare = await mockScalarHare(page, options.units);
  await mockMole(page);
  await page.goto(pageOf(options.plot ?? PLOT));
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
    await expect(value).toHaveText('1 mA');
    const before = { chart: await box(chart(page)), table: await box(table(page)) };

    // A value of many digits is printed short, and whole.
    hare.send(MOLE_PV, 123456789.5);
    await expect(value).toHaveText('1.23e8 mA');
    expect(await shownWhole(value)).toBe(true);

    expect(await box(chart(page))).toEqual(before.chart);
    expect(await box(table(page))).toEqual(before.table);
  });
}

test('only the name is cut: value, unit and range are shown whole', async ({ page }) => {
  const name =
    'BTS To SR Injection Efficiency Over The Last Fill, Booster Ring Extraction Included';
  const hare = await openWithPanel(page, 1200, {
    units: '%/hour',
    plot: {
      ...PLOT,
      axes: [{ autoScale: false, min: 5020.1234, max: 5100.5678 }],
      traces: [{ displayName: name, description: 'Averaged over ten injections' }],
    },
  });
  const row = table(page).locator('[data-legend-row]');
  const [button, value, range, description] = [
    row.locator('button'),
    row.locator('[data-legend-value]'),
    row.locator('[data-legend-range]'),
    row.locator('[data-legend-description]'),
  ];
  hare.send(MOLE_PV, 0.658234567);
  // Four significant digits, as a tidy tick, not the PV's seven.
  await expect(value).toHaveText('0.6582 %/hour');
  await expect(range).toHaveText('5020 … 5101');
  expect(await shownWhole(value)).toBe(true);
  expect(await shownWhole(range)).toBe(true);

  // The name is cut, and says so in full in its title.
  await expect(button).toHaveText(name);
  await expect(button).toHaveAttribute('title', name);
  expect(await button.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

  // Two lines: the name, then the description, the value and the range.
  const [b, v, r, d] = [
    await box(button),
    await box(value),
    await box(range),
    await box(description),
  ];
  expect(v.y).toBeGreaterThanOrEqual(b.y + b.height - 1);
  expect(Math.abs(r.y - v.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(d.y - v.y)).toBeLessThanOrEqual(1);
  expect(d.x + d.width).toBeLessThanOrEqual(v.x + 1);
  expect(v.x + v.width).toBeLessThanOrEqual(r.x + 1);
  expect(Math.round((await box(table(page))).width)).toBe(TABLE_WIDTH);
});

test('below the plot in a 590 px panel a row is one line, value and range whole', async ({
  page,
}) => {
  const name =
    'BTS To SR Injection Efficiency Over The Last Fill, Booster Ring Extraction Included';
  const hare = await openWithPanel(page, 590, {
    units: '%/hour',
    plot: {
      ...PLOT,
      axes: [{ autoScale: false, min: 5020.1234, max: 5100.5678 }],
      traces: [{ displayName: name, description: 'Averaged over ten injections' }],
    },
  });
  await expect(table(page)).toHaveAttribute('data-side-legend', 'below');
  await expect(table(page)).toHaveAttribute('data-legend-lines', '1');
  const row = table(page).locator('[data-legend-row]');
  const [button, value, range, description] = [
    row.locator('button'),
    row.locator('[data-legend-value]'),
    row.locator('[data-legend-range]'),
    row.locator('[data-legend-description]'),
  ];
  hare.send(MOLE_PV, 0.658234567);
  await expect(value).toHaveText('0.6582 %/hour');
  await expect(range).toHaveText('5020 … 5101');
  expect(await shownWhole(value)).toBe(true);
  expect(await shownWhole(range)).toBe(true);
  // The name is cut, and says so in full in its title.
  await expect(button).toHaveAttribute('title', name);
  expect(await button.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

  // One line: name, description, value, range, left to right on one top.
  const [b, d, v, r] = [
    await box(button),
    await box(description),
    await box(value),
    await box(range),
  ];
  for (const part of [d, v, r]) expect(Math.abs(part.y - b.y)).toBeLessThanOrEqual(1);
  expect(b.x + b.width).toBeLessThanOrEqual(d.x + 1);
  expect(d.x + d.width).toBeLessThanOrEqual(v.x + 1);
  expect(v.x + v.width).toBeLessThanOrEqual(r.x + 1);
  // The row is one text line tall (16 px line, 3 px padding above and below).
  expect(Math.round((await box(row)).height)).toBeLessThanOrEqual(23);

  // A value that changes length moves neither the chart nor the table.
  const before = { chart: await box(chart(page)), table: await box(table(page)) };
  hare.send(MOLE_PV, 123456789.5);
  await expect(value).toHaveText('1.23e8 %/hour');
  expect(await shownWhole(value)).toBe(true);
  expect(await box(chart(page))).toEqual(before.chart);
  expect(await box(table(page))).toEqual(before.table);
});

// ── A narrow window: ten curves on nine fixed axes ──────────────────────────

const NARROW = 590;
const CURVES = Array.from({ length: 10 }, (_, i) => `SIM:LEGEND:${i}`);
const CROWDED_PLOT = {
  v: 1,
  legend: 'side',
  rulers: 'focus',
  colorRulers: true,
  tidyRulers: true,
  showLegendValue: true,
  axes: Array.from({ length: 9 }, (_, i) => ({ autoScale: false, min: 0, max: 100 * (i + 1) })),
  // The last two curves share the ninth axis.
  traces: CURVES.map((_, i) => ({ axis: Math.min(i, 8) })),
};
const CROWDED_PAGE = `/?embedded=true&${CURVES.map((pv) => `pv=${encodeURIComponent(pv)}`).join(
  '&'
)}&range=-10m&plot=${encodeURIComponent(JSON.stringify(CROWDED_PLOT))}`;

/** What the chart is drawn on: its box is the width the curves are drawn at. */
const canvas = (page: Page): Locator => chart(page).locator('canvas').first();

/** Opens the ten-curve page in a window `width` px wide, the Properties panel as stored. */
async function openCrowded(page: Page, width: number, collapsed = false): Promise<void> {
  await page.setViewportSize({ width, height: HEIGHT });
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  await mockScalarHare(page);
  await mockMole(page);
  if (collapsed) await seedArrangement(page, { collapsed: true });
  await page.goto(CROWDED_PAGE);
  await waitForWorkbench(page);
  await expect(table(page)).toBeVisible();
}

/**
 * The table is below the chart at the panel's width, every row whole (swatch,
 * name, value with unit, range) and reachable inside the table's height cap,
 * and the chart is drawn over the panel's whole width, at least `minChart` px.
 */
async function expectStackedAndWhole(page: Page, minChart: number): Promise<void> {
  await expect(table(page)).toHaveAttribute('data-side-legend', 'below');
  // The chart is redrawn a moment after its box changes.
  await expect
    .poll(async () => Math.round((await box(canvas(page))).width))
    .toBe(Math.round((await box(panel(page))).width));
  const [p, w, t, c] = [
    await box(panel(page)),
    await box(wrapper(page)),
    await box(table(page)),
    await box(canvas(page)),
  ];
  expect(c.width).toBeGreaterThanOrEqual(minChart);
  expect(Math.round(w.width)).toBe(Math.round(p.width));
  expect(Math.round(t.width)).toBe(Math.round(p.width));
  expect(t.y).toBeGreaterThanOrEqual(w.y + w.height - 1);
  // The chart keeps a usable height above the table.
  expect(c.height).toBeGreaterThan(200);

  const rows = table(page).locator('[data-legend-row]');
  await expect(rows).toHaveCount(CURVES.length);
  // One line a row from 480 px of panel, two below that.
  const oneLine = p.width >= 480;
  await expect(table(page)).toHaveAttribute('data-legend-lines', oneLine ? '1' : '2');
  if (oneLine) {
    // Ten one-line rows fit under the table's height cap at 800 px: every
    // row is in view, none scrolled to.
    expect(await table(page).evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    await expectRowsInView(page, CURVES.length);
  } else {
    // Ten two-line rows are taller than the cap: it scrolls, and does not grow.
    expect(await table(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  }
  for (const [i, pv] of CURVES.entries()) {
    const row = rows.nth(i);
    await row.scrollIntoViewIfNeeded();
    const name = row.locator('button');
    await expect(name).toHaveText(pv);
    const within = await box(table(page));
    for (const part of [row.locator('[data-legend-swatch]'), name]) {
      const b = await box(part);
      expect(b.width).toBeGreaterThan(0);
      expect(b.x).toBeGreaterThanOrEqual(within.x);
      expect(b.x + b.width).toBeLessThanOrEqual(within.x + within.width);
      expect(b.y).toBeGreaterThanOrEqual(within.y);
      expect(b.y + b.height).toBeLessThanOrEqual(within.y + within.height);
    }
    // Not cut: the name fits the row at this width.
    expect(await shownWhole(name)).toBe(true);
    await expect(row.locator('[data-legend-value]')).toHaveText('1 mA');
    expect(await shownWhole(row.locator('[data-legend-value]'))).toBe(true);
    expect(await shownWhole(row.locator('[data-legend-range]'))).toBe(true);
  }
  if (oneLine) await expectOneLineColumns(page);
}

/** The first `count` rows of the table lie inside its visible box. */
async function expectRowsInView(page: Page, count: number): Promise<void> {
  const within = await box(table(page));
  const rows = table(page).locator('[data-legend-row]');
  for (let i = 0; i < count; i++) {
    const r = await box(rows.nth(i));
    expect(r.y, `row ${i}`).toBeGreaterThanOrEqual(within.y - 0.5);
    expect(r.y + r.height, `row ${i}`).toBeLessThanOrEqual(within.y + within.height + 0.5);
  }
}

/**
 * Each row is one line (name, value and range share a top), and the values
 * and the ranges are columns: their right edges line up over the rows.
 */
async function expectOneLineColumns(page: Page): Promise<void> {
  const rows = table(page).locator('[data-legend-row]');
  const edges: { value: number; range: number }[] = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const row = rows.nth(i);
    const [n, v, r] = [
      await box(row.locator('button')),
      await box(row.locator('[data-legend-value]')),
      await box(row.locator('[data-legend-range]')),
    ];
    expect(Math.abs(v.y - n.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.y - n.y)).toBeLessThanOrEqual(1);
    expect(n.x + n.width).toBeLessThanOrEqual(v.x + 1);
    expect(v.x + v.width).toBeLessThanOrEqual(r.x + 1);
    edges.push({ value: v.x + v.width, range: r.x + r.width });
  }
  for (const e of edges) {
    expect(Math.abs(e.value - edges[0].value)).toBeLessThanOrEqual(1);
    expect(Math.abs(e.range - edges[0].range)).toBeLessThanOrEqual(1);
  }
}

test('a 590 px window: stacked with the Properties panel open, and after it is collapsed', async ({
  page,
}) => {
  await openCrowded(page, NARROW);
  // The panel is open: the plot has what the sidebar leaves, under 300 px.
  expect((await box(panel(page))).width).toBeLessThan(TABLE_WIDTH);
  await expectStackedAndWhole(page, 250);

  await sidebar(page).collapse.click();
  await expect.poll(async () => (await box(panel(page))).width).toBeGreaterThan(500);
  await expectStackedAndWhole(page, 500);

  // And back: the chart follows the panel both ways.
  await sidebar(page).railTarget.click();
  await expect.poll(async () => (await box(panel(page))).width).toBeLessThan(TABLE_WIDTH);
  await expectStackedAndWhole(page, 250);
});

test('a 590 px window that loads with the Properties panel collapsed', async ({ page }) => {
  await openCrowded(page, NARROW, true);
  expect((await box(panel(page))).width).toBeGreaterThan(500);
  await expectStackedAndWhole(page, 500);
});

test('a wide window narrowed to 590 px after load', async ({ page }) => {
  await openCrowded(page, 1400);
  await expect(table(page)).toHaveAttribute('data-side-legend', 'beside');
  await page.setViewportSize({ width: NARROW, height: HEIGHT });
  await expect.poll(async () => (await box(panel(page))).width).toBeLessThan(TABLE_WIDTH);
  await expectStackedAndWhole(page, 250);

  await sidebar(page).collapse.click();
  await expect.poll(async () => (await box(panel(page))).width).toBeGreaterThan(500);
  await expectStackedAndWhole(page, 500);
});
