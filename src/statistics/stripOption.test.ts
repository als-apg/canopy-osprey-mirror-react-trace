// The strip option as ECharts draws it, rendered server-side to SVG.
import { describe, expect, it } from 'vitest';
import * as echarts from 'echarts';
import { CHART_THEMES } from '@slaclab/canopy-charts';
import type { StripHistory } from './history';
import { STRIP_HEIGHT, stripOption } from './stripOption';

const ROWS = [{ id: 'y1', label: 'Y1:PV' }];
const T0 = Date.UTC(2026, 11, 21, 12);

function history(values: readonly (number | null)[]): StripHistory {
  return {
    points: values.map((v, i) => ({ timeMs: T0 + i * 1000, values: { y1: { rms: v } } })),
  };
}

interface Text {
  text: string;
  x: number;
  y: number;
  anchor: string;
  size: number;
}

// Every text ECharts draws, at its anchor point.
function texts(h: StripHistory, width = 660): Text[] {
  const chart = echarts.init(null, null, {
    renderer: 'svg',
    ssr: true,
    width,
    height: STRIP_HEIGHT,
  });
  chart.setOption(stripOption(h, ROWS, 'rms', 'dev rms', CHART_THEMES.dark, undefined));
  const svg = chart.renderToSVGString();
  chart.dispose();
  return [...svg.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].map(([, attrs, text]) => {
    const [, x, y] = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(attrs) ?? [];
    const dy = /\sy="([-\d.]+)"/.exec(attrs)?.[1] ?? '0';
    return {
      text,
      x: Number(x),
      y: Number(y) + Number(dy),
      anchor: /text-anchor="(\w+)"/.exec(attrs)?.[1] ?? 'start',
      size: Number(/font-size:(\d+)px/.exec(attrs)?.[1] ?? /(\d+)px/.exec(attrs)?.[1] ?? 12),
    };
  });
}

describe('the strip title', () => {
  it('sits on its own line, clear of the y axis tick labels', () => {
    const all = texts(history([0.001, 0.0012, 0.0015, 0.0019, 0.002]));
    const title = all.find((t) => t.text === 'dev rms')!;
    expect(title).toBeDefined();
    // Right-aligned y labels all end left of where the title starts…
    const yLabels = all.filter((t) => t.anchor === 'end');
    expect(yLabels.length).toBeGreaterThan(1);
    for (const l of yLabels) expect(l.x).toBeLessThan(title.x);
    // …and the title's line ends above the top label's.
    const topLabel = Math.min(...yLabels.map((l) => l.y - l.size / 2));
    expect(title.y + title.size / 2).toBeLessThanOrEqual(topLabel);
  });
});
