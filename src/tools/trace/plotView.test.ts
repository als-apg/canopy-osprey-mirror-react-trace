import { describe, expect, it } from 'vitest';
import {
  LEGEND_PLACEMENTS,
  isLegendPlacement,
  legendClickToggles,
  legendPlacementOf,
  tracePlotView,
  withLegendPlacement,
  withPlotView,
} from './plotView';

describe('Trace plot view', () => {
  it('opens with the tooltip on and a zooming drag', () => {
    expect(tracePlotView({})).toEqual({ tooltip: true, drag: 'zoom' });
  });

  it('stores only the off-default values', () => {
    const off = withPlotView({}, { tooltip: false, drag: 'pan' });
    expect(off).toEqual({ showTooltip: false, dragMode: 'pan' });
    expect(tracePlotView(off)).toEqual({ tooltip: false, drag: 'pan' });
    const back = withPlotView(off, { tooltip: true, drag: 'zoom' });
    expect(back).toEqual({});
  });

  it('leaves a field the patch does not name alone', () => {
    expect(withPlotView({ dragMode: 'pan' }, { tooltip: false })).toEqual({
      dragMode: 'pan',
      showTooltip: false,
    });
  });

  it('still reads a stored zoom as zoom', () => {
    expect(tracePlotView({ dragMode: 'zoom' }).drag).toBe('zoom');
  });
});

describe('Trace legend placement', () => {
  it('reads the placement, with showLegend deciding "off"', () => {
    expect(legendPlacementOf({ showLegend: true })).toBe('bottom');
    expect(legendPlacementOf({ showLegend: true, legendPlacement: 'side' })).toBe('side');
    expect(legendPlacementOf({ showLegend: false })).toBe('off');
    expect(legendPlacementOf({ showLegend: false, legendPlacement: 'off' })).toBe('off');
    // A plot the one writer never made: showLegend still wins.
    expect(legendPlacementOf({ showLegend: false, legendPlacement: 'side' })).toBe('off');
    expect(legendPlacementOf({ showLegend: true, legendPlacement: 'off' })).toBe('bottom');
  });

  it('lets a legend click toggle a curve only below the plot with Rulers on every axis', () => {
    expect(legendClickToggles({ showLegend: true })).toBe(true);
    expect(legendClickToggles({ showLegend: true, rulers: 'all' })).toBe(true);
    expect(legendClickToggles({ showLegend: true, rulers: 'focus' })).toBe(false);
    expect(legendClickToggles({ showLegend: true, legendPlacement: 'side' })).toBe(false);
    expect(legendClickToggles({ showLegend: false })).toBe(false);
  });

  it.each(LEGEND_PLACEMENTS)('writes %s so that showLegend === (placement !== "off")', (p) => {
    for (const from of [
      { showLegend: true },
      { showLegend: false },
      { showLegend: true, legendPlacement: 'side' as const },
      { showLegend: false, legendPlacement: 'off' as const },
    ]) {
      const out = withLegendPlacement(from, p);
      expect(legendPlacementOf(out)).toBe(p);
      expect(out.showLegend).toBe(p !== 'off');
    }
  });

  it('stores no placement for the bottom, nor for an "off" read from showLegend alone', () => {
    expect(withLegendPlacement({ showLegend: true, legendPlacement: 'side' }, 'bottom')).toEqual({
      showLegend: true,
    });
    expect(withLegendPlacement({ showLegend: true }, 'off', false)).toEqual({ showLegend: false });
    expect(withLegendPlacement({ showLegend: true }, 'off')).toEqual({
      showLegend: false,
      legendPlacement: 'off',
    });
  });

  it('knows a placement from any other value', () => {
    expect(isLegendPlacement('side')).toBe(true);
    expect(isLegendPlacement('top')).toBe(false);
    expect(isLegendPlacement(undefined)).toBe(false);
  });
});
