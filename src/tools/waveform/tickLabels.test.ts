import { describe, expect, it } from 'vitest';
import * as echarts from 'echarts';
import {
  finiteExtent,
  formatTickLabel,
  niceTickStep,
  stepDecimals,
  tickLabelFormatter,
} from './tickLabels';

describe('niceTickStep', () => {
  it('is the step ECharts picks for a value axis (nice(span / 5), rounded)', () => {
    for (const span of [
      699.9999847891354, 29.882864254153574, 0.112, 1, 7, 12.5, 1e-6, 3.3e-7, 4096, 1.7e9,
    ]) {
      expect(niceTickStep(span)).toBeCloseTo(echarts.number.nice(span / 5, true), 15);
    }
  });

  it('needs the decimals of its leading digit', () => {
    expect(stepDecimals(100)).toBe(0);
    expect(stepDecimals(5)).toBe(0);
    expect(stepDecimals(0.02)).toBe(2);
    expect(stepDecimals(0.1)).toBe(1);
    expect(stepDecimals(3e-7)).toBe(7);
  });
});

describe('formatTickLabel', () => {
  it('prints ordinary values as ECharts does', () => {
    expect(formatTickLabel(0)).toBe('0');
    expect(formatTickLabel(0.92)).toBe('0.92');
    expect(formatTickLabel(-2.5)).toBe('-2.5');
    expect(formatTickLabel(0.0001)).toBe('0.0001');
    expect(formatTickLabel(1500)).toBe('1,500');
    expect(formatTickLabel(-1234567.5)).toBe('-1,234,567.5');
    expect(formatTickLabel(0.30000000000000004)).toBe('0.3');
  });

  it('prints very small values in exponent form', () => {
    expect(formatTickLabel(0.0000006)).toBe('6e-7');
    expect(formatTickLabel(-6.5e-7)).toBe('-6.5e-7');
    expect(formatTickLabel(5e-5)).toBe('5e-5');
    expect(formatTickLabel(6.000000000000001e-7)).toBe('6e-7');
  });

  it('rounds to the decimals it is given', () => {
    expect(formatTickLabel(699.9999847891354, 0)).toBe('700');
    expect(formatTickLabel(0.9001429396966795, 2)).toBe('0.9');
    expect(formatTickLabel(1.0123, 2)).toBe('1.01');
    expect(formatTickLabel(6.04e-7, 8)).toBe('6e-7');
  });
});

describe('tickLabelFormatter', () => {
  it('rounds an end label to the precision of the regular ticks', () => {
    const f = tickLabelFormatter({ min: 0, max: 699.9999847891354 });
    expect(f(699.9999847891354)).toBe('700');
    expect(f(600)).toBe('600');
    const g = tickLabelFormatter({ min: 0, max: 29.882864254153574 });
    expect(g(29.882864254153574)).toBe('30');
    expect(g(25)).toBe('25');
  });

  it('rounds both ends of a zoom', () => {
    const f = tickLabelFormatter({ min: 0.9001429396966795, max: 1.0123456789 });
    expect(f(0.9001429396966795)).toBe('0.9');
    expect(f(0.94)).toBe('0.94');
    // 1.0123 is a tenth of a step past 1.01: one more decimal states it.
    expect(f(1.0123456789)).toBe('1.012');
  });

  it('gives an end off the ticks’ grid one more decimal', () => {
    // Limits of ±2.5 between whole ticks must not read 3 and -3.
    const f = tickLabelFormatter({ min: -2.5, max: 2.5 });
    expect(f(2.5)).toBe('2.5');
    expect(f(-2.5)).toBe('-2.5');
    expect(f(1)).toBe('1');
    expect(tickLabelFormatter({ min: 0, max: 6.54e-7 })(6.54e-7)).toBe('6.5e-7');
    expect(tickLabelFormatter({ min: -2.37, max: 2.37 })(2.37)).toBe('2.4');
  });

  it('drops an end whose rounded label repeats a tick inside the axis', () => {
    // Step 1e-7: the top end 5.03e-7 rounds to the drawn tick 5e-7.
    const f = tickLabelFormatter({ min: 0, max: 5.03e-7 });
    expect(f(5.03e-7)).toBe('');
    expect(f(5e-7)).toBe('5e-7');
    // 700 lies past the end 699.99…: no tick there, so the end keeps its label.
    expect(tickLabelFormatter({ min: 0, max: 699.9999847891354 })(699.9999847891354)).toBe('700');
    // The bottom end of a zoomed X axis (step 50): 149.9986 repeats the tick
    // 150 just inside it; 120.0014 rounds to 120, which is no tick.
    expect(tickLabelFormatter({ min: 149.9986, max: 385.2988 })(149.9986)).toBe('');
    expect(tickLabelFormatter({ min: 120.0014, max: 355.2988 })(120.0014)).toBe('120');
  });

  it('keeps a label’s own digits without an extent', () => {
    const f = tickLabelFormatter();
    expect(f(0.25)).toBe('0.25');
    expect(f(6e-7)).toBe('6e-7');
    expect(tickLabelFormatter({ min: 3, max: 3 })(3.125)).toBe('3.125');
  });
});

describe('finiteExtent', () => {
  it('skips NaN and is undefined without a finite value', () => {
    expect(finiteExtent(new Float64Array([NaN, 3, -1, NaN, 2]))).toEqual({ min: -1, max: 3 });
    expect(finiteExtent(new Float64Array([NaN]))).toBeUndefined();
    expect(finiteExtent([])).toBeUndefined();
  });
});
