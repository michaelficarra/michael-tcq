/**
 * Keeps the focus out of a bubble that is only for reading, such as a list of
 * participants (`PeopleList`) in a `Tooltip`, or in the list that a stack of
 * avatars opens (`AvatarStack`), and gives it back if it gets in.
 *
 * A press on the bubble would focus the nearest thing in it that can take the
 * focus, such as its list's scroller, and the bubble's own click would then
 * close it with the focus inside. So a press leaves the focus where it is,
 * except one on a native scrollbar, as Chromium doesn't let a scrollbar be
 * dragged once the press has been cancelled. That press takes the focus to the
 * scroller, as can the keyboard where the scroller is in the Tab order. So as
 * the bubble closes, it gives the focus back to wherever it came from, rather
 * than leave it in a bubble that is no longer there.
 */

import { useLayoutEffect, useRef, type FocusEvent, type MouseEvent, type RefObject } from 'react';

/**
 * Whether a press is on a native scrollbar, which belongs to the element that
 * it scrolls, beside the area that `clientWidth` and `clientHeight` measure.
 * The app is written left to right, which puts a vertical scrollbar on the
 * right.
 */
function pressesScrollbar({ target, offsetX, offsetY }: globalThis.MouseEvent): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const { scrollHeight, scrollWidth, clientHeight, clientWidth } = target;
  const scrolls = scrollHeight > clientHeight || scrollWidth > clientWidth;
  return scrolls && (offsetX >= clientWidth || offsetY >= clientHeight);
}

/**
 * @param bubbleRef The bubble.
 * @param open Whether it is showing. The focus is given back as this turns
 *   false, or as the bubble is removed, before the bubble hides: call this
 *   before anything that hides it as `open` turns false.
 * @returns What the bubble listens for.
 */
export function useBubbleFocus(
  bubbleRef: RefObject<HTMLElement | null>,
  open: boolean,
): { onMouseDown: (e: MouseEvent) => void; onFocus: (e: FocusEvent) => void } {
  /** What had the focus before something in the bubble took it, if anything did. */
  const cameFromRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!open || !bubble) return;
    return () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && bubble.contains(focused)) {
        if (cameFromRef.current?.isConnected) cameFromRef.current.focus({ preventScroll: true });
        else focused.blur();
      }
      cameFromRef.current = null;
    };
  }, [open, bubbleRef]);

  return {
    onMouseDown: (e) => {
      if (!pressesScrollbar(e.nativeEvent)) e.preventDefault();
    },
    onFocus: ({ currentTarget, relatedTarget }) => {
      if (relatedTarget instanceof HTMLElement && !currentTarget.contains(relatedTarget)) {
        cameFromRef.current = relatedTarget;
      }
    },
  };
}
