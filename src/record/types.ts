// The record of a tool view, version 1: what one view of a plotting tool
// showed at one moment. The host adds its own fields (`kind`, the tab's title,
// where the values came from, when) and holds the record to its schema; these
// types follow that schema field for field.

/** Where the values came from. */
export type ToolRecordValueSource = 'live' | 'mock' | 'fixture';

/** The host's backend badge at capture. */
export interface ToolRecordTarget {
  label: string | null;
  /** The last binding the host knew, also while the link is down. */
  binding: string | null;
}

export interface ToolRecordTool {
  id: 'waveform' | 'trace' | 'correlation';
  /** The title of the tool's tab, from the host. */
  title: string;
  /** The version of `settings`, counted by the tool. */
  settingsVersion: number;
  /** The tool's whole state, in the tool's own form. */
  settings: Record<string, unknown>;
}

/** A channel in one role; a channel in two roles is listed twice. */
export interface ToolRecordChannel {
  name: string;
  role: 'curve' | 'input' | 'reference' | 'axis' | 'trigger';
  /** `null` when not known. */
  connected: boolean | null;
  /** `null` when not known. */
  units: string | null;
}

/** What data covers, ISO 8601 UTC: one instant, or a period. */
export type ToolRecordTime = { at: string } | { from: string; to: string };

/** The record a curve or a reference was first logged in; copied unchanged when logged again. */
export interface ToolRecordProvenance {
  /** The source id of that record, `<n>-<entry id>`. */
  source: string;
  target: ToolRecordTarget | null;
  valueSource: ToolRecordValueSource;
  capturedAt: string;
}

/** What a curve is compared with. What does not apply is `null`. */
export interface ToolRecordReference {
  kind: 'channel' | 'rolling' | 'snapshot';
  /** The channel of a `channel` reference. */
  channel: string | null;
  /** The averaging time of a rolling mean, or of a snapshot taken from one. */
  seconds: number | null;
  /** `null` without data. */
  time: ToolRecordTime | null;
  /** The reference's full number of elements, however many are kept. */
  length: number | null;
  /** `null` for a reference measured in this view. */
  recorded: ToolRecordProvenance | null;
}

/** A gap counts as a point. A recorded curve keeps `source` and `drawn` of its first capture. */
export interface ToolRecordCounts {
  /** Points at the source; `null` when the tool does not know. */
  source: number | null;
  /** Points handed to the chart inside the shown window. */
  drawn: number;
  /** Points in this record: the length of the curve's columns. */
  kept: number;
}

/** A column id for each use; at least one of `i`, `x` and `t` is there. */
export interface ToolRecordCurveData {
  /** The array element the value was taken from. */
  i?: string;
  /** The position as drawn; left out when it is `i`. */
  x?: string;
  /** Milliseconds since 1970 UTC. */
  t?: string;
  /** The value as drawn. */
  y: string;
  /** The reference at element `i`. */
  ref?: string;
  /** The spread of the reference at element `i`. */
  sigma?: string;
  /** The edges of the curve's band; both or neither. */
  lo?: string;
  hi?: string;
}

export interface ToolRecordCurve {
  /** Unique in the record. */
  id: string;
  /** The plot it is drawn in, counted from 0. */
  plot: number;
  /**
   * `trail` is an older frame of a curve, `held` a frozen shot, `reference` a
   * reference drawn as a line of its own.
   */
  role: 'curve' | 'trail' | 'held' | 'reference';
  /** The curve a trail, shot or reference belongs to. Always `null` for a curve, never for a trail. */
  parent: string | null;
  /** The name the view shows. */
  label: string;
  /** `null` for a formula curve, which has `expression` and `inputs`. */
  channel: string | null;
  /** The channel a correlation curve was taken against. */
  xChannel: { name: string; units: string | null } | null;
  expression: string | null;
  /** Channels by their name in the expression. */
  inputs: Record<string, string> | null;
  units: string | null;
  /** What the data covers; `null` without data. */
  time: ToolRecordTime | null;
  /** Where the curve's archive data ends; `null` when it has none. */
  archivedUntil: string | null;
  counts: ToolRecordCounts;
  /** Whether `y` has the reference subtracted. */
  subtracted: boolean;
  reference: ToolRecordReference | null;
  /** The time offset in seconds it was drawn with, else 0; `time` and `t` are the true times. */
  shift: number;
  /** The tool's own drawing style. */
  look: Record<string, unknown>;
  /** `null` for a curve measured in this view. */
  recorded: ToolRecordProvenance | null;
  data: ToolRecordCurveData | null;
}

/** Whether a number was computed from the tool's full data at its capture, or from kept points. */
export type ToolRecordBasis = 'capture' | 'kept';

export interface ToolRecordStatistic {
  /** The curve's id. */
  curve: string;
  /** Name and value as shown. */
  metric: string;
  text: string;
  value: number | null;
  basis: ToolRecordBasis;
}

export interface ToolRecordFit {
  /** The curve's id. */
  curve: string;
  /** The fit as shown. */
  text: string;
  slope: number | null;
  intercept: number | null;
  r2: number | null;
  basis: ToolRecordBasis;
}

export interface ToolRecord {
  format: 'canopy-screen-record';
  version: 1;
  kind: 'tool';
  origin: 'window';
  /** This and `target` describe the curves whose `recorded` is `null`. */
  valueSource: ToolRecordValueSource;
  target: ToolRecordTarget | null;
  /** ISO 8601 UTC. */
  capturedAt: string;
  tool: ToolRecordTool;
  /** `recorded` when the tab was opened to show recorded data. */
  mode: 'live' | 'paused' | 'recorded';
  /** The settings that change what is shown, in words. */
  summary: string[];
  /** Every channel the view uses. */
  channels: ToolRecordChannel[];
  curves: ToolRecordCurve[];
  /** Numbers by column id; `null` is a gap or a number that is not finite. */
  columns: Record<string, (number | null)[]>;
  statistics: ToolRecordStatistic[];
  fits: ToolRecordFit[];
  /** Whether statistics strip charts were on. */
  stripCharts: boolean;
  /** Set when points were dropped to fit. */
  truncated: { maxBytes: number; droppedPoints: number } | null;
}
