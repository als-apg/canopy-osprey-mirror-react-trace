// The Data Browser's settings in a record: every plot in the workspace form of
// a saved file (`serialize.ts`), beside what that form leaves out because it is
// the page's own state: tabs or grid, the plot in front, and per plot the
// window it showed and whether its drawings were hidden.
//
// Times are absolute. The page keeps a fixed range as the wall time of its time
// fields, which names another instant in another time zone and no single one in
// the hour a clock change repeats; here it is two UTC instants, and an open end
// ("until now") is the time the plot's axis ended at. A plot read back keeps
// the UTC text in its range, which `resolveTimeWindow` reads as the instant. A
// relative range stays as it is, without the fixed times left from an earlier
// choice.

import type { ColorMode } from '@slaclab/canopy-shell/color-mode';
import { resolveTimeWindow, windowMsToNs, type TimeWindowMs, type TimeWindowNs } from '../api/time';
import type { Plot } from '../types';
import {
  deserializeConfigData,
  serializeConfigData,
  type DeserializeOptions,
  type TraceWorkspace,
} from './serialize';

/** Counts up when a page with the previous settings can no longer be opened as it is. */
export const TRACE_SETTINGS_VERSION = 1;

export type TraceViewMode = 'tabs' | 'grid';

/** What one plot showed, as stored. */
export interface PlotViewSettings {
  /** The shown window, two UTC instants. */
  window: { from: string; to: string };
  /** Whether the operator had panned or zoomed; if not, the window is that of the range. */
  moved: boolean;
  /** Whether the plot's drawings are hidden (Hide all). */
  drawingsHidden: boolean;
}

export interface TraceSettings {
  workspace: TraceWorkspace;
  view: TraceViewMode;
  /** The plot in front, counted from 0. */
  active: number;
  /** One entry per plot of the workspace, in its order. */
  plotViews: PlotViewSettings[];
}

/** The page's state the settings are written from, as the page holds it. */
export interface TraceSettingsSource {
  theme: ColorMode;
  plots: Plot[];
  activePlotId: string;
  viewMode: TraceViewMode;
  /** The panned or zoomed windows; a plot without an entry shows its range. */
  viewWindowByPlot: ReadonlyMap<string, TimeWindowNs>;
  /** The plots whose drawings are hidden. */
  annotationsHidden: ReadonlySet<string>;
  /** Where a plot's time axis ends, in epoch ms. */
  axisEndFor: (plotId: string) => number;
}

/** What one plot showed, as read back. */
export interface PlotView {
  window: TimeWindowNs;
  moved: boolean;
  drawingsHidden: boolean;
}

export interface TraceSettingsState {
  theme?: ColorMode;
  plots: Plot[];
  activePlotId: string;
  viewMode: TraceViewMode;
  /** By plot id, with an entry for every plot. */
  plotViews: Map<string, PlotView>;
}

const utcText = (ms: number): string => new Date(Math.round(ms)).toISOString();

// A text that names no time stays as it is: the page says so of either form.
function utcOf(text: string): string {
  const ms = new Date(text).getTime();
  return Number.isFinite(ms) ? utcText(ms) : text;
}

function absoluteRange(xAxis: Plot['xAxis'], endMs: number): Plot['xAxis'] {
  const { timeRange, timeFrom, timeTo } = xAxis;
  if (timeRange !== 'custom') return { timeRange };
  return {
    timeRange,
    ...(timeFrom ? { timeFrom: utcOf(timeFrom) } : {}),
    timeTo: timeTo ? utcOf(timeTo) : utcText(endMs),
  };
}

const NS_PER_MS = 1_000_000;

// Whole milliseconds, and never empty: a window can be zoomed below one.
// Rounded, because an instant in nanoseconds is no exact number: `nsToMs`
// truncates, and would move a window back each time it is stored again.
function windowText(window: TimeWindowNs): PlotViewSettings['window'] {
  const fromMs = Math.round(window.fromNs / NS_PER_MS);
  const toMs = Math.round(window.toNs / NS_PER_MS);
  return { from: utcText(fromMs), to: utcText(Math.max(toMs, fromMs + 1)) };
}

export function traceSettings(source: TraceSettingsSource): TraceSettings {
  const { theme, plots, activePlotId, viewMode, viewWindowByPlot, annotationsHidden } = source;
  const active = plots.findIndex((p) => p.id === activePlotId);
  if (active < 0) throw new Error('The plot in front is not one of the plots.');
  return {
    workspace: serializeConfigData({
      theme,
      plots: plots.map((p) => ({ ...p, xAxis: absoluteRange(p.xAxis, source.axisEndFor(p.id)) })),
    }),
    view: viewMode,
    active,
    plotViews: plots.map((p) => {
      const moved = viewWindowByPlot.get(p.id);
      return {
        window: windowText(moved ?? resolveTimeWindow(p.xAxis, source.axisEndFor(p.id)).window),
        moved: moved !== undefined,
        drawingsHidden: annotationsHidden.has(p.id),
      };
    }),
  };
}

function invalid(what: string): Error {
  return new Error(`Invalid Data Browser settings: ${what}`);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function readWindow(raw: unknown): TimeWindowMs | null {
  if (!isObject(raw) || typeof raw.from !== 'string' || typeof raw.to !== 'string') return null;
  const window = { from: Date.parse(raw.from), to: Date.parse(raw.to) };
  return window.from < window.to ? window : null;
}

function readPlotView(raw: unknown, index: number): PlotView {
  const where = `plotViews[${index}]`;
  if (!isObject(raw)) throw invalid(`${where} is not an object`);
  const window = readWindow(raw.window);
  if (window === null) throw invalid(`${where}.window is not a period`);
  const { moved, drawingsHidden } = raw;
  if (typeof moved !== 'boolean') throw invalid(`${where}.moved is not true or false`);
  if (typeof drawingsHidden !== 'boolean') {
    throw invalid(`${where}.drawingsHidden is not true or false`);
  }
  return { window: windowMsToNs(window), moved, drawingsHidden };
}

/**
 * The page's state from a record's settings. Throws one sentence when they do
 * not have the form `traceSettings` writes; nothing is filled in for a missing
 * part.
 */
export function readTraceSettings(
  settings: unknown,
  options: DeserializeOptions = {}
): TraceSettingsState {
  if (!isObject(settings)) throw invalid('not an object');
  const { source, theme, plots } = deserializeConfigData(settings.workspace, options);
  if (source !== 'native') throw invalid('the workspace has another form');
  const { view, active, plotViews } = settings;
  if (view !== 'tabs' && view !== 'grid') throw invalid('view is not tabs or grid');
  const front = typeof active === 'number' ? plots[active] : undefined;
  if (front === undefined) throw invalid('active names no plot');
  if (!Array.isArray(plotViews) || plotViews.length !== plots.length) {
    throw invalid('plotViews does not have one entry per plot');
  }
  return {
    theme,
    plots,
    activePlotId: front.id,
    viewMode: view,
    plotViews: new Map(plots.map((p, i) => [p.id, readPlotView(plotViews[i], i)])),
  };
}
