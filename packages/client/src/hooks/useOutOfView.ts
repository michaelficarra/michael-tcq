/**
 * Whether an element has scrolled up out of view within a scroll container,
 * found in it by `selector`. QueuePanel uses it to show the points of order
 * (`PointOfOrderOverlay`) and, on a phone, the now strip (`NowStrip`) once the
 * card that each stands in for has scrolled away.
 *
 * `topInset` is how far, in CSS pixels, something overlaying the top of the
 * container reaches down it, as the strip does; an element hidden under it
 * counts as out of view, so the strip takes over from the card as the card
 * slides under where the strip will be. An element out of view below the
 * container doesn't count: it hasn't been scrolled past. Nor does the observer
 * tell it from one in view, as it reports only changes from 1 to the other, and
 * a jump can take an element from below the container straight to above it.
 *
 * It watches nothing while `root` is null, which turns it off, or while the
 * container holds no match for `selector` when the root is set; nor without
 * `IntersectionObserver`, as in jsdom.
 */

import { useEffect, useState } from 'react';

/** How far below the container an element still counts as in view, in CSS pixels: further than any content goes. */
const BELOW_PX = 1_000_000;

export function useOutOfView(root: HTMLElement | null, selector: string, topInset = 0): boolean {
  // Tagged with the root it was measured in, so that a root that goes, or
  // changes, doesn't carry the last one's answer with it.
  const [state, setState] = useState<{ root: HTMLElement; out: boolean } | null>(null);

  useEffect(() => {
    const target = root?.querySelector(selector);
    if (!root || !target || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const above = entry.rootBounds !== null && entry.boundingClientRect.bottom <= entry.rootBounds.top;
        setState({ root, out: !entry.isIntersecting && above });
      },
      { root, rootMargin: `-${topInset}px 0px ${BELOW_PX}px 0px` },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [root, selector, topInset]);

  return state !== null && state.root === root && state.out;
}
