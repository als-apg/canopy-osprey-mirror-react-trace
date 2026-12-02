// A plot with many rulers, for the ruler option tests: the ten curves and nine
// Y ranges of the ALS injection StripTool chart (two curves share the first
// range), then a log axis carrying a formula and an axis with a negative range.
import { newAxis, newFormula, newPlot, newTrace } from '../embed/plotConfig';
import type { Axis, Plot, PVTrace } from '../types';

interface RangeCurve {
  pv: string;
  units: string;
  min: number;
  max: number;
  description: string;
}

export const STRIPTOOL_CURVES: readonly RangeCurve[] = [
  {
    pv: 'BTS_To_SR_Injection_Efficiency',
    units: '%/100',
    min: 0,
    max: 0.8,
    description: 'BTS to SR inject efficiency',
  },
  {
    pv: 'BTS_To_SR_Injection_Rate',
    units: 'mA/shot',
    min: 0,
    max: 2.2,
    description: 'BTS to SR inject rate',
  },
  { pv: 'SR:Injection:Efficiency', units: '%/100', min: 0, max: 0.8, description: '' },
  { pv: 'SR:Injection:Charge', units: 'nC', min: 0, max: 1.4, description: '' },
  { pv: 'SR01S___SEK____AC01', units: 'A', min: 5020, max: 5230, description: 'Voltage set point' },
  { pv: 'SR02U___GDS1PS_AM00', units: 'mm', min: 4, max: 30, description: 'Position (mm)' },
  { pv: 'SR:DCCT', units: 'mA', min: 480, max: 502, description: 'Averaged SR:DCCT:Fast 10Hz' },
  { pv: 'Topoff_lifetime_AM', units: 'hours', min: 4, max: 7, description: 'Beam Lifetime' },
  { pv: 'SR13C___HCM3___AC00', units: '', min: 0, max: 327, description: '' },
  { pv: 'SR01S___SEN____AC00', units: 'A', min: 1650, max: 1950, description: 'CURRENT_CNTRL' },
];

/** The trace colours of the fixture, by curve index. Any distinct strings do. */
export const rangeColor = (index: number): string => `rgb(${index}, 100, 200)`;

export const LOG_AXIS_ID = 'axis-log';
export const NEGATIVE_AXIS_ID = 'axis-negative';
/** The axis two StripTool curves share. */
export const SHARED_AXIS_ID = 'axis-1';

/** The fixture plot: eleven fixed-range axes, twelve curves. */
export function rulerRangePlot(): Plot {
  const axes: Axis[] = [];
  const traces: PVTrace[] = [];
  const axisOf = new Map<string, string>();
  STRIPTOOL_CURVES.forEach((curve, i) => {
    const key = `${curve.min}|${curve.max}|${curve.units}`;
    let axisId = axisOf.get(key);
    if (axisId === undefined) {
      axisId = `axis-${axes.length + 1}`;
      axisOf.set(key, axisId);
      axes.push({
        ...newAxis(axisId, axes.length),
        name: curve.units || `Y-Axis ${axes.length + 1}`,
        autoScale: false,
        min: curve.min,
        max: curve.max,
      });
    }
    const trace = newTrace(`trace-${i + 1}`, curve.pv, axisId, rangeColor(i), []);
    if (curve.description) trace.description = curve.description;
    traces.push(trace);
  });

  axes.push({
    ...newAxis(LOG_AXIS_ID, axes.length),
    name: 'Pressure',
    logScale: true,
    autoScale: false,
    min: 1e-11,
    max: 1e-6,
  });
  traces.push({
    ...newFormula('formula-1', LOG_AXIS_ID, rangeColor(traces.length)),
    displayName: 'Mean pressure',
  });

  axes.push({
    ...newAxis(NEGATIVE_AXIS_ID, axes.length),
    name: 'Orbit',
    autoScale: false,
    min: -0.0025,
    max: -0.0005,
  });
  traces.push(newTrace('trace-orbit', 'SR:BPM:X', NEGATIVE_AXIS_ID, rangeColor(traces.length), []));

  return { ...newPlot('plot-1', 0), axes, traces };
}
