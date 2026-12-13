/**
 * Whether the page is laid out for a phone: whether the viewport is narrower
 * than {@link PHONE_MEDIA_QUERY}.
 *
 * The phone layout differs from the wide one in two kinds of way, and each
 * kind has one mechanism:
 *
 * - **What renders where** follows this hook. On a phone the meeting views
 *   move from the top nav to a bottom tab bar, and most of the chair dock's
 *   actions into its ⋯ menu. Rendering only the layout in
 *   use, rather than both with one hidden by CSS, keeps each control in the
 *   DOM once, so it has one accessible name, one keyboard shortcut, and one
 *   match for a test.
 * - **How a thing looks** on a phone uses Tailwind's `max-sm:` and `sm:`
 *   variants, which test the same condition.
 *
 * Only page-level components (MeetingPage, MeetingBody, MeetingFooter,
 * QueuePanel, and, through `useDragHandles`, AgendaPanel) call the hook; the
 * components they render take a prop, or a context (`TopicSheetContext`),
 * instead, which keeps those testable without a stubbed `matchMedia`.
 */

import { useMediaQuery } from './useMediaQuery.js';

/**
 * Matches phone-sized viewports: those narrower than Tailwind's `sm`
 * breakpoint (40rem), which the `sm:` and `max-sm:` classes and the
 * `.tcq-sheet` media query in index.css also use.
 */
export const PHONE_MEDIA_QUERY = '(width < 40rem)';

export function usePhoneLayout(): boolean {
  return useMediaQuery(PHONE_MEDIA_QUERY);
}
