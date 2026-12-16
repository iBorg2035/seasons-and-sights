"use client";

import { useEffect, useState, type DependencyList } from "react";

/**
 * The rendered height of an element, kept current as it wraps or resizes.
 * 0 until it has been measured (and wherever there is no layout, as in tests).
 *
 * For stacking sticky bars: a bar pinned at a guessed offset is right on one
 * screen width and wrong on the next, because headers wrap.
 *
 * `find` runs inside the effect, so it may read refs and the document;
 * `deps` re-run it once the element can exist (e.g. after a loading gate).
 */
export function useObservedHeight(
  find: () => HTMLElement | null,
  deps: DependencyList
): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const el = find();
    if (!el) return;
    const read = () => setHeight(Math.round(el.getBoundingClientRect().height));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
    // `find` is a fresh closure every render; `deps` says when it matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return height;
}
