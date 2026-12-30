// Correlation's settings in a record: the whole state, however long, with what
// the page holds beside it.

import { describe, expect, it } from 'vitest';
import type { Annotation } from '../../../annotations/model';
import {
  defaultCorrelationState,
  MAX_QUERY_BYTES,
  normalizeCorrelationState,
  type CorrelationState,
} from '../query';
import { correlationSettings } from './settings';

function state(patch: Partial<CorrelationState> = {}): CorrelationState {
  return normalizeCorrelationState({ ...defaultCorrelationState(), x: 'X', ys: ['A'], ...patch });
}

const json = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('correlationSettings', () => {
  it('has every field of the state, at its default too', () => {
    const s = state();
    expect(json(correlationSettings(s, false, null))).toEqual({
      ...s,
      drawingsHidden: false,
      cut: null,
    });
  });

  it('has the zoom, the lookback as a span, and the cut to the row', () => {
    const cut = 1_790_000_000_123_456_800;
    const s = state({
      lookback: '10m',
      xScale: { auto: false, min: 1, max: 2 },
      yScale: { auto: false, min: 0.1, max: 30, log: true },
    });
    expect(json(correlationSettings(s, false, cut))).toMatchObject({
      lookback: '10m',
      xScale: { auto: false, min: 1, max: 2 },
      yScale: { auto: false, min: 0.1, max: 30, log: true },
      cut,
    });
  });

  it('keeps drawings, long notes and metrics whole where a link would drop them', () => {
    const drawings: Annotation[] = Array.from({ length: 60 }, (_, k) => ({
      id: `a${k}`,
      kind: 'note',
      points: [{ t: k, v: 1 }],
      axisId: 'A',
      color: '#ff0000',
      width: 1,
      text: `note ${k} `.repeat(20),
    }));
    const metrics = [
      { id: 'c1', label: 'span', expr: 'max(y) - min(y)', unit: 'y', on: true, strip: true },
    ];
    const settings = correlationSettings({ ...state(), drawings, metrics }, true, null);
    expect(settings.drawings).toEqual(drawings);
    expect(settings.metrics).toEqual(metrics);
    expect(settings.drawingsHidden).toBe(true);
    expect(JSON.stringify(settings).length).toBeGreaterThan(MAX_QUERY_BYTES);
  });
});
