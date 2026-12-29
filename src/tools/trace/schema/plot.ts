// Trace's tool-level schema.
//
// The tool-level object of Trace is the active plot: every field binds
// to the plot whose id `ctx.target` names, else the active plot. Its tabs are
// the plot-wide sections of the properties panel, each with a summary:
//
//   Acquisition Refresh interval (site dot; relative ranges only) ·
//               Effective refresh (read-only, while a short span caps it) ·
//               Default archiver (custom, site dot)
//   Axes        X axis: Time range (custom, `#time-range`, `range=`) ·
//               Autoscroll (session state; relative ranges only); the
//               Y axes follow as the axis sections' sub-blocks
//   Display     Title (stamped dot) · Legend (Bottom / Side / Off) · Live value
//               in legend · X/Y gridlines · Crosshair (L1); Status line · Pin
//               data window · Dock data tooltip · Drawing tools, then, with
//               the rail off, Data tooltip · Mouse drag · Drawings
//               (session: the plot's hide-all), then Rulers (All axes /
//               Focused curve) · Colour rulers · Tidy rulers (L2); More:
//               Grid style ·
//               Grid opacity · Tick font size · Background colour · Palette
//               (custom, `plot.palette`)
//   Statistics  Show statistics · Metrics · Reset metrics — the shared fields
//               (src/statistics), per plot
//   Code        the plot's chart option without series
//
// Dots come only from `../dots`. Required fields with no automatic rule
// carry none; Autoscroll carries none either: it is session state that a new
// plot stamps `true`, so an optional-path dot would light on every plot. A
// field a site can set (src/site: Refresh interval, Default archiver, Mouse
// drag, Dock data tooltip, Drawing tools, Palette) carries a site dot: lit while the plot's
// value differs from the site's, and its reset writes the site's value.
//
// Built by a factory generic over the tool's state and model, so the tool's
// full state type (`tool.ts`) can instantiate it; `plotSchema` is the instance
// over the slices this schema needs.

import { plotCodeFragment, type TraceFragmentInput } from '../codeFragments';
import {
  activePlot,
  plotOptional,
  plotPaletteDot,
  plotSiteDot,
  plotTitleDot,
  type TraceDotModel,
  type TraceDotState,
} from '../dots';
import { ArchiverControl } from '../fields/archiver';
import { PaletteControl } from '../fields/palette';
import { TimeRangeControl, type TimeRangeValue } from '../fields/timeRange';
import {
  LEGEND_LABEL,
  LEGEND_PLACEMENTS,
  RULER_LABEL,
  RULER_MODES,
  TRACE_DEFAULT_DRAG,
  isLegendPlacement,
  legendPlacementOf,
  withPlotLayout,
} from '../plotView';
import {
  DEFAULT_PALETTE_ID,
  THEME_PALETTE_ID,
  curveColours,
  hostPalette,
  paletteOf,
  withPalette,
} from '../../../palettes';
import { forgetPaletteId, rememberPaletteId } from '../../../state/paletteStore';
import { effectiveBackground } from '../../../plotBackground';
import { createElement } from 'react';
import { statisticsFields } from '../../../statistics/fields';
import type { Metric } from '../../../statistics/model';
import { plotMetrics, storedMetrics, TRACE_METRICS } from '../metrics';
import {
  DEFAULT_REFRESH_INTERVAL_S,
  MAX_REFRESH_S,
  MIN_REFRESH_S,
  clampInterval,
  refreshIntervalMs,
} from '../../../hooks/useAutoScrollTimers';
import type { Plot } from '../../../types';
import { DRAG_MODE_LABEL, DRAG_MODES, isDragMode, type DragMode } from '../../../plot/plotToggles';
import { siteDefaults } from '../../../site/store';
import type { TooltipMode } from '../../../site/types';
import { AXES, LABELS, PLOT_SECTIONS, onFlags, summary } from '../../vocabulary';
import type {
  FieldDef,
  FieldOption,
  ObjectSchema,
  Target,
  ToolContext,
  ToolUi,
} from '../../../workbench/types';

/**
 * The id the Palette field shows for `plot`: the palette it states, else the
 * automatic one, which is the host theme's ("Theme") while the host supplies
 * series colours and the default otherwise.
 */
function shownPaletteId(plot: Pick<Plot, 'palette'>): string {
  return plot.palette ?? (hostPalette() ? THEME_PALETTE_ID : DEFAULT_PALETTE_ID);
}

/**
 * `plot` with every curve back at its automatic colour (palettes.ts
 * `curveColours`: the k-th curve at slot k, or beside curves in the colours
 * `recorded` a free one), user-set colours included, as main's "Apply to all
 * traces" did: what a re-pick of the current palette does. Unchanged (same
 * object) when every curve already is.
 */
export function withPaletteColours(plot: Plot, recorded: readonly string[] = []): Plot {
  const none = plot.traces.map(() => undefined);
  const colours = curveColours(none, paletteOf(plot), recorded);
  let changed = false;
  const traces = plot.traces.map((t, i) => {
    const color = colours[i];
    if (t.color === color) return t;
    changed = true;
    return { ...t, color };
  });
  return changed ? { ...plot, traces } : plot;
}

/** The slice of Trace's `ui` record the Drawings toggle reads (structurally `TraceUi`). */
interface HiddenUi {
  annotationsHidden?: ReadonlySet<string>;
  setAnnotationsHidden?(plotId: string, on: boolean): void;
}

/** What the plot schema reads from Trace's model: the palette and the chart source's input. */
export interface TracePlotModel extends TraceDotModel {
  /** The chart source's input for `plot`: the plot plus its result maps and chart theme. */
  fragmentInput(plot: Plot): TraceFragmentInput;
}

export const PLOT_TABS = {
  acquisition: PLOT_SECTIONS.acquisition.id,
  axes: PLOT_SECTIONS.axes.id,
  display: PLOT_SECTIONS.display.id,
  statistics: PLOT_SECTIONS.statistics.id,
  code: PLOT_SECTIONS.code.id,
} as const;

export const GRID_STYLE_OPTIONS: FieldOption[] = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

/** Where the legend sits, as the Legend field lists it. */
export const LEGEND_OPTIONS: FieldOption[] = LEGEND_PLACEMENTS.map((value) => ({
  value,
  label: LEGEND_LABEL[value],
}));

/** Which y-axes draw a ruler, as the Rulers field lists it. */
export const RULER_OPTIONS: FieldOption[] = RULER_MODES.map((value) => ({
  value,
  label: RULER_LABEL[value],
}));

/** Tick font size bounds, as `plotConfig`'s PLOT_CHECKS. */
export const TICK_FONT_MIN = 6;
export const TICK_FONT_MAX = 48;

const EMPTY_METRICS: readonly Metric[] = [];

// --------------------------------------------------------------- summaries --

const SPAN_UNITS: Record<string, string> = { s: 's', m: 'min', h: 'h', d: 'd', w: 'w', M: 'mo' };

/** A time range as a summary: `last 30 s`, `last 1 h`, `last 90 min`, `custom range`. */
export function timeRangeSummary(timeRange: string): string {
  const span = /^-(\d+(?:\.\d+)?)([smhdwM])$/.exec(timeRange);
  if (span) return `last ${span[1]} ${SPAN_UNITS[span[2]]}`;
  return timeRange === 'custom' ? 'custom range' : timeRange;
}

/**
 * The refresh interval a short span imposes, in seconds, or `null` when the
 * plot's own interval applies. A following plot refreshes at least every sixth
 * of a relative span (see `refreshIntervalMs`), while the Refresh interval
 * field keeps showing the interval the user set.
 */
export function cappedRefreshS(plot: Plot): number | null {
  const ms = refreshIntervalMs(plot);
  return ms < clampInterval(plot.refreshIntervalS) * 1000 ? +(ms / 1000).toFixed(1) : null;
}

/** The Y axes of a plot as a summary: `1 Y axis`, `2 Y axes`. */
function axisCountSummary(count: number): string {
  return `${count} Y ${count === 1 ? 'axis' : 'axes'}`;
}

// ---------------------------------------------------------------- binding --

/** The plot a tool-level field binds to: the one the target names, else the active plot. */
export function boundPlot(state: TraceDotState, target: Target): Plot | undefined {
  return state.plots.find((p) => p.id === target.id) ?? activePlot(state);
}

/** `state` with the bound plot replaced by `fn(plot)`; unchanged when there is none. */
export function updateBoundPlot<S extends TraceDotState>(
  state: S,
  target: Target,
  fn: (plot: Plot) => Plot
): S {
  const plot = boundPlot(state, target);
  if (!plot) return state;
  return { ...state, plots: state.plots.map((p) => (p.id === plot.id ? fn(p) : p)) };
}

// ------------------------------------------------------------------ schema --

export function createPlotSchema<
  S extends TraceDotState,
  M extends TracePlotModel,
  U extends ToolUi = ToolUi,
>(): ObjectSchema<S, M, U> {
  type Ctx = ToolContext<S, M, U>;
  type Field = FieldDef<S, M, U>;

  const read = <V>(ctx: Ctx, pick: (plot: Plot) => V, fallback: V): V => {
    const plot = boundPlot(ctx.state, ctx.target);
    return plot ? pick(plot) : fallback;
  };
  const patch = (ctx: Ctx, change: Partial<Plot>): void => {
    const target = ctx.target;
    ctx.update((state) => updateBoundPlot(state, target, (p) => ({ ...p, ...change })));
  };
  const isRelative = (ctx: Ctx) => read(ctx, (p) => p.xAxis.timeRange !== 'custom', true);
  // Drawing tools off: the plot has no rail.
  const railOff = (ctx: Ctx) => read(ctx, (p) => p.showDrawingTools === false, false);
  const flag = (
    id: string,
    label: string,
    key: 'showXGridlines' | 'showYGridlines' | 'showCrosshair'
  ): Field => ({
    id,
    label,
    kind: 'toggle',
    tab: PLOT_TABS.display,
    level: 'L1',
    get: (ctx) => read(ctx, (p) => p[key], false),
    set: (ctx, value) => patch(ctx, { [key]: value } as Partial<Plot>),
  });

  const acquisition: Field[] = [
    {
      id: 'refresh-interval',
      label: 'Refresh interval',
      kind: 'number',
      tab: PLOT_TABS.acquisition,
      level: 'L1',
      min: MIN_REFRESH_S,
      max: MAX_REFRESH_S,
      step: 1,
      unit: 's',
      help: 'How often archive and formula data refresh. The axis scrolls continuously.',
      when: isRelative,
      disabled: (ctx) =>
        read(ctx, (p) => p.autoScroll === false, false) ? 'Autoscroll is off' : false,
      get: (ctx) => read(ctx, (p) => p.refreshIntervalS ?? DEFAULT_REFRESH_INTERVAL_S, null),
      set: (ctx, value) => {
        if (value === null) return;
        patch(ctx, { refreshIntervalS: clampInterval(value) });
      },
      // The site's interval (built in: 5 s, stored as automatic) is unmarked.
      ...plotSiteDot<S, M, U, number>({
        value: (p) => p.refreshIntervalS ?? DEFAULT_REFRESH_INTERVAL_S,
        site: () => siteDefaults().trace.plot.refreshIntervalS,
        store: (v) => ({ refreshIntervalS: v === DEFAULT_REFRESH_INTERVAL_S ? undefined : v }),
      }),
    },
    {
      // Shown only while a short span caps the interval above, which still
      // shows the value the user set.
      id: 'refresh-cap',
      label: 'Effective refresh',
      kind: 'readonly',
      tab: PLOT_TABS.acquisition,
      level: 'L1',
      when: (ctx) => read(ctx, (p) => p.autoScroll !== false && cappedRefreshS(p) !== null, false),
      get: (ctx) =>
        read(
          ctx,
          (p) =>
            `Archive and formula data refresh every ${cappedRefreshS(p)} s at this span (at most a sixth of it), so the scrolling axis doesn't outrun them.`,
          ''
        ),
    },
    {
      id: 'default-archiver',
      label: 'Default archiver',
      kind: 'custom',
      tab: PLOT_TABS.acquisition,
      level: 'L1',
      get: (ctx): string | undefined => read(ctx, (p) => p.archiver, undefined),
      set: (ctx, archiver: string | undefined) => patch(ctx, { archiver }),
      render: ({ value, onChange, id }) =>
        createElement(ArchiverControl, { id, value: value as string | undefined, onChange }),
      ...plotSiteDot<S, M, U, string | undefined>({
        value: (p) => p.archiver,
        site: () => siteDefaults().trace.plot.archiver,
        store: (archiver) => ({ archiver }),
      }),
    },
  ];

  const axes: Field[] = [
    {
      id: 'time-range',
      label: 'Time range',
      kind: 'custom',
      tab: PLOT_TABS.axes,
      level: 'L1',
      subgroup: AXES.x,
      get: (ctx): TimeRangeValue => read(ctx, (p) => p.xAxis, { timeRange: '-1h' }),
      set: (ctx, xAxis: TimeRangeValue) => patch(ctx, { xAxis }),
      render: ({ value, onChange, id }) =>
        createElement(TimeRangeControl, { id, value: value as TimeRangeValue, onChange }),
    },
    {
      id: 'autoscroll',
      label: 'Autoscroll (track now)',
      kind: 'toggle',
      tab: PLOT_TABS.axes,
      level: 'L1',
      subgroup: AXES.x,
      when: isRelative,
      // Undefined is on: plots older than the field still track.
      get: (ctx) => read(ctx, (p) => p.autoScroll !== false, true),
      set: (ctx, autoScroll) => patch(ctx, { autoScroll }),
    },
  ];

  const display: Field[] = [
    {
      id: 'plot-title',
      label: 'Title',
      kind: 'text',
      tab: PLOT_TABS.display,
      level: 'L1',
      get: (ctx) => read(ctx, (p) => p.title, ''),
      set: (ctx, title) => patch(ctx, { title }),
      ...plotTitleDot<S, M, U>(),
    },
    {
      // The legend's place: under the plot, beside it as a table, or off. One
      // field writes both `showLegend` and the placement (`withPlotLayout`, the
      // writer the plot's own controls share), so the two never disagree. No
      // automatic rule, so no dot.
      id: 'show-legend',
      label: LABELS.legend,
      kind: 'segmented',
      tab: PLOT_TABS.display,
      level: 'L1',
      options: () => LEGEND_OPTIONS,
      get: (ctx) => read(ctx, legendPlacementOf, 'bottom'),
      set: (ctx, value) => {
        if (!isLegendPlacement(value)) return;
        const target = ctx.target;
        ctx.update((state) =>
          updateBoundPlot(state, target, (p) => withPlotLayout(p, { legend: value }))
        );
      },
    },
    {
      // ✚ Live value in the legend. Undefined is off; only "on" is
      // stored, so the dot means "on". The value itself follows the live
      // stream in the chart's legend, not here.
      id: 'show-legend-value',
      label: 'Live value in legend',
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L1',
      disabled: (ctx) => (read(ctx, (p) => p.showLegend, true) ? false : 'Legend is off'),
      get: (ctx) => read(ctx, (p) => p.showLegendValue === true, false),
      set: (ctx, on) => patch(ctx, { showLegendValue: on ? true : undefined }),
      ...plotOptional<S, M, U>('showLegendValue'),
    },
    flag('show-x-gridlines', 'X gridlines', 'showXGridlines'),
    flag('show-y-gridlines', 'Y gridlines', 'showYGridlines'),
    flag('show-crosshair', LABELS.crosshair, 'showCrosshair'),
    {
      id: 'show-status-line',
      label: 'Status line',
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      // On by default, so only "off" is stored (false); turning it back on
      // clears the key.
      get: (ctx) => read(ctx, (p) => p.showStatusLine !== false, true),
      set: (ctx, on) => patch(ctx, { showStatusLine: on ? undefined : false }),
      ...plotOptional<S, M, U>('showStatusLine'),
    },
    {
      id: 'pin-data-window',
      label: 'Pin data window',
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      // Off by default: the hover readout follows the cursor. On pins it to
      // the plot's top-right so it never covers what is under the pointer.
      get: (ctx) => read(ctx, (p) => p.pinDataWindow === true, false),
      set: (ctx, on) => patch(ctx, { pinDataWindow: on ? true : undefined }),
      ...plotOptional<S, M, U>('pinDataWindow'),
    },
    {
      // ✚ The hover readout docked in a corner of the plot, which it dodges
      // and whose grip moves it (src/plot/readoutDock.ts). Off by default, as
      // on main: the readout follows the cursor. Only "on" is stored; a new
      // plot takes the site's choice (src/site `tooltip`).
      id: 'dock-readout',
      label: 'Dock data tooltip',
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      help: 'Keep the data tooltip in a corner of the plot instead of next to the cursor.',
      get: (ctx) => read(ctx, (p) => p.dockReadout === true, false),
      set: (ctx, on) => patch(ctx, { dockReadout: on ? true : undefined }),
      ...plotSiteDot<S, M, U, TooltipMode>({
        value: (p) => (p.dockReadout === true ? 'docked' : 'cursor'),
        site: () => siteDefaults().trace.plot.tooltip,
        store: (mode) => ({ dockReadout: mode === 'docked' ? true : undefined }),
      }),
    },
    {
      // ✚ The drawing rail and its arm keys. On by default, so only "off"
      // (false) is stored; turning it back on clears the key. Saved in
      // `.trc.json`, the config store and the link's `plot=`.
      id: 'show-drawing-tools',
      label: LABELS.drawingTools,
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      get: (ctx) => read(ctx, (p) => p.showDrawingTools !== false, true),
      set: (ctx, on) => patch(ctx, { showDrawingTools: on ? undefined : false }),
      ...plotSiteDot<S, M, U, boolean>({
        value: (p) => p.showDrawingTools !== false,
        site: () => siteDefaults().trace.plot.showDrawingTools,
        store: (on) => ({ showDrawingTools: on ? undefined : false }),
      }),
    },
    // The rail's view toggles and hide-all, here only while the rail is off:
    // with it shown, its own buttons set them.
    {
      id: 'show-tooltip',
      label: LABELS.tooltip,
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      when: railOff,
      // On by default (the strip's tooltip toggle), so only "off" is stored.
      get: (ctx) => read(ctx, (p) => p.showTooltip !== false, true),
      set: (ctx, on) => patch(ctx, { showTooltip: on ? undefined : false }),
      ...plotOptional<S, M, U>('showTooltip'),
    },
    {
      id: 'drag-mode',
      label: LABELS.drag,
      kind: 'segmented',
      tab: PLOT_TABS.display,
      level: 'L2',
      when: railOff,
      // The strip's zoom/pan toggle; only the mode off Trace's default is stored.
      options: () => DRAG_MODES.map((m) => ({ value: m, label: DRAG_MODE_LABEL[m] })),
      get: (ctx) => read(ctx, (p) => p.dragMode ?? TRACE_DEFAULT_DRAG, TRACE_DEFAULT_DRAG),
      set: (ctx, value) => {
        if (isDragMode(value)) {
          patch(ctx, { dragMode: value === TRACE_DEFAULT_DRAG ? undefined : value });
        }
      },
      ...plotSiteDot<S, M, U, DragMode>({
        value: (p) => p.dragMode ?? TRACE_DEFAULT_DRAG,
        site: () => siteDefaults().trace.plot.dragMode,
        store: (mode) => ({ dragMode: mode === TRACE_DEFAULT_DRAG ? undefined : mode }),
      }),
    },
    {
      // The plot's drawings shown: the rail's hide-all and the Drawings
      // section's eye, on the tool's `ui` record (session only, never saved).
      id: 'show-drawings',
      label: LABELS.drawings,
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      when: railOff,
      get: (ctx) => {
        const plotId = boundPlot(ctx.state, ctx.target)?.id;
        if (plotId === undefined) return true;
        return !((ctx.ui as HiddenUi).annotationsHidden?.has(plotId) ?? false);
      },
      set: (ctx, on) => {
        const plotId = boundPlot(ctx.state, ctx.target)?.id;
        if (plotId !== undefined) (ctx.ui as HiddenUi).setAnnotationsHidden?.(plotId, !on);
      },
    },
    {
      // Which y-axes draw a ruler. Every axis by default (each axis's own
      // Ruler field decides); only "focus" is stored: one ruler on the left,
      // the focused curve's, so many ranges leave the width to the curves.
      // Written by `withPlotLayout`, as the plot's own controls write it.
      id: 'rulers',
      label: 'Rulers',
      kind: 'segmented',
      tab: PLOT_TABS.display,
      level: 'L2',
      options: () => RULER_OPTIONS,
      help: 'Focused curve draws one ruler, for the curve picked in the legend or on the plot.',
      get: (ctx) => read(ctx, (p) => p.rulers ?? 'all', 'all'),
      set: (ctx, value) => {
        if (value !== 'all' && value !== 'focus') return;
        const target = ctx.target;
        ctx.update((state) =>
          updateBoundPlot(state, target, (p) => withPlotLayout(p, { rulers: value }))
        );
      },
      ...plotOptional<S, M, U>('rulers'),
    },
    {
      // Off by default: every ruler is the neutral axis grey. On, a ruler that
      // carries one drawn curve takes that curve's colour.
      id: 'color-rulers',
      label: 'Colour rulers',
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      get: (ctx) => read(ctx, (p) => p.colorRulers === true, false),
      set: (ctx, on) => patch(ctx, { colorRulers: on ? true : undefined }),
      ...plotOptional<S, M, U>('colorRulers'),
    },
    {
      // Off by default. On: short tick labels, no overlapping end labels, and
      // the unit on top in place of the rotated name.
      id: 'tidy-rulers',
      label: 'Tidy rulers',
      kind: 'toggle',
      tab: PLOT_TABS.display,
      level: 'L2',
      get: (ctx) => read(ctx, (p) => p.tidyRulers === true, false),
      set: (ctx, on) => patch(ctx, { tidyRulers: on ? true : undefined }),
      ...plotOptional<S, M, U>('tidyRulers'),
    },
    {
      id: 'grid-style',
      label: 'Grid style',
      kind: 'select',
      tab: PLOT_TABS.display,
      level: 'L3',
      options: () => GRID_STYLE_OPTIONS,
      get: (ctx) => read(ctx, (p) => p.gridStyle, 'solid'),
      set: (ctx, value) => {
        if (value === 'solid' || value === 'dashed' || value === 'dotted') {
          patch(ctx, { gridStyle: value });
        }
      },
    },
    {
      id: 'grid-opacity',
      label: 'Grid opacity',
      kind: 'number',
      tab: PLOT_TABS.display,
      level: 'L3',
      min: 0,
      max: 100,
      step: 1,
      unit: '%',
      // Stored 0..1, shown as a percentage.
      get: (ctx) => read(ctx, (p) => Math.round(p.gridOpacity * 100), null),
      set: (ctx, value) => {
        if (value === null) return;
        patch(ctx, { gridOpacity: Math.min(100, Math.max(0, value)) / 100 });
      },
    },
    {
      id: 'tick-font-size',
      label: 'Tick font size',
      kind: 'number',
      tab: PLOT_TABS.display,
      level: 'L3',
      min: TICK_FONT_MIN,
      max: TICK_FONT_MAX,
      step: 1,
      unit: 'px',
      get: (ctx) => read(ctx, (p) => p.tickFontSize, null),
      set: (ctx, value) => {
        if (value === null) return;
        patch(ctx, { tickFontSize: Math.round(value) });
      },
    },
    {
      id: 'plot-background',
      label: 'Background color',
      kind: 'colour',
      tab: PLOT_TABS.display,
      level: 'L3',
      // Automatic when unset: shows the theme's default background;
      // a pick pins it, reset returns to automatic. Shows exactly what the
      // chart draws: effectiveBackground still snaps a pinned theme-default
      // literal to the current theme (legacy loads stamp '#161616').
      get: (ctx) =>
        read(
          ctx,
          (p) => effectiveBackground(p.backgroundColor, ctx.model.fragmentInput(p).theme),
          ''
        ),
      set: (ctx, backgroundColor) => patch(ctx, { backgroundColor }),
      ...plotOptional<S, M, U>('backgroundColor'),
    },
    {
      id: 'plot-palette',
      label: 'Palette',
      kind: 'custom',
      tab: PLOT_TABS.display,
      level: 'L3',
      // The plot's own palette. A pick recolours, by slot, every curve
      // still at a colour of the old palette; user-set colours stay. A
      // re-pick of the current palette (the control's swatch strip) puts
      // every curve back at its palette colour, user-set ones included.
      // Neither gives a curve the colour of a recorded one on the plot.
      // A plot that states none follows the automatic palette: the host
      // theme's ("Theme") while the host supplies series colours, else the
      // default. Picking "Theme" states none; picking any other, the default
      // included, states it. A pick is also remembered as the user's
      // palette, which added plots and a fresh tab open in
      // (`rememberPaletteId`); picking "Theme" forgets it, so they follow the
      // automatic palette again.
      get: (ctx): string => read(ctx, shownPaletteId, DEFAULT_PALETTE_ID),
      set: (ctx, paletteId: string) => {
        const { target } = ctx;
        const { recordedColors } = ctx.model;
        const next = paletteId === THEME_PALETTE_ID ? undefined : paletteId;
        ctx.update((state) =>
          updateBoundPlot(state, target, (p) => {
            const recorded = recordedColors?.(p.id);
            return shownPaletteId(p) === paletteId
              ? withPaletteColours(p, recorded)
              : withPalette(p, next, recorded);
          })
        );
        if (next === undefined) forgetPaletteId();
        else rememberPaletteId(next);
      },
      ...plotPaletteDot<S, M, U>(),
      render: ({ value, onChange, id }) =>
        createElement(PaletteControl, { id, value: value as string, onChange }),
    },
  ];

  // The shared Statistics fields (src/statistics/fields.ts):
  // Show statistics and the metric list of the bound plot; both stored only
  // off their default (off, the default list), so neither carries a dot.
  const statistics: Field[] = statisticsFields<S, M, U>({
    tab: PLOT_TABS.statistics,
    catalog: TRACE_METRICS,
    getShow: (ctx) => read(ctx, (p) => p.showStats === true, false),
    setShow: (ctx, on) => patch(ctx, { showStats: on ? true : undefined }),
    getDistribution: (ctx) => read(ctx, (p) => p.showDist === true, false),
    setDistribution: (ctx, on) => patch(ctx, { showDist: on ? true : undefined }),
    getMetrics: (ctx) => read(ctx, plotMetrics, EMPTY_METRICS),
    setMetrics: (ctx, metrics) => patch(ctx, { metrics: storedMetrics(metrics) }),
    rowCount: (ctx) => read(ctx, (p) => p.traces.length, 0),
  });

  const code: Field[] = [
    {
      id: 'plot-code',
      label: 'Code',
      kind: 'code',
      tab: PLOT_TABS.code,
      level: 'L1',
      get: (ctx) => {
        const plot = boundPlot(ctx.state, ctx.target);
        return plot ? plotCodeFragment(ctx.model.fragmentInput(plot)) : '';
      },
    },
  ];

  return {
    tabs: [
      {
        ...PLOT_SECTIONS.acquisition,
        fields: acquisition,
        // `refresh 5 s` while the plot tracks now, else `no refresh`.
        summary: (ctx) =>
          read(
            ctx,
            (p) =>
              p.xAxis.timeRange !== 'custom' && p.autoScroll !== false
                ? `refresh ${cappedRefreshS(p) ?? p.refreshIntervalS ?? DEFAULT_REFRESH_INTERVAL_S} s`
                : 'no refresh',
            ''
          ),
      },
      {
        ...PLOT_SECTIONS.axes,
        fields: axes,
        summary: (ctx) =>
          read(
            ctx,
            (p) => summary(timeRangeSummary(p.xAxis.timeRange), axisCountSummary(p.axes.length)),
            ''
          ),
      },
      {
        ...PLOT_SECTIONS.display,
        fields: display,
        summary: (ctx) =>
          read(
            ctx,
            (p) =>
              onFlags([
                ['legend', p.showLegend],
                ['grid', p.showXGridlines || p.showYGridlines],
                ['crosshair', p.showCrosshair],
                ['tooltip', p.showTooltip !== false],
              ]),
            ''
          ),
      },
      {
        ...PLOT_SECTIONS.statistics,
        fields: statistics,
        summary: (ctx) =>
          read(
            ctx,
            (p) =>
              p.showStats === true ? summary('on', `${plotMetrics(p).length} metrics`) : 'off',
            ''
          ),
      },
      { ...PLOT_SECTIONS.code, fields: code },
    ],
  };
}

/** The tool-level schema over the state and model slices it reads. */
export const plotSchema: ObjectSchema<TraceDotState, TracePlotModel> = createPlotSchema<
  TraceDotState,
  TracePlotModel
>();
