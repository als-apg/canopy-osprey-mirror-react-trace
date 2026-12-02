// The plot's Rulers and Legend switches, on its toolbar and in its right-click
// menu, against the built Trace page.
//
// What is asserted:
//
//   * from the toolbar, and again from the right-click menu in the plot area,
//     Rulers goes All axes → Focused curve → All axes and Legend goes
//     Bottom → Side → Off → Bottom. Each time: the number of rulers drawn
//     (three curves on three axes: three, then one), where the legend is (the
//     table beside the plot; the chart's own legend at the bottom, read off
//     the canvas; neither), the current choice marked in the menu, and the
//     `plot=` query Trace posts to its host carrying the new values;
//   * the Properties panel's Rulers and Legend fields read what the toolbar
//     wrote;
//   * a second click on a switch closes its menu (the press that closes it
//     does not reopen it), and a click on the other switch opens that one;
//   * in a 590 px panel the toolbar keeps both switches and Add plot whole
//     inside the plot's tab bar (the tabs give up their room, as the bar
//     already does for the range chips), and they still work there.

import { expect, test, type Locator, type Page } from '@playwright/test';

import { mockHare, mockMole } from './mocks';
import { openMore, openPlotSection, waitForWorkbench } from './workbench';

test.describe.configure({ timeout: 120_000 });

const HEIGHT = 800;
const PVS = ['SIM:LAYOUT:A', 'SIM:LAYOUT:B', 'SIM:LAYOUT:C'];
/** The first curve's colour, which no theme uses: its legend swatch is the red at the bottom. */
const RED = '#ff0000';
/**
 * Three fixed axes centred on 0, so each live curve (a constant 0) runs
 * across the middle of the plot, well above the legend's row.
 */
const PLOT = {
  v: 1,
  axes: PVS.map(() => ({ autoScale: false, min: -100, max: 100 })),
  traces: PVS.map((_, i) => ({ axis: i, ...(i === 0 ? { color: RED, lineWidth: 3 } : {}) })),
};
const PAGE = `/?embedded=true&${PVS.map((pv) => `pv=${encodeURIComponent(pv)}`).join(
  '&'
)}&range=-10m&plot=${encodeURIComponent(JSON.stringify(PLOT))}`;

const wrapper = (page: Page): Locator => page.locator('[data-plot-id]').first();
const chart = (page: Page): Locator => wrapper(page).locator('[data-chart-host]');
const sideTable = (page: Page): Locator => page.locator('[data-side-legend]');
const badges = (page: Page): Locator => page.locator('[data-axis-badge]');
const toolbar = (page: Page): Locator => page.locator('[data-range-site="tab"]');
const chip = (page: Page, setting: Setting): Locator =>
  toolbar(page).locator(`[data-layout-chip="${setting}"]`);

type Setting = 'rulers' | 'legend';
type Rulers = 'All axes' | 'Focused curve';
type Legend = 'Bottom' | 'Side' | 'Off';

/** Records every `canopy:trace-query` the page posts (embedded, its parent is itself). */
async function recordQueries(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __queries: string[] };
    w.__queries = [];
    window.addEventListener('message', (e) => {
      const data = e.data as { type?: string; query?: string };
      if (data?.type === 'canopy:trace-query' && typeof data.query === 'string') {
        w.__queries.push(data.query);
      }
    });
  });
}

/** The rulers and legend of the last `plot=` posted to the host; null before any post. */
async function postedLayout(page: Page): Promise<{ rulers?: string; legend?: string } | null> {
  const query = await page.evaluate(
    () => (window as unknown as { __queries: string[] }).__queries.at(-1) ?? null
  );
  if (query === null) return null;
  const plot = new URLSearchParams(query).get('plot');
  const config = plot === null ? {} : (JSON.parse(plot) as { rulers?: string; legend?: string });
  return { rulers: config.rulers, legend: config.legend };
}

async function open(page: Page, width = 1400): Promise<void> {
  await page.setViewportSize({ width, height: HEIGHT });
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  await mockHare(page);
  await mockMole(page);
  await recordQueries(page);
  await page.goto(PAGE);
  await waitForWorkbench(page);
  await expect(chart(page).locator('canvas').first()).toBeVisible();
}

/** The red pixels in the chart's bottom 36 px: the first curve's swatch in the legend below. */
function legendSwatchInk(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-chart-host] canvas');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return 0;
    const scale = canvas.height / canvas.getBoundingClientRect().height;
    const band = Math.round(36 * scale);
    const data = ctx.getImageData(0, canvas.height - band, canvas.width, band).data;
    let pixels = 0;
    for (let o = 0; o < data.length; o += 4) {
      if (data[o] > 200 && data[o + 1] < 60 && data[o + 2] < 60) pixels++;
    }
    return pixels;
  });
}

const RULERS_DRAWN: Record<Rulers, number> = { 'All axes': PVS.length, 'Focused curve': 1 };
const RULERS_POSTED: Record<Rulers, string | undefined> = {
  'All axes': undefined,
  'Focused curve': 'focus',
};
const LEGEND_POSTED: Record<Legend, string | undefined> = {
  Bottom: undefined,
  Side: 'side',
  Off: 'off',
};

async function expectRulers(page: Page, rulers: Rulers): Promise<void> {
  await expect(badges(page)).toHaveCount(RULERS_DRAWN[rulers]);
  await expect.poll(async () => (await postedLayout(page))?.rulers).toBe(RULERS_POSTED[rulers]);
}

async function expectLegend(page: Page, legend: Legend): Promise<void> {
  if (legend === 'Side') {
    // Beside the plot in this wide panel, one row a curve.
    await expect(sideTable(page)).toHaveAttribute('data-side-legend', 'beside');
    await expect(sideTable(page).locator('[data-legend-row]')).toHaveCount(PVS.length);
    await expect.poll(() => legendSwatchInk(page)).toBe(0);
  } else {
    await expect(sideTable(page)).toHaveCount(0);
    if (legend === 'Bottom') await expect.poll(() => legendSwatchInk(page)).toBeGreaterThan(20);
    else await expect.poll(() => legendSwatchInk(page)).toBe(0);
  }
  await expect.poll(async () => (await postedLayout(page))?.legend).toBe(LEGEND_POSTED[legend]);
}

/** The choices of an open menu, each with whether it is marked. */
async function marks(menu: Locator): Promise<[string, boolean][]> {
  return menu
    .getByRole('menuitemcheckbox')
    .evaluateAll((els) =>
      els.map((el) => [(el.textContent ?? '').trim(), el.getAttribute('aria-checked') === 'true'])
    ) as Promise<[string, boolean][]>;
}

/** Sets a switch from the toolbar, after checking that the menu marks `from`. */
async function viaToolbar(page: Page, setting: Setting, from: string, to: string): Promise<void> {
  await chip(page, setting).click();
  const menu = page.locator(`[data-plot-menu="layout-${setting}"]`);
  await expect(menu).toBeVisible();
  expect((await marks(menu)).filter(([, on]) => on)).toEqual([[from, true]]);
  await menu.getByRole('menuitemcheckbox', { name: to }).click();
  await expect(menu).toHaveCount(0);
  await expect(chip(page, setting)).toHaveAttribute('title', `${SETTING_LABEL[setting]}: ${to}`);
}

const SETTING_LABEL: Record<Setting, string> = { rulers: 'Rulers', legend: 'Legend' };

/** Sets a switch from the right-click menu in the plot area, after checking it marks `from`. */
async function viaContextMenu(
  page: Page,
  setting: Setting,
  from: string,
  to: string
): Promise<void> {
  const box = await chart(page).boundingBox();
  if (box === null) throw new Error('the chart has no box');
  // Left of the middle, clear of the curves' line and of any badge.
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3, { button: 'right' });
  const menu = page.locator('[data-plot-menu="context"]');
  await expect(menu).toBeVisible();
  await page.getByRole('menuitem', { name: SETTING_LABEL[setting], exact: true }).hover();
  const choice = page.getByRole('menuitemcheckbox', { name: to, exact: true });
  await expect(choice).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: from, exact: true })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await choice.click();
  await expect(menu).toHaveCount(0);
}

type Switch = (page: Page, setting: Setting, from: string, to: string) => Promise<void>;

/** All → Focused → All, then Bottom → Side → Off → Bottom, checking each step. */
async function cycle(page: Page, set: Switch): Promise<void> {
  await expectRulers(page, 'All axes');
  await expect(sideTable(page)).toHaveCount(0);
  await expect.poll(() => legendSwatchInk(page)).toBeGreaterThan(20);

  const rulers: Rulers[] = ['All axes', 'Focused curve', 'All axes'];
  for (let i = 1; i < rulers.length; i++) {
    await set(page, 'rulers', rulers[i - 1], rulers[i]);
    await expectRulers(page, rulers[i]);
  }
  const legends: Legend[] = ['Bottom', 'Side', 'Off', 'Bottom'];
  for (let i = 1; i < legends.length; i++) {
    await set(page, 'legend', legends[i - 1], legends[i]);
    await expectLegend(page, legends[i]);
  }
}

test('the toolbar switches Rulers and Legend, and the host is told', async ({ page }) => {
  await open(page);
  await cycle(page, viaToolbar);
});

test('a second click on a switch closes its menu, a third opens it again', async ({ page }) => {
  await open(page);
  const menu = page.locator('[data-plot-menu="layout-legend"]');
  await chip(page, 'legend').click();
  await expect(menu).toBeVisible();
  await chip(page, 'legend').click();
  await expect(menu).toHaveCount(0);
  await page.waitForTimeout(500);
  await chip(page, 'legend').click();
  await expect(menu).toBeVisible();
  // From one switch's menu straight to the other's.
  await chip(page, 'rulers').click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-plot-menu="layout-rulers"]')).toBeVisible();
});

test('the right-click menu switches Rulers and Legend, and the host is told', async ({ page }) => {
  await open(page);
  await cycle(page, viaContextMenu);
});

test('the Properties fields read what the toolbar wrote', async ({ page }) => {
  await open(page);
  await viaToolbar(page, 'rulers', 'All axes', 'Focused curve');
  await viaToolbar(page, 'legend', 'Bottom', 'Side');
  const display = await openPlotSection(page, 'display');
  await openMore(display);
  for (const [field, value] of [
    ['Rulers', 'Focused curve'],
    ['Legend', 'Side'],
  ]) {
    await expect(
      display.getByRole('radiogroup', { name: field }).getByRole('radio', { name: value })
    ).toHaveAttribute('aria-checked', 'true');
  }
});

test('in a 590 px panel the switches and Add plot stay whole in the tab bar', async ({ page }) => {
  await open(page, 1600);
  // Size the window so the plot's panel is 590 px, whatever the chrome takes.
  const panel = wrapper(page).locator('xpath=..');
  const measured = await panel.boundingBox();
  if (measured === null) throw new Error('the panel has no box');
  await page.setViewportSize({ width: Math.round(1600 - measured.width + 590), height: HEIGHT });
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(590);

  const bar = await page.locator('.plot-tab-bar').boundingBox();
  if (bar === null) throw new Error('the tab bar has no box');
  const addPlot = page.locator('.plot-tab-bar__controls > button[title="Add plot"]');
  for (const target of [chip(page, 'rulers'), chip(page, 'legend'), addPlot]) {
    await expect(target).toBeVisible();
    const b = (await target.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(bar.x);
    expect(b.x + b.width).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
  }
  // They still switch the plot there: the table goes below the narrow plot.
  await viaToolbar(page, 'legend', 'Bottom', 'Side');
  await expect(sideTable(page)).toHaveAttribute('data-side-legend', 'below');
  await viaToolbar(page, 'rulers', 'All axes', 'Focused curve');
  await expect(badges(page)).toHaveCount(1);
});
