// The Waveform model: a pure derivation from the state, a summary of each
// curve's ring and the PVs' metadata. It decides, per row, whether the curve
// is drawn and why not (status and chip), each curve's length, the two y axes'
// units and the axis each curve is on, the X axis, and the canvas state. It holds no frame data, so two
// derivations from equal inputs compare equal structurally (the Outline is
// re-rendered only when the model changes, not per frame).
//
// Rules:
//   - Two axes, one unit each: once every live and reference PV is settled,
//     the left axis's unit is the EGU of the first PV in state order — live
//     in order, then the PV reference — with a non-empty EGU, and the right
//     axis's unit is the first non-empty EGU after it that differs from it,
//     regardless of connection, length or visibility. Without a second unit
//     there is no right axis and the plot is the one-axis plot. A PV is
//     settled when its metadata is in or its own metadata window ended
//     without it (`metaExpired`: its timeout passed, or it reported
//     disconnected first), and then counts as having no unit; a late
//     metadata can still set a unit. While a PV is in its window its row says
//     "waiting for metadata"; once the window ended with nothing reported it
//     is an error, "no metadata".
//   - Each curve is on the axis of its unit (`axis`: 'y' left, 'y2' right);
//     a curve with no unit is on the left axis. A PV of a third non-empty unit
//     is kept in its section, not drawn, with the "Open a new Waveform tab
//     (+)" message naming both axes' units. Being a pure function of the
//     state, the units are re-evaluated on every section change (a refused
//     curve is admitted when a unit goes away) and never depend on the order
//     frames arrived in. The X source has no part in them. While undecided
//     nothing is drawn.
//   - A snapshot or rolling reference entry belongs to its curve and is on
//     that curve's axis; a PV reference is on the axis of its own unit.
//   - While Δ is on and the reference has no frame, no live curve is
//     drawn; the canvas and the Reference chip say what Δ waits for.
//   - In Δ against a snapshot each curve subtracts its own entry; an entry
//     counts only when the curve's ring was not reset after `snapshot.time`,
//     else the curve is not drawn and carries "not in snapshot".
//   - Live vs reference: in Δ a curve of another length than its
//     reference frame is drawn as it is, not subtracted, and carries
//     "length mismatch"; in Δ against a PV reference, a curve whose unit differs from the reference's
//     (both non-empty) is not drawn and carries "unit mismatch", since the
//     difference of two quantities has no axis.
//   - One usability rule for the X source: a live curve is a candidate when
//     it would be drawn: connected, non-empty and unit-accepted.
//     The X source is usable when connected, non-empty, numeric and the length
//     of at least one candidate. Unusable → every curve on index, the axis
//     reads "Element" and the X row's chip names the reason; usable → a curve
//     of another length is hidden with the length-mismatch chip.
//   - The canvas message, in order: no live PV → "Add a waveform PV"; Δ waiting for a
//     reference frame; frames but nothing drawable → "No curve can be
//     drawn — see the Waveforms list" with counts; else, with nothing drawn
//     yet or the unit undecided, "waiting for data". A recorded curve that is
//     drawn makes the canvas ready.
//   - Recorded curves (`recorded`, of a view opened from a record) are on the
//     axis of their unit too. Their units come first, each on the side it had
//     when it was recorded, so a live curve added later never moves them; the
//     live units take what is left, and one that finds no axis is refused.
//   - The X axis is the X source of the recorded curves while no live curve is
//     drawn and the X item is still that PV. A curve recorded along a PV is
//     drawn at its elements on an element axis; on the axis of another PV a
//     recorded curve is not drawn, and the notice says so.
//   - A snapshot from a record can lack elements. In Δ its curve is drawn at
//     the elements it holds, and carries their number.

import type { RowStatus } from '../../workbench/types';
import type { RecordedCurve, RecordedSnapshot, RecordedView } from '../../record/recordedCurves';
import { ringCapacity } from './frames';
import { isHostCurve } from './hostCurves';
import {
  WAVEFORM_AXIS2_ID,
  WAVEFORM_AXIS_ID,
  type WaveformAxisId,
  type WaveformState,
} from './query';
import type { WaveformLook } from './record/build';

/**
 * Structural equality over plain data (the model holds no typed arrays): the
 * compare behind "two derivations from equal inputs compare equal".
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(b, k)) return false;
    if (!sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) {
      return false;
    }
  }
  return true;
}

/** What the model needs of one curve's ring (and its listener). */
export interface WaveformRingSummary {
  /** The PV's listener reports it connected. */
  connected: boolean;
  /**
   * Element count of the latest frame held; null when the ring holds none.
   * A PV reference keeps its last frame while disconnected.
   */
  length: number | null;
  /** The ring's last reset (FrameRing.resetEpoch), ms. */
  resetEpoch: number;
  /** Arrival of the latest frame, ms; null when none. */
  arrival: number | null;
  /**
   * The value kind is numeric; absent = numeric. False (a string waveform)
   * refuses the PV in every role: live, PV reference and X source.
   */
  numeric?: boolean;
  /**
   * Live curves only: the frames the ring keeps when the memory budget holds
   * it below max(persistence, average); absent when it keeps what was asked.
   */
  historyLimit?: number;
}

/** A PV's metadata once it arrived; absent while it has not. */
export interface WaveformPvMeta {
  /** Engineering units; '' when the PV has none. */
  egu: string;
}

export type WaveformMetaMap = Readonly<Record<string, WaveformPvMeta | undefined>>;

export interface WaveformModelInput {
  state: WaveformState;
  /** By PV: live, PV reference and X source. */
  rings: Readonly<Record<string, WaveformRingSummary | undefined>>;
  meta: WaveformMetaMap;
  /** Every PV's metadata window passed: decide the unit with what arrived. */
  metaTimedOut: boolean;
  /** By PV: its own metadata window ended without metadata (timed out, or reported disconnected). */
  metaExpired?: Readonly<Record<string, boolean | undefined>>;
  /** Per live PV, the frames its rolling window keeps; absent = none. */
  rolling?: Readonly<Record<string, number | undefined>>;
  /**
   * What the view has from a record. Keep the object: its curves are compared
   * by identity. A snapshot of it in `state.reference` has its full number of
   * elements, NaN where the record holds none.
   */
  recorded?: RecordedView;
}

export interface WaveformLiveRow {
  pv: string;
  status: RowStatus;
  /** Short text for the row's L0 status slot; null when nothing to say. */
  chip: string | null;
  /** The full reason (refusal or mismatch), for Properties and the tooltip. */
  message?: string;
  /** Latest frame length; null without a frame. */
  length: number | null;
  egu: string;
  /** The y axis the curve is on: its unit's, the left one without a unit (or when refused). */
  axis: WaveformAxisId;
  hidden: boolean;
  /** Drawn on the canvas. */
  drawable: boolean;
  /** The frames the memory budget lets the curve keep, when below what was asked. */
  historyLimit?: number;
  /** Set in Δ when the reference has another length: the curve is drawn as it is. */
  unsubtracted?: true;
  /**
   * The elements its snapshot holds, ascending, when it came from a record
   * without the others: the difference, the snapshot's line and its band are
   * drawn at these alone.
   */
  elements?: readonly number[];
}

/** A curve from a record. */
export interface WaveformRecordedRow {
  curve: RecordedCurve;
  /** The y axis of its unit. */
  axis: WaveformAxisId;
  /** The column that places it on the X axis; null when it is not drawn. */
  at: 'x' | 'i' | null;
  /** Why a curve with data is not drawn. */
  message?: string;
}

export interface WaveformReferenceRow {
  kind: 'pv' | 'snapshot' | 'rolling';
  /** The reference PV; null for a snapshot or a rolling reference. */
  pv: string | null;
  status: RowStatus;
  chip: string | null;
  message?: string;
  /** PV reference: its frame length; snapshot: null (one entry per curve). */
  length: number | null;
  /** PV reference: the y axis of its unit; a snapshot or rolling entry is on its curve's. */
  axis: WaveformAxisId;
  hidden: boolean;
  drawable: boolean;
  /** Snapshot: when it was taken (ms) and how many curves it holds. */
  time?: number;
  curves?: number;
  /** Rolling: the window (s); a snapshot frozen from one: the window it came from. */
  seconds?: number;
  /** The reference has a per-element σ (rolling, or a snapshot frozen from one): the band and `s` exist. */
  spread?: boolean;
}

export interface WaveformXRow {
  pv: string;
  status: RowStatus;
  chip: string | null;
  length: number | null;
  egu: string;
  usable: boolean;
}

export interface WaveformXAxis {
  mode: 'index' | 'source';
  /** The X axis title: Label, else the X source's EGU, else "Element". */
  label: string;
  /** The X source's length when the axis uses it. */
  length: number | null;
  /** Set when the axis is the X source of the recorded curves, without a live frame of it. */
  recorded?: true;
}

export type WaveformCanvasState =
  | { kind: 'add'; message: string }
  | { kind: 'delta-waiting'; message: string }
  | {
      kind: 'none-drawable';
      message: string;
      counts: { live: number; hidden: number; refused: number };
    }
  | { kind: 'waiting'; message: string }
  | { kind: 'recorded-empty'; message: string }
  | { kind: 'ready' };

export interface WaveformModel {
  /**
   * The left axis unit; null while undecided, when no PV has an EGU, or when
   * the recorded curves use the right axis alone.
   */
  unit: string | null;
  /**
   * The right axis unit, the second distinct EGU; null while undecided or
   * with fewer than two units. Non-null exactly when the plot has a right axis.
   */
  unit2: string | null;
  unitDecided: boolean;
  live: WaveformLiveRow[];
  /** The curves of a view opened from a record, in its order; absent without any. */
  recorded?: WaveformRecordedRow[];
  reference: WaveformReferenceRow | null;
  x: WaveformXRow | null;
  xAxis: WaveformXAxis;
  delta: { on: boolean; waiting: string | null };
  canvas: WaveformCanvasState;
}

export const ELEMENT_LABEL = 'Element';
export const CANVAS_ADD = 'Add a waveform PV';
export const CANVAS_NONE_DRAWABLE = 'No curve can be drawn — see the Waveforms list';
export const CANVAS_WAITING = 'waiting for data';
export const CANVAS_RECORDED_EMPTY = 'No recorded curve has data';
export const NOT_IN_SNAPSHOT = 'not in snapshot — take a new snapshot';
export const ROLLING_COLLECTING = 'collecting';
export const LENGTH_MISMATCH = 'length mismatch';
/** In Δ against a PV reference: the curve's unit is not the reference's. */
export const UNIT_MISMATCH = 'unit mismatch';
/** A PV in its metadata window: the axis unit waits for it. */
export const META_WAITING = 'waiting for metadata';
/** A host curve without a frame yet: the host has not posted one. */
export const HOST_WAITING = 'waiting for the host';

/**
 * How a curve without a connection reads before its first frame: a PV is
 * disconnected, an error; a host curve is waiting for the host's first frame.
 */
function unconnected(pv: string): { status: RowStatus; chip: string } {
  return isHostCurve(pv)
    ? { status: 'pending', chip: HOST_WAITING }
    : { status: 'error', chip: 'disconnected' };
}
/** A PV whose metadata window ended with nothing reported. */
export const META_MISSING = 'no metadata';

/** A string waveform: its frames are all NaN, so it is never drawn. */
export const STRING_WAVEFORM = "string waveform — can't be plotted";

export function stringWaveformMessage(pv: string): string {
  return `${pv} holds strings; string waveforms can't be plotted.`;
}

export function historyLimitChip(frames: number): string {
  return `history limited to ${frames} frames`;
}

export function historyLimitMessage(length: number, frames: number, asked: number): string {
  return (
    `${length} elements per frame: Average and Persistence use ${frames} of ${asked} ` +
    'frames, to keep the history within the memory budget.'
  );
}

/** The health line's note on trimmed histories; null when no drawn curve is trimmed. */
export function historyLimitNotice(model: WaveformModel): string | null {
  const rows = model.live.filter((r) => r.drawable && r.historyLimit !== undefined);
  if (rows.length === 0) return null;
  const frames = Math.min(...rows.map((r) => r.historyLimit!));
  return `history limited to ${frames} frames for ${rows.map((r) => r.pv).join(', ')}`;
}

/** The chip of a curve drawn at the elements its snapshot holds. */
export function snapshotElementsChip(held: number, length: number): string {
  return `${held} of ${length} elements`;
}

/** What the health line says about the curves; null for nothing. */
export function waveformNotice(model: WaveformModel): string | null {
  const parts = [
    historyLimitNotice(model),
    ...model.live
      .filter((r) => r.drawable && (r.unsubtracted || (model.delta.on && r.elements !== undefined)))
      .map((r) => `${r.pv}: ${r.message}`),
    ...(model.recorded ?? []).map((r) => r.message ?? null),
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}

export function metaMissingMessage(pv: string): string {
  return `${pv} sent no metadata or data: check the name, or whether its IOC is up.`;
}

function unitConflict(name: string, units: string, axes: readonly (string | null)[]): string {
  const where = axes.length === 1 ? `the axis is ${axes[0]}` : `the axes are ${axes.join(' and ')}`;
  return `${name} is in ${units}; ${where}.`;
}

/** Why a curve of a unit no axis has is refused: `axes` are the axes' units, left first. */
export function unitMessage(pv: string, units: string, axes: readonly (string | null)[]): string {
  return `${unitConflict(pv, units, axes)} Open a new Waveform tab (+) for it.`;
}

export function unitMismatchMessage(
  pv: string,
  units: string,
  ref: string,
  refUnits: string
): string {
  return `${pv} is in ${units}; the reference ${ref} is in ${refUnits}.`;
}

export function deltaWaitingMessage(ref: string): string {
  return `Δ needs a reference frame — waiting for ${ref}`;
}

/** HH:MM:SS in local time. */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function refPv(state: WaveformState): string | null {
  return state.reference?.kind === 'pv' ? state.reference.pv : null;
}

/** The most y axes a Waveform plot has: left and right. */
export const MAX_AXES = 2;

const lookOf = (curve: RecordedCurve) => curve.look as Partial<WaveformLook>;

/**
 * The axes' units, left first: MAX_AXES distinct non-empty ones at most. The
 * recorded curves come first, each unit on the side it was recorded on, or on
 * the other when that is taken; null stands for a left axis no unit took. Then
 * the EGUs of the live PVs and of the PV reference, in that order, once they
 * are decided.
 */
export function axisUnitsOf(
  state: WaveformState,
  meta: WaveformMetaMap,
  timedOut = false,
  expired: Readonly<Record<string, boolean | undefined>> = {},
  recorded: readonly RecordedCurve[] = []
): { decided: boolean; units: (string | null)[] } {
  const ref = refPv(state);
  const order = ref === null ? state.pvs : [...state.pvs, ref];
  const decided = timedOut || order.every((pv) => meta[pv] !== undefined || expired[pv] === true);
  const sides: (string | null)[] = Array.from({ length: MAX_AXES }, () => null);
  const take = (units: string | null | undefined, side: number) => {
    if (units && side >= 0 && !sides.includes(units)) sides[side] ??= units;
  };
  for (const curve of recorded) {
    take(curve.units, lookOf(curve).axis === WAVEFORM_AXIS2_ID ? 1 : 0);
  }
  for (const curve of recorded) take(curve.units, sides.indexOf(null));
  if (decided) for (const pv of order) take(meta[pv]?.egu, sides.indexOf(null));
  return { decided, units: sides.slice(0, sides.findLastIndex((u) => u !== null) + 1) };
}

/** The axis a curve of `egu` is on, or null when it has a unit no axis has. */
function axisOfUnit(egu: string, units: readonly (string | null)[]): WaveformAxisId | null {
  if (egu === '' || units.length === 0 || egu === units[0]) return WAVEFORM_AXIS_ID;
  if (egu === units[1]) return WAVEFORM_AXIS2_ID;
  return null;
}

/** The snapshot of `pv` that the record holds, when the view's snapshot, of `time`, is that one. */
function snapshotFromRecord(
  recorded: RecordedView | undefined,
  pv: string,
  time: number
): RecordedSnapshot | undefined {
  return recorded?.snapshots.find(({ channel, reference }) => {
    const at = reference.time !== null && 'at' in reference.time ? reference.time.at : '';
    return channel === pv && Date.parse(at) === time;
  });
}

/** What a recorded curve was drawn along: `index` or `src:<pv>`. */
const recordedXSource = (curve: RecordedCurve): string => lookOf(curve).x?.source ?? 'index';

/** `along` is what the X axis shows: `index` or `src:<pv>`. */
function recordedRow(
  curve: RecordedCurve,
  units: readonly (string | null)[],
  along: string,
  delta: boolean
): WaveformRecordedRow {
  const { label, columns, role } = curve;
  const axis = axisOfUnit(curve.units ?? '', units);
  const row = { curve, axis: axis ?? WAVEFORM_AXIS_ID, at: null };
  // The line of a reference is not drawn in Δ, as beside live curves.
  if (columns === null || (delta && role === 'reference')) return row;
  if (axis === null) return { ...row, message: unitConflict(label, curve.units ?? '', units) };
  const from = recordedXSource(curve);
  if (from === along && columns.x !== undefined) return { ...row, at: 'x' };
  if ((from === along || along === 'index') && columns.i !== undefined) return { ...row, at: 'i' };
  const name = (source: string) =>
    source === 'index' ? 'the element index' : source.replace(/^src:/, '');
  return {
    ...row,
    message: `${label} was recorded along ${name(from)}, not ${name(along)}: not drawn`,
  };
}

export function deriveWaveformModel(input: WaveformModelInput): WaveformModel {
  const { state, rings, meta } = input;
  const expired = input.metaExpired ?? {};
  const fromRecord = input.recorded?.curves ?? [];
  const { decided, units } = axisUnitsOf(state, meta, input.metaTimedOut, expired, fromRecord);
  const unit = units[0] ?? null;
  const egu = (pv: string) => meta[pv]?.egu ?? '';
  // Refused only once decided: until then every curve waits.
  const axisOf = (pv: string): WaveformAxisId | null =>
    decided ? axisOfUnit(egu(pv), units) : WAVEFORM_AXIS_ID;
  // A PV with no metadata and no report: in its window, or its window ended.
  const metaGate = (pv: string): 'waiting' | 'missing' | null => {
    if (meta[pv] !== undefined || rings[pv] !== undefined) return null;
    return input.metaTimedOut || expired[pv] === true ? 'missing' : 'waiting';
  };
  const ref = state.reference;
  const delta = state.delta && ref !== null;

  // ── Reference ──────────────────────────────────────────────────────────
  let reference: WaveformReferenceRow | null = null;
  let refLength: number | null = null; // PV reference frame length, when usable
  let deltaWaiting: string | null = null;
  if (ref?.kind === 'pv') {
    const summary = rings[ref.pv];
    const hidden = state.hidden[ref.pv] === true;
    const refAxis = axisOf(ref.pv);
    const unitRefused = refAxis === null;
    const length = summary?.length ?? null;
    const strings = summary?.numeric === false;
    const hasFrame = !unitRefused && !strings && length !== null;
    if (hasFrame) refLength = length;
    let status: RowStatus = 'ok';
    let chip: string | null = null;
    let message: string | undefined;
    if (unitRefused) {
      status = 'refused';
      message = unitMessage(ref.pv, egu(ref.pv), units);
    } else if (strings) {
      status = 'error';
      chip = STRING_WAVEFORM;
      message = stringWaveformMessage(ref.pv);
    } else if (length === null) {
      if (summary !== undefined && !summary.connected) ({ status, chip } = unconnected(ref.pv));
      else status = 'pending';
      // A hidden reference has no listener: its window says nothing about it.
      const gate = hidden ? null : metaGate(ref.pv);
      if (gate === 'waiting') chip = META_WAITING;
      else if (gate === 'missing') {
        status = 'error';
        chip = META_MISSING;
        message = metaMissingMessage(ref.pv);
      }
    } else if (summary !== undefined && !summary.connected) {
      status = 'stale';
      chip =
        summary.arrival === null
          ? 'disconnected'
          : `disconnected, holding frame from ${clockTime(summary.arrival)}`;
    }
    if (delta && !hasFrame) {
      deltaWaiting = deltaWaitingMessage(ref.pv);
      if (!unitRefused && !strings) {
        status = 'pending';
        chip = deltaWaiting;
      }
    }
    reference = {
      kind: 'pv',
      pv: ref.pv,
      status,
      chip,
      ...(message !== undefined ? { message } : {}),
      length,
      axis: refAxis ?? WAVEFORM_AXIS_ID,
      hidden,
      drawable: hasFrame && decided && !hidden && !delta,
    };
  } else if (ref?.kind === 'snapshot') {
    reference = {
      kind: 'snapshot',
      pv: null,
      status: 'ok',
      chip: null,
      length: null,
      axis: WAVEFORM_AXIS_ID,
      hidden: false,
      drawable: !delta,
      time: ref.time,
      curves: Object.keys(ref.frames).length,
      ...(ref.rolling !== undefined ? { seconds: ref.rolling } : {}),
      spread: ref.spread !== undefined,
    };
  } else if (ref?.kind === 'rolling') {
    // Collecting until some curve's window holds two frames (a σ exists).
    const kept = state.pvs.map((pv) => input.rolling?.[pv] ?? 0);
    const collecting = !kept.some((n) => n >= 2);
    reference = {
      kind: 'rolling',
      pv: null,
      status: collecting ? 'pending' : 'ok',
      chip: collecting ? ROLLING_COLLECTING : null,
      length: null,
      axis: WAVEFORM_AXIS_ID,
      hidden: false,
      drawable: !delta,
      curves: kept.filter((n) => n >= 1).length,
      seconds: ref.seconds,
      spread: true,
    };
  }

  // ── Live, before the X source ────────────────────────────────────────────
  // Live curves compared against the PV reference's frame, and how many matched.
  let refCompared = 0;
  let refMatched = 0;
  const live: WaveformLiveRow[] = state.pvs.map((pv) => {
    const summary = rings[pv];
    const length = summary?.length ?? null;
    const axis = axisOf(pv);
    const row: WaveformLiveRow = {
      pv,
      status: 'ok',
      chip: null,
      length,
      egu: egu(pv),
      axis: axis ?? WAVEFORM_AXIS_ID,
      hidden: state.hidden[pv] === true,
      drawable: false,
    };
    if (axis === null) {
      row.status = 'refused';
      row.message = unitMessage(pv, row.egu, units);
      return row;
    }
    const returned =
      ref?.kind === 'snapshot' ? snapshotFromRecord(input.recorded, pv, ref.time) : undefined;
    if (returned !== undefined && returned.i.length < (returned.reference.length ?? 0)) {
      row.elements = returned.i;
    }
    if (row.hidden) return row;
    const gate = metaGate(pv);
    if (gate === 'missing') {
      row.status = 'error';
      row.chip = META_MISSING;
      row.message = metaMissingMessage(pv);
      return row;
    }
    if (!decided || summary === undefined) {
      row.status = 'pending';
      if (gate === 'waiting') row.chip = META_WAITING;
      return row;
    }
    if (!summary.connected) {
      Object.assign(row, unconnected(pv));
      return row;
    }
    if (summary.numeric === false) {
      row.status = 'error';
      row.chip = STRING_WAVEFORM;
      row.message = stringWaveformMessage(pv);
      return row;
    }
    if (length === null) {
      row.status = 'pending';
      return row;
    }
    if (length === 0) {
      row.chip = 'empty';
      return row;
    }
    if (delta) {
      if (deltaWaiting !== null) return row;
      let against: { length: number; what: string } | null = null;
      if (ref?.kind === 'snapshot') {
        const entry = Object.prototype.hasOwnProperty.call(ref.frames, pv)
          ? ref.frames[pv]
          : undefined;
        // A snapshot from a record is older than the ring.
        if (entry === undefined || (returned === undefined && summary.resetEpoch > ref.time)) {
          row.status = 'stale';
          row.chip = NOT_IN_SNAPSHOT;
          return row;
        }
        against = { length: entry.length, what: 'snapshot' };
      } else if (ref?.kind === 'rolling') {
        // The window follows the ring, so it holds a frame of this length as
        // soon as the ring does: Δ against it never waits or mismatches.
        if ((input.rolling?.[pv] ?? 0) === 0) {
          row.status = 'pending';
          row.chip = ROLLING_COLLECTING;
          return row;
        }
      } else if (ref?.kind === 'pv' && refLength !== null) {
        const refEgu = egu(ref.pv);
        if (row.egu !== '' && refEgu !== '' && row.egu !== refEgu) {
          row.status = 'error';
          row.chip = UNIT_MISMATCH;
          row.message = unitMismatchMessage(pv, row.egu, ref.pv, refEgu);
          return row;
        }
        against = { length: refLength, what: 'reference' };
        refCompared++;
        if (refLength === length) refMatched++;
      }
      if (against !== null && against.length !== length) {
        row.status = 'error';
        row.chip = LENGTH_MISMATCH;
        row.message = `${length} elements; ${against.what} has ${against.length}. Drawn as it is, not subtracted`;
        row.unsubtracted = true;
      } else if (row.elements !== undefined) {
        const held = row.elements.length;
        row.chip = snapshotElementsChip(held, length);
        row.message = `The snapshot holds ${held} of ${length} elements; the difference is drawn at these`;
      }
    }
    row.drawable = true;
    if (summary.historyLimit !== undefined) {
      const asked = ringCapacity(state.persist, state.avg);
      row.historyLimit = summary.historyLimit;
      row.chip ??= historyLimitChip(summary.historyLimit);
      row.message ??= historyLimitMessage(length, summary.historyLimit, asked);
    }
    return row;
  });

  // The reference is the odd one out when it matches no live curve it is
  // subtracted from.
  if (reference?.kind === 'pv' && refCompared > 0 && refMatched === 0) {
    reference.status = 'error';
    reference.chip = LENGTH_MISMATCH;
  }

  // ── X source ──────────────────────────────────────────────────────
  let x: WaveformXRow | null = null;
  let xAxis: WaveformXAxis = { mode: 'index', label: ELEMENT_LABEL, length: null };
  if (state.xs !== '') {
    const summary = rings[state.xs];
    const length = summary?.length ?? null;
    const candidates = new Set(live.filter((r) => r.drawable).map((r) => r.length));
    let chip: string | null = null;
    let status: RowStatus = 'error';
    if (summary === undefined || (summary.connected && length === null)) {
      chip = CANVAS_WAITING;
      status = 'pending';
    } else if (!summary.connected) ({ status, chip } = unconnected(state.xs));
    else if (length === 0) chip = 'empty';
    else if (summary.numeric === false) chip = 'not numeric';
    else if (!candidates.has(length)) chip = `length ${length} matches no curve`;
    const usable = chip === null;
    if (usable) status = 'ok';
    x = { pv: state.xs, status, chip, length, egu: egu(state.xs), usable };
    if (usable && state.xAxis === 'source') {
      xAxis = {
        mode: 'source',
        label: state.xLabel || x.egu || ELEMENT_LABEL,
        length,
      };
      for (const row of live) {
        if (row.drawable && row.length !== length) {
          row.drawable = false;
          row.status = 'error';
          row.chip = LENGTH_MISMATCH;
          row.message = `${row.length} elements; X axis PV has ${length}`;
        }
      }
    }
  }

  // ── Recorded curves ──────────────────────────────────────────────────────
  const source = `src:${state.xs}`;
  const first = fromRecord.find((c) => c.columns !== null && recordedXSource(c) === source);
  const alone = !live.some((r) => r.drawable) && !(reference?.kind === 'pv' && reference.drawable);
  if (alone && state.xAxis === 'source' && first !== undefined) {
    const label = state.xLabel || lookOf(first).x?.label || ELEMENT_LABEL;
    xAxis = { mode: 'source', label, length: null, recorded: true };
  }
  const along = xAxis.mode === 'source' ? source : 'index';
  const recorded = fromRecord.map((c) => recordedRow(c, units, along, delta));

  // ── Canvas ─────────────────────────────────────────────────────────
  let canvas: WaveformCanvasState;
  if (recorded.some((r) => r.at !== null)) canvas = { kind: 'ready' };
  else if (live.length === 0) {
    canvas =
      recorded.length > 0
        ? { kind: 'recorded-empty', message: CANVAS_RECORDED_EMPTY }
        : { kind: 'add', message: CANVAS_ADD };
  } else if (deltaWaiting !== null) canvas = { kind: 'delta-waiting', message: deltaWaiting };
  else if (live.some((r) => r.drawable)) canvas = { kind: 'ready' };
  else if (decided && live.some((r) => r.length !== null || r.hidden || r.status === 'refused')) {
    canvas = {
      kind: 'none-drawable',
      message: CANVAS_NONE_DRAWABLE,
      counts: {
        live: live.length,
        hidden: live.filter((r) => r.hidden).length,
        refused: live.filter((r) => r.status === 'refused').length,
      },
    };
  } else canvas = { kind: 'waiting', message: CANVAS_WAITING };

  return {
    unit,
    unit2: units[1] ?? null,
    unitDecided: decided,
    live,
    ...(recorded.length > 0 ? { recorded } : {}),
    reference,
    x,
    xAxis,
    delta: { on: delta, waiting: deltaWaiting },
    canvas,
  };
}
