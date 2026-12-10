/**
 * Swipes on the running poll's phone layout, where the poll is a sheet risen
 * from the bottom edge (see `.tcq-sheet` in index.css) and, while hidden, a
 * bar at the foot of the Queue tab (see `PollBar`). Each shows a grab handle,
 * and the handle works: a swipe down on the top of the sheet lowers it to the
 * bar, and a swipe up on the bar raises the sheet.
 *
 * Put the returned `onPointerDown` on the element to swipe, and give it
 * `touch-action: none` on phones, so that the browser leaves the gesture to
 * the page rather than scrolling. A swipe counts once it has travelled
 * {@link SWIPE_THRESHOLD_PX} in its direction by the time it is let go. With
 * `follow`, the element it names moves with the pointer, never past where it
 * started, by its `translate` property, which follows the pointer without a
 * transition. As the swipe ends, `translate` goes back to none, under the
 * element's own transition, which must include `translate` (as `.tcq-sheet`'s
 * does): a swipe that falls short eases back, and one that counts eases into
 * the sheet's closing slide, which has the same timing, so the sheet carries
 * on down from where it was let go.
 *
 * The rest of the swipe is followed from `window`, which hears the pointer
 * wherever it goes. Capturing the pointer instead would send its `pointerup`
 * to the swiped element, and with it the click that follows, so a tap on a
 * button inside the element (Hide, or Vote) would no longer click it.
 *
 * Swipes act only while {@link PHONE_MEDIA_QUERY} matches. On wider screens
 * the poll is a centred dialog with no handle to drag.
 */

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

/**
 * Matches the viewports on which the running poll is a sheet: narrower than
 * Tailwind's `sm` breakpoint (40rem), which the phone layout's `sm:` and
 * `max-sm:` classes and the `.tcq-sheet` media query in index.css also use.
 */
export const PHONE_MEDIA_QUERY = '(width < 40rem)';

/** How far, in CSS pixels, a swipe must travel to count. */
export const SWIPE_THRESHOLD_PX = 64;

export interface SheetSwipeOptions {
  /** Which way the swipe goes. */
  direction: 'up' | 'down';
  /** Called when a swipe that counts is let go. */
  onSwipe: () => void;
  /** Finds the element to move with the pointer, from the one swiped. */
  follow?: (swiped: HTMLElement) => HTMLElement | null;
}

export function useSheetSwipe({ direction, onSwipe, follow }: SheetSwipeOptions) {
  // Ends the swipe in progress, if there is one, without acting on it.
  const stopSwipe = useRef<(() => void) | null>(null);

  // Read at the end of a swipe, so callers can pass an inline arrow.
  const onSwipeRef = useRef(onSwipe);
  useEffect(() => {
    onSwipeRef.current = onSwipe;
  });

  useEffect(() => () => stopSwipe.current?.(), []);

  return {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (stopSwipe.current || !window.matchMedia(PHONE_MEDIA_QUERY).matches) return;
      const { pointerId, clientY: startY } = e;
      const moved = follow?.(e.currentTarget) ?? null;

      /** How far the pointer has gone in the swipe's direction; 0 if it went the other way. */
      const travel = (clientY: number) => Math.max(0, direction === 'down' ? clientY - startY : startY - clientY);

      const onMove = (event: PointerEvent) => {
        if (event.pointerId !== pointerId || !moved) return;
        const offset = travel(event.clientY);
        moved.style.transition = 'none';
        moved.style.translate = `0 ${direction === 'down' ? offset : -offset}px`;
      };
      const onEnd = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        stop();
        if (event.type === 'pointerup' && travel(event.clientY) >= SWIPE_THRESHOLD_PX) {
          onSwipeRef.current();
        }
      };
      const stop = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        moved?.style.removeProperty('transition');
        moved?.style.removeProperty('translate');
        stopSwipe.current = null;
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      stopSwipe.current = stop;
    },
  };
}
