// Host curves: waveforms the embedding page supplies itself, drawn beside the
// channels the tool reads from Hare.
//
// A curve named `host:<id>` (in `pv=`, `ref=` or `xs=`) is a host curve. The
// tool never asks Hare for it; the host posts its frames over the embedding
// bridge, under the bridge's rule (from `window.parent`, at the page's own
// origin, `embedded=true` only):
//
//   {type: 'canopy:waveform-frames',
//    frames: [{id: string, values: number[] | <numeric typed array>, unit?: string}]}
//
// One entry is one published frame of the curve `host:<id>`, the equivalent of
// one Hare `diff` of a waveform PV. The latest frame of each id is kept, so a
// frame that arrives before the tool listens for its curve is drawn once it
// does; the host answers `canopy:trace-ready` with its newest frames and then
// posts each new one. An entry that does not fit this form is dropped and the
// rest of the message is applied; a message whose `frames` is not a list is
// ignored.
//
// To everything downstream a host curve is a PV: the controller listens to it
// through the same service interface (`withHostCurves`), so persistence, the
// rolling reference, Δ, statistics, export and the X source work unchanged.
// The same interface opens the page's Hare connection, on the first name that
// is not a host curve; a page of host curves alone has none.
// Before its first frame a host curve reports disconnected, with no unit; the
// model words that as waiting for the host (model.ts).

import {
  DISCONNECTED_PV,
  type HareConnectionStatus,
  type PVData,
  type PVListener,
} from '@slaclab/canopy-client';
import { isEmbedded } from '../../embed/embedded';

/** The prefix that makes a curve name a host curve. */
export const HOST_CURVE_PREFIX = 'host:';
/** A host curve's id, the part after the prefix. */
export const HOST_CURVE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
/** The message a host posts its frames with. */
export const HOST_FRAMES_MESSAGE = 'canopy:waveform-frames';
/** The most elements one host frame may carry. */
export const MAX_HOST_FRAME_LENGTH = 1_000_000;
/** The most host curves the page keeps a frame of. */
export const MAX_HOST_CURVES = 32;
/** A unit longer than this is not a unit. */
export const MAX_HOST_UNIT_LENGTH = 32;

/** Whether `pv` names a host curve. */
export function isHostCurve(pv: string): boolean {
  return pv.startsWith(HOST_CURVE_PREFIX) && HOST_CURVE_ID.test(pv.slice(HOST_CURVE_PREFIX.length));
}

/** One frame of one host curve, validated. */
export interface HostFrame {
  id: string;
  values: number[];
  /** The curve's unit; absent leaves the unit as it was. */
  unit?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `values` as a plain number list, or null when it is not one within the length limit. */
function numberList(values: unknown): number[] | null {
  if (Array.isArray(values)) {
    if (values.length > MAX_HOST_FRAME_LENGTH) return null;
    return values.every((v) => typeof v === 'number') ? (values as number[]) : null;
  }
  if (
    ArrayBuffer.isView(values) &&
    !(values instanceof DataView) &&
    !(values instanceof BigInt64Array) &&
    !(values instanceof BigUint64Array)
  ) {
    const typed = values as unknown as ArrayLike<number>;
    return typed.length > MAX_HOST_FRAME_LENGTH ? null : Array.from(typed);
  }
  return null;
}

/**
 * The frames of a message's data: null when the data is not a
 * `canopy:waveform-frames` message, else its valid entries (the others are
 * dropped). Pure.
 */
export function parseHostFrames(data: unknown): HostFrame[] | null {
  if (!isRecord(data) || data.type !== HOST_FRAMES_MESSAGE || !Array.isArray(data.frames)) {
    return null;
  }
  const out: HostFrame[] = [];
  for (const entry of data.frames as unknown[]) {
    if (!isRecord(entry)) continue;
    const { id, unit } = entry;
    if (typeof id !== 'string' || !HOST_CURVE_ID.test(id)) continue;
    const values = numberList(entry.values);
    if (values === null) continue;
    const frame: HostFrame = { id, values };
    if (typeof unit === 'string' && unit.length <= MAX_HOST_UNIT_LENGTH) frame.unit = unit;
    out.push(frame);
  }
  return out;
}

/** What a host curve reports before its first frame: a disconnected waveform. */
const WAITING: PVData = { ...DISCONNECTED_PV, value: [], valueKind: 'waveform' };

/**
 * The page's host curves: the latest frame and unit of each, and the
 * listeners of each. It has the PV service's two methods the tool uses, keyed
 * by the full curve name (`host:<id>`).
 */
export class HostCurveSource {
  private readonly listeners = new Map<string, Set<PVListener>>();
  private readonly latest = new Map<string, PVData>();
  private readonly units = new Map<string, string>();
  private readonly now: () => number;
  private refusedNew = false;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** Listen to a host curve; the listener gets its latest frame, or the waiting report, at once. */
  subscribe(pvName: string, listener: PVListener): () => void {
    let set = this.listeners.get(pvName);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(pvName, set);
    }
    set.add(listener);
    listener(this.latest.get(pvName) ?? WAITING);
    return () => {
      const subs = this.listeners.get(pvName);
      if (subs === undefined) return;
      subs.delete(listener);
      if (subs.size === 0) this.listeners.delete(pvName);
    };
  }

  /** A host curve always has metadata: its unit, or none. */
  getMeta(pvName: string): { units: string | null } {
    return { units: this.units.get(pvName) ?? null };
  }

  /** Take the host's frames: keep each as its curve's latest and tell the curve's listeners. */
  accept(frames: readonly HostFrame[]): void {
    for (const frame of frames) {
      const pv = `${HOST_CURVE_PREFIX}${frame.id}`;
      if (!this.latest.has(pv) && this.latest.size >= MAX_HOST_CURVES) {
        if (!this.refusedNew) {
          this.refusedNew = true;
          console.warn(
            `Waveform keeps frames of at most ${MAX_HOST_CURVES} host curves; ignoring "${pv}" and any further new one.`
          );
        }
        continue;
      }
      if (frame.unit !== undefined) this.units.set(pv, frame.unit);
      const data: PVData = {
        ...DISCONNECTED_PV,
        value: frame.values,
        displayValue: '',
        severity: 0,
        connected: true,
        timestamp: this.now(),
        units: this.units.get(pv) ?? '',
        valueKind: 'waveform',
      };
      this.latest.set(pv, data);
      const subs = this.listeners.get(pv);
      if (subs !== undefined) for (const listener of [...subs]) listener(data);
    }
  }
}

/** The part of the page's Hare service the Waveform root uses. */
interface HareLike {
  subscribe(pvName: string, listener: PVListener): () => void;
  getMeta(pvName: string): { units: string | null } | undefined;
  readonly status: HareConnectionStatus;
}

/** The page's Hare service before it is connected. */
interface LazyHare extends HareLike {
  connect(): void;
}

/**
 * `hare` with the host curves in front: a `host:<id>` name is served by
 * `source` and never reaches Hare; every other name goes to Hare unchanged.
 *
 * `hare` is handed over unconnected, and is connected when the first name
 * that is not a host curve is listened to: a curve, a reference or an X
 * source in the state, or a name typed into an add row. A page whose curves
 * all come from the host therefore opens no connection, and its status stays
 * `idle`. Once opened the connection is kept.
 */
export function withHostCurves(hare: LazyHare, source: HostCurveSource): HareLike {
  let connected = false;
  return {
    subscribe: (pvName, listener) => {
      if (isHostCurve(pvName)) return source.subscribe(pvName, listener);
      if (!connected) {
        connected = true;
        hare.connect();
      }
      return hare.subscribe(pvName, listener);
    },
    getMeta: (pvName) => (isHostCurve(pvName) ? source.getMeta(pvName) : hare.getMeta(pvName)),
    get status() {
      return hare.status;
    },
  };
}

/**
 * Hand the host's `canopy:waveform-frames` messages to `source`. A no-op when
 * the page is not embedded. Returns a function that removes the listener.
 */
export function installHostFrames(source: HostCurveSource, win: Window = window): () => void {
  if (!isEmbedded()) return () => {};
  const onMessage = (event: MessageEvent) => {
    if (event.source !== win.parent || event.origin !== win.location.origin) return;
    const frames = parseHostFrames(event.data);
    if (frames !== null && frames.length > 0) source.accept(frames);
  };
  win.addEventListener('message', onMessage);
  return () => win.removeEventListener('message', onMessage);
}
