/**
 * Publishes an element's height as a custom property on the root element,
 * for as long as the calling component is mounted, so that UI fixed to the
 * bottom of the viewport can sit above it rather than on it. The toasts
 * (`.tcq-toast` in index.css) read `--tcq-dock-height`, from the meeting's
 * footer (`MeetingFooter`), `--tcq-tab-bar-height`, from the phone layout's
 * bottom tab bar (`BottomTabBar`), and `--tcq-poll-card-height`, from the
 * running poll's card (`PollCard`). The card and the contents list beside the
 * user guide or the log (`ContentsList`) read the first too, to fit above the
 * footer, and the tabs read the last, to scroll clear of the card.
 *
 * The height is measured, with a `ResizeObserver`, rather than fixed, as the
 * rows it stands for come and go: a poll's bar shows only while a poll runs,
 * presentation mode hides the entry buttons and the chair dock, and the
 * phone's tab bar stows away while a tab scrolls down. It is read when the component
 * mounts, so a component that remounts measures afresh. Without
 * `ResizeObserver`, as in jsdom, nothing is published.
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
