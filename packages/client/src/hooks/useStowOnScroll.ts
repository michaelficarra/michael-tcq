/**
 * Whether a bar along the bottom of the screen should stow itself away,
 * giving its room to the content, because the reader is scrolling down
 * through it. The phone layout's tab bar (`BottomTabBar`) uses it.
 *
 * The bar stows once a tab has scrolled down past the bar's own height, so
 * that it doesn't flicker near the top, and comes back on any scroll up and
 * on a switch of view (`view`), whose content starts at the top. It never
 * stows for good: the caller keeps it in the tab order, and it comes back as
 * the keyboard focus reaches it, and stays while it has that. It doesn't go as
 * the focus leaves, but only once the reader next scrolls down, as it would
 * otherwise move whatever the focus had gone to: a menu closes when its button
 * moves. A tab that was tapped holds focus too, but not the keyboard's, so it
 * doesn't keep the bar in sight. Browsers take that for the keyboard's as soon
 * as any key is pressed, such as a shortcut, but this doesn't bring back a bar
 * that has gone, as it would move the buttons above the bar.
 *
 * Only a tab's own scroller counts, marked with `data-tab-scroller`, and not
 * a textarea or a list that scrolls within it. Scroll events don't bubble,
 * so a capturing listener on the document hears them from every scroller.
 * A scroll the layout caused rather than the reader is ignored: when the
 * scroller or its content changes height, as when this bar stows and the
 * scroller grows into its room, or entries arrive above what is on screen,
 * the browser moves the scroll position itself. Taking that for the reader's
 * scrolling would bring a just-stowed bar back, which would shrink the
 * scroller again, back and forth. It counts only once it leaves the reader at
 * the very top, where there may be nothing left to scroll to bring the bar
 * back, as when the queue empties. Stowing the bar can't do that itself, as it
 * moves the position by no more than the bar's height.
 *
 * No CSS can do this here. A scroll-state container query (`scrolled`) would
 * track the direction, but it styles only the scroller's descendants, and
 * the bar sits below the scroller, as does the meeting's footer (see
 * MeetingFooter), whose rows would otherwise cover the content.
 */

import { useEffect, useState, type RefObject } from 'react';

/** A scroller's state, as last noted: at its last scroll, or as the reader's input began one. */
interface ScrollerState {
  /** The scroll position, clamped to the scrollable range. */
  y: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * The input that can begin the reader's scrolling: a wheel or trackpad, a
 * finger, a key (Page Down, Space, the arrows), or a press on a scrollbar.
 */
const SCROLLING_INPUTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * How far up a tab must scroll, in pixels, for the reader to have scrolled it,
 * in as many events as it takes. The heights that tell the layout's scrolls
 * from the reader's are rounded to whole pixels, but the scroll position isn't.
 * A scroller can therefore grow by almost a pixel with no sign of it but the
 * position being pulled up, which Firefox can do by twice as much as it grew.
 */
const MIN_SCROLL_UP = 2;

/** A scroller's state now. */
function stateOf(scroller: HTMLElement): ScrollerState {
  const { scrollHeight, clientHeight } = scroller;
  // Clamped, so that a rubber-band bounce past either end, as on iOS,
  // doesn't read as a change of direction.
  const y = Math.max(0, Math.min(scroller.scrollTop, scrollHeight - clientHeight));
  return { y, scrollHeight, clientHeight };
}

/** Whether the layout changed the height of a scroller or its content between two states. */
function heightsDiffer(a: ScrollerState, b: ScrollerState): boolean {
  return a.scrollHeight !== b.scrollHeight || a.clientHeight !== b.clientHeight;
}

export function useStowOnScroll(view: string, barRef: RefObject<HTMLElement | null>): boolean {
  const [stowed, setStowed] = useState(false);
  const [stowedView, setStowedView] = useState(view);
  // A new view starts with the bar in sight.
  if (view !== stowedView) {
    setStowedView(view);
    setStowed(false);
  }

  // Each view starts afresh: the Agenda, Log, and Help tabs share a
  // scroller, whose last position belongs to whichever tab had it.
  useEffect(() => {
    const scrollers = new WeakMap<Element, ScrollerState>();

    // Note where each scroller starts, so that the reader's first scroll
    // counts, even a lone event, as a press of Page Down makes without
    // smooth scrolling. That is their first in a view, and also their first
    // since the layout last changed a height, as stowing the bar does itself:
    // measured against the old height, it would pass for the layout's own.
    //
    // It is noted as the reader's input begins a scroll, rather than as the
    // view opens: a view's scroller may not exist until the meeting loads,
    // and a view may scroll itself as it opens, as the Agenda tab does to
    // centre its current item, which shouldn't count. A key or a touch
    // reaches the page before the scrolling it causes. A wheel's event may
    // arrive after the first scroll of its gesture, as Chromium scrolls off
    // the main thread, and that scroll then only notes where the scroller
    // is; a wheel gesture makes many.
    function noteStarts() {
      for (const scroller of document.querySelectorAll<HTMLElement>('[data-tab-scroller]')) {
        const last = scrollers.get(scroller);
        const now = stateOf(scroller);
        if (!last || heightsDiffer(last, now)) scrollers.set(scroller, now);
      }
    }

    function onScroll(event: Event) {
      const scroller = event.target;
      if (!(scroller instanceof HTMLElement) || !scroller.hasAttribute('data-tab-scroller')) return;
      const now = stateOf(scroller);
      const last = scrollers.get(scroller);
      if (now.y === 0) setStowed(false);
      const comparable = last && !heightsDiffer(last, now);
      // Too little to count yet. `last` stays as it was, so that a slow scroll adds up.
      if (comparable && now.y < last.y && now.y > last.y - MIN_SCROLL_UP) return;
      scrollers.set(scroller, now);
      if (!comparable) return;
      if (now.y < last.y) setStowed(false);
      else if (now.y > last.y && now.y > (bar?.offsetHeight ?? 0) && !holdsKeyboardFocus()) setStowed(true);
    }

    const bar = barRef.current;
    const holdsKeyboardFocus = () => Boolean(bar?.querySelector(':focus-visible'));
    const onFocusIn = () => {
      if (holdsKeyboardFocus()) setStowed(false);
    };
    bar?.addEventListener('focusin', onFocusIn);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    for (const type of SCROLLING_INPUTS) document.addEventListener(type, noteStarts, { capture: true, passive: true });
    return () => {
      bar?.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('scroll', onScroll, { capture: true });
      for (const type of SCROLLING_INPUTS) document.removeEventListener(type, noteStarts, { capture: true });
    };
  }, [view, barRef]);

  return stowed;
}
