/**
 * A scrolling region that shows a scrollbar for as long as it holds more
 * than fits, so that nobody takes what they can see for all there is. The
 * running poll's options scroll in one, and so does its question when it is
 * very long (see `PollReactions`).
 *
 * Whether a native scrollbar does that is up to the platform. One that takes
 * up space beside the content always shows, and is left alone. One that
 * overlays the content, as on phones and by default on a Mac with a
 * trackpad, shows only during scrolling, and no CSS keeps it on screen in
 * every browser. In its place, the pane hides it and draws its own, with a
 * thumb that can be dragged. The content still scrolls natively, by wheel,
 * touch, or keyboard, so the drawn scrollbar is hidden from assistive
 * technology.
 *
 * The drawn scrollbar sits over the right edge of the pane, so give the
 * content some padding there (with `contentClassName`). The pane scrolls once
 * something limits its height (with `className`): a maximum height of its
 * own, or, in a flex column whose height is limited, a minimum height, which
 * lets it shrink that far.
 *
 * Without `ResizeObserver`, as in jsdom, no scrollbar is drawn.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

interface ScrollPaneProps {
  /**
   * Classes for the pane, such as its size. While its content overflows, the
   * pane has the attribute `data-overflows`, for styles that depend on it.
   */
  className?: string;
  /** Classes for the content that scrolls, such as its padding. */
  contentClassName?: string;
  children: ReactNode;
}

/** Where the drawn thumb is, as percentages of the height of its track. */
interface Thumb {
  top: number;
  height: number;
}

export function ScrollPane({ className = '', contentClassName, children }: ScrollPaneProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  /** The drawn scrollbar's thumb, or null while none is needed. */
  const [thumb, setThumb] = useState<Thumb | null>(null);
  /** Where the pointer and the content were as the thumb's drag began, or null outside a drag. */
  const dragStart = useRef<{ clientY: number; scrollTop: number } | null>(null);

  const measure = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const { scrollTop, scrollHeight, clientHeight, clientWidth, offsetWidth } = scroller;
    // Both heights are rounded, so they can differ by 1 when everything fits.
    const isOverflowing = scrollHeight - clientHeight > 1;
    setOverflows(isOverflowing);
    const nativeTakesSpace = offsetWidth > clientWidth;
    if (!isOverflowing || nativeTakesSpace) {
      setThumb(null);
      return;
    }
    const height = (clientHeight / scrollHeight) * 100;
    // Safari's elastic scrolling goes past either end.
    const top = Math.min(Math.max((scrollTop / scrollHeight) * 100, 0), 100 - height);
    setThumb({ top, height });
  }, []);

  // The content is observed too, as it can grow or shrink while the region
  // stays the same size.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const ref of [scrollerRef, contentRef]) {
      if (ref.current) observer.observe(ref.current);
    }
    return () => observer.disconnect();
  }, [measure]);

  function startDrag(e: ReactPointerEvent<HTMLDivElement>) {
    if (!scrollerRef.current) return;
    // Keeps the drag from selecting text.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = { clientY: e.clientY, scrollTop: scrollerRef.current.scrollTop };
  }

  function drag(e: ReactPointerEvent<HTMLDivElement>) {
    const scroller = scrollerRef.current;
    const track = e.currentTarget.parentElement;
    if (!dragStart.current || !scroller || !track) return;
    const { clientY, scrollTop } = dragStart.current;
    scroller.scrollTop = scrollTop + ((e.clientY - clientY) / track.clientHeight) * scroller.scrollHeight;
  }

  return (
    <div className={`relative flex flex-col ${className}`} data-overflows={overflows || undefined}>
      {/* Positioned, so that absolutely positioned content, as `sr-only` text
          is, scrolls with the rest rather than overflowing whatever is
          outside. The scroll padding leaves room for the focus ring of a
          control that Tab scrolls into view. */}
      <div
        ref={scrollerRef}
        onScroll={measure}
        className={`relative min-h-0 scroll-py-2 overflow-y-auto ${thumb ? 'scrollbar-hide' : ''}`}
      >
        <div ref={contentRef} className={contentClassName}>
          {children}
        </div>
      </div>
      {thumb && (
        // The attribute is for the end-to-end tests, as nothing else names it.
        <div
          aria-hidden="true"
          data-drawn-scrollbar=""
          className="absolute inset-y-2 right-1 w-1.5 rounded-full bg-stone-200 dark:bg-stone-700
                     contrast-more:bg-stone-100 contrast-more:dark:bg-stone-800"
        >
          {/* The `::before` widens the area to grab. The thumb is at least
              3:1 against the page, and takes a system colour in forced-colours
              mode, which would otherwise paint over its own. */}
          <div
            onPointerDown={startDrag}
            onPointerMove={drag}
            onLostPointerCapture={() => {
              dragStart.current = null;
            }}
            className="absolute inset-x-0 touch-none rounded-full bg-stone-500 before:absolute before:inset-y-0
                       before:-inset-x-1 dark:bg-stone-400 forced-colors:bg-[CanvasText]"
            style={{ top: `${thumb.top}%`, height: `${thumb.height}%` }}
          />
        </div>
      )}
    </div>
  );
}
