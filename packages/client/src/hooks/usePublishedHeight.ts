/**
 * Publishes an element's height as a custom property on the root element,
 * for as long as the calling component is mounted, so that UI elsewhere on
 * the page can allow for it:
 *
 * - `--tcq-dock-height`, from the meeting's footer (`MeetingFooter`);
 * - `--tcq-tab-bar-height`, from the phone layout's bottom tab bar
 *   (`BottomTabBar`);
 * - `--tcq-poll-card-height`, from the running poll's card (`PollCard`);
 * - `--tcq-top-strips-height`, from the points of order and the speaker strip
 *   above every tab but Queue (`TopStrips` in `MeetingBody`).
 *
 * The toasts (`.tcq-toast` in index.css), which are fixed to the bottom of the
 * viewport, read the first 3, to sit above them all. The poll's card and the
 * contents lists beside the user guide, the log, and the agenda
 * (`ContentsList`) read the first and the last, to fit between the strips and
 * the footer. The tabs read the card's, to scroll clear of it.
 *
 * The height is measured, with a `ResizeObserver`, rather than fixed, as the
 * rows it stands for come and go: a poll's bar shows only while a poll runs,
 * presentation mode hides the entry buttons and the chair dock, the phone's
 * tab bar stows away while a tab scrolls down, points of order go up and come
 * down, and the speaker strip is there only while somebody has the floor. It is
 * read when the component mounts, so a component that remounts measures afresh.
 * Without `ResizeObserver`, as in jsdom, nothing is published.
 */

import { useEffect, type RefObject } from 'react';

export function usePublishedHeight(ref: RefObject<HTMLElement | null>, property: `--${string}`): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty(property, `${el.offsetHeight}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty(property);
    };
  }, [ref, property]);
}
