// A binned archive window with no sample in it still draws the PV's last
// archived value, held from the window start.
//
// A one-hour window is fetched binned, and Mole takes `includeLastBefore` for
// raw requests only. So the page asks a second time, raw, over [start, start]
// with `includeLastBefore`, and holds that sample at the window start. This
// spec serves the mocked PV as a channel last archived twelve days ago: every
// binned answer is empty, the raw one is that sample. It checks that
//   - the page makes the raw request once, at the window start, and
//   - the curve has one point and reads as a loaded binned archive.
//
// Hare and Mole are the shared doubles; the data route for the PV is this
// spec's, registered after them so that it wins.

import { expect, test } from '@playwright/test';

import { mockHare, mockMole, MOLE_PV } from './mocks';
import { openCard, panel, waitForWorkbench } from './workbench';

const DAY_NS = 86_400 * 1_000_000_000;
const LAST_VALUE = 42.5;

test('a binned window with no sample holds the last archived value', async ({ page }) => {
  const asked: URLSearchParams[] = [];
  await page.route(/\/(mole|hare|formula-engine)\//, (route) => route.fulfill({ status: 503 }));
  await mockHare(page);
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
      const last = { tsNs: from - 12 * DAY_NS, value: LAST_VALUE, severity: 'NO_ALARM' };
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

  await page.goto(`/?embedded=true&pv=${encodeURIComponent(MOLE_PV)}&range=-1h`);
  await waitForWorkbench(page);

  const curve = panel(page).locator('li[data-card-id]').first();
  await openCard(curve);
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
