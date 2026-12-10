/**
 * Whether the page is laid out for a phone: whether the viewport is narrower
 * than {@link PHONE_MEDIA_QUERY}.
 *
 * The phone layout differs from the wide one in two kinds of way, and each
 * kind has one mechanism:
 *
 * - **What renders where** follows this hook. On a phone the meeting views
 *   move from the top nav to a bottom tab bar, and the entry buttons from the
 *   Queue tab's scrolling content to its foot. Rendering only the layout in
 *   use, rather than both with one hidden by CSS, keeps each control in the
 *   DOM once, so it has one accessible name, one keyboard shortcut, and one
 *   match for a test.
 * - **How a thing looks** on a phone uses Tailwind's `max-sm:` and `sm:`
 *   variants, which test the same condition.
 *
 * Only page-level components (MeetingPage, QueuePanel, AgendaPanel) call the
 * hook; the components they render take a prop instead, which keeps those
 * testable without a stubbed `matchMedia`.
 */

import { useSyncExternalStore } from 'react';

/**
 * Matches phone-sized viewports: those narrower than Tailwind's `sm`
 * breakpoint (40rem), which the `sm:` and `max-sm:` classes and the
 * `.tcq-sheet` media query in index.css also use.
 */
export const PHONE_MEDIA_QUERY = '(width < 40rem)';

// `matchMedia` is looked up on each call rather than once at load, so that
// tests can replace it.
function subscribe(onChange: () => void): () => void {
  const list = window.matchMedia(PHONE_MEDIA_QUERY);
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}

function getSnapshot(): boolean {
  return window.matchMedia(PHONE_MEDIA_QUERY).matches;
}

export function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot);
}
