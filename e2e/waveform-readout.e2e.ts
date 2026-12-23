// The Waveform plot's hover read-out on its own page, fed by the Hare double:
// two curves on two axes, the last 16 frames overlaid, a rolling reference
// with its spread band. Hovering the plot shows one box that reads at one x:
// a header and four rows, one per curve and one per rolling mean, however
// many frames are overlaid, each value at four significant digits with its
// curve's unit.
//
// The values are constant per PV, so every row is known: the latest frame and
// the rolling mean of a constant are the constant.

import { expect, test } from '@playwright/test';

import { mockHare, type HareWaveform } from './mocks';

const PV_V = 'WF:READOUT:V';
const PV_I = 'WF:READOUT:I';
const LENGTH = 200;
const HZ = 10;
const PERSIST = 16;

const waveforms: Record<string, HareWaveform> = {
  [PV_V]: { length: LENGTH, hz: HZ, value: () => -0.0831234567891 },
  [PV_I]: { length: LENGTH, hz: HZ, value: () => 99.4987654321 },
};

function pageUrl(): string {
  const q = new URLSearchParams();
  q.append('pv', PV_V);
  q.append('pv', PV_I);
  q.set('persist', String(PERSIST));
  q.set('roll', '60');
  q.set('spread', '3');
  return `/waveform.html?${q.toString()}`;
}

test('the hover read-out has one row per curve and per rolling mean at one x', async ({ page }) => {
  const hare = await mockHare(page, {
    waveforms,
    units: (pv) => (pv === PV_I ? 'V·ns' : 'V'),
  });
  await page.goto(pageUrl());
  const canvas = page.getByTestId('waveform-chart').locator('canvas').first();
  await expect(canvas).toBeVisible();
  // Let the ring fill with more frames than the persistence overlays.
  await expect.poll(() => hare.frames.length, { timeout: 15_000 }).toBeGreaterThan(2 * PERSIST + 8);

  const box = (await canvas.boundingBox())!;
  const readout = page.locator('.plot-readout');
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.move(box.x + box.width * 0.5 + 2, box.y + box.height * 0.5 + 2);
  await expect(readout).toBeVisible();

  const lines = async () =>
    (await readout.innerText())
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
  await expect
    .poll(lines)
    .toEqual([
      expect.stringMatching(/^\d+(\.\d{1,2})?$/),
      `${PV_V}: -0.08312 V`,
      `${PV_I}: 99.50 V·ns`,
      `${PV_V} (rolling 60 s): -0.08312 V`,
      `${PV_I} (rolling 60 s): 99.50 V·ns`,
    ]);
  hare.stop();
});
