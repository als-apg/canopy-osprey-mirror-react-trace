// @vitest-environment jsdom
//
// Waveform hands the shared gesture layer the embedding page's wheel choice:
// `embedded=true&wheel=mod` makes a plain wheel the page's, anything else
// keeps the wheel on the plot.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { PlotGestureSurface } from '../../plot/gestures';
import { createProjectionStore } from '../../plot/geometry';
import { defaultWaveformState } from './query';

const { surfaces } = vi.hoisted(() => ({ surfaces: [] as PlotGestureSurface[] }));

vi.mock('../../plot/gestures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../plot/gestures')>()),
  usePlotGestures: (_ref: unknown, surface: PlotGestureSurface) => void surfaces.push(surface),
}));

const { useWaveformGestures } = await import('./gestures');

function mountAt(query: string): PlotGestureSurface {
  window.history.replaceState(null, '', `/waveform.html${query}`);
  surfaces.length = 0;
  renderHook(() =>
    useWaveformGestures({
      stageRef: { current: null },
      chart: { current: null },
      projection: createProjectionStore(),
      state: defaultWaveformState(),
      rightAxis: false,
      claimsPointer: () => false,
    })
  );
  return surfaces[surfaces.length - 1];
}

afterEach(() => window.history.replaceState(null, '', '/'));

describe('Waveform wheel choice', () => {
  it('asks for a modifier in a host page that sets wheel=mod', () => {
    expect(mountAt('?embedded=true&wheel=mod').wheelNeedsModifier?.()).toBe(true);
  });

  it('keeps the wheel on the plot otherwise', () => {
    expect(mountAt('').wheelNeedsModifier?.()).toBe(false);
    expect(mountAt('?embedded=true').wheelNeedsModifier?.()).toBe(false);
    expect(mountAt('?wheel=mod').wheelNeedsModifier?.()).toBe(false);
  });
});
