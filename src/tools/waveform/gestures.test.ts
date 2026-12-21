// Which state key a Waveform gesture writes: the X axis's scale, the left
// y axis's (`yScale`) or the right one's (`y2Scale`).
import { describe, expect, it } from 'vitest';
import { autoScale, scaleKeyOf, zoomedScale } from './gestures';

describe('scaleKeyOf', () => {
  it('maps each gesture axis to the scale it writes', () => {
    expect(scaleKeyOf({ id: 'x', dim: 'x', log: false, auto: true })).toBe('xScale');
    expect(scaleKeyOf({ id: 'y', dim: 'y', log: false, auto: true })).toBe('yScale');
    expect(scaleKeyOf({ id: 'y2', dim: 'y', log: true, auto: true })).toBe('y2Scale');
  });

  it('a zoom and a reset both keep the axis log flag', () => {
    expect(zoomedScale({ log: true }, { min: 1, max: 10 })).toEqual({
      log: true,
      auto: false,
      min: 1,
      max: 10,
    });
    expect(autoScale({ auto: false, min: 1, max: 10, log: true })).toEqual({ log: true });
    expect(autoScale({ auto: false, min: 1, max: 10 })).toBeUndefined();
  });
});
