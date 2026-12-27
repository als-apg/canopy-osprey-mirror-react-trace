// Waveform's settings in a record: the whole state, however long, without the
// arrays of a snapshot.

import { describe, expect, it } from 'vitest';
import type { Annotation } from '../../../annotations/model';
import { defaultWaveformState, type WaveformState } from '../query';
import { waveformSettings } from './settings';

function state(patch: Partial<WaveformState> = {}): WaveformState {
  return { ...defaultWaveformState(), ...patch };
}

const json = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('waveformSettings', () => {
  it('has every field of the state, at its default too', () => {
    const s = state({ pvs: ['A'], xScale: { auto: false, min: 10, max: 20 } });
    expect(json(waveformSettings(s, false))).toEqual({ ...s, drawingsHidden: false });
  });

  it('keeps drawings, long notes and metrics whole', () => {
    const drawings: Annotation[] = Array.from({ length: 60 }, (_, k) => ({
      id: `a${k}`,
      kind: 'note',
      points: [{ t: k, v: 1 }],
      axisId: 'y',
      color: '#ff0000',
      width: 1,
      text: `note ${k} `.repeat(40),
    }));
    const metrics = [
      { id: 'c1', label: 'span', expr: 'max(y) - min(y)', unit: 'y', on: true, strip: true },
    ];
    const settings = waveformSettings(state({ pvs: ['A'], drawings, metrics }), true);
    expect(settings.drawings).toEqual(drawings);
    expect(settings.metrics).toEqual(metrics);
    expect(settings.drawingsHidden).toBe(true);
    expect(JSON.stringify(settings).length).toBeGreaterThan(4096);
  });

  it('states a PV and a rolling reference as they are', () => {
    const pv = { kind: 'pv', pv: 'R' } as const;
    const rolling = { kind: 'rolling', seconds: 60, style: { color: '#00ff00' } } as const;
    expect(waveformSettings(state({ reference: pv }), false).reference).toEqual(pv);
    expect(waveformSettings(state({ reference: rolling }), false).reference).toEqual(rolling);
    expect(waveformSettings(state(), false).reference).toBeNull();
  });

  it('states a snapshot by its time, window and style, without its arrays', () => {
    const reference = {
      kind: 'snapshot',
      frames: { A: Float64Array.of(1, 2) },
      spread: { A: Float64Array.of(0.1, 0.2) },
      time: 5000,
      style: { label: 'before' },
      rolling: 60,
    } as const;
    const settings = waveformSettings(state({ pvs: ['A'], reference }), false);
    expect(json(settings.reference)).toEqual({
      kind: 'snapshot',
      time: 5000,
      style: { label: 'before' },
      rolling: 60,
    });
  });
});
