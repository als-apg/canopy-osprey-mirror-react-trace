import { useCallback, useRef, useState } from 'react';
import type { Ref, RefObject } from 'react';

/** The width of `el`'s content box, as a ResizeObserver reports it. */
function contentWidth(el: HTMLElement): number {
  const style = getComputedStyle(el);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return Math.max(0, Math.round(el.clientWidth - padding));
}

/**
 * The width of an element: measured when the element is attached, so the
 * first painted frame already has it, and followed with a ResizeObserver from
 * then on. 0 where nothing is laid out, as in jsdom. Attach `ref` to the
 * element; `elRef` holds the same element for readers that need a ref object.
 *
 * The observer alone reports one frame late: what is laid out by the width
 * would be painted once for a width of 0, and a chart created in that frame
 * keeps its size (echarts-for-react drops the resize that follows its mount).
 */
export function useElementWidth(): [Ref<HTMLDivElement>, number, RefObject<HTMLDivElement | null>] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const elRef = useRef<HTMLDivElement | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    elRef.current = el;
    observer.current?.disconnect();
    observer.current = null;
    if (el === null) return;
    // A state update from a ref callback is rendered before the browser paints.
    const measured = contentWidth(el);
    setWidth((prev) => (prev === measured ? prev : measured));
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0);
      setWidth((prev) => (prev === w ? prev : w));
    });
    ro.observe(el);
    observer.current = ro;
  }, []);
  return [ref, width, elRef];
}
