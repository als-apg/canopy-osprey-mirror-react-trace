// @vitest-environment jsdom
// Host curves: the message's validation, the source's latest-frame cache, the
// routing in front of Hare, the bridge rule, and a host curve through the
// controller (persistence and the rolling reference, with no Hare listener).

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PVData } from '@slaclab/canopy-client';
import { FakeHare } from '../shared/fakeHare.test-util';
import {
  HOST_FRAMES_MESSAGE,
  HostCurveSource,
  MAX_HOST_CURVES,
  MAX_HOST_FRAME_LENGTH,
  installHostFrames,
  isHostCurve,
  parseHostFrames,
  withHostCurves,
} from './hostCurves';
import { HOST_WAITING } from './model';
import { defaultWaveformState, type WaveformState } from './query';
import { WaveformController } from './WaveformController';

const message = (frames: unknown) => ({ type: HOST_FRAMES_MESSAGE, frames });

/** A fake Hare that counts `connect()` and reports `idle` until the first one. */
class LazyFakeHare extends FakeHare {
  connects = 0;
  connect(): void {
    this.connects += 1;
  }
  get status(): 'idle' | 'connected' {
    return this.connects === 0 ? 'idle' : 'connected';
  }
}

function fakeHare(): LazyFakeHare {
  return new LazyFakeHare();
}

describe('isHostCurve', () => {
  it('takes host:<id> and nothing else', () => {
    expect(isHostCurve('host:kicker.integral')).toBe(true);
    expect(isHostCurve('host:a_b-1')).toBe(true);
    expect(isHostCurve('host:')).toBe(false);
    expect(isHostCurve('host:a b')).toBe(false);
    expect(isHostCurve('host:a:b')).toBe(false);
    expect(isHostCurve(`host:${'a'.repeat(65)}`)).toBe(false);
    expect(isHostCurve('BR2:HSD3:In5:WF')).toBe(false);
    expect(isHostCurve('ghost:a')).toBe(false);
  });
});

describe('parseHostFrames', () => {
  it('reads number lists and numeric typed arrays', () => {
    expect(
      parseHostFrames(
        message([
          { id: 'a', values: [1, 2, 3], unit: 'A' },
          { id: 'b', values: Float32Array.from([4, 5]) },
        ])
      )
    ).toEqual([
      { id: 'a', values: [1, 2, 3], unit: 'A' },
      { id: 'b', values: [4, 5] },
    ]);
  });

  it('is null for anything that is not the message', () => {
    expect(parseHostFrames(null)).toBeNull();
    expect(parseHostFrames('canopy:waveform-frames')).toBeNull();
    expect(parseHostFrames({ type: 'canopy:trace-theme', frames: [] })).toBeNull();
    expect(parseHostFrames(message({ id: 'a', values: [1] }))).toBeNull();
  });

  it('drops the entries that do not fit and keeps the rest', () => {
    const frames = parseHostFrames(
      message([
        null,
        { id: 'bad id', values: [1] },
        { id: 7, values: [1] },
        { id: 'strings', values: ['1', '2'] },
        { id: 'mixed', values: [1, null] },
        { id: 'none' },
        { id: 'big', values: new BigInt64Array(2) },
        { id: 'view', values: new DataView(new ArrayBuffer(8)) },
        { id: 'long', values: new Float32Array(MAX_HOST_FRAME_LENGTH + 1) },
        { id: 'ok', values: [1, 2] },
      ])
    );
    expect(frames).toEqual([{ id: 'ok', values: [1, 2] }]);
  });

  it('ignores a unit that is not a short string', () => {
    expect(parseHostFrames(message([{ id: 'a', values: [1], unit: 5 }]))).toEqual([
      { id: 'a', values: [1] },
    ]);
    expect(parseHostFrames(message([{ id: 'a', values: [1], unit: 'x'.repeat(33) }]))).toEqual([
      { id: 'a', values: [1] },
    ]);
  });
});

describe('HostCurveSource', () => {
  it('reports waiting first, then each frame, with the unit as metadata', () => {
    const source = new HostCurveSource(() => 42);
    const seen: PVData[] = [];
    source.subscribe('host:a', (d) => seen.push(d));
    expect(seen[0]).toMatchObject({ connected: false, value: [], valueKind: 'waveform' });
    expect(source.getMeta('host:a')).toEqual({ units: null });

    source.accept([{ id: 'a', values: [1, 2], unit: 'A' }]);
    expect(seen[1]).toMatchObject({
      connected: true,
      value: [1, 2],
      units: 'A',
      timestamp: 42,
      valueKind: 'waveform',
    });
    expect(source.getMeta('host:a')).toEqual({ units: 'A' });

    // A frame without a unit keeps the unit.
    source.accept([{ id: 'a', values: [3, 4] }]);
    expect(seen[2]).toMatchObject({ value: [3, 4], units: 'A' });
  });

  it('keeps the latest frame for a listener that comes later', () => {
    const source = new HostCurveSource();
    source.accept([{ id: 'a', values: [1] }]);
    source.accept([{ id: 'a', values: [2] }]);
    const seen: PVData[] = [];
    source.subscribe('host:a', (d) => seen.push(d));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ connected: true, value: [2] });
  });

  it('stops telling a listener that left', () => {
    const source = new HostCurveSource();
    const seen: PVData[] = [];
    const leave = source.subscribe('host:a', (d) => seen.push(d));
    leave();
    source.accept([{ id: 'a', values: [1] }]);
    expect(seen).toHaveLength(1);
  });

  it('keeps frames of a bounded number of curves and says so once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = new HostCurveSource();
    for (let i = 0; i <= MAX_HOST_CURVES + 1; i++) source.accept([{ id: `c${i}`, values: [i] }]);
    const seen: PVData[] = [];
    source.subscribe(`host:c${MAX_HOST_CURVES}`, (d) => seen.push(d));
    expect(seen[0].connected).toBe(false);
    // A curve already kept still updates.
    source.accept([{ id: 'c0', values: [9] }]);
    source.subscribe('host:c0', (d) => seen.push(d));
    expect(seen[1]).toMatchObject({ connected: true, value: [9] });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('withHostCurves', () => {
  it('serves host names itself and leaves every other name to Hare', () => {
    const hare = fakeHare();
    const source = new HostCurveSource();
    const service = withHostCurves(hare, source);

    service.subscribe('host:a', () => {});
    service.subscribe('SR:WF', () => {});
    expect(hare.subscribed()).toEqual(['SR:WF']);
    expect(service.getMeta('host:a')).toEqual({ units: null });
    expect(service.getMeta('SR:WF')).toBeUndefined();
    expect(service.status).toBe('connected');
  });

  it('opens no connection while every name listened to is a host curve', () => {
    const hare = fakeHare();
    const source = new HostCurveSource();
    const service = withHostCurves(hare, source);

    const stop = service.subscribe('host:a', () => {});
    service.subscribe('host:t', () => {});
    service.getMeta('host:a');
    stop();
    expect(hare.connects).toBe(0);
    expect(hare.subscribed()).toEqual([]);
    expect(service.status).toBe('idle');
  });

  it('connects once, before the first channel is listened to, and keeps the connection', () => {
    const hare = fakeHare();
    const order: string[] = [];
    const connect = hare.connect.bind(hare);
    hare.connect = () => {
      order.push('connect');
      connect();
    };
    const subscribe = hare.subscribe.bind(hare);
    hare.subscribe = (pv, listener) => {
      order.push(`subscribe ${pv}`);
      return subscribe(pv, listener);
    };
    const service = withHostCurves(hare, new HostCurveSource());

    service.subscribe('host:a', () => {});
    expect(order).toEqual([]);
    const stop = service.subscribe('SR:WF', () => {});
    expect(order).toEqual(['connect', 'subscribe SR:WF']);
    expect(service.status).toBe('connected');
    stop();
    service.subscribe('SR:OTHER', () => {});
    expect(hare.connects).toBe(1);
  });
});

describe('installHostFrames', () => {
  let uninstall: (() => void) | undefined;

  afterEach(() => {
    uninstall?.();
    uninstall = undefined;
    window.history.replaceState(null, '', '/');
  });

  function post(data: unknown, init: Partial<MessageEventInit> = {}): void {
    window.dispatchEvent(
      new MessageEvent('message', {
        data,
        origin: location.origin,
        source: window.parent,
        ...init,
      })
    );
  }

  function listening(search: string): PVData[] {
    window.history.replaceState(null, '', `/${search}`);
    const source = new HostCurveSource();
    uninstall = installHostFrames(source);
    const seen: PVData[] = [];
    source.subscribe('host:a', (d) => seen.push(d));
    return seen;
  }

  it('takes the host frames of an embedded page', () => {
    const seen = listening('?embedded=true');
    post(message([{ id: 'a', values: [1, 2] }]));
    expect(seen[1]).toMatchObject({ connected: true, value: [1, 2] });
  });

  it('ignores another origin and another window', () => {
    const seen = listening('?embedded=true');
    post(message([{ id: 'a', values: [1] }]), { origin: 'https://elsewhere.example' });
    post(message([{ id: 'a', values: [1] }]), { source: null });
    expect(seen).toHaveLength(1);
  });

  it('does not listen on a page that is not embedded', () => {
    const seen = listening('');
    post(message([{ id: 'a', values: [1] }]));
    expect(seen).toHaveLength(1);
  });

  it('stops listening when uninstalled', () => {
    const seen = listening('?embedded=true');
    uninstall?.();
    post(message([{ id: 'a', values: [1] }]));
    expect(seen).toHaveLength(1);
  });
});

describe('a host curve through the controller', () => {
  function state(patch: Partial<WaveformState>): WaveformState {
    return { ...defaultWaveformState(), ...patch };
  }

  function mounted(s: WaveformState) {
    const hare = fakeHare();
    const source = new HostCurveSource();
    const clock = { t: 1000 };
    const pending: Array<() => void> = [];
    const ctl = new WaveformController({
      service: withHostCurves(hare, source),
      now: () => clock.t,
      requestFrame: (cb) => pending.push(cb),
      cancelFrame: () => {},
      setTimer: () => 0,
      clearTimer: () => {},
    });
    ctl.setState(s);
    const flush = () => pending.splice(0).forEach((cb) => cb());
    return { hare, source, clock, ctl, flush };
  }

  it('waits for the host, then draws with persistence and the rolling band', () => {
    const { hare, source, clock, ctl, flush } = mounted(
      state({ pvs: ['host:a'], persist: 3, reference: { kind: 'rolling', seconds: 60 } })
    );
    expect(hare.subscribed()).toEqual([]);
    expect(ctl.getModel().live[0]).toMatchObject({ status: 'pending', chip: HOST_WAITING });

    for (const values of [
      [1, 10],
      [2, 20],
      [3, 30],
    ]) {
      clock.t += 1000;
      source.accept([{ id: 'a', values, unit: 'A' }]);
      flush();
    }
    const row = ctl.getModel().live[0];
    expect(row).toMatchObject({ status: 'ok', drawable: true, length: 2, egu: 'A' });
    const frames = ctl.getFrames();
    expect(Array.from(frames.live['host:a']!.frame)).toEqual([3, 30]);
    expect(frames.live['host:a']!.trails).toHaveLength(2);
    expect(Array.from(frames.rolling!['host:a']!.mean)).toEqual([2, 20]);
    expect(hare.subscribed()).toEqual([]);
  });

  it('opens the connection only when the state names a channel', () => {
    const hostOnly = state({
      pvs: ['host:a', 'host:b'],
      xs: 'host:t',
      reference: { kind: 'rolling', seconds: 60 },
    });
    const { hare, source, ctl, flush } = mounted(hostOnly);
    source.accept([
      { id: 'a', values: [1, 2] },
      { id: 'b', values: [3, 4] },
      { id: 't', values: [0, 1] },
    ]);
    flush();
    expect(ctl.getModel().live.map((row) => row.status)).toEqual(['ok', 'ok']);
    expect(hare.connects).toBe(0);

    ctl.setState({ ...hostOnly, pvs: ['host:a', 'host:b', 'SR:WF'] });
    expect(hare.connects).toBe(1);
    expect(hare.subscribed()).toEqual(['SR:WF']);
  });

  it('places the elements on a host curve given as the X source', () => {
    const { hare, source, ctl, flush } = mounted(state({ pvs: ['SR:WF'], xs: 'host:t' }));
    expect(ctl.getModel().x).toMatchObject({ status: 'pending', chip: HOST_WAITING });
    hare.initial([['SR:WF', 'V', { connected: true, valueKind: 'waveform', value: [5, 6, 7] }]]);
    source.accept([{ id: 't', values: [-2, 0, 2], unit: 'µs' }]);
    flush();
    expect(hare.subscribed()).toEqual(['SR:WF']);
    expect(ctl.getModel().x).toMatchObject({ status: 'ok', usable: true, egu: 'µs' });
    expect(Array.from(ctl.getFrames().x!)).toEqual([-2, 0, 2]);
  });
});
