// The legend below the plot (no `legend` key in `plot=`) against the built
// Trace page: however many rows it wraps onto, it stays clear of the time axis
// and of the grid.
//
// What is asserted:
//
//   * ten curves on nine fixed axes, Rulers on "Focused curve", live values
//     in the legend, in a 1400x800 window: the legend wraps, and its box
//     starts below the time labels, which are below the grid's bottom edge;
//     the drawing overlay ends at that edge, and a right-click on the time
//     labels opens the time axis's menu;
//   * the same in a 590x800 window with the Properties panel collapsed, where
//     it wraps onto more rows;
//   * one curve, whose legend is one row: the grid's bottom edge is where it
//     always was, 60 px above the chart's.
//
// The chart is a canvas, so what it draws is read from its `fillText` calls:
// a legend entry is its curve's name, a time label is a clock time, and the
// `0` tick of the one ruler (every axis starts at 0) is level with the grid's
// bottom edge.

import { expect, test, type Locator, type Page } from '@playwright/test';

import { HARE_PATH, MOLE_PV, mockMole, pathEndsWith } from './mocks';
import { seedArrangement, waitForWorkbench } from './workbench';

const HEIGHT = 800;
/** The grid's bottom inset with a one-row legend (plotOption.ts `GRID_BOTTOM`). */
const GRID_BOTTOM = 60;
/** A legend entry's icon is 14 px tall around the text's middle; the box has 5 px of padding. */
const LEGEND_HALF_ROW = 7;
const LEGEND_PADDING = 5;

test.describe.configure({ timeout: 90_000 });

interface DrawnText {
  text: string;
  x: number;
  /** The text's box, top and bottom, in CSS px from the canvas's top. */
  top: number;
  bottom: number;
}

/** Records every `fillText` per canvas with its box, in CSS px; a clear starts the list afresh. */
async function recordCanvasText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Drawn = { text: string; x: number; top: number; bottom: number };
    const drawn = new WeakMap<HTMLCanvasElement, Drawn[]>();
    const proto = CanvasRenderingContext2D.prototype;
    const fillText = proto.fillText;
    proto.fillText = function (text: string, x: number, y: number, maxWidth?: number) {
      const m = this.getTransform();
      const dpr = window.devicePixelRatio || 1;
      const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? '12');
      const py = (m.b * x + m.d * y + m.f) / dpr;
      // The share of the text's height above the point it is drawn at.
      const above =
        this.textBaseline === 'top' || this.textBaseline === 'hanging'
          ? 0
          : this.textBaseline === 'middle'
            ? 0.5
            : 1;
      let list = drawn.get(this.canvas);
      if (list === undefined) drawn.set(this.canvas, (list = []));
      list.push({
        text: String(text),
        x: (m.a * x + m.c * y + m.e) / dpr,
        top: py - above * size,
        bottom: py + (1 - above) * size,
      });
      return maxWidth === undefined
        ? fillText.call(this, text, x, y)
        : fillText.call(this, text, x, y, maxWidth);
    };
    const clearRect = proto.clearRect;
    proto.clearRect = function (x: number, y: number, w: number, h: number) {
      drawn.set(this.canvas, []);
      return clearRect.call(this, x, y, w, h);
    };
    (window as unknown as { __drawnText: (c: HTMLCanvasElement) => Drawn[] }).__drawnText = (
      canvas
    ) => drawn.get(canvas) ?? [];
  });
}

/** A Hare that serves every PV as the scalar 1 mA. */
async function mockScalarHare(page: Page): Promise<void> {
  await page.routeWebSocket(pathEndsWith(HARE_PATH), (ws) => {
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
        data[pv] = {
          pv,
          value: 1,
          valueKind: 'scalar',
          severity: 'NO_ALARM',
          tsNs: Date.now() * 1_000_000,
          connected: true,
          error: null,
        };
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
}

const chartCanvas = (page: Page): Locator => page.locator('[data-plot-id] canvas');

/** What the plot's canvas (the one with text on it) has drawn, and its height. */
async function drawnText(page: Page): Promise<{ texts: DrawnText[]; height: number }> {
  const all = await chartCanvas(page).evaluateAll((canvases) =>
    canvases.map((c) => ({
      texts: (
        window as unknown as { __drawnText: (c: HTMLCanvasElement) => DrawnText[] }
      ).__drawnText(c as HTMLCanvasElement),
      height: (c as HTMLCanvasElement).getBoundingClientRect().height,
    }))
  );
  return all.reduce((best, c) => (c.texts.length > best.texts.length ? c : best), {
    texts: [] as DrawnText[],
    height: 0,
  });
}

interface Layout {
  height: number;
  /** The legend's rows: the distinct lines its entries are drawn on. */
  legendRows: number;
  /** The legend's box, padding included. */
  legendTop: number;
  legendBottom: number;
  /** The time labels' box. */
  timeTop: number;
  timeBottom: number;
  /** The grid's bottom edge: where the ruler's `0` tick is. */
  gridBottom: number;
}

/** The legend, the time labels and the grid's bottom edge as drawn; null until all are. */
async function layoutOf(page: Page, curves: readonly string[]): Promise<Layout | null> {
  const { texts, height } = await drawnText(page);
  const entries = texts.filter((t) => curves.some((pv) => t.text.startsWith(pv)));
  const times = texts.filter((t) => /^\d{1,2}:\d\d(:\d\d)?$/.test(t.text));
  const zero = texts.filter((t) => t.text === '0');
  // Every entry with its live value, the time axis and the ruler.
  if (
    new Set(entries.map((t) => t.text)).size !== curves.length ||
    !entries.every((t) => t.text.endsWith(' mA')) ||
    times.length === 0 ||
    zero.length !== 1
  ) {
    return null;
  }
  const middles = entries.map((t) => Math.round((t.top + t.bottom) / 2));
  return {
    height,
    legendRows: new Set(middles).size,
    legendTop: Math.min(...middles) - LEGEND_HALF_ROW - LEGEND_PADDING,
    legendBottom: Math.max(...middles) + LEGEND_HALF_ROW + LEGEND_PADDING,
    timeTop: Math.min(...times.map((t) => t.top)),
    timeBottom: Math.max(...times.map((t) => t.bottom)),
    gridBottom: (zero[0].top + zero[0].bottom) / 2,
  };
}

async function settledLayout(page: Page, curves: readonly string[]): Promise<Layout> {
  await expect.poll(() => layoutOf(page, curves), { timeout: 30_000 }).not.toBeNull();
  // The chart is laid out again when the host font loads and when live values
  // arrive: read it once it has stopped changing.
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await layoutOf(page, curves));
        const same = now === last;
        last = now;
        return same && now !== 'null';
      },
      { intervals: [500], timeout: 30_000 }
    )
    .toBe(true);
  return (await layoutOf(page, curves))!;
}

async function open(
  page: Page,
  curves: readonly string[],
  plot: object,
  viewport: { width: number; height: number },
  collapsed = false
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  await recordCanvasText(page);
  await mockScalarHare(page);
  await mockMole(page);
  if (collapsed) await seedArrangement(page, { collapsed: true });
  await page.goto(
    `/?embedded=true&${curves.map((pv) => `pv=${encodeURIComponent(pv)}`).join('&')}&range=-10m&plot=${encodeURIComponent(
      JSON.stringify(plot)
    )}`
  );
  await waitForWorkbench(page);
}

// ── Ten curves on nine fixed axes: a legend of several rows ─────────────────

const CURVES = Array.from({ length: 10 }, (_, i) => `SIM:LEGEND:${i}`);
const CROWDED_PLOT = {
  v: 1,
  rulers: 'focus',
  showLegendValue: true,
  axes: Array.from({ length: 9 }, (_, i) => ({ autoScale: false, min: 0, max: 100 * (i + 1) })),
  // The last two curves share the ninth axis.
  traces: CURVES.map((_, i) => ({ axis: Math.min(i, 8) })),
};

const CROWDED = [
  { name: '1400x800', width: 1400, collapsed: false, minRows: 2 },
  { name: '590x800 with the Properties panel collapsed', width: 590, collapsed: true, minRows: 4 },
];

for (const { name, width, collapsed, minRows } of CROWDED) {
  test(`a wrapped legend is below the time axis and the grid (${name})`, async ({ page }) => {
    await open(page, CURVES, CROWDED_PLOT, { width, height: HEIGHT }, collapsed);
    const l = await settledLayout(page, CURVES);
    const drawn = JSON.stringify(l);

    expect(l.legendRows, drawn).toBeGreaterThanOrEqual(minRows);
    // The legend sits at the chart's bottom edge and its box starts below the
    // time labels; the time labels are below the grid's bottom edge, the `0`
    // tick. So the legend's box meets neither.
    expect(l.legendBottom, drawn).toBeLessThanOrEqual(l.height);
    expect(l.legendTop, drawn).toBeGreaterThanOrEqual(l.timeBottom);
    expect(l.timeTop, drawn).toBeGreaterThan(l.gridBottom);
    expect(l.legendTop, drawn).toBeGreaterThan(l.gridBottom);
    // The grid moved up by the further rows, and the plot keeps most of the chart.
    expect(l.height - l.gridBottom, drawn).toBeGreaterThan(GRID_BOTTOM + 15 * (l.legendRows - 1));
    expect(l.gridBottom, drawn).toBeGreaterThan(l.height * 0.65);

    // The plot's own geometry follows the grid: the drawing overlay ends at
    // the grid's bottom edge, and a right-click on the time labels is the
    // time axis's, where they are now.
    const canvas = await chartCanvas(page).first().boundingBox();
    const overlay = await page.locator('[data-plot-id] svg[data-annotation-layer]').boundingBox();
    expect(canvas).not.toBeNull();
    expect(overlay).not.toBeNull();
    expect(Math.abs(overlay!.y + overlay!.height - (canvas!.y + l.gridBottom)), drawn).toBeLessThan(
      1.5
    );
    await page.mouse.click(
      canvas!.x + canvas!.width / 2,
      canvas!.y + (l.timeTop + l.timeBottom) / 2,
      { button: 'right' }
    );
    await expect(page.locator('[data-plot-menu="time"]')).toBeVisible();
  });
}

// ── One curve: a legend of one row ──────────────────────────────────────────

test('a one-row legend leaves the grid where it was', async ({ page }) => {
  const plot = { v: 1, showLegendValue: true, axes: [{ autoScale: false, min: 0, max: 100 }] };
  await open(page, [MOLE_PV], plot, { width: 1400, height: HEIGHT });
  const l = await settledLayout(page, [MOLE_PV]);
  const drawn = JSON.stringify(l);

  expect(l.legendRows, drawn).toBe(1);
  expect(Math.abs(l.height - l.gridBottom - GRID_BOTTOM), drawn).toBeLessThanOrEqual(1);
  expect(l.legendTop, drawn).toBeGreaterThanOrEqual(l.timeBottom);
});
