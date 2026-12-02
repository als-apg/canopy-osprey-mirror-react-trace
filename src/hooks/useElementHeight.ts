import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

/**
 * The height of the element in `ref`: measured once it is attached, before the
 * browser paints, and followed with a ResizeObserver from then on. 0 where
 * nothing is laid out, as in jsdom.
 */
export function useElementHeight(ref: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const set = (h: number) => setHeight((prev) => (prev === h ? prev : h));
    set(Math.round(el.clientHeight));
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      set(Math.round(entries[0]?.contentRect.height ?? 0));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return height;
}
