/**
 * A scrolling region that shows a scrollbar for as long as it holds more
 * than fits, so that nobody takes what they can see for all there is. The
 * running poll's options scroll in one, and so does its question when it is
 * very long (see `PollReactions`), as does a long list of participants in a
 * bubble (see `PeopleList`).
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
  /**
   * What it is drawn on: the page, by default, or the dark `bubble` of a
   * tooltip, where the scrollbar and the focus ring need lighter colours.
   */
  surface?: 'page' | 'bubble';
  /**
   * Whether the keyboard can scroll it by taking the focus. By default, that is
   * up to the browser, which leaves it to the controls inside, if there are
   * any. `tab` puts it in the Tab order while it overflows, for one with
   * nothing inside to focus, which some browsers wouldn't scroll otherwise.
   * `never` keeps the focus out, for one in a tooltip, which shows only while
   * the focus is on what the tooltip is about.
   */
  keyboard?: 'tab' | 'never';
  children: ReactNode;
}

/** The colours of the drawn scrollbar's track and thumb, and of the native scrollbar, on each surface. */
const SURFACES = {
  page: {
    scroller: '',
    track: 'bg-stone-200 dark:bg-stone-700 contrast-more:bg-stone-100 contrast-more:dark:bg-stone-800',
    thumb: 'bg-stone-500 dark:bg-stone-400',
  },
  // A bubble is dark in both themes (see `bubble`).
  bubble: {
    scroller: 'scheme-dark [--tcq-focus-ring:var(--color-teal-300)]',
    track: 'bg-stone-700 dark:bg-stone-600',
    thumb: 'bg-stone-300',
  },
};

/** Where the drawn thumb is, as percentages of the height of its track. */
interface Thumb {
  top: number;
  height: number;
}

export function ScrollPane({
  className = '',
  contentClassName,
  surface = 'page',
  keyboard,
  children,
}: ScrollPaneProps) {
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
        tabIndex={keyboard === 'never' ? -1 : keyboard === 'tab' && overflows ? 0 : undefined}
        className={`relative min-h-0 scroll-py-2 overflow-y-auto ${SURFACES[surface].scroller} ${
          thumb ? 'scrollbar-hide' : ''
        }`}
      >
        <div ref={contentRef} className={contentClassName}>
          {children}
        </div>
      </div>
      {thumb && (
        // The attribute is for the end-to-end tests, as nothing else names it.
        // Its clicks, such as the one at the end of a drag, are for scrolling
        // alone, as a native scrollbar's are, which browsers don't send on to
        // what holds it, such as a bubble that a click puts away.
        <div
          aria-hidden="true"
          data-drawn-scrollbar=""
          onClick={(e) => e.stopPropagation()}
          className={`absolute inset-y-2 right-1 w-1.5 rounded-full ${SURFACES[surface].track}`}
        >
          {/* The `::before` widens the area to grab. The thumb is at least
              3:1 against what it is drawn on, and takes a system colour in
              forced-colours mode, which would otherwise paint over its own. */}
          <div
            onPointerDown={startDrag}
            onPointerMove={drag}
            onLostPointerCapture={() => {
              dragStart.current = null;
            }}
            className={`absolute inset-x-0 touch-none rounded-full before:absolute before:inset-y-0 before:-inset-x-1
                        forced-colors:bg-[CanvasText] ${SURFACES[surface].thumb}`}
            style={{ top: `${thumb.top}%`, height: `${thumb.height}%` }}
          />
        </div>
      )}
    </div>
  );
}
