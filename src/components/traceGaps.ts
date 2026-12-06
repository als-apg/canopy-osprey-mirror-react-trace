// Line data and gap markers for a Trace curve.
//
// Contract:
// - Line data is `[ms, value | null][]`; a `[t, null]` entry makes ECharts
//   break the line there, so an outage renders as a gap instead of a ramp.
// - INVALID samples (invalidGaps.ts) break the line the same way: the first
//   INVALID sample of a run becomes `[t, null]` and the rest of the run is left
//   out, so the next good sample starts a new segment.
// - Archive, by default: no spacing rule, as on main. An archived PV is often
//   recorded on change, so a long silence is a held value, not an outage; the
//   line breaks only at INVALID samples. (The Appliance's disconnect marker,
//   `cnxlostepsecs`, would be another, but Mole's samples do not carry it.)
// - Held value: an archive buffer's first point can be the archiver's last
//   sample before the window, held at the window start with its own time in
//   `heldFrom` (archiveStore). The value at a time is the last archived sample
//   at or before it, so the line is solid from the left edge to the first
//   sample in the window, and a window with no sample is the dashed
//   now-extension alone, across the whole plot. The held point is a point the
//   line starts from, never a sample at the window start: it draws no symbol
//   (`heldFrom()` tells the series builder), read-outs give its own time, and
//   the statistics leave it out.
// - Archive, opted in (`breakOnGaps`, never on a Step curve): for a recorder
//   that writes on a fixed grid, `[t_prev + 1 ms, null]` is inserted wherever
//   the spacing to the next sample exceeds
//   `max(30 s, 3 × median of the ≤ 11 spacings centred on it)` (upper middle
//   for an even count; the global median under 5 points, the 30 s floor alone
//   under 3). The min/max band goes through the same rules, so its nulls sit
//   at the same t as the mean's. Silence is a gap here, so the held value is
//   left out (line, band, samples and extension) when no sample follows it in
//   the window, or when the first one comes more than the threshold after the
//   held sample's own time: a window with no sample stays blank.
// - Live (Hare monitors): silence means "unchanged", so there is no spacing
//   rule. A null appears only at a recorded disconnect (`LiveEntry.breaks`).
// - Live resumes (`LiveEntry.resumes`): where the PV reported connected again
//   after a break. Never samples, so `traceLineData` (which statistics,
//   read-outs and snapping also read) leaves them out. Only the chart's line
//   and its extension add them (`withLiveResumes`), as a point the line
//   resumes from, until the first real sample after the break.
// - Archive behind live: an archive answer of one point that is the value held
//   at the window start for a PV that didn't change in it (raw: any one point;
//   binned: one at the window start) is left out when live has a sample at or
//   before it. Live has the value there, and the archive's
//   would otherwise step in at the left edge on every refetch.
// - Seam (opted in only): when the archive's covered window ends more than
//   the tail threshold after its last sample, live data that follows is
//   separated by `[t_last_archive + 1 ms, null]`.
// - The dashed now-extension anchors on the last non-null point. A live trace
//   with live samples draws it only while connected with no open break (a
//   resume closes one); one live has sent nothing for draws it from its
//   archive's last sample. An archive-only trace opted in to gap breaks
//   drops it when its covered window ends more than the tail threshold after
//   its last sample.
// - `traceSamples` is the same merge as plain samples, INVALID ones included
//   with their severity: the tooltip and the INVALID markers read it.

import { nsToMs } from '../api/time';
import type {
  ArchiveBandPoint,
  ArchivePlotPoint,
  ArchiveSeriesResult,
} from '../hooks/useArchiveSeries';
import type { FormulaSeriesResult } from '../hooks/useFormulaSeries';
import type { LiveResume, LiveSeriesResult } from '../hooks/useLiveSeries';
import type { PVTrace } from '../types';
import { isInvalid, type PlotSample } from './invalidGaps';
import type { WireAlarmSeverity } from '@slaclab/canopy-client';

export type LinePoint = [number, number | null];

export const GAP_FLOOR_MS = 30_000;
const GAP_FACTOR = 3;
const LOCAL_HALF_WINDOW = 5; // 5 + self + 5 = 11 spacings
const GLOBAL_BELOW_POINTS = 5;
const FLOOR_ONLY_BELOW_POINTS = 3;

function upperMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

/**
 * Gap threshold (ms) for each spacing `times[i] → times[i + 1]`.
 * Returns `times.length - 1` entries (none for fewer than two times).
 */
export function gapThresholds(times: readonly number[]): number[] {
  const n = times.length;
  if (n < 2) return [];
  const spacings = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) spacings[i] = times[i + 1] - times[i];
  if (n < FLOOR_ONLY_BELOW_POINTS) return spacings.map(() => GAP_FLOOR_MS);
  if (n < GLOBAL_BELOW_POINTS) {
    const thr = Math.max(GAP_FLOOR_MS, GAP_FACTOR * upperMedian(spacings));
    return spacings.map(() => thr);
  }
  const out = new Array<number>(spacings.length);
  for (let i = 0; i < spacings.length; i++) {
    const lo = Math.max(0, i - LOCAL_HALF_WINDOW);
    const hi = Math.min(spacings.length, i + LOCAL_HALF_WINDOW + 1);
    out[i] = Math.max(GAP_FLOOR_MS, GAP_FACTOR * upperMedian(spacings.slice(lo, hi)));
  }
  return out;
}

// Indices `i` whose spacing to `i + 1` is a gap.
function gapIndices(times: readonly number[]): Set<number> {
  const thresholds = gapThresholds(times);
  const out = new Set<number>();
  for (let i = 0; i < thresholds.length; i++) {
    if (times[i + 1] - times[i] > thresholds[i]) out.add(i);
  }
  return out;
}

interface Sampled {
  time: number;
  severity?: WireAlarmSeverity;
  heldFrom?: number;
}

// The line points made from a held value (a buffer's first point with
// `heldFrom`), with the time the value was sampled at.
const heldPoints = new WeakMap<LinePoint, number>();

/**
 * When the value of a held line point was sampled (ms, before the window);
 * undefined for every other point. A held point is the archive's value at the
 * window start, where the line starts from: not a sample taken there.
 */
export function heldFrom(p: LinePoint): number | undefined {
  return heldPoints.get(p);
}

// `points` as line data: INVALID runs break the line (one null at the run's
// first sample), and so does every index in `gaps` (a null 1 ms after it).
function toLineData<P extends Sampled>(
  points: readonly P[],
  y: (p: P) => number,
  gaps: ReadonlySet<number> = new Set()
): LinePoint[] {
  const out: LinePoint[] = [];
  let inInvalid = false;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (isInvalid(p)) {
      if (!inInvalid) out.push([p.time, null]);
      inInvalid = true;
    } else {
      const point: LinePoint = [p.time, y(p)];
      if (p.heldFrom !== undefined) heldPoints.set(point, p.heldFrom);
      out.push(point);
      inInvalid = false;
    }
    if (gaps.has(i)) out.push([p.time + 1, null]);
  }
  return out;
}

// A point's own time: where a held value was sampled, not where it is held.
const sampledAt = (p: Sampled): number => p.heldFrom ?? p.time;

// The buffers whose held value an opted-in curve leaves out, with what is left.
const unheldCache = new WeakMap<readonly Sampled[], readonly Sampled[]>();

// `points` as a curve opted in to gap breaks shows them: without the held
// value when silence follows it, that is, when no sample comes after it or the
// first one comes more than the gap threshold after the held sample's own
// time. The same array when it has no held value or keeps it.
function withoutSilentHold<P extends Sampled>(points: readonly P[]): readonly P[] {
  if (points[0]?.heldFrom === undefined) return points;
  let shown = unheldCache.get(points) as readonly P[] | undefined;
  if (!shown) {
    const silent = points.length < 2 || gapIndices(points.map(sampledAt)).has(0);
    shown = silent ? points.slice(1) : points;
    unheldCache.set(points, shown);
  }
  return shown;
}

function withArchiveGaps<P extends Sampled>(points: readonly P[], y: (p: P) => number) {
  const shown = withoutSilentHold(points);
  return toLineData(shown, y, gapIndices(shown.map(sampledAt)));
}

/**
 * Whether `trace`'s archive line breaks on sample spacing: only when opted in
 * (`breakOnGaps`) and never on a Step curve, whose samples hold their value
 * until the next one.
 */
export function breaksOnGaps(trace: PVTrace): boolean {
  return trace.breakOnGaps === true && trace.lineType !== 'step';
}

/** Archive points with `[t_prev + 1 ms, null]` at every outage. */
export function insertArchiveGaps(points: readonly [number, number][]): LinePoint[] {
  return withArchiveGaps(
    points.map(([time, value]) => ({ time, value })),
    (p) => p.value
  );
}

// Archive arrays are replaced (not mutated) on every fetch, so caching by
// array identity keeps the INVALID and gap scans off the per-frame render
// path. One cache per rule: with and without spacing gaps.
const meanCache = new WeakMap<readonly ArchivePlotPoint[], LinePoint[]>();
const heldMeanCache = new WeakMap<readonly ArchivePlotPoint[], LinePoint[]>();
type BandLines = { min: LinePoint[]; max: LinePoint[] };
const bandCache = new WeakMap<readonly ArchiveBandPoint[], BandLines>();
const heldBandCache = new WeakMap<readonly ArchiveBandPoint[], BandLines>();

function archiveLine(mean: readonly ArchivePlotPoint[], gaps: boolean): LinePoint[] {
  const cache = gaps ? meanCache : heldMeanCache;
  let cached = cache.get(mean);
  if (!cached) {
    cached = gaps ? withArchiveGaps(mean, (p) => p.value) : toLineData(mean, (p) => p.value);
    cache.set(mean, cached);
  }
  return cached;
}

/**
 * Stacked band series data: `min` as is and `max` as `max − min`, with nulls
 * at the same t in both (and in the mean, which shares the band's times).
 * `gaps`: whether spacing gaps break it (`breaksOnGaps` of its curve); INVALID
 * samples always do.
 */
export function bandLineData(band: readonly ArchiveBandPoint[], gaps = true): BandLines {
  const cache = gaps ? bandCache : heldBandCache;
  let cached = cache.get(band);
  if (!cached) {
    const line = gaps ? withArchiveGaps : toLineData;
    cached = {
      min: line(band, (p) => p.min),
      max: line(band, (p) => p.max - p.min),
    };
    cache.set(band, cached);
  }
  return cached;
}

// True when the archive's covered window ends more than the tail threshold
// after its last sample (the recorder stopped writing before the window end).
export function archiveTailStale(archive: ArchiveSeriesResult | undefined): boolean {
  if (!archive || archive.mean.length === 0 || archive.coverToNs === undefined) return false;
  const mean = archive.mean;
  // The threshold after the last sample is the last spacing's. The last 7
  // samples hold every spacing its window looks at (and all of them under 7
  // points), so the slice gives the same threshold.
  const tail = mean.slice(-(LOCAL_HALF_WINDOW + 2)).map(sampledAt);
  const threshold = gapThresholds(tail).at(-1) ?? GAP_FLOOR_MS;
  return nsToMs(archive.coverToNs) - mean[mean.length - 1].time > threshold;
}

function liveLine(live: LiveSeriesResult): LinePoint[] {
  const out: LinePoint[] = [];
  const breaks = live.breaks ?? [];
  let b = 0;
  let inInvalid = false;
  for (const p of live.points) {
    while (b < breaks.length && breaks[b] < p.time) out.push([breaks[b++], null]);
    if (isInvalid(p)) {
      if (!inInvalid) out.push([p.time, null]);
      inInvalid = true;
    } else {
      out.push([p.time, p.value]);
      inInvalid = false;
    }
  }
  while (b < breaks.length) out.push([breaks[b++], null]);
  return out;
}

// Resume points `withLiveResumes` made, so the series builder can draw them as
// non-sample points (no symbol) wherever a cut puts them.
const resumePoints = new WeakSet<LinePoint>();

/** Whether `p` is a resume point (`withLiveResumes`), not a sample. */
export function isResumePoint(p: LinePoint): boolean {
  return resumePoints.has(p);
}

// The drawn line per line array, with the resumes it was built from.
const resumedCache = new WeakMap<
  readonly LinePoint[],
  { resumes: readonly LiveResume[]; line: readonly LinePoint[] }
>();

/**
 * `data` (the trace's `traceLineData`) as the chart draws it: after each live
 * break the PV has resumed after, a resume point at the time it reported
 * connected again, with the value it reported, so the line and the extension
 * go on from there. None when the next entry after the break is at or before
 * that time: a real sample (or another marker) has taken over. Drawing only,
 * never a sample. Sorted, like `data`; the same array when nothing is added.
 */
export function withLiveResumes(
  trace: PVTrace,
  data: readonly LinePoint[],
  live: LiveSeriesResult | undefined
): readonly LinePoint[] {
  const resumes = trace.kind !== 'formula' && trace.useLive ? live?.resumes : undefined;
  if (!resumes || resumes.length === 0) return data;
  const cached = resumedCache.get(data);
  if (cached && cached.resumes === resumes) return cached.line;
  const byBreak = new Map(resumes.map((r) => [r.after, r]));
  let out: LinePoint[] | null = null;
  for (let i = 0; i < data.length; i++) {
    const p = data[i];
    out?.push(p);
    if (p[1] !== null) continue;
    const r = byBreak.get(p[0]);
    if (!r || r.time <= p[0]) continue;
    const next = data[i + 1];
    if (next && next[0] <= r.time) continue;
    if (!out) out = data.slice(0, i + 1);
    const point: LinePoint = [r.time, r.value];
    resumePoints.add(point);
    out.push(point);
  }
  const line = out ?? data;
  resumedCache.set(data, { resumes, line });
  return line;
}

// Whether live already has everything an archive answer holds: the answer is
// one point and live has a sample at or before it. A raw point is usually the
// value held at the window start for a PV that didn't change in the window
// (archiveStore's holdLastBefore); a binned one counts only when it is that
// held value (archiveStore's holdBinnedEdge, at the window start), not a bin.
// Each refetch puts it at the new window start, where it would stand in front
// of live's own value until the axis scrolls past it: a step at the left edge,
// and an autoscale jump, on every refresh whenever the two disagree.
function liveCoversArchive(archive: ArchiveSeriesResult, liveFirstMs: number): boolean {
  if (archive.mean.length !== 1 || liveFirstMs > archive.mean[0].time) return false;
  if (archive.mode !== 'binned') return true;
  return archive.coverFromNs !== undefined && archive.mean[0].time === nsToMs(archive.coverFromNs);
}

// The archive samples `trace` shows, or null when it shows none: the buffer,
// which for a curve opted in to gap breaks goes without a held value that
// silence follows (`withoutSilentHold`).
function shownArchive(
  trace: PVTrace,
  archive: ArchiveSeriesResult | undefined
): readonly ArchivePlotPoint[] | null {
  if (!trace.useArchive || !archive) return null;
  const mean = breaksOnGaps(trace) ? withoutSilentHold(archive.mean) : archive.mean;
  return mean.length > 0 ? mean : null;
}

export function traceLineData(
  trace: PVTrace,
  archive: ArchiveSeriesResult | undefined,
  live: LiveSeriesResult | undefined,
  formula: FormulaSeriesResult | undefined
): LinePoint[] {
  // Formula curves are evaluated server-side (the Formula Engine); their points are the only
  // source — no archive/live merge, no mock seed.
  if (trace.kind === 'formula') {
    return formula ? formula.points : [];
  }
  // Archive feeds the past, live the present; with both on, archive runs up to
  // its last sample and live takes over afterwards (de-duped at the seam).
  const gaps = breaksOnGaps(trace);
  // The archive's samples as this curve shows them: an opted-in curve leaves
  // a held value out when silence follows it, which can leave none.
  const mean = shownArchive(trace, archive);
  const archivePts = mean ? archiveLine(archive!.mean, gaps) : null;
  const livePts = trace.useLive && live && live.points.length > 0 ? liveLine(live) : null;

  if (archivePts && mean && livePts) {
    if (liveCoversArchive(archive!, live!.points[0].time)) return livePts;
    const seamMs = mean[mean.length - 1].time;
    let head = 0;
    while (head < livePts.length && livePts[head][0] <= seamMs) head++;
    const rest = livePts.slice(head);
    if (gaps && rest.length > 0 && rest[0][1] !== null && archiveTailStale(archive)) {
      return [...archivePts, [seamMs + 1, null], ...rest];
    }
    return archivePts.concat(rest);
  }
  if (archivePts) return archivePts;
  if (livePts) return livePts;
  // Live-capable trace with no live samples yet and no archive: render nothing
  // rather than the mock seed. Mock data stays for traces with neither toggle.
  if (trace.useLive || trace.useArchive) return [];
  return trace.data.map((p) => [p.time, p.value]);
}

/**
 * The curve's samples, INVALID ones included, merged the same way as
 * `traceLineData` (archive up to its last sample, then live). Sorted ascending
 * by time. Archive and live samples keep their severity.
 */
export function traceSamples(
  trace: PVTrace,
  archive: ArchiveSeriesResult | undefined,
  live: LiveSeriesResult | undefined,
  formula: FormulaSeriesResult | undefined
): readonly PlotSample[] {
  if (trace.kind === 'formula') {
    return formula ? formula.points.map(([time, value]) => ({ time, value })) : [];
  }
  const archivePts = shownArchive(trace, archive);
  const livePts = trace.useLive && live && live.points.length > 0 ? live.points : null;
  if (archivePts && livePts) {
    if (liveCoversArchive(archive!, livePts[0].time)) return livePts;
    const seamMs = archivePts[archivePts.length - 1].time;
    let head = 0;
    while (head < livePts.length && livePts[head].time <= seamMs) head++;
    return head === 0 ? archivePts.concat(livePts) : archivePts.concat(livePts.slice(head));
  }
  if (archivePts) return archivePts;
  if (livePts) return livePts;
  if (trace.useLive || trace.useArchive) return [];
  return trace.data;
}

/**
 * The point the dashed now-extension starts from, or undefined when none is
 * drawn: the last non-null point, provided no gap or INVALID run follows it, a
 * live trace with live samples is connected, and the tail of an archive-only
 * trace opted in to gap breaks is not stale. A Live-on trace without a live sample anchors as-is. The
 * chart passes the drawn line (`withLiveResumes`), so a live trace that
 * resumed after its last break anchors on the resume point.
 */
export function extensionAnchor(
  trace: PVTrace,
  data: readonly LinePoint[],
  archive: ArchiveSeriesResult | undefined,
  live: LiveSeriesResult | undefined
): [number, number] | undefined {
  const last = data.at(-1);
  if (!last || last[1] === null) return undefined; // open break or empty
  if (trace.kind !== 'formula') {
    if (trace.useLive && (live?.points.length ?? 0) > 0) {
      // Live has drawn: its connection decides. A Live-on curve live has
      // sent nothing for (connecting, archive-only PV, service down at load)
      // extends its archive line from the last sample, as main does.
      if (!live?.connected) return undefined;
    } else if (trace.useArchive && breaksOnGaps(trace) && archiveTailStale(archive)) {
      // Drawn from the archive alone (Live off, or nothing from live yet): an
      // opted-in curve drops it after a stale tail.
      return undefined;
    }
  }
  return [last[0], last[1]];
}

// Binary search for the sample nearest to `tMs`. Samples are sorted ascending
// by time (archive buffer, live buffer and mock generator all honor this).
export function nearestSample(data: readonly PlotSample[], tMs: number): PlotSample | undefined {
  if (data.length === 0) return undefined;
  let lo = 0;
  let hi = data.length - 1;
  if (tMs <= data[lo].time) return data[lo];
  if (tMs >= data[hi].time) return data[hi];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (data[mid].time <= tMs) lo = mid;
    else hi = mid;
  }
  return data[hi].time - tMs < tMs - data[lo].time ? data[hi] : data[lo];
}
