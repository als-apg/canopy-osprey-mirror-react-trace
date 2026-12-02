// A click on a curve in the plot area puts that curve in focus, against the
// built Trace page with real pointer events, in the default cursor mode with
// the data tooltip on.
//
// Three archived curves, each on its own fixed axis 0..100, drawn as steps
// from three samples spread over the window: between them each is a level
// line far from any of its samples. With Rulers on "Focused curve"
// and the legend beside the plot, the row marked in the table is the curve in
// focus.

import { expect, test, type Locator, type Page } from '@playwright/test';

import { mockHare } from './mocks';
import { waitForWorkbench } from './workbench';

test.describe.configure({ timeout: 90_000 });

// The plot area's insets inside the chart (plotOption.ts GRID_TOP, GRID_BOTTOM).
const GRID_TOP = 40;
const GRID_BOTTOM = 60;
const MOLE_PREFIX = '/mole/v1/';

/** Each curve's level on its 0..100 axis. */
const LEVELS: Record<string, number> = { 'SIM:A': 75, 'SIM:B': 50, 'SIM:C': 47 };
const PVS = Object.keys(LEVELS);
/**
 * Where each curve's three samples sit in the window. Evenly spaced, so the
 * line joins them (a spacing far above its neighbours' would be an outage).
 */
const SAMPLE_AT = [0.1, 0.5, 0.9];
/**
 * Where the clicks land across the chart: between the first two samples, more
 * than 100 px from either in a chart 800 px wide.
 */
const CLICK_AT = 0.36;

const PLOT = {
  v: 1,
  legend: 'side',
  rulers: 'focus',
  axes: PVS.map(() => ({ autoScale: false, min: 0, max: 100 })),
  traces: PVS.map((_, i) => ({ axis: i, useLive: false })),
};
const PAGE = `/?embedded=true&${PVS.map((pv) => `pv=${encodeURIComponent(pv)}`).join('&')}&range=-10m&plot=${encodeURIComponent(
  JSON.stringify(PLOT)
)}`;

/** A Mole that holds the three PVs, each level over the window. */
async function mockSparseMole(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.includes(MOLE_PREFIX),
    (route) => {
      const url = new URL(route.request().url());
      const tail = url.pathname.slice(url.pathname.indexOf(MOLE_PREFIX) + MOLE_PREFIX.length);
      const [resource, ...rest] = tail.split('/');
      const pv = decodeURIComponent(rest.join('/'));
      if (resource === 'archivers') {
        return route.fulfill({
          json: {
            default: 'mock',
            archivers: [
              {
                name: 'mock',
                typeName: 'mock',
                url: 'mock://archiver',
                healthy: true,
                latencyMs: 0,
                lastError: null,
              },
            ],
          },
        });
      }
      const level = LEVELS[pv];
      if (level === undefined) {
        return route.fulfill({ status: 404, json: { code: 'pv_not_found', detail: pv } });
      }
      if (resource === 'metadata') {
        return route.fulfill({
          json: {
            pv,
            archiver: 'mock',
            description: null,
            units: 'mA',
            precision: 3,
            displayLow: null,
            displayHigh: null,
            alarmLow: null,
            alarmHigh: null,
            warningLow: null,
            warningHigh: null,
          },
        });
      }
      const to = Number(url.searchParams.get('to') ?? Date.now() * 1_000_000);
      const from = Number(url.searchParams.get('from') ?? to - 600e9);
      const samples = SAMPLE_AT.map((f) => ({
        tsNs: Math.round(from + f * (to - from)),
        value: level,
        severity: 'NO_ALARM',
        source: 'archive',
      }));
      return route.fulfill({
        json: { mode: 'raw', pv, archiver: 'mock', from, to, decimated: false, samples },
      });
    }
  );
}

const wrapper = (page: Page): Locator => page.locator('[data-plot-id]').first();
const focusedName = (page: Page): Locator =>
  page.locator('[data-legend-row][data-focused=true] button');

/** The page pixel of `pv`'s level line, `fraction` of the way across the chart. */
async function onCurve(page: Page, pv: string, fraction: number) {
  const box = await wrapper(page).locator('[data-chart-host]').boundingBox();
  if (box === null) throw new Error('the chart has no box');
  const height = box.height - GRID_TOP - GRID_BOTTOM;
  return {
    x: box.x + box.width * fraction,
    y: box.y + GRID_TOP + height * (1 - LEVELS[pv] / 100),
  };
}

test('a click on a curve, far from its samples, puts it in focus', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  await mockHare(page);
  await mockSparseMole(page);
  await page.goto(PAGE);
  await waitForWorkbench(page);
  await expect(page.locator('[data-legend-row]')).toHaveCount(3);
  // The first drawn curve is in focus until a click says otherwise.
  await expect(focusedName(page)).toHaveText('SIM:A');
  // The curves are drawn once the chart has laid out its three axes' data.
  await expect(page.locator('[data-axis-badge]')).toHaveCount(1);

  const click = async (x: number, y: number) => {
    // Arrive as a pointer does, so the data tooltip is up when the press lands.
    await page.mouse.move(x - 40, y - 30);
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.down();
    await page.mouse.up();
  };

  // On the line, and a few pixels off it either way. B and C run close
  // together: 3 px off B, away from C or towards it, is still B.
  for (const [pv, dy] of [
    ['SIM:C', 0],
    ['SIM:B', -3],
    ['SIM:A', 3],
    ['SIM:B', 3],
    ['SIM:C', 2],
  ] as const) {
    const at = await onCurve(page, pv, CLICK_AT);
    await click(at.x, at.y + dy);
    await expect(focusedName(page)).toHaveText(pv);
  }

  // Away from every curve a click changes nothing.
  const a = await onCurve(page, 'SIM:A', CLICK_AT);
  const b = await onCurve(page, 'SIM:B', CLICK_AT);
  await click(a.x, (a.y + b.y) / 2);
  await page.waitForTimeout(300);
  await expect(focusedName(page)).toHaveText('SIM:C');
});
