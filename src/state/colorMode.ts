import { useSyncExternalStore } from 'react';
import { HOST_THEME_ID, modeFromThemeId } from '@slaclab/canopy-shell';
import {
  configureColorMode,
  getColorMode,
  syncDocumentColorMode,
  type ColorMode,
} from '@slaclab/canopy-shell/color-mode';
import { isEmbedded } from '../embed/embedded';
import { isColorLiteral } from '../annotationTheme';

/**
 * Trace's settings for the shared @slaclab/canopy-shell color-mode store. The
 * `trace.theme` key is the one trace's own store used, so existing users keep
 * their choice; dark stays the default.
 */
export const TRACE_COLOR_MODE = { storageKey: 'trace.theme', defaultMode: 'dark' } as const;

/**
 * Embedded (`?embedded=true`), the host owns the theme. The store then runs
 * under this key instead, which nothing persists across host messages: every
 * host theme clears it and becomes the store's default, so the host's mode
 * wins over a toggle made in between. The operator's standalone choice under
 * `trace.theme` is neither read nor overwritten.
 */
export const HOSTED_COLOR_MODE_KEY = 'trace.theme.hosted';

// The host's full theme id (e.g. `retro-dark`); null when it gave none.
let hostThemeId: string | null = null;
const hostListeners = new Set<() => void>();

function applyHostMode(mode: ColorMode): void {
  try {
    window.localStorage.removeItem(HOSTED_COLOR_MODE_KEY);
  } catch {
    // storage unavailable: nothing was stored either
  }
  configureColorMode({ storageKey: HOSTED_COLOR_MODE_KEY, defaultMode: mode });
}

/**
 * Configure the store and mirror the mode onto <html> (`data-theme` and the
 * Carbon `cds--g10`/`cds--g100` class). Call once before the first render, so
 * the page background is right before React mounts. Embedded, the initial
 * host theme comes from `?theme=` when it is a valid id; its mode follows the
 * shell's rule, and without one the mode is the default.
 */
export function setupColorMode(): void {
  hostSeries = null;
  if (isEmbedded()) {
    const param = new URLSearchParams(window.location.search).get('theme');
    // `RegExp.test` coerces its argument, so `null` would match as 'null'.
    hostThemeId = param !== null && HOST_THEME_ID.test(param) ? param : null;
    applyHostMode(hostThemeId ? modeFromThemeId(hostThemeId) : TRACE_COLOR_MODE.defaultMode);
  } else {
    hostThemeId = null;
    configureColorMode(TRACE_COLOR_MODE);
  }
  syncDocumentColorMode(getColorMode());
}

export function getHostThemeId(): string | null {
  return hostThemeId;
}

/**
 * Apply what the embedding host sent: its theme id (already validated, or
 * `null` when it sent none) and the mode. Id listeners hear only an id change;
 * the color-mode store publishes a mode change itself.
 */
export function setHostTheme(id: string | null, mode: ColorMode): void {
  const idChanged = id !== hostThemeId;
  hostThemeId = id;
  applyHostMode(mode);
  if (idChanged) for (const l of hostListeners) l();
}

export function subscribeHostThemeId(listener: () => void): () => void {
  hostListeners.add(listener);
  return () => {
    hostListeners.delete(listener);
  };
}

export function useHostThemeId(): string | null {
  return useSyncExternalStore(subscribeHostThemeId, getHostThemeId, getHostThemeId);
}

/**
 * The host theme's chart series colours: one per slot, for light and for dark
 * mode. The two arrays have the same length, so a slot has a colour in both.
 */
export interface HostSeries {
  readonly light: readonly string[];
  readonly dark: readonly string[];
}

// The series colours of the host's theme; null until it sends valid ones. Kept
// apart from the theme id and the mode, with listeners of its own: a host whose
// first theme message repeats the id and mode of `?theme=` changes neither, and
// its series colours must still be heard.
let hostSeries: HostSeries | null = null;
const seriesListeners = new Set<() => void>();

function sameColors(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((c, i) => c === b[i]);
}

/**
 * The `series` of a host theme message, or null when it is not usable: both
 * `light` and `dark` must be arrays of colour literals (`isColorLiteral`, the
 * rule for every colour read from outside) of one, non-zero length.
 */
export function parseHostSeries(value: unknown): HostSeries | null {
  if (typeof value !== 'object' || value === null) return null;
  const { light, dark } = value as { light?: unknown; dark?: unknown };
  if (!Array.isArray(light) || !Array.isArray(dark)) return null;
  if (light.length === 0 || light.length !== dark.length) return null;
  if (!light.every(isColorLiteral) || !dark.every(isColorLiteral)) return null;
  return { light: [...light], dark: [...dark] };
}

export function getHostSeries(): HostSeries | null {
  return hostSeries;
}

/**
 * Store the host's series colours (`null`: none). Listeners hear a change of
 * colours only: a repeat of the same colours keeps the stored object, as
 * useSyncExternalStore needs.
 */
export function setHostSeries(series: HostSeries | null): void {
  if (series === hostSeries) return;
  if (
    series !== null &&
    hostSeries !== null &&
    sameColors(hostSeries.light, series.light) &&
    sameColors(hostSeries.dark, series.dark)
  ) {
    return;
  }
  hostSeries = series;
  for (const l of seriesListeners) l();
}

export function subscribeHostSeries(listener: () => void): () => void {
  seriesListeners.add(listener);
  return () => {
    seriesListeners.delete(listener);
  };
}

export function useHostSeries(): HostSeries | null {
  return useSyncExternalStore(subscribeHostSeries, getHostSeries, getHostSeries);
}
