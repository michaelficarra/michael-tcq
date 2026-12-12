/**
 * Whether the agenda and the queue show drag handles, which both lists ask
 * here so that they always agree: only where there is room for handles and
 * something to drag them with. Everywhere else, the entries' ⋯ menus move
 * them, as they can wherever handles show too.
 *
 * Called by the panels that hold the lists (AgendaPanel and QueuePanel),
 * which pass the answer to their rows, for the reason that `usePhoneLayout`
 * gives.
 */

import { useMediaQuery } from './useMediaQuery.js';
import { usePhoneLayout } from './usePhoneLayout.js';

/**
 * Matches devices that have touch and nothing more precise, such as a tablet
 * without a trackpad. Touch can't drag a handle, as it scrolls the page
 * instead. A laptop with a touchscreen doesn't match, since its trackpad can,
 * and nor does a device that reports no pointer at all, since handles also
 * work by keyboard.
 *
 * Browsers can be wrong about this: some touchscreens, and any stylus, count
 * as precise. Their handles do no harm, as the menus are still there.
 */
export const TOUCH_ONLY_MEDIA_QUERY = '(any-pointer: coarse) and (not (any-pointer: fine))';

export function useDragHandles(): boolean {
  const phone = usePhoneLayout();
  const touchOnly = useMediaQuery(TOUCH_ONLY_MEDIA_QUERY);
  return !phone && !touchOnly;
}
